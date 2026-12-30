const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} = require('discord.js');
const { config } = require('../config');
const { isAdmin, formatUserLabel } = require('../utils/permissions');
const {
  isApplyReady,
  getRecruitmentState,
  setRecruitmentState,
  getApplicationById,
  listApplications,
  searchApplicationsForAutocomplete,
  decideApplication,
  getNotifiedIds,
  saveNotifiedIds,
} = require('../db/applyMysql');
const {
  syncApplicationRow,
  syncAllApplications,
} = require('../services/applySheets');
const { logAudit } = require('../services/audit');

const STATUS_COLORS = {
  Pending: 0xf59e0b,
  Approved: 0x16a34a,
  Rejected: 0xdc2626,
};

const QUICK_DECISIONS = {
  approve: 'Approved',
  reject: 'Rejected',
};

let watcherHandle = null;
let initialWatchTimeout = null;
let isPolling = false;

function truncate(str, maxLen = 1000) {
  if (!str) return '—';
  const s = String(str).trim();
  if (!s) return '—';
  return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s;
}

function formatAutoCheckSummary(autoCheck) {
  if (!autoCheck || !autoCheck.totalRules) return 'N/A';
  const verdict = autoCheck.verdict || 'Pending';
  return `**${verdict}** (${autoCheck.passed ?? 0}/${autoCheck.totalRules})`;
}

function buildApplyAlertEmbed(app) {
  const verdict = app.autoCheck?.verdict || 'Pending';
  let color = STATUS_COLORS[app.status] ?? 0x1d6fd8;
  if (app.status === 'Pending') {
    color = verdict === 'Pass' ? 0x16a34a : verdict === 'Fail' ? 0xdc2626 : 0xf58220;
  }

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`vHKGFS Application — ${app.id} [${app.status}]`)
    .addFields(
      {
        name: 'Applicant',
        value: truncate(app.answers.full_name, 256),
        inline: true,
      },
      {
        name: 'VATSIM CID',
        value: `\`${truncate(app.answers.vatsim_cid, 40)}\``,
        inline: true,
      },
      {
        name: 'Discord',
        value: truncate(app.answers.discord, 100),
        inline: true,
      },
      {
        name: 'VATSIM Hours',
        value: truncate(app.answers.vatsim_hours, 40),
        inline: true,
      },
      {
        name: 'Fleet Choice',
        value: truncate(app.answers.fleet_choice, 256),
        inline: true,
      },
      {
        name: 'Auto-Check',
        value: formatAutoCheckSummary(app.autoCheck),
        inline: true,
      }
    )
    .setFooter({
      text: app.reviewedBy
        ? `Reviewed by ${app.reviewedBy} • apply.vhkgfs.org`
        : 'Review below or via /apply view • apply.vhkgfs.org',
    })
    .setTimestamp(app.submittedAt ? new Date(app.submittedAt) : new Date());

  if (app.staffNote) {
    embed.addFields({
      name: 'Staff Note',
      value: truncate(app.staffNote, 1000),
      inline: false,
    });
  }

  return embed;
}

function buildApplyAlertButtons(appId, status = 'Pending') {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`apply_btn:view:${appId}`)
      .setLabel('View Details')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`apply_btn:approve:${appId}`)
      .setLabel('Approve')
      .setStyle(ButtonStyle.Success)
      .setDisabled(status === 'Approved'),
    new ButtonBuilder()
      .setCustomId(`apply_btn:reject:${appId}`)
      .setLabel('Reject')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(status === 'Rejected')
  );
  return [row];
}

function buildApplyDetailEmbed(app) {
  const color = STATUS_COLORS[app.status] ?? 0x1d6fd8;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`Application Details — ${app.id} [${app.status}]`)
    .addFields(
      { name: 'Full Name', value: truncate(app.answers.full_name, 256), inline: true },
      { name: 'VATSIM CID', value: `\`${truncate(app.answers.vatsim_cid, 40)}\``, inline: true },
      { name: 'Discord', value: truncate(app.answers.discord, 100), inline: true },
      { name: 'Email', value: truncate(app.answers.email, 256), inline: true },
      { name: 'Date of Birth', value: truncate(app.answers.dob, 40), inline: true },
      { name: 'VATSIM Hours', value: truncate(app.answers.vatsim_hours, 40), inline: true },
      { name: 'Fleet Choice', value: truncate(app.answers.fleet_choice, 256), inline: true },
      { name: 'Simulator', value: truncate(app.answers.sim, 128), inline: true },
      { name: 'Other VSOAs', value: truncate(app.answers.other_vsoas, 256), inline: true },
      { name: 'Motivation', value: truncate(app.answers.motivation, 1024), inline: false }
    )
    .setFooter({
      text: app.reviewedBy
        ? `Reviewed by ${app.reviewedBy} • Submitted ${app.submittedAt || '—'}`
        : `Submitted ${app.submittedAt || '—'}`,
    })
    .setTimestamp();

  const checks = Array.isArray(app.autoCheck?.checks) ? app.autoCheck.checks : [];
  if (checks.length > 0) {
    const checkLines = checks.map(
      (c) => `${c.ok ? '[PASS]' : '[FAIL]'} ${truncate(c.ruleLabel || c.question, 90)}`
    );
    embed.addFields({
      name: `Auto-Check Breakdown — ${formatAutoCheckSummary(app.autoCheck)}`,
      value: checkLines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  if (app.staffNote) {
    embed.addFields({
      name: 'Staff Note',
      value: truncate(app.staffNote, 1024),
      inline: false,
    });
  }

  return embed;
}

function buildApplyCommand() {
  return new SlashCommandBuilder()
    .setName('apply')
    .setDescription('vHKGFS Application System (synced with apply.vhkgfs.org)')
    .setDMPermission(false)

    // /apply status (Everyone)
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('Check your application status privately')
        .addStringOption((opt) =>
          opt
            .setName('ref_id')
            .setDescription('Your Reference ID (e.g. APP-123456)')
            .setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('verify')
            .setDescription('Your VATSIM CID or Email used in the application')
            .setRequired(true)
        )
    )

    // /apply list (Admin)
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('[Admin] List applications from apply.vhkgfs.org')
        .addStringOption((opt) =>
          opt
            .setName('status')
            .setDescription('Filter by status (defaults to Pending)')
            .setRequired(false)
            .addChoices(
              { name: 'Pending', value: 'Pending' },
              { name: 'Approved', value: 'Approved' },
              { name: 'Rejected', value: 'Rejected' },
              { name: 'All Statuses', value: 'All' }
            )
        )
    )

    // /apply view (Admin)
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('[Admin] View full details & quiz score of an application')
        .addStringOption((opt) =>
          opt
            .setName('ref_id')
            .setDescription('Reference ID (e.g. APP-123456)')
            .setRequired(true)
            .setAutocomplete(true)
        )
    )

    // /apply decide (Admin)
    .addSubcommand((sub) =>
      sub
        .setName('decide')
        .setDescription('[Admin] Approve, reject, or reset an application')
        .addStringOption((opt) =>
          opt
            .setName('ref_id')
            .setDescription('Reference ID (e.g. APP-123456)')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('status')
            .setDescription('Decision status')
            .setRequired(true)
            .addChoices(
              { name: 'Approved', value: 'Approved' },
              { name: 'Rejected', value: 'Rejected' },
              { name: 'Pending', value: 'Pending' }
            )
        )
        .addStringOption((opt) =>
          opt
            .setName('staff_note')
            .setDescription('Optional note shown to applicant on status page')
            .setRequired(false)
        )
        .addUserOption((opt) =>
          opt
            .setName('user')
            .setDescription('Optional Discord user to DM the decision to')
            .setRequired(false)
        )
    )

    // /apply recruitment (Admin)
    .addSubcommand((sub) =>
      sub
        .setName('recruitment')
        .setDescription('[Admin] Open or close recruitment on apply.vhkgfs.org')
        .addStringOption((opt) =>
          opt
            .setName('state')
            .setDescription('Open or close applications')
            .setRequired(true)
            .addChoices(
              { name: 'Open Recruitment', value: 'open' },
              { name: 'Close Recruitment', value: 'close' }
            )
        )
        .addStringOption((opt) =>
          opt
            .setName('closed_message')
            .setDescription('Optional custom message shown when closed')
            .setRequired(false)
        )
    )

    // /apply sync-sheets (Admin)
    .addSubcommand((sub) =>
      sub
        .setName('sync-sheets')
        .setDescription('[Admin] Sync all applications from MySQL to the Application Log sheet')
    );
}

async function handleApplyAutocomplete(interaction) {
  if (!isApplyReady() || !isAdmin(interaction.member, config)) {
    return interaction.respond([]);
  }
  const focused = interaction.options.getFocused(true);
  if (focused.name !== 'ref_id') {
    return interaction.respond([]);
  }

  try {
    const matches = await searchApplicationsForAutocomplete(focused.value);
    const choices = matches.map((app) => {
      const name = app.answers.full_name || 'Applicant';
      return {
        name: `${app.id} [${app.status}] • ${name} (${app.answers.vatsim_cid || '—'})`.slice(0, 100),
        value: app.id,
      };
    });
    return interaction.respond(choices);
  } catch (err) {
    console.error('Apply autocomplete error:', err.message);
    return interaction.respond([]);
  }
}

async function triggerDecisionEmail(app) {
  if (!app || (app.status !== 'Approved' && app.status !== 'Rejected')) {
    return { sent: false, reason: 'not applicable' };
  }
  if (!config.apply.emailSecret || !config.apply.emailApiUrl) {
    return { sent: false, reason: 'APPLY_EMAIL_SECRET not set' };
  }
  try {
    const res = await fetch(config.apply.emailApiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'send_decision_email',
        secret: config.apply.emailSecret,
        id: app.id,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { sent: false, reason: data.error || `HTTP ${res.status}` };
    }
    return { sent: Boolean(data.emailSent), reason: data.emailSent ? 'ok' : 'SMTP skipped/failed' };
  } catch (err) {
    return { sent: false, reason: err.message };
  }
}

async function sendDecisionDm(client, targetUser, app) {
  const color = STATUS_COLORS[app.status] ?? 0x1d6fd8;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`vHKGFS Application Update — ${app.id}`)
    .setDescription(
      app.status === 'Approved'
        ? 'Congratulations! Your application to **Virtual Hong Kong Government Flying Service (vHKGFS)** has been **Approved**.'
        : app.status === 'Rejected'
          ? 'Thank you for your interest in **vHKGFS**. Unfortunately, your application has been **Rejected** at this time.'
          : 'Your vHKGFS application status has been updated to **Pending**.'
    )
    .addFields({ name: 'Status', value: `**${app.status}**`, inline: true });

  if (app.staffNote) {
    embed.addFields({
      name: 'Note from Staff',
      value: truncate(app.staffNote, 1024),
      inline: false,
    });
  }
  embed.setFooter({ text: 'Check anytime at https://apply.vhkgfs.org/status.html' }).setTimestamp();

  try {
    await targetUser.send({ embeds: [embed] });
    return true;
  } catch {
    return false;
  }
}

async function handleApplyCommand(interaction) {
  const sub = interaction.options.getSubcommand();

  if (!isApplyReady()) {
    return interaction.reply({
      content:
        'Application system (`apply.vhkgfs.org`) is not connected yet. Set `APPLY_MYSQL_DATABASE` in your Environment Variables and restart the bot.',
      flags: MessageFlags.Ephemeral,
    });
  }

  // -------------------- /apply status (Everyone) --------------------
  if (sub === 'status') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const refId = interaction.options.getString('ref_id', true).trim().toUpperCase();
    const verify = interaction.options.getString('verify', true).trim().toLowerCase();

    const app = await getApplicationById(refId);
    if (!app) {
      return interaction.editReply(`Application \`${refId}\` was not found.`);
    }

    const cid = String(app.answers.vatsim_cid || '').trim().toLowerCase();
    const email = String(app.answers.email || '').trim().toLowerCase();
    if (verify !== cid && verify !== email) {
      return interaction.editReply(
        'VATSIM CID or Email does not match this Reference ID.'
      );
    }

    const embed = new EmbedBuilder()
      .setColor(STATUS_COLORS[app.status] ?? 0x1d6fd8)
      .setTitle(`Application Status — ${app.id}`)
      .addFields(
        { name: 'Applicant', value: truncate(app.answers.full_name, 128), inline: true },
        { name: 'Status', value: `**${app.status}**`, inline: true },
        { name: 'Submitted', value: truncate(app.submittedAt, 64), inline: true }
      )
      .setFooter({ text: 'vHKGFS Recruitment • apply.vhkgfs.org' })
      .setTimestamp();

    if (app.staffNote) {
      embed.addFields({
        name: 'Staff Note',
        value: truncate(app.staffNote, 1024),
        inline: false,
      });
    }

    return interaction.editReply({ embeds: [embed] });
  }

  // All remaining subcommands are Admin-only
  if (!isAdmin(interaction.member, config)) {
    return interaction.reply({
      content: 'You do not have permission to use this command. Required: **Admin** role.',
      flags: MessageFlags.Ephemeral,
    });
  }

  // -------------------- /apply list --------------------
  if (sub === 'list') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const statusFilter = interaction.options.getString('status') || 'Pending';
    const [apps, recruitment] = await Promise.all([
      listApplications({ status: statusFilter, limit: 15 }),
      getRecruitmentState(),
    ]);

    const embed = new EmbedBuilder()
      .setColor(recruitment.isOpen ? 0x16a34a : 0xdc2626)
      .setTitle(`vHKGFS Applications — ${statusFilter}`)
      .setDescription(
        `Recruitment is currently **${recruitment.isOpen ? 'OPEN' : 'CLOSED'}** on \`apply.vhkgfs.org\`.`
      )
      .setFooter({ text: `Showing up to 15 records • Use /apply view <ref_id> for details` })
      .setTimestamp();

    if (apps.length === 0) {
      embed.addFields({
        name: 'No Applications Found',
        value: `No applications matched status **${statusFilter}**.`,
      });
    } else {
      for (const app of apps) {
        embed.addFields({
          name: `${app.id} — [${app.status}] ${truncate(app.answers.full_name, 60)}`,
          value: [
            `CID: \`${app.answers.vatsim_cid || '—'}\` | Hours: **${app.answers.vatsim_hours || '—'}** | Discord: \`${app.answers.discord || '—'}\``,
            `Fleet: ${truncate(app.answers.fleet_choice, 60)} | Auto-Check: ${formatAutoCheckSummary(app.autoCheck)}`,
          ].join('\n'),
          inline: false,
        });
      }
    }

    return interaction.editReply({ embeds: [embed] });
  }

  // -------------------- /apply view --------------------
  if (sub === 'view') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const refId = interaction.options.getString('ref_id', true).trim().toUpperCase();
    const app = await getApplicationById(refId);
    if (!app) {
      return interaction.editReply(`Application \`${refId}\` was not found.`);
    }
    return interaction.editReply({
      embeds: [buildApplyDetailEmbed(app)],
      components: buildApplyAlertButtons(app.id, app.status),
    });
  }

  // -------------------- /apply decide --------------------
  if (sub === 'decide') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const refId = interaction.options.getString('ref_id', true).trim().toUpperCase();
    const status = interaction.options.getString('status', true);
    const staffNote = interaction.options.getString('staff_note')?.trim() || '';
    const targetUser = interaction.options.getUser('user');
    const reviewer = formatUserLabel(interaction.user, interaction.member);

    const updated = await decideApplication(refId, {
      status,
      staffNote,
      reviewedBy: reviewer,
    });
    if (!updated) {
      return interaction.editReply(`Application \`${refId}\` was not found.`);
    }

    const sheetRes = await syncApplicationRow(updated);
    const emailRes = await triggerDecisionEmail(updated);

    logAudit(interaction, {
      action: `/apply decide — ${updated.id}`,
      category: updated.status === 'Approved' ? 'create' : updated.status === 'Rejected' ? 'danger' : 'warn',
      fields: [
        { name: 'Applicant', value: updated.answers.full_name || '—', inline: true },
        { name: 'Status', value: updated.status, inline: true },
        { name: 'Staff Note', value: staffNote || 'None', inline: false },
      ],
    });

    let dmNote = '';
    if (targetUser) {
      const sent = await sendDecisionDm(interaction.client, targetUser, updated);
      dmNote = sent
        ? `\n• **DM:** Sent decision to <@${targetUser.id}>.`
        : `\n• **DM:** Could not DM <@${targetUser.id}> (DMs may be closed).`;
    }

    const emailNote =
      updated.status === 'Pending'
        ? ''
        : `\n• **Email:** ${emailRes.sent ? 'Sent' : `Skipped (${emailRes.reason})`}`;

    return interaction.editReply({
      content: `Updated **${updated.id}** (${updated.answers.full_name || 'Applicant'}) to **${updated.status}** (by ${reviewer}).\n• **Google Sheet:** ${sheetRes.synced ? 'Synced' : `Skipped (${sheetRes.reason})`}${emailNote}${dmNote}`,
      embeds: [buildApplyAlertEmbed(updated)],
    });
  }

  // -------------------- /apply recruitment --------------------
  if (sub === 'recruitment') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const stateArg = interaction.options.getString('state', true);
    const closedMsg = interaction.options.getString('closed_message');
    const isOpen = stateArg === 'open';

    const state = await setRecruitmentState({
      isOpen,
      closedMessage: closedMsg !== null ? closedMsg.trim() : null,
    });

    logAudit(interaction, {
      action: '/apply recruitment',
      category: state.isOpen ? 'create' : 'warn',
      summary: `Recruitment set to **${state.isOpen ? 'OPEN' : 'CLOSED'}** on \`apply.vhkgfs.org\`.`,
    });

    return interaction.editReply(
      `Recruitment on \`apply.vhkgfs.org\` is now **${state.isOpen ? 'OPEN' : 'CLOSED'}**.${!state.isOpen ? `\nClosed message: *${state.closedMessage}*` : ''}`
    );
  }

  // -------------------- /apply sync-sheets --------------------
  if (sub === 'sync-sheets') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const allApps = await listApplications({ status: 'All', limit: 500 });
      const { count } = await syncAllApplications(allApps);
      logAudit(interaction, {
        action: '/apply sync-sheets',
        category: 'update',
        summary: `Synced **${count}** application row(s) to \`${config.apply.sheetsTabName}\`.`,
      });
      return interaction.editReply(
        `Applications Google Sheets sync complete — wrote **${count}** row(s) to tab \`${config.apply.sheetsTabName}\`.`
      );
    } catch (err) {
      return interaction.editReply(
        `Applications Google Sheets sync failed: \`${err.message}\``
      );
    }
  }
}

async function handleApplyButton(interaction) {
  const parts = interaction.customId.split(':');
  if (parts.length !== 3 || parts[0] !== 'apply_btn') return false;

  if (!isAdmin(interaction.member, config)) {
    await interaction.reply({
      content: 'Only **Admins** can review or decide applications.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (!isApplyReady()) {
    await interaction.reply({
      content: 'Apply MySQL database is not connected.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const [, action, appId] = parts;

  if (action === 'view') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const app = await getApplicationById(appId);
    if (!app) {
      await interaction.editReply(`Application \`${appId}\` was not found.`);
      return true;
    }
    await interaction.editReply({ embeds: [buildApplyDetailEmbed(app)] });
    return true;
  }

  const decision = QUICK_DECISIONS[action];
  if (!decision) return false;

  const modal = new ModalBuilder()
    .setCustomId(`apply_decide_modal:${action}:${appId}`)
    .setTitle(`${decision} — ${appId}`.slice(0, 45));

  const noteInput = new TextInputBuilder()
    .setCustomId('staff_note')
    .setLabel('Staff Note (optional, shown on status page)')
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1000)
    .setPlaceholder('Leave blank if no note needed...')
    .setRequired(false);

  modal.addComponents(new ActionRowBuilder().addComponents(noteInput));
  await interaction.showModal(modal);
  return true;
}

async function handleApplyModal(interaction) {
  const parts = interaction.customId.split(':');
  if (parts.length !== 3 || parts[0] !== 'apply_decide_modal') return false;

  if (!isAdmin(interaction.member, config)) {
    await interaction.reply({
      content: 'Only **Admins** can decide applications.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const [, action, appId] = parts;
  const status = QUICK_DECISIONS[action];
  const staffNote = interaction.fields.getTextInputValue('staff_note').trim();
  const reviewer = formatUserLabel(interaction.user, interaction.member);

  const updated = await decideApplication(appId, {
    status,
    staffNote,
    reviewedBy: reviewer,
  });

  if (!updated) {
    await interaction.editReply(`Application \`${appId}\` was not found.`);
    return true;
  }

  const sheetRes = await syncApplicationRow(updated);
  const emailRes = await triggerDecisionEmail(updated);

  // Update original alert card in place if present
  if (interaction.message?.edit) {
    await interaction.message
      .edit({
        embeds: [buildApplyAlertEmbed(updated)],
        components: buildApplyAlertButtons(updated.id, updated.status),
      })
      .catch(() => {});
  }

  logAudit(interaction, {
    action: `Application Decision (Button) — ${updated.id}`,
    category: updated.status === 'Approved' ? 'create' : 'danger',
    fields: [
      { name: 'Applicant', value: updated.answers.full_name || '—', inline: true },
      { name: 'Status', value: updated.status, inline: true },
      { name: 'Staff Note', value: staffNote || 'None', inline: false },
    ],
  });

  await interaction.editReply(
    `Updated **${updated.id}** to **${updated.status}** (by ${reviewer}).\n• **Google Sheet:** ${sheetRes.synced ? 'Synced' : `Skipped (${sheetRes.reason})`}\n• **Email:** ${emailRes.sent ? 'Sent' : `Skipped (${emailRes.reason})`}`
  );
  return true;
}

async function pollNewApplications(client) {
  if (isPolling || !isApplyReady() || !config.apply.logChannelId) return;
  isPolling = true;

  try {
    const notified = await getNotifiedIds();
    const recent = await listApplications({ status: 'All', limit: 30 });

    // First-time bootstrap: mark all existing applications as already seen so we don't spam old ones
    if (notified === null) {
      const seed = new Set(recent.map((a) => a.id));
      await saveNotifiedIds(seed);
      console.log(
        `Apply watcher initialized (seeded ${seed.size} existing application(s); only new submissions will alert).`
      );
      return;
    }

    const unseen = recent
      .filter((a) => a.status === 'Pending' && !notified.has(a.id))
      .reverse();

    if (unseen.length === 0) return;

    const channel = await client.channels.fetch(config.apply.logChannelId);
    if (!channel || !channel.isTextBased()) {
      console.warn(
        `APPLY_LOG_CHANNEL_ID (${config.apply.logChannelId}) is not a text-based channel.`
      );
      return;
    }

    for (const app of unseen) {
      await channel.send({
        embeds: [buildApplyAlertEmbed(app)],
        components: buildApplyAlertButtons(app.id, app.status),
      });
      await syncApplicationRow(app);
      notified.add(app.id);
      console.log(`Posted new application alert for ${app.id}.`);
    }

    await saveNotifiedIds(notified);
  } catch (err) {
    console.error(`Apply watcher poll error: ${err.message}`);
  } finally {
    isPolling = false;
  }
}

function startApplyWatcher(client) {
  stopApplyWatcher();
  if (!isApplyReady() || !config.apply.logChannelId) {
    if (isApplyReady() && !config.apply.logChannelId) {
      console.log(
        'Apply auto-alerts disabled (set APPLY_LOG_CHANNEL_ID to replace the Discord webhook).'
      );
    }
    return;
  }

  const intervalMs = config.apply.pollIntervalSeconds * 1000;
  initialWatchTimeout = setTimeout(() => pollNewApplications(client), 6000);
  watcherHandle = setInterval(() => pollNewApplications(client), intervalMs);

  console.log(
    `Apply watcher started (every ${config.apply.pollIntervalSeconds}s → channel ${config.apply.logChannelId}).`
  );
}

function stopApplyWatcher() {
  if (initialWatchTimeout) {
    clearTimeout(initialWatchTimeout);
    initialWatchTimeout = null;
  }
  if (watcherHandle) {
    clearInterval(watcherHandle);
    watcherHandle = null;
  }
}

module.exports = {
  buildApplyCommand,
  buildApplyAlertEmbed,
  handleApplyAutocomplete,
  handleApplyCommand,
  handleApplyButton,
  handleApplyModal,
  startApplyWatcher,
  stopApplyWatcher,
};
