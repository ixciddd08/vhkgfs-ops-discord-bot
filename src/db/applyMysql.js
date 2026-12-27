const mysql = require('mysql2/promise');
const { config, isApplyMysqlConfigured } = require('../config');

const META_COLS = new Set([
  'id',
  'submitted_at',
  'status',
  'autocheck_json',
  'answers_json',
  'staff_note',
  'reviewed_by',
]);

let pool = null;
let ready = false;
let lastError = null;

function isApplyReady() {
  return ready && pool !== null;
}

function getApplyError() {
  return lastError;
}

function formatDbError(err) {
  if (!err) return 'Unknown database error';
  if (Array.isArray(err.errors) && err.errors.length > 0) {
    return err.errors
      .map((e) => `${e.code || e.name || 'Error'}: ${e.message || e}`)
      .join(' | ');
  }
  return `${err.code ? `[${err.code}] ` : ''}${err.message || String(err)}`;
}

function hydrateApplication(row) {
  if (!row) return null;
  let answers = {};
  if (row.answers_json) {
    try {
      answers = JSON.parse(row.answers_json) || {};
    } catch {
      answers = {};
    }
  }
  for (const [k, v] of Object.entries(row)) {
    if (!META_COLS.has(k) && v !== null && v !== undefined && String(v) !== '') {
      answers[k] = String(v);
    }
  }

  let autoCheck = {};
  if (row.autocheck_json) {
    try {
      autoCheck = JSON.parse(row.autocheck_json) || {};
    } catch {
      autoCheck = {};
    }
  }

  return {
    id: String(row.id),
    submittedAt: row.submitted_at || '',
    status: row.status || 'Pending',
    staffNote: row.staff_note || '',
    reviewedBy: row.reviewed_by || '',
    autoCheck,
    answers,
  };
}

async function initApplyDatabase() {
  if (!isApplyMysqlConfigured()) {
    ready = false;
    lastError = 'APPLY_MYSQL_DATABASE not set';
    console.log(
      'Apply system integration is disabled (set APPLY_MYSQL_DATABASE to enable /apply).'
    );
    return false;
  }

  const options = {
    host: config.apply.host,
    port: config.apply.port,
    user: config.apply.user,
    password: config.apply.password,
    database: config.apply.database,
    timezone: 'Z',
    dateStrings: true,
    waitForConnections: true,
    connectionLimit: 3,
    queueLimit: 0,
    connectTimeout: 10000,
  };
  if (config.apply.ssl) {
    options.ssl = { rejectUnauthorized: false };
  }

  try {
    const candidate = mysql.createPool(options);
    const conn = await candidate.getConnection();
    try {
      await conn.query('SELECT 1');
    } finally {
      conn.release();
    }
    pool = candidate;
    ready = true;
    lastError = null;
    console.log(
      `Apply MySQL connected (${config.apply.host}:${config.apply.port}/${config.apply.database}).`
    );
    return true;
  } catch (err) {
    ready = false;
    lastError = formatDbError(err);
    console.error(`Apply MySQL connection failed: ${lastError}`);
    return false;
  }
}

async function closeApplyDatabase() {
  ready = false;
  if (pool) {
    await pool.end().catch(() => {});
    pool = null;
  }
}

function getPool() {
  if (!pool) {
    throw new Error('Apply MySQL database is not connected.');
  }
  return pool;
}

async function getSetting(key) {
  const [rows] = await getPool().query(
    'SELECT v FROM apply_settings WHERE k = ? LIMIT 1',
    [key]
  );
  return rows[0] ? String(rows[0].v) : null;
}

async function setSetting(key, value) {
  await getPool().query(
    'REPLACE INTO apply_settings (k, v) VALUES (?, ?)',
    [key, String(value)]
  );
}

async function getRecruitmentState() {
  const [openRaw, closedMessage] = await Promise.all([
    getSetting('recruitment_open'),
    getSetting('closed_message'),
  ]);
  const normalized = (openRaw || '').trim().toLowerCase();
  const isOpen = normalized !== 'false' && normalized !== 'closed';
  return {
    isOpen,
    closedMessage:
      closedMessage ||
      'We are currently not accepting any new trainees at this moment. Please check our discord for further updates about our application status!',
  };
}

async function setRecruitmentState({ isOpen, closedMessage = null }) {
  await setSetting('recruitment_open', isOpen ? 'TRUE' : 'FALSE');
  if (closedMessage !== null && closedMessage !== undefined) {
    await setSetting('closed_message', closedMessage);
  }
  return getRecruitmentState();
}

async function getApplicationById(id) {
  const [rows] = await getPool().query(
    'SELECT * FROM apply_applications WHERE id = ? LIMIT 1',
    [String(id).trim()]
  );
  return hydrateApplication(rows[0]);
}

async function listApplications({ status = 'Pending', limit = 25 } = {}) {
  const params = [];
  let sql = 'SELECT * FROM apply_applications';
  if (status && status !== 'All') {
    sql += ' WHERE status = ?';
    params.push(status);
  }
  sql += ' ORDER BY submitted_at DESC LIMIT ?';
  params.push(limit);

  const [rows] = await getPool().query(sql, params);
  return rows.map(hydrateApplication);
}

async function searchApplicationsForAutocomplete(query) {
  const trimmed = String(query || '').trim().toLowerCase();
  const rows = await listApplications({ status: 'All', limit: 50 });
  const matched = rows.filter((app) => {
    if (!trimmed) return true;
    const name = String(app.answers.full_name || '').toLowerCase();
    const cid = String(app.answers.vatsim_cid || '').toLowerCase();
    const discord = String(app.answers.discord || '').toLowerCase();
    return (
      app.id.toLowerCase().includes(trimmed) ||
      name.includes(trimmed) ||
      cid.includes(trimmed) ||
      discord.includes(trimmed)
    );
  });
  return matched.slice(0, 25);
}

async function decideApplication(id, { status, staffNote = '', reviewedBy = '' }) {
  const [res] = await getPool().query(
    'UPDATE apply_applications SET status = ?, staff_note = ?, reviewed_by = ? WHERE id = ?',
    [status, staffNote, reviewedBy, String(id).trim()]
  );
  if (res.affectedRows === 0) {
    return null;
  }
  return getApplicationById(id);
}

const NOTIFIED_KEY = 'bot_notified_ids_json';

async function getNotifiedIds() {
  const raw = await getSetting(NOTIFIED_KEY);
  if (raw === null) return null; // null signals first-time initialization
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

async function saveNotifiedIds(idSet) {
  const list = Array.from(idSet).slice(-500); // keep bounded
  await setSetting(NOTIFIED_KEY, JSON.stringify(list));
}

module.exports = {
  isApplyReady,
  getApplyError,
  initApplyDatabase,
  closeApplyDatabase,
  getRecruitmentState,
  setRecruitmentState,
  getApplicationById,
  listApplications,
  searchApplicationsForAutocomplete,
  decideApplication,
  getNotifiedIds,
  saveNotifiedIds,
};
