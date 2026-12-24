const crypto = require('crypto');
const { config } = require('../config');
const { formatUtc } = require('../utils/time');

const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

const SHEET_HEADERS = [
  'Session ID',
  'Status',
  'Scheduled (UTC)',
  'Trainee',
  'Trainee ID',
  'Mentor',
  'Mentor ID',
  'Topic / Module',
  'Aircraft',
  'Notes',
  'Debrief Remarks',
  'Staff Notes',
  'Cancel Reason',
  'Forum Thread',
  'Completed / Cancelled (UTC)',
  'Last Updated By',
  'Created (UTC)',
  'Updated (UTC)',
];

let enabled = false;
let cachedToken = null;
let cachedTokenExpiryMs = 0;
let writeQueue = Promise.resolve();

function isConfigured() {
  return Boolean(
    config.sheets.spreadsheetId &&
      config.sheets.clientEmail &&
      config.sheets.privateKey
  );
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getAccessToken() {
  const now = Date.now();
  if (cachedToken && now < cachedTokenExpiryMs - 60_000) {
    return cachedToken;
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: config.sheets.clientEmail,
      scope: SHEETS_SCOPE,
      aud: TOKEN_URL,
      iat,
      exp,
    })
  );

  const unsignedJwt = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedJwt);
  signer.end();
  const signature = base64UrlEncode(signer.sign(config.sheets.privateKey));

  const assertion = `${unsignedJwt}.${signature}`;

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google OAuth token exchange failed (${res.status}): ${errText}`);
  }

  const data = await res.json();
  cachedToken = data.access_token;
  cachedTokenExpiryMs = now + (data.expires_in || 3600) * 1000;
  return cachedToken;
}

async function sheetsApiRequest(spreadsheetId, pathSuffix, options = {}) {
  const token = await getAccessToken();
  const url = `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}${pathSuffix}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google Sheets API error (${res.status}): ${errText}`);
  }

  return res.json();
}

async function sheetsRequest(pathSuffix, options = {}) {
  return sheetsApiRequest(config.sheets.spreadsheetId, pathSuffix, options);
}

function tabRange(cellRange) {
  const escapedTab = config.sheets.tabName.replace(/'/g, "''");
  return `'${escapedTab}'!${cellRange}`;
}

function sessionToRow(session) {
  return [
    session.session_code || `TRN-${String(session.id).padStart(4, '0')}`,
    session.status || 'Scheduled',
    formatUtc(session.scheduled_date || session.scheduled_at),
    session.trainee_tag || '',
    session.trainee_id || '',
    session.mentor_tag || '',
    session.mentor_id || '',
    session.topic || '',
    session.aircraft || '',
    session.notes || '',
    session.remarks || '',
    session.staff_notes || '',
    session.cancel_reason || '',
    session.forum_thread_url || '',
    session.completed_at ? formatUtc(session.completed_date || session.completed_at) : '',
    session.updated_by_tag || session.created_by_tag || '',
    session.created_at ? formatUtc(session.created_date || session.created_at) : '',
    session.updated_at ? formatUtc(session.updated_date || session.updated_at) : '',
  ];
}

function enqueueWrite(task) {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch(() => {});
  return run;
}

async function ensureSheetTabAndHeaders() {
  const meta = await sheetsRequest('?fields=sheets.properties.title');
  const existingTitles = (meta.sheets || []).map((s) => s.properties?.title);

  if (!existingTitles.includes(config.sheets.tabName)) {
    await sheetsRequest(':batchUpdate', {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            addSheet: {
              properties: { title: config.sheets.tabName },
            },
          },
        ],
      }),
    });
  }

  const headerRange = encodeURIComponent(tabRange('A1:R1'));
  const current = await sheetsRequest(`/values/${headerRange}`);
  const firstRow = current.values?.[0] || [];

  if (firstRow[0] !== SHEET_HEADERS[0] || firstRow.length < SHEET_HEADERS.length) {
    await sheetsRequest(`/values/${headerRange}?valueInputOption=RAW`, {
      method: 'PUT',
      body: JSON.stringify({ values: [SHEET_HEADERS] }),
    });
  }
}

async function initSheets() {
  if (!isConfigured()) {
    enabled = false;
    console.log(
      'Google Sheets sync is disabled (set GOOGLE_SHEETS_SPREADSHEET_ID + service account credentials in .env to enable).'
    );
    return false;
  }

  try {
    await ensureSheetTabAndHeaders();
    enabled = true;
    console.log(
      `Google Sheets sync enabled (Tab: "${config.sheets.tabName}").`
    );
    return true;
  } catch (err) {
    enabled = false;
    console.error(`Google Sheets initialization failed (bot will continue with MySQL only): ${err.message}`);
    return false;
  }
}

function isSheetsEnabled() {
  return enabled;
}

async function syncSessionRow(session) {
  if (!enabled) return { synced: false, reason: 'disabled' };

  return enqueueWrite(async () => {
    try {
      const colARange = encodeURIComponent(tabRange('A:A'));
      const colAData = await sheetsRequest(`/values/${colARange}`);
      const values = colAData.values || [];

      const rowValues = sessionToRow(session);
      const targetCode = rowValues[0];

      let matchedRowNumber = -1;
      for (let i = 1; i < values.length; i++) {
        if ((values[i]?.[0] || '').trim() === targetCode) {
          matchedRowNumber = i + 1; // 1-indexed sheet row
          break;
        }
      }

      if (matchedRowNumber > 0) {
        const range = encodeURIComponent(
          tabRange(`A${matchedRowNumber}:R${matchedRowNumber}`)
        );
        await sheetsRequest(`/values/${range}?valueInputOption=RAW`, {
          method: 'PUT',
          body: JSON.stringify({ values: [rowValues] }),
        });
      } else {
        const range = encodeURIComponent(tabRange('A:R'));
        await sheetsRequest(
          `/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
          {
            method: 'POST',
            body: JSON.stringify({ values: [rowValues] }),
          }
        );
      }

      return { synced: true };
    } catch (err) {
      console.error(`Google Sheets row sync failed for ${session.session_code}: ${err.message}`);
      return { synced: false, reason: err.message };
    }
  });
}

async function syncAllSessions(sessions) {
  if (!isConfigured()) {
    throw new Error('Google Sheets credentials are not configured in .env.');
  }

  return enqueueWrite(async () => {
    await ensureSheetTabAndHeaders();
    enabled = true;

    const clearRange = encodeURIComponent(tabRange('A:R'));
    await sheetsRequest(`/values/${clearRange}:clear`, {
      method: 'POST',
      body: JSON.stringify({}),
    });

    const rows = [SHEET_HEADERS, ...sessions.map(sessionToRow)];
    const writeRange = encodeURIComponent(tabRange(`A1:R${rows.length}`));
    await sheetsRequest(`/values/${writeRange}?valueInputOption=RAW`, {
      method: 'PUT',
      body: JSON.stringify({ values: rows }),
    });

    return { count: sessions.length };
  });
}

module.exports = {
  SHEET_HEADERS,
  sessionToRow,
  getAccessToken,
  sheetsApiRequest,
  initSheets,
  isSheetsEnabled,
  syncSessionRow,
  syncAllSessions,
};
