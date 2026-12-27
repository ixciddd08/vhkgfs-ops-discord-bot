const { config } = require('../config');
const { sheetsApiRequest } = require('./sheets');

const APPLY_SHEET_HEADERS = [
  'Application ID',
  'Submitted (UTC)',
  'Status',
  'Auto-Check',
  'Full Name',
  'VATSIM CID',
  'Email',
  'Date of Birth',
  'Discord',
  'VATSIM Hours',
  'Fleet Choice',
  'Simulator',
  'Other VSOAs',
  'Motivation',
  'Staff Note',
  'Reviewed By',
];

let enabled = false;
let writeQueue = Promise.resolve();

function isConfigured() {
  return Boolean(
    config.apply.sheetsSpreadsheetId &&
      config.sheets.clientEmail &&
      config.sheets.privateKey
  );
}

function isApplySheetsEnabled() {
  return enabled;
}

function tabRange(cellRange) {
  const escapedTab = config.apply.sheetsTabName.replace(/'/g, "''");
  return `'${escapedTab}'!${cellRange}`;
}

function enqueueWrite(task) {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch(() => {});
  return run;
}

function formatAutoCheckCell(autoCheck) {
  if (!autoCheck || !autoCheck.totalRules) return 'N/A';
  const verdict = autoCheck.verdict || 'Pending';
  return `${verdict} (${autoCheck.passed ?? 0}/${autoCheck.totalRules})`;
}

function applicationToRow(app) {
  const a = app.answers || {};
  return [
    app.id || '',
    app.submittedAt || '',
    app.status || 'Pending',
    formatAutoCheckCell(app.autoCheck),
    a.full_name || '',
    a.vatsim_cid || '',
    a.email || '',
    a.dob || '',
    a.discord || '',
    a.vatsim_hours || '',
    a.fleet_choice || '',
    a.sim || '',
    a.other_vsoas || '',
    a.motivation || '',
    app.staffNote || '',
    app.reviewedBy || '',
  ];
}

async function ensureTabAndHeaders() {
  const spreadsheetId = config.apply.sheetsSpreadsheetId;
  const meta = await sheetsApiRequest(
    spreadsheetId,
    '?fields=sheets.properties.title'
  );
  const existingTitles = (meta.sheets || []).map((s) => s.properties?.title);

  if (!existingTitles.includes(config.apply.sheetsTabName)) {
    await sheetsApiRequest(spreadsheetId, ':batchUpdate', {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            addSheet: {
              properties: { title: config.apply.sheetsTabName },
            },
          },
        ],
      }),
    });
  }

  const headerRange = encodeURIComponent(tabRange('A1:P1'));
  const current = await sheetsApiRequest(spreadsheetId, `/values/${headerRange}`);
  const firstRow = current.values?.[0] || [];

  if (
    firstRow[0] !== APPLY_SHEET_HEADERS[0] ||
    firstRow.length < APPLY_SHEET_HEADERS.length
  ) {
    await sheetsApiRequest(
      spreadsheetId,
      `/values/${headerRange}?valueInputOption=RAW`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [APPLY_SHEET_HEADERS] }),
      }
    );
  }
}

async function initApplySheets() {
  if (!isConfigured()) {
    enabled = false;
    console.log(
      'Apply Google Sheets sync is disabled (set APPLY_SHEETS_SPREADSHEET_ID to enable).'
    );
    return false;
  }

  try {
    await ensureTabAndHeaders();
    enabled = true;
    console.log(
      `Apply Google Sheets sync enabled (Tab: "${config.apply.sheetsTabName}").`
    );
    return true;
  } catch (err) {
    enabled = false;
    console.error(
      `Apply Google Sheets initialization failed: ${err.message}`
    );
    return false;
  }
}

async function syncApplicationRow(app) {
  if (!enabled) return { synced: false, reason: 'disabled' };

  return enqueueWrite(async () => {
    try {
      const spreadsheetId = config.apply.sheetsSpreadsheetId;
      const colARange = encodeURIComponent(tabRange('A:A'));
      const colAData = await sheetsApiRequest(
        spreadsheetId,
        `/values/${colARange}`
      );
      const values = colAData.values || [];

      const rowValues = applicationToRow(app);
      const targetId = rowValues[0];

      let matchedRowNumber = -1;
      for (let i = 1; i < values.length; i++) {
        if ((values[i]?.[0] || '').trim() === targetId) {
          matchedRowNumber = i + 1;
          break;
        }
      }

      if (matchedRowNumber > 0) {
        const range = encodeURIComponent(
          tabRange(`A${matchedRowNumber}:P${matchedRowNumber}`)
        );
        await sheetsApiRequest(
          spreadsheetId,
          `/values/${range}?valueInputOption=RAW`,
          {
            method: 'PUT',
            body: JSON.stringify({ values: [rowValues] }),
          }
        );
      } else {
        const range = encodeURIComponent(tabRange('A:P'));
        await sheetsApiRequest(
          spreadsheetId,
          `/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
          {
            method: 'POST',
            body: JSON.stringify({ values: [rowValues] }),
          }
        );
      }

      return { synced: true };
    } catch (err) {
      console.error(
        `Apply Google Sheets row sync failed for ${app.id}: ${err.message}`
      );
      return { synced: false, reason: err.message };
    }
  });
}

async function syncAllApplications(apps) {
  if (!isConfigured()) {
    throw new Error(
      'APPLY_SHEETS_SPREADSHEET_ID or Google Service Account credentials are not configured.'
    );
  }

  return enqueueWrite(async () => {
    const spreadsheetId = config.apply.sheetsSpreadsheetId;
    await ensureTabAndHeaders();
    enabled = true;

    const clearRange = encodeURIComponent(tabRange('A:P'));
    await sheetsApiRequest(spreadsheetId, `/values/${clearRange}:clear`, {
      method: 'POST',
      body: JSON.stringify({}),
    });

    const rows = [APPLY_SHEET_HEADERS, ...apps.map(applicationToRow)];
    const writeRange = encodeURIComponent(tabRange(`A1:P${rows.length}`));
    await sheetsApiRequest(
      spreadsheetId,
      `/values/${writeRange}?valueInputOption=RAW`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: rows }),
      }
    );

    return { count: apps.length };
  });
}

module.exports = {
  APPLY_SHEET_HEADERS,
  applicationToRow,
  initApplySheets,
  isApplySheetsEnabled,
  syncApplicationRow,
  syncAllApplications,
};
