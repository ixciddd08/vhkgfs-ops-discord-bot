const assert = require('assert');
const {
  parseUtcDateTime,
  toMySqlUtc,
  fromMySqlUtc,
  formatUtc,
  parseSessionIdentifier,
  escapeCsvCell,
} = require('../src/utils/time');
const { isAdmin, isMentor, formatUserLabel } = require('../src/utils/permissions');
const {
  buildTrainingLogEmbed,
  buildDmEmbed,
  buildSessionListEmbed,
  buildStatsEmbed,
} = require('../src/services/embeds');
const { SHEET_HEADERS, sessionToRow } = require('../src/services/sheets');
const { buildAtisCommand, buildAtisMessage } = require('../src/commands/atis');
const { buildSessionCommand } = require('../src/commands/session');
const { buildRosterCommand } = require('../src/commands/roster');
const { buildApplyCommand, buildApplyAlertEmbed } = require('../src/commands/apply');
const {
  APPLY_SHEET_HEADERS,
  applicationToRow,
} = require('../src/services/applySheets');
const { buildAuditEmbed } = require('../src/services/audit');
const { buildBotCommand } = require('../src/commands/bot');
const { buildHelpCommand } = require('../src/commands/help');
const {
  parseMessageReference,
  buildAnnounceCommand,
  buildAnnouncementPayload,
} = require('../src/commands/announce');
const {
  buildReminderButtons,
  buildNudgeButtons,
} = require('../src/services/scheduler');
const { buildForumWelcomeMessage } = require('../src/services/forumTemplate');
const { parseRosterValues } = require('../src/services/roster');
const { config } = require('../src/config');

console.log('Running vHKGFS Operations Bot (ATIS + Training) offline verification tests...\n');

// 1. ATIS command & message builder tests
{
  const atisJson = buildAtisCommand().toJSON();
  assert.strictEqual(atisJson.name, 'atis');

  const helpJson = buildHelpCommand().toJSON();
  assert.strictEqual(helpJson.name, 'help');
  assert.strictEqual(helpJson.options.length, 2);

  const announceJson = buildAnnounceCommand().toJSON();
  assert.strictEqual(announceJson.name, 'announce');
  assert.strictEqual(announceJson.options.length, 2); // send + edit
  assert.deepStrictEqual(
    parseMessageReference('https://discord.com/channels/123/456/789'),
    { guildId: '123', channelId: '456', messageId: '789' }
  );
  assert.deepStrictEqual(
    parseMessageReference('123456789012345678'),
    { guildId: null, channelId: null, messageId: '123456789012345678' }
  );
  const announcePayload = buildAnnouncementPayload({
    mode: 'send',
    type: 'event',
    title: 'Test Exercise',
    body: 'Test announcement body',
    authorTag: 'Admin (@admin)',
    ping: 'none',
    roleId: null,
    imageUrl: null,
    footerText: 'Operations',
    buttonLabel: 'Open Link',
    buttonUrl: 'https://vhkgfs.org',
  });
  assert.strictEqual(announcePayload.embeds.length, 1);
  assert.strictEqual(announcePayload.components.length, 1);

  assert.strictEqual(buildReminderButtons(42)[0].toJSON().components.length, 2);
  assert.strictEqual(buildNudgeButtons(42)[0].toJSON().components.length, 3);

  const forumMsg = buildForumWelcomeMessage({
    ownerId: '2000',
    pingMentors: false,
    mentorRoleIds: ['111'],
  });
  const forumDesc = forumMsg.embeds[0].toJSON().description;
  assert.ok(forumDesc.includes('Rotary'));
  assert.ok(forumDesc.includes('Fixed Wing'));
  assert.ok(!forumDesc.includes('Topic / Module'));
  assert.deepStrictEqual(forumMsg.allowedMentions.roles, []);

  const botJson = buildBotCommand().toJSON();
  assert.strictEqual(botJson.name, 'bot');
  assert.strictEqual(botJson.options.length, 2);

  const rosterJson = buildRosterCommand().toJSON();
  assert.strictEqual(rosterJson.name, 'roster');
  assert.strictEqual(rosterJson.options.length, 4);

  const applyJson = buildApplyCommand().toJSON();
  assert.strictEqual(applyJson.name, 'apply');
  assert.strictEqual(applyJson.options.length, 6); // status, list, view, decide, recruitment, sync-sheets
  const sampleApp = {
    id: 'APP-123456',
    status: 'Pending',
    submittedAt: '2026-12-27T12:00:00Z',
    staffNote: '',
    reviewedBy: '',
    autoCheck: { verdict: 'Pass', passed: 10, totalRules: 10 },
    answers: {
      full_name: 'John Doe',
      vatsim_cid: '1234567',
      discord: 'johndoe',
      vatsim_hours: '500',
      fleet_choice: 'Rotary Wing',
    },
  };
  const sampleApplyEmbed = buildApplyAlertEmbed(sampleApp).toJSON();
  assert.ok(sampleApplyEmbed.title.includes('APP-123456'));
  assert.strictEqual(applicationToRow(sampleApp).length, APPLY_SHEET_HEADERS.length);

  const auditEmbed = buildAuditEmbed({
    action: '/roster add — GFS99',
    actor: 'GFS00 | Sample',
    actorId: '12345',
    category: 'create',
    summary: 'Added a crew member.',
  }).toJSON();
  assert.ok(auditEmbed.title.includes('/roster add'));

  const parsedRoster = parseRosterValues([
    ['Name', 'VATSIM CID', 'ID', 'Active'],
    ['John Doe', '1234567', 'GFS99', 'TRUE'],
    ['Jane Smith', '7654321', 'GFS98', 'FALSE'],
    ['Last Updated: 13/12/2026'],
  ]);
  assert.strictEqual(parsedRoster.members.length, 2);
  assert.strictEqual(parsedRoster.members[0].active, true);
  assert.strictEqual(parsedRoster.members[1].active, false);
  assert.strictEqual(parsedRoster.lastUpdatedRowNumber, 4);
  assert.strictEqual(parsedRoster.lastUpdatedColIndex, 0);

  const msg = buildAtisMessage({
    departure: 'VHHH DEP ATIS T 1200Z RWY 07R QNH 1014HPA',
    arrival: 'VHHH ARR ATIS K 1200Z RWY 07C QNH 1014HPA',
    rawFallback: '',
  });
  assert.ok(msg.content.includes('DEP Info **T**'));
  assert.ok(msg.content.includes('ARR Info **K**'));
  assert.ok(msg.content.includes('QNH **1014HPA**'));
  assert.strictEqual(msg.components.length, 1);
  console.log('PASS: /atis slash command schema & message builder');
}

// 2. UTC datetime parser tests
{
  const d1 = parseUtcDateTime('2026-12-26 13:00');
  assert.strictEqual(toMySqlUtc(d1), '2026-12-26 13:00:00');
  assert.strictEqual(formatUtc(d1), '2026-12-26 13:00 UTC');

  const d2 = parseUtcDateTime('2026-12-26 1300Z');
  assert.strictEqual(d2.getTime(), d1.getTime());

  const d3 = parseUtcDateTime('2026-12-26T13:00:00Z');
  assert.strictEqual(d3.getTime(), d1.getTime());

  const d4 = parseUtcDateTime('2026/12/26 08:30 UTC');
  assert.strictEqual(toMySqlUtc(d4), '2026-12-26 08:30:00');

  assert.throws(() => parseUtcDateTime('2026-02-30 12:00'));
  assert.throws(() => parseUtcDateTime('2026-12-26 25:00'));
  assert.throws(() => parseUtcDateTime('not-a-date'));

  const roundtrip = fromMySqlUtc('2026-12-26 13:00:00');
  assert.strictEqual(roundtrip.getTime(), d1.getTime());
  console.log('PASS: UTC datetime parsing & MySQL roundtrip');
}

// 3. Session identifier & CSV escaping tests
{
  assert.deepStrictEqual(parseSessionIdentifier('TRN-0042'), {
    numericId: 42,
    sessionCode: 'TRN-0042',
  });
  assert.deepStrictEqual(parseSessionIdentifier('trn-7'), {
    numericId: 7,
    sessionCode: 'TRN-0007',
  });
  assert.deepStrictEqual(parseSessionIdentifier('15'), {
    numericId: 15,
    sessionCode: 'TRN-0015',
  });

  assert.strictEqual(escapeCsvCell('Hello, "World"'), '"Hello, ""World"""');
  assert.strictEqual(escapeCsvCell('PlainText'), 'PlainText');
  console.log('PASS: Session ID normalization & CSV escaping');
}

// 4. Permissions helper tests
{
  const fakeConfig = {
    discord: { mentorRoleIds: ['111'], adminRoleIds: ['222'] },
  };
  const mentorMember = { roles: ['111'], permissions: { has: () => false } };
  const adminMember = { roles: ['222'], permissions: { has: () => false } };
  const traineeMember = { roles: ['999'], permissions: { has: () => false } };

  assert.strictEqual(isMentor(mentorMember, fakeConfig), true);
  assert.strictEqual(isAdmin(mentorMember, fakeConfig), false);
  assert.strictEqual(isMentor(adminMember, fakeConfig), true);
  assert.strictEqual(isAdmin(adminMember, fakeConfig), true);
  assert.strictEqual(isMentor(traineeMember, fakeConfig), false);
  assert.strictEqual(
    formatUserLabel(
      { username: 'pilot1', globalName: 'DisplayName' },
      { nickname: 'GFS00 | Sample' }
    ),
    'GFS00 | Sample'
  );
  assert.strictEqual(
    formatUserLabel({ username: 'pilot1', globalName: 'DisplayName' }),
    'DisplayName'
  );
  assert.strictEqual(
    formatUserLabel({ username: 'pilot1' }),
    'pilot1'
  );
  console.log('PASS: Role permission checks');
}

// 5. /session slash command JSON validation
{
  const json = buildSessionCommand().toJSON();
  assert.strictEqual(json.name, 'session');
  assert.ok(Array.isArray(json.options) && json.options.length === 12);

  for (const sub of json.options) {
    assert.ok(sub.description.length <= 100, `Subcommand ${sub.name} description > 100 chars`);
    for (const opt of sub.options || []) {
      assert.ok(
        opt.description.length <= 100,
        `Option ${sub.name}.${opt.name} description > 100 chars`
      );
    }
  }
  console.log(`PASS: /session slash command schema (${json.options.length} subcommands valid)`);
}

// 6. Embed builders & Google Sheets row alignment
{
  const sampleSession = {
    id: 42,
    session_code: 'TRN-0042',
    guild_id: '1000',
    trainee_id: '2000',
    trainee_tag: 'Trainee (@trainee)',
    mentor_id: '3000',
    mentor_tag: 'Mentor (@mentor)',
    scheduled_at: '2026-12-26 13:00:00',
    scheduled_date: fromMySqlUtc('2026-12-26 13:00:00'),
    topic: 'Hong Kong VFR Airspace & Passes (TCP / ESP / PSH)',
    aircraft: 'H160 (Rotary)',
    notes: 'Meet in Briefing Room 1',
    status: 'Passed',
    remarks: 'Great pass altitude discipline.',
    staff_notes: 'Ready for SAR checkride.',
    cancel_reason: null,
    forum_thread_id: '4000',
    forum_thread_url: 'https://discord.com/channels/1000/4000',
    created_by_tag: 'Mentor (@mentor)',
    updated_by_tag: 'Mentor (@mentor)',
    completed_at: '2026-12-26 14:30:00',
    completed_date: fromMySqlUtc('2026-12-26 14:30:00'),
    created_at: '2026-12-24 10:00:00',
    created_date: fromMySqlUtc('2026-12-24 10:00:00'),
    updated_at: '2026-12-26 14:30:00',
    updated_date: fromMySqlUtc('2026-12-26 14:30:00'),
  };

  const logEmbed = buildTrainingLogEmbed(sampleSession).toJSON();
  assert.ok(logEmbed.title.includes('TRN-0042'));
  assert.ok(!JSON.stringify(logEmbed).includes('Ready for SAR checkride.'));

  for (const type of ['scheduled', 'updated', 'cancelled', 'reminder', 'debrief', 'nudge']) {
    const dmEmbed = buildDmEmbed({
      type,
      session: sampleSession,
      extra: { minutesBefore: 30, changesSummary: '• Time updated' },
    }).toJSON();
    assert.ok(dmEmbed.title && dmEmbed.title.length > 0);
    if (type === 'debrief') {
      assert.ok(!JSON.stringify(dmEmbed).includes('Ready for SAR checkride.'));
    }
  }

  const listEmbed = buildSessionListEmbed({
    title: 'Test List',
    rows: [sampleSession],
    page: 1,
    totalPages: 1,
    total: 1,
  }).toJSON();
  assert.ok(listEmbed.fields.length === 1);

  const statsEmbed = buildStatsEmbed({
    total: 10,
    upcoming: 2,
    overdue: 1,
    counts: { Scheduled: 3, Passed: 5, 'Needs Practice': 1, 'No-Show': 0, Cancelled: 1 },
    mentors: [{ mentorId: '3000', mentorTag: 'Mentor', total: 9, completed: 6 }],
  }).toJSON();
  assert.ok(statsEmbed.title.includes('Statistics'));

  const row = sessionToRow(sampleSession);
  assert.strictEqual(row.length, SHEET_HEADERS.length);
  assert.strictEqual(row[0], 'TRN-0042');

  assert.ok(config.presets.topics.length > 0);
  assert.ok(config.presets.aircraft.length > 0);
  console.log('PASS: Embeds, privacy checks, Google Sheets row alignment & presets');
}

console.log('\nAll offline verification tests passed!');
