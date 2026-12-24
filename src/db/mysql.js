const fs = require('fs');
const mysql = require('mysql2/promise');
const { config } = require('../config');
const { toMySqlUtc, fromMySqlUtc, parseSessionIdentifier } = require('../utils/time');

let pool = null;

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS training_sessions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_code VARCHAR(20) DEFAULT NULL,
  guild_id VARCHAR(32) NOT NULL,

  trainee_id VARCHAR(32) NOT NULL,
  trainee_tag VARCHAR(100) NOT NULL,
  mentor_id VARCHAR(32) NOT NULL,
  mentor_tag VARCHAR(100) NOT NULL,

  scheduled_at DATETIME NOT NULL COMMENT 'Always stored in UTC',
  topic VARCHAR(200) NOT NULL,
  aircraft VARCHAR(80) DEFAULT NULL,
  notes TEXT DEFAULT NULL,

  status ENUM('Scheduled', 'Passed', 'Needs Practice', 'No-Show', 'Cancelled') NOT NULL DEFAULT 'Scheduled',
  remarks TEXT DEFAULT NULL COMMENT 'Trainee-visible debrief remarks',
  staff_notes TEXT DEFAULT NULL COMMENT 'Internal mentor/admin-only notes',
  cancel_reason VARCHAR(255) DEFAULT NULL,

  forum_thread_id VARCHAR(32) DEFAULT NULL,
  forum_thread_url VARCHAR(255) DEFAULT NULL,
  log_channel_id VARCHAR(32) DEFAULT NULL,
  log_message_id VARCHAR(32) DEFAULT NULL,

  reminded_30m TINYINT(1) NOT NULL DEFAULT 0,
  reminded_5m TINYINT(1) NOT NULL DEFAULT 0,
  nudge_sent TINYINT(1) NOT NULL DEFAULT 0,

  created_by_id VARCHAR(32) NOT NULL,
  created_by_tag VARCHAR(100) NOT NULL,
  updated_by_id VARCHAR(32) DEFAULT NULL,
  updated_by_tag VARCHAR(100) DEFAULT NULL,
  completed_at DATETIME DEFAULT NULL COMMENT 'UTC timestamp when completed or cancelled',

  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (id),
  UNIQUE KEY uq_session_code (session_code),
  KEY idx_status_scheduled (status, scheduled_at),
  KEY idx_trainee (trainee_id),
  KEY idx_mentor (mentor_id),
  KEY idx_guild (guild_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

function computeInitialReminderFlags(scheduledDate) {
  const diffMs = scheduledDate.getTime() - Date.now();
  const firstMs = config.reminders.firstMinutes * 60 * 1000;
  const secondMs = config.reminders.secondMinutes * 60 * 1000;

  return {
    reminded_30m: firstMs <= 0 || diffMs <= firstMs ? 1 : 0,
    reminded_5m: secondMs <= 0 || diffMs <= secondMs ? 1 : 0,
    nudge_sent: config.reminders.nudgeAfterMinutes <= 0 ? 1 : 0,
  };
}

function hydrateSession(row) {
  if (!row) return null;
  return {
    ...row,
    scheduled_date: fromMySqlUtc(row.scheduled_at),
    completed_date: fromMySqlUtc(row.completed_at),
    created_date: fromMySqlUtc(row.created_at),
    updated_date: fromMySqlUtc(row.updated_at),
    reminded_30m: Boolean(row.reminded_30m),
    reminded_5m: Boolean(row.reminded_5m),
    nudge_sent: Boolean(row.nudge_sent),
  };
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

async function tryConnectPool({ host, socketPath }) {
  const poolOptions = {
    user: config.mysql.user,
    password: config.mysql.password,
    database: config.mysql.database,
    timezone: 'Z',
    dateStrings: true,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    connectTimeout: 10000,
  };

  if (socketPath) {
    poolOptions.socketPath = socketPath;
  } else {
    poolOptions.host = host;
    poolOptions.port = config.mysql.port;
  }

  if (config.mysql.ssl) {
    poolOptions.ssl = { rejectUnauthorized: false };
  }

  const candidatePool = mysql.createPool(poolOptions);
  const conn = await candidatePool.getConnection();
  try {
    await conn.query("SET time_zone = '+00:00'");
    await conn.query(CREATE_TABLE_SQL);
  } catch (err) {
    conn.release();
    await candidatePool.end().catch(() => {});
    throw err;
  }
  conn.release();
  return candidatePool;
}

async function initDatabase() {
  const targets = [];
  if (process.env.MYSQL_SOCKET_PATH?.trim()) {
    targets.push({ socketPath: process.env.MYSQL_SOCKET_PATH.trim() });
  }
  targets.push({ host: config.mysql.host });
  if (config.mysql.host === 'localhost') {
    targets.push({ host: '127.0.0.1' });
    for (const sock of ['/var/lib/mysql/mysql.sock', '/tmp/mysql.sock', '/run/mysqld/mysqld.sock']) {
      if (fs.existsSync(sock)) {
        targets.push({ socketPath: sock });
      }
    }
  }

  let lastErr = null;
  for (const target of targets) {
    const label = target.socketPath
      ? `socket:${target.socketPath}`
      : `${target.host}:${config.mysql.port}`;
    try {
      pool = await tryConnectPool(target);
      console.log(
        `MySQL connected (${label}/${config.mysql.database}) and schema verified.`
      );
      return;
    } catch (err) {
      lastErr = err;
      console.error(`MySQL connection failed on ${label} — ${formatDbError(err)}`);
    }
  }

  const wrapped = new Error(`MySQL failed: ${formatDbError(lastErr)}`);
  wrapped.cause = lastErr;
  throw wrapped;
}

async function closeDatabase() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

function getPool() {
  if (!pool) {
    throw new Error('MySQL pool has not been initialized.');
  }
  return pool;
}

async function getSessionById(id) {
  const [rows] = await getPool().query(
    'SELECT * FROM training_sessions WHERE id = ? LIMIT 1',
    [id]
  );
  return hydrateSession(rows[0]);
}

async function getSessionByIdentifier(identifier, guildId) {
  const { numericId, sessionCode } = parseSessionIdentifier(identifier);
  if (!numericId && !sessionCode) return null;

  const params = [];
  let sql = 'SELECT * FROM training_sessions WHERE ';

  if (numericId) {
    sql += '(id = ? OR session_code = ?)';
    params.push(numericId, sessionCode);
  } else {
    sql += 'session_code = ?';
    params.push(sessionCode);
  }

  if (guildId) {
    sql += ' AND guild_id = ?';
    params.push(guildId);
  }

  sql += ' LIMIT 1';

  const [rows] = await getPool().query(sql, params);
  return hydrateSession(rows[0]);
}

async function createSession(data) {
  const flags = computeInitialReminderFlags(data.scheduledDate);
  const scheduledUtc = toMySqlUtc(data.scheduledDate);

  const [result] = await getPool().query(
    `INSERT INTO training_sessions (
      guild_id, trainee_id, trainee_tag, mentor_id, mentor_tag,
      scheduled_at, topic, aircraft, notes, status,
      forum_thread_id, forum_thread_url,
      reminded_30m, reminded_5m, nudge_sent,
      created_by_id, created_by_tag, updated_by_id, updated_by_tag
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Scheduled', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.guildId,
      data.traineeId,
      data.traineeTag,
      data.mentorId,
      data.mentorTag,
      scheduledUtc,
      data.topic,
      data.aircraft || null,
      data.notes || null,
      data.forumThreadId || null,
      data.forumThreadUrl || null,
      flags.reminded_30m,
      flags.reminded_5m,
      flags.nudge_sent,
      data.createdById,
      data.createdByTag,
      data.createdById,
      data.createdByTag,
    ]
  );

  const insertId = result.insertId;
  const sessionCode = `TRN-${String(insertId).padStart(4, '0')}`;

  await getPool().query(
    'UPDATE training_sessions SET session_code = ? WHERE id = ?',
    [sessionCode, insertId]
  );

  return getSessionById(insertId);
}

async function updateSession(id, updates) {
  const fields = [];
  const params = [];

  if (updates.traineeId !== undefined) {
    fields.push('trainee_id = ?');
    params.push(updates.traineeId);
  }
  if (updates.traineeTag !== undefined) {
    fields.push('trainee_tag = ?');
    params.push(updates.traineeTag);
  }
  if (updates.mentorId !== undefined) {
    fields.push('mentor_id = ?');
    params.push(updates.mentorId);
  }
  if (updates.mentorTag !== undefined) {
    fields.push('mentor_tag = ?');
    params.push(updates.mentorTag);
  }
  if (updates.scheduledDate !== undefined) {
    fields.push('scheduled_at = ?');
    params.push(toMySqlUtc(updates.scheduledDate));
    const flags = computeInitialReminderFlags(updates.scheduledDate);
    fields.push('reminded_30m = ?', 'reminded_5m = ?', 'nudge_sent = ?');
    params.push(flags.reminded_30m, flags.reminded_5m, flags.nudge_sent);
  }
  if (updates.topic !== undefined) {
    fields.push('topic = ?');
    params.push(updates.topic);
  }
  if (updates.aircraft !== undefined) {
    fields.push('aircraft = ?');
    params.push(updates.aircraft || null);
  }
  if (updates.notes !== undefined) {
    fields.push('notes = ?');
    params.push(updates.notes || null);
  }
  if (updates.updatedById !== undefined) {
    fields.push('updated_by_id = ?');
    params.push(updates.updatedById);
  }
  if (updates.updatedByTag !== undefined) {
    fields.push('updated_by_tag = ?');
    params.push(updates.updatedByTag);
  }

  if (fields.length === 0) {
    return getSessionById(id);
  }

  params.push(id);
  await getPool().query(
    `UPDATE training_sessions SET ${fields.join(', ')} WHERE id = ?`,
    params
  );

  return getSessionById(id);
}

async function setLogMessage(id, logChannelId, logMessageId) {
  await getPool().query(
    'UPDATE training_sessions SET log_channel_id = ?, log_message_id = ? WHERE id = ?',
    [logChannelId, logMessageId, id]
  );
  return getSessionById(id);
}

async function completeSession(
  id,
  { status, remarks, staffNotes, updatedById, updatedByTag }
) {
  await getPool().query(
    `UPDATE training_sessions
     SET status = ?,
         remarks = ?,
         staff_notes = ?,
         completed_at = UTC_TIMESTAMP(),
         reminded_30m = 1,
         reminded_5m = 1,
         nudge_sent = 1,
         updated_by_id = ?,
         updated_by_tag = ?
     WHERE id = ?`,
    [
      status,
      remarks || null,
      staffNotes || null,
      updatedById,
      updatedByTag,
      id,
    ]
  );
  return getSessionById(id);
}

async function cancelSession(id, { cancelReason, updatedById, updatedByTag }) {
  await getPool().query(
    `UPDATE training_sessions
     SET status = 'Cancelled',
         cancel_reason = ?,
         completed_at = UTC_TIMESTAMP(),
         reminded_30m = 1,
         reminded_5m = 1,
         nudge_sent = 1,
         updated_by_id = ?,
         updated_by_tag = ?
     WHERE id = ?`,
    [cancelReason || null, updatedById, updatedByTag, id]
  );
  return getSessionById(id);
}

async function listSessions({
  guildId,
  status = null,
  traineeId = null,
  mentorId = null,
  upcomingOnly = false,
  page = 1,
  pageSize = 8,
  order = 'DESC',
}) {
  const where = ['guild_id = ?'];
  const params = [guildId];

  if (status && status !== 'All') {
    where.push('status = ?');
    params.push(status);
  }
  if (traineeId) {
    where.push('trainee_id = ?');
    params.push(traineeId);
  }
  if (mentorId) {
    where.push('mentor_id = ?');
    params.push(mentorId);
  }
  if (upcomingOnly) {
    where.push("status = 'Scheduled'");
  }

  const whereSql = where.join(' AND ');
  const safeOrder = order === 'ASC' ? 'ASC' : 'DESC';

  const [[countRow]] = await getPool().query(
    `SELECT COUNT(*) AS total FROM training_sessions WHERE ${whereSql}`,
    params
  );

  const total = Number(countRow?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;

  const [rows] = await getPool().query(
    `SELECT * FROM training_sessions
     WHERE ${whereSql}
     ORDER BY scheduled_at ${safeOrder}, id ${safeOrder}
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  return {
    rows: rows.map(hydrateSession),
    total,
    page: safePage,
    totalPages,
  };
}

async function getAllSessions(guildId) {
  const sql = guildId
    ? 'SELECT * FROM training_sessions WHERE guild_id = ? ORDER BY id ASC'
    : 'SELECT * FROM training_sessions ORDER BY id ASC';
  const params = guildId ? [guildId] : [];
  const [rows] = await getPool().query(sql, params);
  return rows.map(hydrateSession);
}

async function getStats(guildId) {
  const [statusRows] = await getPool().query(
    `SELECT status, COUNT(*) AS cnt
     FROM training_sessions
     WHERE guild_id = ?
     GROUP BY status`,
    [guildId]
  );

  const counts = {
    Scheduled: 0,
    Passed: 0,
    'Needs Practice': 0,
    'No-Show': 0,
    Cancelled: 0,
  };
  let total = 0;
  for (const r of statusRows) {
    counts[r.status] = Number(r.cnt);
    total += Number(r.cnt);
  }

  const [[timingRow]] = await getPool().query(
    `SELECT
       SUM(CASE WHEN status = 'Scheduled' AND scheduled_at >= UTC_TIMESTAMP() THEN 1 ELSE 0 END) AS upcoming,
       SUM(CASE WHEN status = 'Scheduled' AND scheduled_at < UTC_TIMESTAMP() THEN 1 ELSE 0 END) AS overdue
     FROM training_sessions
     WHERE guild_id = ?`,
    [guildId]
  );

  const [mentorRows] = await getPool().query(
    `SELECT mentor_id, mentor_tag,
            COUNT(*) AS total_sessions,
            SUM(CASE WHEN status IN ('Passed', 'Needs Practice') THEN 1 ELSE 0 END) AS completed_sessions
     FROM training_sessions
     WHERE guild_id = ? AND status != 'Cancelled'
     GROUP BY mentor_id, mentor_tag
     ORDER BY total_sessions DESC
     LIMIT 10`,
    [guildId]
  );

  return {
    total,
    counts,
    upcoming: Number(timingRow?.upcoming || 0),
    overdue: Number(timingRow?.overdue || 0),
    mentors: mentorRows.map((m) => ({
      mentorId: m.mentor_id,
      mentorTag: m.mentor_tag,
      total: Number(m.total_sessions),
      completed: Number(m.completed_sessions),
    })),
  };
}

async function searchSessionsForAutocomplete(
  guildId,
  query,
  { onlyScheduled = false } = {}
) {
  const where = ['guild_id = ?'];
  const params = [guildId];

  if (onlyScheduled) {
    where.push("status = 'Scheduled'");
  }

  if (query && query.trim()) {
    const like = `%${query.trim()}%`;
    where.push(
      '(session_code LIKE ? OR trainee_tag LIKE ? OR mentor_tag LIKE ? OR topic LIKE ?)'
    );
    params.push(like, like, like, like);
  }

  const [rows] = await getPool().query(
    `SELECT * FROM training_sessions
     WHERE ${where.join(' AND ')}
     ORDER BY
       CASE WHEN status = 'Scheduled' THEN 0 ELSE 1 END ASC,
       scheduled_at DESC
     LIMIT 25`,
    params
  );

  return rows.map(hydrateSession);
}

async function getDueReminders(firstMinutes, secondMinutes) {
  const dueFirst = [];
  const dueSecond = [];

  if (firstMinutes > 0) {
    const [rows] = await getPool().query(
      `SELECT * FROM training_sessions
       WHERE status = 'Scheduled'
         AND reminded_30m = 0
         AND scheduled_at <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
         AND scheduled_at > UTC_TIMESTAMP()
       ORDER BY scheduled_at ASC`,
      [firstMinutes]
    );
    dueFirst.push(...rows.map(hydrateSession));
  }

  if (secondMinutes > 0) {
    const [rows] = await getPool().query(
      `SELECT * FROM training_sessions
       WHERE status = 'Scheduled'
         AND reminded_5m = 0
         AND scheduled_at <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
         AND scheduled_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 MINUTE)
       ORDER BY scheduled_at ASC`,
      [secondMinutes]
    );
    dueSecond.push(...rows.map(hydrateSession));
  }

  return { dueFirst, dueSecond };
}

async function claimFlag(id, columnName) {
  const allowed = new Set(['reminded_30m', 'reminded_5m', 'nudge_sent']);
  if (!allowed.has(columnName)) {
    throw new Error(`Invalid flag column: ${columnName}`);
  }
  const [result] = await getPool().query(
    `UPDATE training_sessions
     SET ${columnName} = 1
     WHERE id = ? AND ${columnName} = 0 AND status = 'Scheduled'`,
    [id]
  );
  return result.affectedRows === 1;
}

async function getDueNudges(nudgeAfterMinutes) {
  if (nudgeAfterMinutes <= 0) return [];
  const [rows] = await getPool().query(
    `SELECT * FROM training_sessions
     WHERE status = 'Scheduled'
       AND nudge_sent = 0
       AND scheduled_at <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
     ORDER BY scheduled_at ASC`,
    [nudgeAfterMinutes]
  );
  return rows.map(hydrateSession);
}

module.exports = {
  initDatabase,
  closeDatabase,
  getSessionById,
  getSessionByIdentifier,
  createSession,
  updateSession,
  setLogMessage,
  completeSession,
  cancelSession,
  listSessions,
  getAllSessions,
  getStats,
  searchSessionsForAutocomplete,
  getDueReminders,
  claimFlag,
  getDueNudges,
};
