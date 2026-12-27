const http = require('http');
const { Client, GatewayIntentBits, REST, Routes, MessageFlags } = require('discord.js');
const { version } = require('./package.json');
const {
  config,
  isMysqlConfigured,
  validateRequiredConfig,
} = require('./src/config');
const db = require('./src/db/mysql');
const applyDb = require('./src/db/applyMysql');
const { initSheets, isSheetsEnabled } = require('./src/services/sheets');
const { initRoster, isRosterEnabled } = require('./src/services/roster');
const {
  initApplySheets,
  isApplySheetsEnabled,
} = require('./src/services/applySheets');
const { startScheduler, stopScheduler } = require('./src/services/scheduler');
const { handleForumThreadCreate } = require('./src/services/forumTemplate');
const {
  buildAtisCommand,
  startAtisAutoUpdater,
  stopAtisAutoUpdater,
  handleAtisCommand,
  handleAtisRefreshButton,
} = require('./src/commands/atis');
const {
  buildSessionCommand,
  handleAutocomplete,
  handlePaginationButton,
  handleSessionRsvpButton,
  handleSessionQuickCompleteButton,
  handleSessionQuickCompleteModal,
  handleSessionCommand,
} = require('./src/commands/session');
const { buildBotCommand, handleBotCommand } = require('./src/commands/bot');
const { buildHelpCommand, handleHelpCommand } = require('./src/commands/help');
const {
  buildAnnounceCommand,
  handleAnnounceCommand,
  handleAnnounceModal,
  handleAnnounceButton,
} = require('./src/commands/announce');
const {
  buildApplyCommand,
  handleApplyAutocomplete,
  handleApplyCommand,
  handleApplyButton,
  handleApplyModal,
  startApplyWatcher,
  stopApplyWatcher,
} = require('./src/commands/apply');
const {
  buildRosterCommand,
  handleRosterAutocomplete,
  handleRosterCommand,
} = require('./src/commands/roster');

const startedAt = Date.now();
let botReady = false;
let dbReady = false;
let mysqlError = null;
let discordError = null;

// Lightweight HTTP server so cPanel / VMShost Node.js app runner stays healthy
const healthServer = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      service: 'vHKGFS Operations Discord Bot (ATIS + Training Tracker)',
      version,
      status: botReady ? 'ok' : 'starting',
      discordReady: botReady,
      discordError,
      atisEnabled: true,
      trainingMySqlReady: dbReady,
      mysqlError,
      applyMySqlReady: applyDb.isApplyReady(),
      applyError: applyDb.getApplyError(),
      applySheetsEnabled: isApplySheetsEnabled(),
      googleSheetsEnabled: isSheetsEnabled(),
      crewRosterEnabled: isRosterEnabled(),
      utcNow: new Date().toISOString(),
    })
  );
});

healthServer.listen(config.port, () => {
  console.log(`Health-check server listening on port ${config.port}`);
});

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

async function registerSlashCommands() {
  const rest = new REST({ version: '10' }).setToken(config.discord.token);
  const body = [
    buildHelpCommand().toJSON(),
    buildAtisCommand().toJSON(),
    buildAnnounceCommand().toJSON(),
    buildSessionCommand().toJSON(),
    buildRosterCommand().toJSON(),
    buildApplyCommand().toJSON(),
    buildBotCommand().toJSON(),
  ];

  if (config.discord.guildId) {
    await rest.put(
      Routes.applicationGuildCommands(
        config.discord.clientId,
        config.discord.guildId
      ),
      { body }
    );
    console.log(
      `Registered /help, /atis, /announce, /session, /roster, /apply, and /bot slash commands for guild ${config.discord.guildId}.`
    );
  } else {
    await rest.put(Routes.applicationCommands(config.discord.clientId), {
      body,
    });
    console.log('Registered /help, /atis, /announce, /session, /roster, /apply, and /bot slash commands globally.');
  }
}

client.once('clientReady', async () => {
  botReady = true;
  console.log(`Logged in as ${client.user.tag}`);

  try {
    await registerSlashCommands();
  } catch (err) {
    console.error('Failed to register slash commands:', err);
  }

  startAtisAutoUpdater();
  if (dbReady) {
    startScheduler(client, db);
  }
  if (applyDb.isApplyReady()) {
    startApplyWatcher(client);
  }
});

client.on('threadCreate', async (thread, newlyCreated) => {
  if (!newlyCreated) return;
  await handleForumThreadCreate(thread);
});

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      if (interaction.commandName === 'session') {
        const focused = interaction.options.getFocused(true);
        if (focused.name === 'id' && !dbReady) {
          return interaction.respond([]);
        }
        await handleAutocomplete(interaction, db);
      } else if (interaction.commandName === 'roster') {
        await handleRosterAutocomplete(interaction);
      } else if (interaction.commandName === 'apply') {
        await handleApplyAutocomplete(interaction);
      }
      return;
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId.startsWith('announce_modal:')) {
        await handleAnnounceModal(interaction);
      } else if (interaction.customId.startsWith('session_quick_modal:')) {
        if (!dbReady) {
          await interaction.reply({
            content: 'Training database (MySQL) is not connected yet.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await handleSessionQuickCompleteModal(interaction, db);
      } else if (interaction.customId.startsWith('apply_decide_modal:')) {
        await handleApplyModal(interaction);
      }
      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId === 'refresh_atis') {
        await handleAtisRefreshButton(interaction);
        return;
      }
      if (
        interaction.customId.startsWith('announce_send:') ||
        interaction.customId.startsWith('announce_cancel:')
      ) {
        await handleAnnounceButton(interaction);
        return;
      }
      if (interaction.customId.startsWith('session_rsvp:')) {
        if (!dbReady) {
          await interaction.reply({
            content: 'Training database (MySQL) is not connected yet.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await handleSessionRsvpButton(interaction, db);
        return;
      }
      if (interaction.customId.startsWith('session_quick:')) {
        if (!dbReady) {
          await interaction.reply({
            content: 'Training database (MySQL) is not connected yet.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await handleSessionQuickCompleteButton(interaction, db);
        return;
      }
      if (interaction.customId.startsWith('apply_btn:')) {
        await handleApplyButton(interaction);
        return;
      }
      if (interaction.customId.startsWith('session_page:')) {
        if (!dbReady) {
          await interaction.reply({
            content:
              'Training database (MySQL) is not connected yet. Check MYSQL_* settings in `.env`.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await handlePaginationButton(interaction, db);
      }
      return;
    }

    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'help') {
        await handleHelpCommand(interaction);
        return;
      }

      if (interaction.commandName === 'atis') {
        await handleAtisCommand(interaction);
        return;
      }

      if (interaction.commandName === 'announce') {
        await handleAnnounceCommand(interaction);
        return;
      }

      if (interaction.commandName === 'bot') {
        await handleBotCommand(interaction, {
          getStatus: () => ({
            startedAt,
            botReady,
            dbReady,
            mysqlError,
            sheetsEnabled: isSheetsEnabled(),
            rosterEnabled: isRosterEnabled(),
            applyReady: applyDb.isApplyReady(),
            applySheetsEnabled: isApplySheetsEnabled(),
          }),
          restart: () => shutdown('DISCORD_RESTART_COMMAND', 1),
        });
        return;
      }

      if (interaction.commandName === 'roster') {
        await handleRosterCommand(interaction);
        return;
      }

      if (interaction.commandName === 'apply') {
        await handleApplyCommand(interaction);
        return;
      }

      if (interaction.commandName === 'session') {
        if (!dbReady) {
          await interaction.reply({
            content:
              'Training commands are currently inactive because MySQL is not configured/connected. Add `MYSQL_*` settings in `.env` and restart the bot.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await handleSessionCommand(interaction, db);
      }
    }
  } catch (err) {
    console.error('Interaction handler error:', err);
    const errorMsg = `Something went wrong: \`${err.message || 'Unknown error'}\``;
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({
          content: errorMsg,
          embeds: [],
          components: [],
        });
      } else if (interaction.isRepliable()) {
        await interaction.reply({ content: errorMsg, flags: MessageFlags.Ephemeral });
      }
    } catch {
      // Ignore secondary reply errors
    }
  }
});

async function start() {
  try {
    validateRequiredConfig();

    if (isMysqlConfigured()) {
      try {
        await db.initDatabase();
        dbReady = true;
        mysqlError = null;
      } catch (dbErr) {
        dbReady = false;
        mysqlError = dbErr.message || String(dbErr);
        console.error('MySQL startup error (continuing with /atis only):', dbErr);
      }
    } else {
      mysqlError = 'MYSQL_USER or MYSQL_DATABASE not set';
      console.warn(
        'MYSQL_USER / MYSQL_DATABASE not set — /atis will run normally, and /session will activate once MySQL is configured.'
      );
    }

    await initSheets();
    await initRoster();
    await applyDb.initApplyDatabase();
    await initApplySheets();

    try {
      await client.login(config.discord.token);
    } catch (loginErr) {
      discordError = loginErr.message || String(loginErr);
      console.error('Discord login failed:', loginErr);
      process.exit(1);
    }
  } catch (err) {
    console.error('Fatal startup error:', err);
    process.exit(1);
  }
}

async function shutdown(signal, exitCode = 0) {
  console.log(`Received ${signal}, shutting down gracefully (exit code ${exitCode})...`);
  stopAtisAutoUpdater();
  stopScheduler();
  stopApplyWatcher();
  try {
    client.destroy();
  } catch {
    // ignore
  }
  try {
    await db.closeDatabase();
  } catch {
    // ignore
  }
  try {
    await applyDb.closeApplyDatabase();
  } catch {
    // ignore
  }
  healthServer.close(() => process.exit(exitCode));
  setTimeout(() => process.exit(exitCode), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();
