require('dotenv').config();
const {
  Client, GatewayIntentBits, Collection, REST, Routes,
  SlashCommandBuilder, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder
} = require('discord.js');
const { Player } = require('discord-player');
const { YouTubeExtractor, SpotifyExtractor, SoundCloudExtractor } = require('@discord-player/extractor');

// --- Client and Player ---
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages]
});
const player = new Player(client, { ytdlOptions: { quality: 'highestaudio', highWaterMark: 1 << 25 } });
player.extractors.register(YouTubeExtractor, {});
player.extractors.register(SpotifyExtractor, { concurrency: 1 });
player.extractors.register(SoundCloudExtractor, {});

// --- Guild defaults ---
const guildDefaults = new Map();
const getGuildDefaultVolume = (id) => guildDefaults.get(id)?.defaultVolume ?? 35;
const setGuildDefaultVolume = (id, vol) => guildDefaults.set(id, { defaultVolume: Math.max(0, Math.min(100, vol)) });

// --- UI controls ---
function buildControls(queue) {
  const stop = new ButtonBuilder().setCustomId('ctrl_stop').setLabel('Stop').setStyle(ButtonStyle.Danger);
  const volDown = new ButtonBuilder().setCustomId('ctrl_vol_down').setLabel('Volume -').setStyle(ButtonStyle.Secondary);
  const volUp = new ButtonBuilder().setCustomId('ctrl_vol_up').setLabel('Volume +').setStyle(ButtonStyle.Secondary);

  const options = queue.tracks.slice(0, 25).map((t, i) => ({
    label: `${i + 1}. ${t.title}`.slice(0, 100),
    description: (t.author || '').slice(0, 100),
    value: String(i)
  }));
  const select = new StringSelectMenuBuilder()
    .setCustomId('ctrl_select_track')
    .setPlaceholder('Jump to track...')
    .addOptions(options.length ? options : [{ label: 'Queue empty', description: 'No tracks', value: 'none' }]);

  return [new ActionRowBuilder().addComponents(stop, volDown, volUp), new ActionRowBuilder().addComponents(select)];
}

// --- Smooth volume ramp ---
async function rampVolume(queue, target, durationMs = 1200) {
  if (!queue?.node) return;
  const current = queue.node.volume;
  const clamped = Math.max(0, Math.min(100, target));
  if (clamped === current) return;
  const stepInterval = 50;
  const steps = Math.max(1, Math.floor(durationMs / stepInterval));
  const delta = (clamped - current) / steps;
  for (let i = 1; i <= steps; i++) {
    queue.node.setVolume(Math.round(current + delta * i));
    await new Promise(res => setTimeout(res, stepInterval));
  }
}

// --- Commands registry ---
const commands = new Collection();

// /play
commands.set('play', {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Play a song or playlist from YouTube/Spotify link or search')
    .addStringOption(o => o.setName('query').setDescription('URL or search term').setRequired(true)),
  execute: async ({ interaction }) => {
    const query = interaction.options.getString('query', true);
    const channel = interaction.member?.voice?.channel;
    if (!channel) return interaction.reply({ ephemeral: true, content: 'Join a voice channel first.' });

    const queue = player.nodes.create(interaction.guild, {
      metadata: { channel: interaction.channel },
      volume: getGuildDefaultVolume(interaction.guildId)
    });
    if (!queue.connection) await queue.connect(channel);

    const res = await player.search(query, { requestedBy: interaction.user });
    if (!res || !res.tracks.length) return interaction.reply({ ephemeral: true, content: 'No results.' });
    if (res.playlist) queue.addTrack(res.tracks); else queue.addTrack(res.tracks[0]);
    if (!queue.node.isPlaying()) await queue.node.play();

    return interaction.reply({ content: `Queued: ${res.playlist ? `Playlist (${res.tracks.length} tracks)` : res.tracks[0].title}` });
  }
});

// /queue
commands.set('queue', {
  data: new SlashCommandBuilder().setName('queue').setDescription('Show the current queue and controls'),
  execute: async ({ interaction }) => {
    const q = player.nodes.get(interaction.guildId);
    if (!q || (!q.currentTrack && q.tracks.length === 0)) return interaction.reply({ ephemeral: true, content: 'Queue empty.' });
    const lines = [];
    if (q.currentTrack) lines.push(`• Now: [${q.currentTrack.title}](${q.currentTrack.url})`);
    q.tracks.slice(0, 25).forEach((t, i) => lines.push(`${i + 1}. [${t.title}](${t.url})`));
    const embed = new EmbedBuilder().setTitle('Playback queue').setDescription(lines.join('\n')).setColor(0x00a8ff).setFooter({ text: `Volume: ${q.node.volume}` });
    return interaction.reply({ embeds: [embed], components: buildControls(q) });
  }
});

// /volume
commands.set('volume', {
  data: new SlashCommandBuilder().setName('volume').setDescription('Set volume smoothly (0–100)').addIntegerOption(o => o.setName('value').setDescription('Target volume').setMinValue(0).setMaxValue(100).setRequired(true)),
  execute: async ({ interaction }) => {
    const q = player.nodes.get(interaction.guildId);
    if (!q?.node?.isPlaying()) return interaction.reply({ ephemeral: true, content: 'Nothing is playing.' });
    const value = interaction.options.getInteger('value', true);
    await rampVolume(q, value, 1200);
    return interaction.reply({ ephemeral: true, content: `Volume set to ${q.node.volume}.` });
  }
});

// /setdefaultvolume
commands.set('setdefaultvolume', {
  data: new SlashCommandBuilder().setName('setdefaultvolume').setDescription('Set default volume for this server').addIntegerOption(o => o.setName('value').setDescription('Default volume').setMinValue(0).setMaxValue(100).setRequired(true)),
  execute: async ({ interaction }) => {
    const value = interaction.options.getInteger('value', true);
    setGuildDefaultVolume(interaction.guildId, value);
    return interaction.reply({ ephemeral: true, content: `Default volume set to ${value}.` });
  }
});

// /help
commands.set('help', {
  data: new SlashCommandBuilder().setName('help').setDescription('Show all commands'),
  execute: async ({ interaction }) => {
    const embed = new EmbedBuilder()
      .setTitle('Available Commands')
      .setColor(0x00ffcc)
      .setDescription(
        Array.from(commands.values()).map(c => `• **/${c.data.name}** — ${c.data.description}`).join('\n')
      );
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }
});

// --- Deploy commands ---
client.once('ready', async () => {
  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  const body = Array.from(commands.values()).map(c => c.data.toJSON());
  await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body });
  console.log(`Logged in as ${client.user.tag}`);
});

// --- Interaction handling ---
client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      const cmd = commands.get(interaction.commandName);
      if (cmd) await cmd.execute({ interaction });
    }
    if (interaction.isButton() || interaction.isStringSelectMenu()) {
      const q = player.nodes.get(interaction.guildId);
      if (!q) return interaction.reply({ ephemeral: true, content: 'No active queue.' });
      if (interaction.isButton()) {
        if (interaction.customId === 'ctrl_stop') { q.delete(); return interaction.reply({ ephemeral: true, content: 'Stopped.' }); }
        if (interaction.customId === 'ctrl_vol_down') { await rampVolume(q, Math.max(0, q.node.volume - 10), 800); return interaction.reply({ ephemeral: true, content: `Volume: ${q.node.volume}` }); }
        if (interaction.customId === 'ctrl_vol_up') { await rampVolume(q, Math.min(100, q.node.volume + 10), 800); return interaction.reply({ ephemeral: true, content: `Volume: ${q.node.volume}` }); }
