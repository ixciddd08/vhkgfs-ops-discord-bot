const { config } = require('../config');
const { sheetsApiRequest } = require('./sheets');

let rosterEnabled = false;
let cachedSheetId = null;
let writeQueue = Promise.resolve();

function isRosterConfigured() {
  return Boolean(
    config.sheets.rosterSpreadsheetId &&
      config.sheets.clientEmail &&
      config.sheets.privateKey
  );
}

function isRosterEnabled() {
  return rosterEnabled;
}

function enqueueWrite(task) {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch(() => {});
  return run;
}

function tabRange(cellRange) {
  const escapedTab = config.sheets.rosterTabName.replace(/'/g, "''");
  return `'${escapedTab}'!${cellRange}`;
}

function formatTodayHktDdMmYyyy() {
  const nowHkt = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const dd = String(nowHkt.getUTCDate()).padStart(2, '0');
  const mm = String(nowHkt.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = nowHkt.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

async function resolveRosterSheetId() {
  if (cachedSheetId !== null) return cachedSheetId;
  const meta = await sheetsApiRequest(
    config.sheets.rosterSpreadsheetId,
    '?fields=sheets.properties(sheetId,title)'
  );
  const match = (meta.sheets || []).find(
    (s) => s.properties?.title === config.sheets.rosterTabName
  );
  if (!match) {
    throw new Error(
      `Tab "${config.sheets.rosterTabName}" was not found in the Crew Roster spreadsheet.`
    );
  }
  cachedSheetId = match.properties.sheetId;
  return cachedSheetId;
}

async function initRoster() {
  if (!isRosterConfigured()) {
    rosterEnabled = false;
    console.log(
      'Crew Roster sync is disabled (set ROSTER_SHEETS_SPREADSHEET_ID + service account credentials to enable /roster).'
    );
    return false;
  }

  try {
    await resolveRosterSheetId();
    rosterEnabled = true;
    console.log(
      `Crew Roster sync enabled (Tab: "${config.sheets.rosterTabName}").`
    );
    return true;
  } catch (err) {
    rosterEnabled = false;
    console.error(
      `Crew Roster initialization failed (bot will continue without /roster): ${err.message}`
    );
    return false;
  }
}

function parseRosterValues(values) {
  const members = [];
  let lastUpdated = null;
  let lastUpdatedRowNumber = -1;
  let lastUpdatedColIndex = 0;

  for (let i = 1; i < (values || []).length; i++) {
    const row = values[i] || [];
    const rowNumber = i + 1; // 1-indexed sheet row

    const col0 = String(row[0] || '').trim();
    const col1 = String(row[1] || '').trim();
    const col2 = String(row[2] || '').trim();
    const col3 = String(row[3] || '').trim();

    if (/^last\s*updated/i.test(col0)) {
      lastUpdated = col0;
      lastUpdatedRowNumber = rowNumber;
      lastUpdatedColIndex = 0;
      continue;
    }
    if (/^last\s*updated/i.test(col1)) {
      lastUpdated = col1;
      lastUpdatedRowNumber = rowNumber;
      lastUpdatedColIndex = 1;
      continue;
    }

    if (!col0 && !col1 && !col2) continue;

    members.push({
      rowNumber,
      name: col0,
      vatsimCid: col1,
      callsign: col2,
      active: col3.toUpperCase() === 'TRUE',
    });
  }

  return {
    members,
    lastUpdated,
    lastUpdatedRowNumber,
    lastUpdatedColIndex,
  };
}

async function readRosterState() {
  const range = encodeURIComponent(tabRange('A:D'));
  const data = await sheetsApiRequest(
    config.sheets.rosterSpreadsheetId,
    `/values/${range}`
  );
  return parseRosterValues(data.values || []);
}

async function writeLastUpdatedCell(rowNumber, colIndex) {
  const colLetter = colIndex === 1 ? 'B' : 'A';
  const range = encodeURIComponent(tabRange(`${colLetter}${rowNumber}`));
  const label = `Last Updated: ${formatTodayHktDdMmYyyy()}`;
  await sheetsApiRequest(
    config.sheets.rosterSpreadsheetId,
    `/values/${range}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [[label]] }),
    }
  );
  return label;
}

function normalizeCallsign(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

async function addRosterMember({ name, vatsimCid, callsign, active = true }) {
  const cleanName = String(name || '').trim();
  const cleanCid = String(vatsimCid || '').trim();
  const cleanCallsign = normalizeCallsign(callsign);

  if (!cleanName) throw new Error('Pilot name is required.');
  if (!/^\d{6,8}$/.test(cleanCid)) {
    throw new Error('VATSIM CID must be a 6–8 digit number (e.g. `1234567`).');
  }
  if (!/^[A-Z0-9-]{2,15}$/.test(cleanCallsign)) {
    throw new Error('Callsign / ID must be alphanumeric (e.g. `GFS99`).');
  }

  return enqueueWrite(async () => {
    const sheetId = await resolveRosterSheetId();
    const state = await readRosterState();

    const dupCid = state.members.find((m) => m.vatsimCid === cleanCid);
    if (dupCid) {
      throw new Error(
        `VATSIM CID \`${cleanCid}\` is already on the roster as **${dupCid.name}** (\`${dupCid.callsign}\`).`
      );
    }

    const dupCallsign = state.members.find(
      (m) => m.callsign.toUpperCase() === cleanCallsign
    );
    if (dupCallsign) {
      throw new Error(
        `Callsign \`${cleanCallsign}\` is already assigned to **${dupCallsign.name}** (CID \`${dupCallsign.vatsimCid}\`).`
      );
    }

    let insertRowNumber;
    let updatedLabel;

    if (state.lastUpdatedRowNumber > 0) {
      insertRowNumber = state.lastUpdatedRowNumber;
      // Insert a blank row right above "Last Updated:" inheriting checkbox validation from the row above
      await sheetsApiRequest(
        config.sheets.rosterSpreadsheetId,
        ':batchUpdate',
        {
          method: 'POST',
          body: JSON.stringify({
            requests: [
              {
                insertDimension: {
                  range: {
                    sheetId,
                    dimension: 'ROWS',
                    startIndex: insertRowNumber - 1,
                    endIndex: insertRowNumber,
                  },
                  inheritFromBefore: true,
                },
              },
            ],
          }),
        }
      );

      const rowRange = encodeURIComponent(
        tabRange(`A${insertRowNumber}:D${insertRowNumber}`)
      );
      await sheetsApiRequest(
        config.sheets.rosterSpreadsheetId,
        `/values/${rowRange}?valueInputOption=USER_ENTERED`,
        {
          method: 'PUT',
          body: JSON.stringify({
            values: [[cleanName, cleanCid, cleanCallsign, Boolean(active)]],
          }),
        }
      );

      updatedLabel = await writeLastUpdatedCell(
        insertRowNumber + 1,
        state.lastUpdatedColIndex
      );
    } else {
      const lastMemberRow =
        state.members.length > 0
          ? state.members[state.members.length - 1].rowNumber
          : 1;
      insertRowNumber = lastMemberRow + 1;

      const rowRange = encodeURIComponent(
        tabRange(`A${insertRowNumber}:D${insertRowNumber}`)
      );
      await sheetsApiRequest(
        config.sheets.rosterSpreadsheetId,
        `/values/${rowRange}?valueInputOption=USER_ENTERED`,
        {
          method: 'PUT',
          body: JSON.stringify({
            values: [[cleanName, cleanCid, cleanCallsign, Boolean(active)]],
          }),
        }
      );

      updatedLabel = await writeLastUpdatedCell(insertRowNumber + 1, 0);
    }

    return {
      rowNumber: insertRowNumber,
      name: cleanName,
      vatsimCid: cleanCid,
      callsign: cleanCallsign,
      active: Boolean(active),
      lastUpdated: updatedLabel,
      totalCrew: state.members.length + 1,
    };
  });
}

function findMember(members, identifier) {
  const q = String(identifier || '').trim().toUpperCase();
  if (!q) return null;
  return (
    members.find((m) => m.callsign.toUpperCase() === q) ||
    members.find((m) => m.vatsimCid === q) ||
    members.find((m) => m.name.toUpperCase() === q) ||
    null
  );
}

async function updateRosterStatus(identifier, active) {
  return enqueueWrite(async () => {
    const state = await readRosterState();
    const target = findMember(state.members, identifier);
    if (!target) {
      throw new Error(`Crew member \`${identifier}\` was not found on the roster.`);
    }

    const activeRange = encodeURIComponent(tabRange(`D${target.rowNumber}`));
    await sheetsApiRequest(
      config.sheets.rosterSpreadsheetId,
      `/values/${activeRange}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [[Boolean(active)]] }),
      }
    );

    let updatedLabel = state.lastUpdated;
    if (state.lastUpdatedRowNumber > 0) {
      updatedLabel = await writeLastUpdatedCell(
        state.lastUpdatedRowNumber,
        state.lastUpdatedColIndex
      );
    }

    return {
      ...target,
      previousActive: target.active,
      active: Boolean(active),
      lastUpdated: updatedLabel,
    };
  });
}

async function removeRosterMember(identifier) {
  return enqueueWrite(async () => {
    const sheetId = await resolveRosterSheetId();
    const state = await readRosterState();
    const target = findMember(state.members, identifier);
    if (!target) {
      throw new Error(`Crew member \`${identifier}\` was not found on the roster.`);
    }

    await sheetsApiRequest(
      config.sheets.rosterSpreadsheetId,
      ':batchUpdate',
      {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              deleteDimension: {
                range: {
                  sheetId,
                  dimension: 'ROWS',
                  startIndex: target.rowNumber - 1,
                  endIndex: target.rowNumber,
                },
              },
            },
          ],
        }),
      }
    );

    let updatedLabel = state.lastUpdated;
    if (state.lastUpdatedRowNumber > 0) {
      const shiftedLastUpdatedRow =
        state.lastUpdatedRowNumber > target.rowNumber
          ? state.lastUpdatedRowNumber - 1
          : state.lastUpdatedRowNumber;
      updatedLabel = await writeLastUpdatedCell(
        shiftedLastUpdatedRow,
        state.lastUpdatedColIndex
      );
    }

    return {
      removed: target,
      lastUpdated: updatedLabel,
      totalCrew: state.members.length - 1,
    };
  });
}

async function listRosterMembers() {
  const state = await readRosterState();
  const activeCount = state.members.filter((m) => m.active).length;
  return {
    members: state.members,
    activeCount,
    inactiveCount: state.members.length - activeCount,
    lastUpdated: state.lastUpdated || '—',
  };
}

module.exports = {
  isRosterConfigured,
  isRosterEnabled,
  initRoster,
  parseRosterValues,
  addRosterMember,
  updateRosterStatus,
  removeRosterMember,
  listRosterMembers,
};
