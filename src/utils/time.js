/**
 * UTC datetime parsing, formatting, Discord timestamp helpers, and CSV helpers.
 */

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Parses a user-entered UTC datetime string into a JS Date object.
 * Accepted examples:
 *   - "2026-12-26 13:00"
 *   - "2026-12-26 13:00Z"
 *   - "2026-12-26 13:00 UTC"
 *   - "2026-12-26 1300Z"
 *   - "2026-12-26T13:00Z"
 *   - "2026/12/26 13:00"
 */
function parseUtcDateTime(raw) {
  if (!raw || typeof raw !== 'string') {
    throw new Error('Date/time is required. Example (UTC): `2026-12-26 13:00`');
  }

  const cleaned = raw.trim().replace(/\s+/g, ' ');
  const match = cleaned.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T ](\d{1,2}):?(\d{2})(?::(\d{2}))?\s*(?:Z|UTC)?$/i
  );

  if (!match) {
    throw new Error(
      'Invalid UTC date/time format. Use `YYYY-MM-DD HH:MM` (24-hour UTC), e.g. `2026-12-26 13:00` or `2026-12-26 1300Z`.'
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    throw new Error(
      'Date/time values are out of range. Use 24-hour UTC like `2026-12-26 13:00`.'
    );
  }

  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));

  // Verify calendar rollover (e.g., reject Feb 30)
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute
  ) {
    throw new Error(`Invalid calendar date: \`${raw}\`.`);
  }

  return date;
}

/**
 * Formats a JS Date into MySQL DATETIME string in UTC: "YYYY-MM-DD HH:MM:SS".
 */
function toMySqlUtc(date) {
  const d = date instanceof Date ? date : fromMySqlUtc(date);
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`
  );
}

/**
 * Parses a MySQL DATETIME string (always stored in UTC) or JS Date into a JS Date.
 */
function fromMySqlUtc(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) {
    return new Date(s.replace(' ', 'T') + 'Z');
  }
  return new Date(s);
}

/**
 * Formats a Date into human-readable UTC: "YYYY-MM-DD HH:MM UTC".
 */
function formatUtc(date) {
  const d = date instanceof Date ? date : fromMySqlUtc(date);
  if (!d || Number.isNaN(d.getTime())) return 'N/A';
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
}

function toUnixSeconds(date) {
  const d = date instanceof Date ? date : fromMySqlUtc(date);
  return Math.floor(d.getTime() / 1000);
}

function formatDiscordFullAndRelative(date) {
  const d = date instanceof Date ? date : fromMySqlUtc(date);
  const unix = toUnixSeconds(d);
  return `**${formatUtc(d)}**\n<t:${unix}:F> (<t:${unix}:R>)`;
}

/**
 * Normalizes a user-supplied session identifier ("TRN-0042", "trn-42", "42").
 */
function parseSessionIdentifier(raw) {
  if (!raw) return { numericId: null, sessionCode: null };
  const trimmed = String(raw).trim().toUpperCase();
  const codeMatch = trimmed.match(/^TRN-0*(\d+)$/);
  if (codeMatch) {
    const numericId = Number.parseInt(codeMatch[1], 10);
    return {
      numericId,
      sessionCode: `TRN-${String(numericId).padStart(4, '0')}`,
    };
  }
  if (/^\d+$/.test(trimmed)) {
    const numericId = Number.parseInt(trimmed, 10);
    return {
      numericId,
      sessionCode: `TRN-${String(numericId).padStart(4, '0')}`,
    };
  }
  return { numericId: null, sessionCode: trimmed };
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

module.exports = {
  parseUtcDateTime,
  toMySqlUtc,
  fromMySqlUtc,
  formatUtc,
  toUnixSeconds,
  formatDiscordFullAndRelative,
  parseSessionIdentifier,
  escapeCsvCell,
};
