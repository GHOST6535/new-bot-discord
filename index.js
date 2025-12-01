// index.js (Complete Single File)

const {
    Client,
    GatewayIntentBits,
    Collection,
    REST,
    Routes,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    SlashCommandBuilder
} = require('discord.js');
const { Player, QueryType } = require('discord-player');
const { DefaultExtractors } = require('@discord-player/extractor');

// --- 0. Configuration and Environment ---
const token = process.env.DISCORD_TOKEN;
if (!token) {
    console.error("FATAL ERROR: DISCORD_TOKEN environment variable not set.");
    process.exit(1);
}

const DEFAULT_VOLUME = 50;

// --- 1. Client and Player Setup ---
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildVoiceStates,
    ]
});

// Create a new Player instance
const player = new Player(client);
player.extractors.loadMulti(DefaultExtractors);

// Map to store guild-specific default volume (in a production bot, this should be a database)
client.guildSettings = new Map();
client.commands = new Collection();


// --- 2. Helper Functions for Embeds and Components ---

/**
 * Creates the Now Playing Embed with a progress bar.
 * @param {GuildQueue} queue - The discord-player queue object.
 * @returns {EmbedBuilder}
 */
function createNowPlayingEmbed(queue) {
    const track = queue.currentTrack;
    if (!track) return null;

    const progress = queue.getPlayerTimestamp();
    const progressText = progress.progress.replace(/▬/g, '━'); // Use a nicer character
    
    // Convert volume to a bar
    const volumeBarLength = 10;
    const filledVolume = Math.round((queue.volume / 100) * volumeBarLength);
    const volumeBar = '🟦'.repeat(filledVolume) + '⬜'.repeat(volumeBarLength - filledVolume);

    return new EmbedBuilder()
        .setTitle(`🎶 Now Playing: ${track.title}`)
        .setURL(track.url)
        .setDescription(`**Artist:** ${track.author || 'Unknown'}\n**Duration:** ${progress.current} / ${progress.total}\n\n**Progress:**\n\`${progressText}\``)
        .addFields(
            { name: 'Volume', value: `\`${volumeBar}\` **${queue.volume}%**`, inline: true },
            { name: 'Requested by', value: `${track.requestedBy.toString()}`, inline: true }
        )
        .setThumbnail(track.thumbnail)
        .setColor('#1DB954'); // Spotify Green
}

/**
 * Creates the ActionRow with the buttons and dropdown menu.
 * @param {GuildQueue} queue - The discord-player queue object.
 * @returns {ActionRowBuilder[]}
 */
function createMusicControlRow(queue) {
    // --- Row 1: Buttons ---
    const buttonRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('volumeDown')
            .setLabel('Volume Down')
            .setEmoji('🔉')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId('stopQueue')
            .setLabel('Stop Queue')
            .setEmoji('⏹️')
            .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
            .setCustomId('volumeUp')
            .setLabel('Volume Up')
            .setEmoji('🔊')
            .setStyle(ButtonStyle.Secondary),
    );

    // --- Row 2: Queue Dropdown ---
    const queueOptions = queue.tracks.map((track, index) => ({
        label: `${index + 1}. ${track.title}`.substring(0, 50),
        value: `${index + 1}`, // Value is the track's index in the queue
        description: `Duration: ${track.duration}`.substring(0, 50),
    })).slice(0, 24); // 24 tracks + 1 current track = 25 max options

    // Add current track as the first option
    const currentTrackOption = {
        label: `Currently Playing: ${queue.currentTrack.title}`.substring(0, 50),
        value: '0',
        default: true,
        description: 'Currently playing song.',
    };
    
    const dropdownRow = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('queueDropdown')
            .setPlaceholder('Skip to a specific song in the queue...')
            .addOptions([currentTrackOption, ...queueOptions])
    );

    return [buttonRow, dropdownRow];
}


/**
 * Smoothly changes the queue volume over time.
 * @param {GuildQueue} queue - The discord-player queue object.
 * @param {number} targetVolume - The desired final volume level (0-100).
 * @returns {Promise<void>}
 */
async function changeVolumeSmoothly(queue, targetVolume) {
    const start = queue.volume;
    const end = Math.max(0, Math.min(100, targetVolume));
    const step = 5;
    
    const stepAmount = end > start ? step : -step;
    let volume = start;

    while ((stepAmount > 0 ? volume < end : volume > end) && volume >= 0 && volume <= 100) {
        volume += stepAmount;
        queue.setVolume(Math.max(0, Math.min(100, volume)));
        await new Promise(resolve => setTimeout(resolve, 50)); // Wait 50ms per step
    }
    queue.setVolume(end); // Set final target volume precisely
}


// --- 3. Command Definitions (Data & Execution) ---

const commands = [
    // --- /play command ---
    {
        data: new SlashCommandBuilder()
            .setName('play')
            .setDescription('Plays a song or playlist from YouTube or Spotify.')
            .addStringOption(option =>
                option.setName('query')
                    .setDescription('The song name, YouTube URL, or Spotify URL')
                    .setRequired(true)),
        async execute(interaction) {
            await interaction.deferReply();
            const channel = interaction.member.voice.channel;
            if (!channel) return interaction.editReply('You are not connected to a voice channel!');

            const query = interaction.options.getString('query', true);
            const defaultVolume = client.guildSettings.get(interaction.guildId) || DEFAULT_VOLUME;

            try {
                const { track } = await player.play(channel, query, {
                    requestedBy: interaction.user,
                    nodeOptions: {
                        metadata: { channel: interaction.channel },
                        volume: defaultVolume,
                        leaveOnEmpty: true,
                    },
                    searchEngine: QueryType.AUTO,
                });

                const embed = new EmbedBuilder()
                    .setTitle('▶️ Music Playback Started')
                    .setDescription(`Searching for and playing: **${track.title}**`)
                    .setColor('#2C3E50');
                
                return interaction.editReply({ embeds: [embed] });

            } catch (e) {
                console.error(e);
                return interaction.editReply(`An error occurred: ${e.message}`);
            }
        }
    },
    // --- /nowplaying command ---
    {
        data: new SlashCommandBuilder()
            .setName('nowplaying')
            .setDescription('Displays information about the current song and controls.'),
        async execute(interaction) {
            await interaction.deferReply();
            const queue = player.queues.get(interaction.guildId);

            if (!queue || !queue.isPlaying()) {
                return interaction.editReply('There is no music currently playing.');
            }

            const embed = createNowPlayingEmbed(queue);
            const components = createMusicControlRow(queue);

            await interaction.editReply({ embeds: [embed], components: components });
        }
    },
    // --- /commands command ---
    {
        data: new SlashCommandBuilder()
            .setName('commands')
            .setDescription('Shows a list of all available bot commands and controls.'),
        async execute(interaction) {
            const commandsEmbed = new EmbedBuilder()
                .setTitle('🎶 Music Bot Commands')
                .setDescription('Use these slash commands and buttons to control the music playback.')
                .setColor('#3498DB')
                .addFields(
                    { name: '/play [query]', value: 'Starts playing a song or adds it to the queue. Accepts song names, YouTube URLs, and Spotify URLs.', inline: false },
                    { name: '/nowplaying', value: 'Displays the currently playing song with a progress bar and interactive controls.', inline: false },
                    { name: '/setvolume [level]', value: 'Sets the default volume for the server (0-100) and applies it to the current song smoothly.', inline: false },
                    { name: 'Stop Button ⏹️', value: 'Stops the current queue and disconnects the bot.', inline: true },
                    { name: 'Volume Buttons 🔊/🔉', value: 'Increments/decrements the volume by 15% with a smooth transition.', inline: true },
                    { name: 'Queue Dropdown', value: 'Allows you to skip directly to any song in the queue.', inline: false }
                )
                .setFooter({ text: 'Powered by discord-player and Discord.js v14' });

            await interaction.reply({ embeds: [commandsEmbed] });
        }
    },
    // --- /setvolume command ---
    {
        data: new SlashCommandBuilder()
            .setName('setvolume')
            .setDescription('Sets the default volume for the bot in this server (0-100).')
            .addIntegerOption(option =>
                option.setName('level')
                    .setDescription('The volume level (0 to 100)')
                    .setRequired(true)
                    .setMinValue(0)
                    .setMaxValue(100)),
        async execute(interaction) {
            await interaction.deferReply({ ephemeral: true });

            const volumeLevel = interaction.options.getInteger('level');
            const guildId = interaction.guildId;

            // Store the new default volume
            client.guildSettings.set(guildId, volumeLevel);

            // Apply to current song smoothly if playing
            const queue = player.queues.get(guildId);
            if (queue && queue.isPlaying()) {
                await changeVolumeSmoothly(queue, volumeLevel);
                
                return interaction.editReply(`✅ Default server volume set to **${volumeLevel}%** and volume for current song updated smoothly!`);
            }

            return interaction.editReply(`✅ Default server volume set to **${volumeLevel}%**. This will apply to the next song played.`);
        }
    }
];

// Map command data to client.commands Collection
for (const command of commands) {
    client.commands.set(command.data.name, command);
}


// --- 4. Events ---

// Bot Ready Event
client.once('ready', async () => {
    console.log(`✅ Ready! Logged in as ${client.user.tag}`);

    // Register Slash Commands
    try {
        const rest = new REST().setToken(token);
        await rest.put(
            Routes.applicationCommands(client.user.id),
            { body: commands.map(c => c.data.toJSON()) },
        );
        console.log('Successfully registered application commands.');
    } catch (error) {
        console.error('Error registering application commands:', error);
    }
});

// Discord-Player Events
player.events.on('playerStart', (queue, track) => {
    // Send a Now Playing message with buttons when a track starts
    const channel = queue.metadata.channel;
    if (channel) {
        const embed = createNowPlayingEmbed(queue);
        const components = createMusicControlRow(queue);
        channel.send({ embeds: [embed], components: components }).catch(console.error);
    }
});

player.events.on('error', (queue, error) => {
    console.error(`Error in queue ${queue.guild.name}: ${error.message}`);
});


// --- 5. Interaction Handler (Slash Commands, Buttons, Select Menus) ---

client.on('interactionCreate', async interaction => {
    // Handle Slash Commands
    if (interaction.isChatInputCommand()) {
        const command = client.commands.get(interaction.commandName);
        if (!command) return;
        try {
            await command.execute(interaction);
        } catch (error) {
            console.error(error);
            await interaction.reply({ content: 'There was an error while executing this command!', ephemeral: true });
        }
    }

    // Handle Buttons and Select Menus
    if (interaction.isButton() || interaction.isStringSelectMenu()) {
        if (!interaction.guild || !interaction.member.voice.channel) {
            return interaction.reply({ content: 'You must be in a voice channel to use music controls.', ephemeral: true });
        }

        const queue = player.queues.get(interaction.guild.id);
        if (!queue || !queue.isPlaying()) {
            return interaction.reply({ content: 'No music is currently playing.', ephemeral: true });
        }

        // --- Handle Volume Change Button (Smooth Transition) ---
        if (interaction.isButton() && ['volumeUp', 'volumeDown'].includes(interaction.customId)) {
            await interaction.deferUpdate();
            
            const isUp = interaction.customId === 'volumeUp';
            const currentVolume = queue.volume;
            let targetVolume = isUp ? currentVolume + 15 : currentVolume - 15;
            
            await changeVolumeSmoothly(queue, targetVolume);
            
            // Re-edit the Now Playing message to update the volume visual
            const embed = createNowPlayingEmbed(queue);
            const components = createMusicControlRow(queue);
            interaction.message.edit({ embeds: [embed], components: components }).catch(console.error);

            // Notify user of final volume
            interaction.followUp({ content: `🔊 Volume set to **${queue.volume}%**!`, ephemeral: true });
        }

        // --- Handle Stop Button ---
        else if (interaction.isButton() && interaction.customId === 'stopQueue') {
            await interaction.deferUpdate();
            queue.delete();
            interaction.message.edit({ content: '⏹️ Queue stopped and bot disconnected.', embeds: [], components: [] });
            interaction.followUp({ content: '⏹️ Queue stopped and bot disconnected.', ephemeral: true });
        }

        // --- Handle Queue Dropdown (Skip To Song) ---
        else if (interaction.isStringSelectMenu() && interaction.customId === 'queueDropdown') {
            const selectedTrackIndex = parseInt(interaction.values[0]);
            
            if (selectedTrackIndex === 0) {
                return interaction.reply({ content: 'ℹ️ That is the currently playing track.', ephemeral: true });
            }

            await interaction.deferUpdate();

            try {
                // Skip the current track, then skip the next `index - 1` tracks
                // e.g., if you select song #3 (index 2 in queue array), you skip 2 tracks (current + next one)
                queue.skipTo(selectedTrackIndex - 1);
                
                interaction.message.channel.send(`⏭️ Skipped to **${queue.currentTrack.title}**!`);
            } catch (error) {
                 interaction.message.channel.send(`❌ Failed to skip to that track.`);
                 console.error(error);
            }
        }
    }
});


// --- 6. Bot Login ---
client.login(token);
