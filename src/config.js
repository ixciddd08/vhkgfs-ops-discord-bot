const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function parseIdList(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseBool(raw, fallback = false) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  return ['true', '1', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

function parsePositiveInt(raw, fallback) {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function loadPresets() {
  const presetsPath = path.join(__dirname, '..', 'config', 'presets.json');
  try {
    const raw = fs.readFileSync(presetsPath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      topics: Array.isArray(parsed.topics) ? parsed.topics : [],
      aircraft: Array.isArray(parsed.aircraft) ? parsed.aircraft : [],
    };
  } catch (err) {
    console.warn(`Could not load config/presets.json: ${err.message}`);
    return { topics: [], aircraft: [] };
  }
}

function loadGoogleServiceAccount() {
  const keyFile = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE?.trim();
  if (keyFile) {
    const resolved = path.isAbsolute(keyFile)
      ? keyFile
      : path.join(__dirname, '..', keyFile);
    if (fs.existsSync(resolved)) {
      const json = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      return {
        clientEmail: json.client_email || '',
        privateKey: json.private_key || '',
      };
    }
    console.warn(`GOOGLE_SERVICE_ACCOUNT_KEY_FILE not found at: ${resolved}`);
  }

  const clientEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() || '';
  const privateKey = (process.env.GOOGLE_PRIVATE_KEY || '')
    .replace(/\\n/g, '\n')
    .trim();

  return { clientEmail, privateKey };
}

const config = {
  discord: {
    token: process.env.DISCORD_TOKEN?.trim() || '',
    clientId: process.env.CLIENT_ID?.trim() || '',
    guildId: process.env.GUILD_ID?.trim() || '',
    mentorRoleIds: parseIdList(process.env.MENTOR_ROLE_IDS),
    adminRoleIds: parseIdList(process.env.ADMIN_ROLE_IDS),
    trainingLogChannelId: process.env.TRAINING_LOG_CHANNEL_ID?.trim() || '',
    trainingForumChannelId: process.env.TRAINING_FORUM_CHANNEL_ID?.trim() || '',
    trainingForumPingMentors: parseBool(
      process.env.TRAINING_FORUM_PING_MENTORS,
      false
    ),
    reminderChannelId: process.env.REMINDER_CHANNEL_ID?.trim() || '',
    auditLogChannelId: process.env.AUDIT_LOG_CHANNEL_ID?.trim() || '',
    reminderFallbackChannelId:
      process.env.REMINDER_FALLBACK_CHANNEL_ID?.trim() || '',
  },
  atis: {
    updateIntervalMinutes: Math.max(
      1,
      parsePositiveInt(process.env.ATIS_UPDATE_INTERVAL_MINUTES, 5)
    ),
  },
  reminders: {
    firstMinutes: parsePositiveInt(process.env.REMINDER_FIRST_MINUTES, 30),
    secondMinutes: parsePositiveInt(process.env.REMINDER_SECOND_MINUTES, 5),
    nudgeAfterMinutes: parsePositiveInt(process.env.NUDGE_AFTER_MINUTES, 120),
    dmTraineeOnComplete: parseBool(process.env.DM_TRAINEE_ON_COMPLETE, true),
    intervalSeconds: Math.max(
      15,
      parsePositiveInt(process.env.SCHEDULER_INTERVAL_SECONDS, 30)
    ),
  },
  mysql: {
    host: process.env.MYSQL_HOST?.trim() || 'localhost',
    port: parsePositiveInt(process.env.MYSQL_PORT, 3306),
    user: process.env.MYSQL_USER?.trim() || '',
    password: process.env.MYSQL_PASSWORD ?? '',
    database: process.env.MYSQL_DATABASE?.trim() || '',
    ssl: parseBool(process.env.MYSQL_SSL, false),
  },
  apply: {
    host:
      process.env.APPLY_MYSQL_HOST?.trim() ||
      process.env.MYSQL_HOST?.trim() ||
      'localhost',
    port: parsePositiveInt(
      process.env.APPLY_MYSQL_PORT || process.env.MYSQL_PORT,
      3306
    ),
    user:
      process.env.APPLY_MYSQL_USER?.trim() ||
      process.env.MYSQL_USER?.trim() ||
      '',
    password:
      process.env.APPLY_MYSQL_PASSWORD !== undefined &&
      process.env.APPLY_MYSQL_PASSWORD !== ''
        ? process.env.APPLY_MYSQL_PASSWORD
        : process.env.MYSQL_PASSWORD ?? '',
    database: process.env.APPLY_MYSQL_DATABASE?.trim() || '',
    ssl: parseBool(
      process.env.APPLY_MYSQL_SSL || process.env.MYSQL_SSL,
      false
    ),
    logChannelId: process.env.APPLY_LOG_CHANNEL_ID?.trim() || '',
    sheetsSpreadsheetId:
      process.env.APPLY_SHEETS_SPREADSHEET_ID?.trim() || '',
    sheetsTabName:
      process.env.APPLY_SHEETS_TAB_NAME?.trim() || 'Application Log',
    pollIntervalSeconds: Math.max(
      15,
      parsePositiveInt(process.env.APPLY_POLL_INTERVAL_SECONDS, 30)
    ),
    emailApiUrl:
      process.env.APPLY_EMAIL_API_URL?.trim() ||
      'https://apply.vhkgfs.org/api/app.php',
    emailSecret: process.env.APPLY_EMAIL_SECRET?.trim() || '',
  },
  sheets: {
    spreadsheetId: process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() || '',
    tabName: process.env.GOOGLE_SHEETS_TAB_NAME?.trim() || 'Training Sessions',
    rosterSpreadsheetId:
      process.env.ROSTER_SHEETS_SPREADSHEET_ID?.trim() || '',
    rosterTabName: process.env.ROSTER_SHEETS_TAB_NAME?.trim() || 'Crew List',
    ...loadGoogleServiceAccount(),
  },
  port: parsePositiveInt(process.env.PORT, 3000),
  presets: loadPresets(),
};

function isMysqlConfigured() {
  return Boolean(config.mysql.user && config.mysql.database);
}

function isApplyMysqlConfigured() {
  return Boolean(config.apply.user && config.apply.database);
}

function validateRequiredConfig() {
  const missing = [];
  if (!config.discord.token) missing.push('DISCORD_TOKEN');
  if (!config.discord.clientId) missing.push('CLIENT_ID');

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. Check your .env file.`
    );
  }
}

module.exports = {
  config,
  isMysqlConfigured,
  isApplyMysqlConfigured,
  validateRequiredConfig,
};
