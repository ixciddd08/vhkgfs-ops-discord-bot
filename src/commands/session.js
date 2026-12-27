const crypto = require('crypto');
const {
  SlashCommandBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AttachmentBuilder,
  MessageFlags,
} = require('discord.js');
const { config } = require('../config');
const {
  parseUtcDateTime,
  formatUtc,
  escapeCsvCell,
} = require('../utils/time');
const { isMentor, isAdmin, resolveMemberLabel } = require('../utils/permissions');
const {
  buildSessionEmbed,
  buildSessionListEmbed,
  buildStatsEmbed,
  buildDmEmbed,
} = require('../services/embeds');
const {
  notifyParticipants,
  sendUserDmOrFallback,
  upsertTrainingLogMessage,
  postThreadConfirmation,
  summarizeDelivery,
} = require('../services/notifications');
const {
  SHEET_HEADERS,
  sessionToRow,
  syncSessionRow,
  syncAllSessions,
} = require('../services/sheets');
const { logAudit } = require('../services/audit');

const PAGE_SIZE = 6;
const PAGINATION_TTL_MS = 30 * 60 * 1000;
const paginationState = new Map();

function cleanupPaginationState() {
  const now = Date.now();
  for (const [token, entry] of paginationState.entries()) {
    if (now - entry.createdAt > PAGINATION_TTL_MS) {
      paginationState.delete(token);
    }
  }
}

function createPaginationToken(state) {
  cleanupPaginationState();
  const token = crypto.randomBytes(5).toString('hex');
  paginationState.set(token, { ...state, createdAt: Date.now() });
  return token;
}

function buildPaginationRow(token, page, totalPages) {
  if (totalPages <= 1) return [];
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`session_page:${token}:${Math.max(1, page - 1)}`)
        .setLabel('Previous')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1),
      new ButtonBuilder()
        .setCustomId(`session_page:${token}:${Math.min(totalPages, page + 1)}`)
        .setLabel('Next')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages)
    ),
  ];
}

function buildSessionCommand() {
  return new SlashCommandBuilder()
    .setName('session')
    .setDescription('vHKGFS Training Session Tracker commands')
    .setDMPermission(false)

    // /session add
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('[Mentor] Schedule a new training session (UTC time)')
        .addUserOption((opt) =>
          opt
            .setName('trainee')
            .setDescription('Trainee Discord user')
            .setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('datetime')
            .setDescription('UTC date & time, e.g. 2026-12-26 13:00 or 2026-12-26 1300Z')
            .setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('topic')
            .setDescription('Training topic or syllabus module (autocomplete or custom)')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('aircraft')
            .setDescription('Aircraft / fleet type (optional, autocomplete or custom)')
            .setRequired(false)
            .setAutocomplete(true)
        )
        .addUserOption((opt) =>
          opt
            .setName('mentor')
            .setDescription('Assigned mentor (defaults to you)')
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('notes')
            .setDescription('Briefing notes, meeting room, or prep instructions')
            .setRequired(false)
        )
    )

    // /session edit
    .addSubcommand((sub) =>
      sub
        .setName('edit')
        .setDescription('[Mentor] Modify an existing scheduled training session')
        .addStringOption((opt) =>
          opt
            .setName('id')
            .setDescription('Session ID (e.g. TRN-0001)')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('datetime')
            .setDescription('New UTC date & time (e.g. 2026-12-27 14:00)')
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('topic')
            .setDescription('Updated topic / module')
            .setRequired(false)
            .setAutocomplete(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('aircraft')
            .setDescription('Updated aircraft / fleet')
            .setRequired(false)
            .setAutocomplete(true)
        )
        .addUserOption((opt) =>
          opt
            .setName('mentor')
            .setDescription('Reassign mentor')
            .setRequired(false)
        )
        .addUserOption((opt) =>
          opt
            .setName('trainee')
            .setDescription('Change trainee')
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('notes')
            .setDescription('Updated notes (type "clear" to remove notes)')
            .setRequired(false)
        )
    )

    // /session complete
    .addSubcommand((sub) =>
      sub
        .setName('complete')
        .setDescription('[Mentor] Complete a session and record the outcome & debrief')
        .addStringOption((opt) =>
          opt
            .setName('id')
            .setDescription('Session ID (e.g. TRN-0001)')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('outcome')
            .setDescription('Training session outcome')
            .setRequired(true)
            .addChoices(
              { name: 'Passed', value: 'Passed' },
              { name: 'Needs Practice', value: 'Needs Practice' },
              { name: 'No-Show', value: 'No-Show' }
            )
        )
        .addStringOption((opt) =>
          opt
            .setName('remarks')
            .setDescription('Trainee-visible debrief remarks')
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('staff_notes')
            .setDescription('Internal mentor/admin notes (NOT sent to trainee)')
            .setRequired(false)
        )
    )

    // /session cancel (soft-delete keeping full record)
    .addSubcommand((sub) =>
      sub
        .setName('cancel')
        .setDescription('[Mentor] Cancel a session (marks Cancelled & keeps record)')
        .addStringOption((opt) =>
          opt
            .setName('id')
            .setDescription('Session ID (e.g. TRN-0001)')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('reason')
            .setDescription('Reason for cancellation')
            .setRequired(false)
        )
    )

    // /session list (upcoming scheduled sessions)
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('[Mentor] List upcoming scheduled training sessions')
        .addUserOption((opt) =>
          opt
            .setName('trainee')
            .setDescription('Filter by trainee')
            .setRequired(false)
        )
        .addUserOption((opt) =>
          opt
            .setName('mentor')
            .setDescription('Filter by mentor')
            .setRequired(false)
        )
    )

    // /session all (full admin/mentor log browser with pagination)
    .addSubcommand((sub) =>
      sub
        .setName('all')
        .setDescription('[Mentor/Admin] Browse the entire training record with filters')
        .addStringOption((opt) =>
          opt
            .setName('status')
            .setDescription('Filter by status')
            .setRequired(false)
            .addChoices(
              { name: 'All Statuses', value: 'All' },
              { name: 'Scheduled', value: 'Scheduled' },
              { name: 'Passed', value: 'Passed' },
              { name: 'Needs Practice', value: 'Needs Practice' },
              { name: 'No-Show', value: 'No-Show' },
              { name: 'Cancelled', value: 'Cancelled' }
            )
        )
        .addUserOption((opt) =>
          opt
            .setName('trainee')
            .setDescription('Filter by trainee')
            .setRequired(false)
        )
        .addUserOption((opt) =>
          opt
            .setName('mentor')
            .setDescription('Filter by mentor')
            .setRequired(false)
        )
    )

    // /session view
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('View full details of a training session')
        .addStringOption((opt) =>
          opt
            .setName('id')
            .setDescription('Session ID (e.g. TRN-0001)')
            .setRequired(true)
            .setAutocomplete(true)
        )
    )

    // /session history
    .addSubcommand((sub) =>
      sub
        .setName('history')
        .setDescription('[Mentor] View full training history for a trainee')
        .addUserOption((opt) =>
          opt
            .setName('trainee')
            .setDescription('Trainee to inspect')
            .setRequired(true)
        )
    )

    // /session mine
    .addSubcommand((sub) =>
      sub
        .setName('mine')
        .setDescription('View your own upcoming and past training sessions')
    )

    // /session stats
    .addSubcommand((sub) =>
      sub
        .setName('stats')
        .setDescription('[Mentor/Admin] View training summary metrics & overdue sessions')
    )

    // /session export
    .addSubcommand((sub) =>
      sub
        .setName('export')
        .setDescription('[Admin] Export training records as a CSV file')
        .addStringOption((opt) =>
          opt
            .setName('status')
            .setDescription('Optional status filter')
            .setRequired(false)
            .addChoices(
              { name: 'All Statuses', value: 'All' },
              { name: 'Scheduled', value: 'Scheduled' },
              { name: 'Passed', value: 'Passed' },
              { name: 'Needs Practice', value: 'Needs Practice' },
              { name: 'No-Show', value: 'No-Show' },
              { name: 'Cancelled', value: 'Cancelled' }
            )
        )
    )

    // /session sync-sheets
    .addSubcommand((sub) =>
      sub
        .setName('sync-sheets')
        .setDescription('[Admin] Re-sync all MySQL training records to Google Sheets')
    );
}

function denyMessage(roleLabel) {
  return `You do not have permission to use this command. Required: **${roleLabel}** role.`;
}

async function handleAutocomplete(interaction, db) {
  const focused = interaction.options.getFocused(true);
  const sub = interaction.options.getSubcommand(false);
  const query = String(focused.value || '').trim();
  const queryLower = query.toLowerCase();

  if (focused.name === 'topic') {
    const matches = config.presets.topics
      .filter((t) => t.toLowerCase().includes(queryLower))
      .slice(0, 24);
    const choices = matches.map((t) => ({
      name: t.slice(0, 100),
      value: t.slice(0, 100),
    }));
    if (query && !matches.some((m) => m.toLowerCase() === queryLower)) {
      choices.unshift({
        name: `Custom: ${query}`.slice(0, 100),
        value: query.slice(0, 100),
      });
    }
    return interaction.respond(choices.slice(0, 25));
  }

  if (focused.name === 'aircraft') {
    const matches = config.presets.aircraft
      .filter((a) => a.toLowerCase().includes(queryLower))
      .slice(0, 24);
    const choices = matches.map((a) => ({
      name: a.slice(0, 100),
      value: a.slice(0, 100),
    }));
    if (query && !matches.some((m) => m.toLowerCase() === queryLower)) {
      choices.unshift({
        name: `Custom: ${query}`.slice(0, 100),
        value: query.slice(0, 100),
      });
    }
    return interaction.respond(choices.slice(0, 25));
  }

  if (focused.name === 'id') {
    const onlyScheduled = ['edit', 'complete', 'cancel'].includes(sub);
    try {
      const sessions = await db.searchSessionsForAutocomplete(
        interaction.guildId,
        query,
        { onlyScheduled }
      );
      const memberIsMentor = isMentor(interaction.member, config);
      const visible = memberIsMentor
        ? sessions
        : sessions.filter(
            (s) =>
              s.trainee_id === interaction.user.id ||
              s.mentor_id === interaction.user.id
          );

      const choices = visible.slice(0, 25).map((s) => {
        const label = `${s.session_code} [${s.status}] • ${s.trainee_tag} • ${s.topic}`;
        return {
          name: label.slice(0, 100),
          value: s.session_code,
        };
      });
      return interaction.respond(choices);
    } catch (err) {
      console.error('Autocomplete error for session id:', err.message);
      return interaction.respond([]);
    }
  }

  return interaction.respond([]);
}

async function handlePaginationButton(interaction, db) {
  const parts = interaction.customId.split(':');
  if (parts.length !== 3 || parts[0] !== 'session_page') return false;

  const token = parts[1];
  const targetPage = Number.parseInt(parts[2], 10) || 1;
  const state = paginationState.get(token);

  if (!state) {
    await interaction.reply({
      content: 'This list has expired. Please run the command again.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (
    interaction.user.id !== state.ownerId &&
    !isMentor(interaction.member, config)
  ) {
    await interaction.reply({
      content: 'Only the user who ran this command (or a Mentor/Admin) can change pages.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  await interaction.deferUpdate();

  const result = await db.listSessions({
    guildId: interaction.guildId,
    status: state.status,
    traineeId: state.traineeId,
    mentorId: state.mentorId,
    upcomingOnly: state.upcomingOnly,
    order: state.order,
    page: targetPage,
    pageSize: PAGE_SIZE,
  });

  const embed = buildSessionListEmbed({
    title: state.title,
    rows: result.rows,
    page: result.page,
    totalPages: result.totalPages,
    total: result.total,
    filterSummary: state.filterSummary,
  });

  await interaction.editReply({
    embeds: [embed],
    components: buildPaginationRow(token, result.page, result.totalPages),
  });

  return true;
}

async function handleSessionCommand(interaction, db) {
  const sub = interaction.options.getSubcommand();
  const member = interaction.member;
  const callerIsMentor = isMentor(member, config);
  const callerIsAdmin = isAdmin(member, config);

  const mentorOnlySubs = [
    'add',
    'edit',
    'complete',
    'cancel',
    'list',
    'all',
    'history',
    'stats',
  ];
  const adminOnlySubs = ['export', 'sync-sheets'];

  if (adminOnlySubs.includes(sub) && !callerIsAdmin) {
    return interaction.reply({
      content: denyMessage('Admin'),
      flags: MessageFlags.Ephemeral,
    });
  }

  if (mentorOnlySubs.includes(sub) && !callerIsMentor) {
    return interaction.reply({
      content: denyMessage('Mentor / Training Staff'),
      flags: MessageFlags.Ephemeral,
    });
  }

  // -------------------- /session add --------------------
  if (sub === 'add') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const trainee = interaction.options.getUser('trainee', true);
    const rawDateTime = interaction.options.getString('datetime', true);
    const topic = interaction.options.getString('topic', true).trim();
    const aircraft = interaction.options.getString('aircraft')?.trim() || null;
    const mentor = interaction.options.getUser('mentor') || interaction.user;
    const notes = interaction.options.getString('notes')?.trim() || null;

    let scheduledDate;
    try {
      scheduledDate = parseUtcDateTime(rawDateTime);
    } catch (err) {
      return interaction.editReply(`Could not parse UTC date/time: ${err.message}`);
    }

    const inThread = Boolean(interaction.channel?.isThread?.());
    const forumThreadId = inThread ? interaction.channel.id : null;
    const forumThreadUrl = inThread ? interaction.channel.url : null;

    const [traineeLabel, mentorLabel, callerLabel] = await Promise.all([
      resolveMemberLabel(interaction, trainee, 'trainee'),
      resolveMemberLabel(interaction, mentor, interaction.options.getUser('mentor') ? 'mentor' : null),
      resolveMemberLabel(interaction, interaction.user),
    ]);

    const session = await db.createSession({
      guildId: interaction.guildId,
      traineeId: trainee.id,
      traineeTag: traineeLabel,
      mentorId: mentor.id,
      mentorTag: mentorLabel,
      scheduledDate,
      topic,
      aircraft,
      notes,
      forumThreadId,
      forumThreadUrl,
      createdById: interaction.user.id,
      createdByTag: callerLabel,
    });

    const [logRes, dmRes, sheetRes] = await Promise.all([
      upsertTrainingLogMessage(interaction.client, session, db),
      notifyParticipants(interaction.client, { session, type: 'scheduled' }),
      syncSessionRow(session),
    ]);

    if (inThread) {
      await postThreadConfirmation(interaction.channel, session);
    }

    logAudit(interaction, {
      action: `/session add — ${session.session_code}`,
      category: 'create',
      fields: [
        { name: 'Trainee', value: `${session.trainee_tag} (<@${trainee.id}>)`, inline: true },
        { name: 'Mentor', value: `${session.mentor_tag} (<@${mentor.id}>)`, inline: true },
        { name: 'Time (UTC)', value: formatUtc(scheduledDate), inline: true },
        { name: 'Topic', value: topic, inline: false },
      ],
    });

    const statusLines = [
      `Scheduled **${session.session_code}** for <@${trainee.id}> with <@${mentor.id}> on **${formatUtc(scheduledDate)}**.`,
      `• **DMs:** ${summarizeDelivery(dmRes)}`,
      `• **#training-log:** ${logRes.posted ? 'Posted' : `Skipped (${logRes.reason})`}`,
      `• **Google Sheets:** ${sheetRes.synced ? 'Synced' : `Skipped (${sheetRes.reason})`}`,
    ];

    if (scheduledDate.getTime() < Date.now()) {
      statusLines.push(
        `• *Note: Scheduled time is in the past, so pre-session reminders were skipped.*`
      );
    }

    return interaction.editReply({ content: statusLines.join('\n') });
  }

  // -------------------- /session edit --------------------
  if (sub === 'edit') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const idInput = interaction.options.getString('id', true);
    const existing = await db.getSessionByIdentifier(idInput, interaction.guildId);
    if (!existing) {
      return interaction.editReply(`Session \`${idInput}\` was not found.`);
    }

    const rawDateTime = interaction.options.getString('datetime');
    const topic = interaction.options.getString('topic')?.trim();
    const aircraft = interaction.options.getString('aircraft')?.trim();
    const mentor = interaction.options.getUser('mentor');
    const trainee = interaction.options.getUser('trainee');
    const notesRaw = interaction.options.getString('notes');

    const callerLabel = await resolveMemberLabel(interaction, interaction.user);
    const updates = {
      updatedById: interaction.user.id,
      updatedByTag: callerLabel,
    };
    const changes = [];

    if (rawDateTime) {
      try {
        const parsed = parseUtcDateTime(rawDateTime);
        updates.scheduledDate = parsed;
        changes.push(
          `• **Time:** \`${formatUtc(existing.scheduled_date)}\` → \`${formatUtc(parsed)}\``
        );
      } catch (err) {
        return interaction.editReply(`Could not parse UTC date/time: ${err.message}`);
      }
    }

    if (topic) {
      updates.topic = topic;
      changes.push(`• **Topic:** ${topic}`);
    }
    if (aircraft) {
      updates.aircraft = aircraft.toLowerCase() === 'clear' ? null : aircraft;
      changes.push(`• **Aircraft:** ${updates.aircraft || 'Cleared'}`);
    }
    if (mentor) {
      updates.mentorId = mentor.id;
      updates.mentorTag = await resolveMemberLabel(interaction, mentor, 'mentor');
      changes.push(`• **Mentor:** <@${mentor.id}>`);
    }
    if (trainee) {
      updates.traineeId = trainee.id;
      updates.traineeTag = await resolveMemberLabel(interaction, trainee, 'trainee');
      changes.push(`• **Trainee:** <@${trainee.id}>`);
    }
    if (notesRaw !== null) {
      const trimmed = notesRaw.trim();
      updates.notes = trimmed.toLowerCase() === 'clear' ? null : trimmed;
      changes.push(`• **Notes:** ${updates.notes ? 'Updated' : 'Cleared'}`);
    }

    if (changes.length === 0) {
      return interaction.editReply(
        'Provide at least one field to update (`datetime`, `topic`, `aircraft`, `mentor`, `trainee`, or `notes`).'
      );
    }

    const updated = await db.updateSession(existing.id, updates);

    const [logRes, dmRes, sheetRes] = await Promise.all([
      upsertTrainingLogMessage(interaction.client, updated, db),
      notifyParticipants(interaction.client, {
        session: updated,
        type: 'updated',
        extra: { changesSummary: changes.join('\n') },
      }),
      syncSessionRow(updated),
    ]);

    logAudit(interaction, {
      action: `/session edit — ${updated.session_code}`,
      category: 'update',
      summary: changes.join('\n'),
    });

    return interaction.editReply({
      content: [
        `Updated **${updated.session_code}**:`,
        ...changes,
        `• **DMs:** ${summarizeDelivery(dmRes)}`,
        `• **#training-log:** ${logRes.posted ? `Updated (${logRes.action})` : `Skipped (${logRes.reason})`}`,
        `• **Google Sheets:** ${sheetRes.synced ? 'Synced' : `Skipped (${sheetRes.reason})`}`,
      ].join('\n'),
    });
  }

  // -------------------- /session complete --------------------
  if (sub === 'complete') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const idInput = interaction.options.getString('id', true);
    const outcome = interaction.options.getString('outcome', true);
    const remarks = interaction.options.getString('remarks')?.trim() || null;
    const staffNotes = interaction.options.getString('staff_notes')?.trim() || null;

    const existing = await db.getSessionByIdentifier(idInput, interaction.guildId);
    if (!existing) {
      return interaction.editReply(`Session \`${idInput}\` was not found.`);
    }

    if (existing.status === 'Cancelled') {
      return interaction.editReply(
        `Session **${existing.session_code}** is already **Cancelled** and cannot be marked complete.`
      );
    }

    const callerLabel = await resolveMemberLabel(interaction, interaction.user);
    const completed = await db.completeSession(existing.id, {
      status: outcome,
      remarks,
      staffNotes,
      updatedById: interaction.user.id,
      updatedByTag: callerLabel,
    });

    const tasks = [
      upsertTrainingLogMessage(interaction.client, completed, db),
      syncSessionRow(completed),
    ];

    if (config.reminders.dmTraineeOnComplete) {
      const debriefEmbed = buildDmEmbed({ type: 'debrief', session: completed });
      tasks.push(
        sendUserDmOrFallback(interaction.client, {
          userId: completed.trainee_id,
          embed: debriefEmbed,
          session: completed,
        })
      );
    }

    const [logRes, sheetRes, dmRes] = await Promise.all(tasks);

    logAudit(interaction, {
      action: `/session complete — ${completed.session_code}`,
      category: completed.status === 'Passed' ? 'create' : 'warn',
      fields: [
        { name: 'Outcome', value: completed.status, inline: true },
        { name: 'Trainee', value: completed.trainee_tag, inline: true },
        { name: 'Topic', value: completed.topic, inline: true },
      ],
    });

    const lines = [
      `Completed **${completed.session_code}** as **${completed.status}**.`,
      `• **#training-log:** ${logRes.posted ? `Updated (${logRes.action})` : `Skipped (${logRes.reason})`}`,
      `• **Google Sheets:** ${sheetRes.synced ? 'Synced' : `Skipped (${sheetRes.reason})`}`,
    ];
    if (dmRes) {
      lines.push(`• **Trainee Debrief DM:** ${summarizeDelivery([dmRes])}`);
    }

    return interaction.editReply({ content: lines.join('\n') });
  }

  // -------------------- /session cancel --------------------
  if (sub === 'cancel') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const idInput = interaction.options.getString('id', true);
    const reason = interaction.options.getString('reason')?.trim() || null;

    const existing = await db.getSessionByIdentifier(idInput, interaction.guildId);
    if (!existing) {
      return interaction.editReply(`Session \`${idInput}\` was not found.`);
    }

    if (existing.status === 'Cancelled') {
      return interaction.editReply(
        `Session **${existing.session_code}** is already **Cancelled**.`
      );
    }

    const callerLabel = await resolveMemberLabel(interaction, interaction.user);
    const cancelled = await db.cancelSession(existing.id, {
      cancelReason: reason,
      updatedById: interaction.user.id,
      updatedByTag: callerLabel,
    });

    const [logRes, dmRes, sheetRes] = await Promise.all([
      upsertTrainingLogMessage(interaction.client, cancelled, db),
      notifyParticipants(interaction.client, {
        session: cancelled,
        type: 'cancelled',
      }),
      syncSessionRow(cancelled),
    ]);

    logAudit(interaction, {
      action: `/session cancel — ${cancelled.session_code}`,
      category: 'danger',
      fields: [
        { name: 'Trainee', value: cancelled.trainee_tag, inline: true },
        { name: 'Mentor', value: cancelled.mentor_tag, inline: true },
        { name: 'Reason', value: reason || 'Not provided', inline: false },
      ],
    });

    return interaction.editReply({
      content: [
        `Marked **${cancelled.session_code}** as **Cancelled** (record preserved).`,
        `• **DMs:** ${summarizeDelivery(dmRes)}`,
        `• **#training-log:** ${logRes.posted ? `Updated (${logRes.action})` : `Skipped (${logRes.reason})`}`,
        `• **Google Sheets:** ${sheetRes.synced ? 'Synced' : `Skipped (${sheetRes.reason})`}`,
      ].join('\n'),
    });
  }

  // -------------------- /session view --------------------
  if (sub === 'view') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const idInput = interaction.options.getString('id', true);
    const session = await db.getSessionByIdentifier(idInput, interaction.guildId);
    if (!session) {
      return interaction.editReply(`Session \`${idInput}\` was not found.`);
    }

    const isParticipant =
      session.trainee_id === interaction.user.id ||
      session.mentor_id === interaction.user.id;

    if (!callerIsMentor && !isParticipant) {
      return interaction.editReply(
        'You can only view your own training sessions.'
      );
    }

    const embed = buildSessionEmbed(session, {
      includeStaffNotes: callerIsMentor,
      titlePrefix: 'Session Record ',
    });

    return interaction.editReply({ embeds: [embed] });
  }

  // -------------------- /session list | all | history | mine --------------------
  if (['list', 'all', 'history', 'mine'].includes(sub)) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let status = 'All';
    let traineeId = null;
    let mentorId = null;
    let upcomingOnly = false;
    let order = 'DESC';
    let title = 'Training Sessions';
    const filterParts = [];

    if (sub === 'list') {
      const trainee = interaction.options.getUser('trainee');
      const mentor = interaction.options.getUser('mentor');
      upcomingOnly = true;
      order = 'ASC';
      title = 'Upcoming Scheduled Training Sessions';
      if (trainee) {
        traineeId = trainee.id;
        filterParts.push(`Trainee: <@${trainee.id}>`);
      }
      if (mentor) {
        mentorId = mentor.id;
        filterParts.push(`Mentor: <@${mentor.id}>`);
      }
    } else if (sub === 'all') {
      status = interaction.options.getString('status') || 'All';
      const trainee = interaction.options.getUser('trainee');
      const mentor = interaction.options.getUser('mentor');
      title = 'All vHKGFS Training Records';
      if (status !== 'All') filterParts.push(`Status: **${status}**`);
      if (trainee) {
        traineeId = trainee.id;
        filterParts.push(`Trainee: <@${trainee.id}>`);
      }
      if (mentor) {
        mentorId = mentor.id;
        filterParts.push(`Mentor: <@${mentor.id}>`);
      }
    } else if (sub === 'history') {
      const trainee = interaction.options.getUser('trainee', true);
      traineeId = trainee.id;
      const traineeLabel = await resolveMemberLabel(interaction, trainee, 'trainee');
      title = `Training History — ${traineeLabel}`;
      filterParts.push(`Trainee: <@${trainee.id}>`);
    } else if (sub === 'mine') {
      traineeId = interaction.user.id;
      title = 'My Training Sessions';
      filterParts.push(`Trainee: <@${interaction.user.id}>`);
    }

    const filterSummary = filterParts.join(' • ');
    const result = await db.listSessions({
      guildId: interaction.guildId,
      status,
      traineeId,
      mentorId,
      upcomingOnly,
      order,
      page: 1,
      pageSize: PAGE_SIZE,
    });

    const token = createPaginationToken({
      ownerId: interaction.user.id,
      title,
      status,
      traineeId,
      mentorId,
      upcomingOnly,
      order,
      filterSummary,
    });

    const embed = buildSessionListEmbed({
      title,
      rows: result.rows,
      page: result.page,
      totalPages: result.totalPages,
      total: result.total,
      filterSummary,
    });

    return interaction.editReply({
      embeds: [embed],
      components: buildPaginationRow(token, result.page, result.totalPages),
    });
  }

  // -------------------- /session stats --------------------
  if (sub === 'stats') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const stats = await db.getStats(interaction.guildId);
    return interaction.editReply({ embeds: [buildStatsEmbed(stats)] });
  }

  // -------------------- /session export --------------------
  if (sub === 'export') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const statusFilter = interaction.options.getString('status') || 'All';
    const allSessions = await db.getAllSessions(interaction.guildId);
    const filtered =
      statusFilter === 'All'
        ? allSessions
        : allSessions.filter((s) => s.status === statusFilter);

    const csvLines = [
      SHEET_HEADERS.map(escapeCsvCell).join(','),
      ...filtered.map((s) => sessionToRow(s).map(escapeCsvCell).join(',')),
    ];

    const buffer = Buffer.from('\uFEFF' + csvLines.join('\r\n'), 'utf8');
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `vhkgfs-training-records-${dateStamp}.csv`;

    const attachment = new AttachmentBuilder(buffer, { name: filename });
    logAudit(interaction, {
      action: '/session export',
      category: 'neutral',
      summary: `Exported **${filtered.length}** training record(s) (filter: **${statusFilter}**).`,
    });
    return interaction.editReply({
      content: `Exported **${filtered.length}** training record(s) (Filter: **${statusFilter}**).`,
      files: [attachment],
    });
  }

  // -------------------- /session sync-sheets --------------------
  if (sub === 'sync-sheets') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const allSessions = await db.getAllSessions(interaction.guildId);
      const { count } = await syncAllSessions(allSessions);
      logAudit(interaction, {
        action: '/session sync-sheets',
        category: 'update',
        summary: `Re-synced **${count}** training record(s) to Google Sheets.`,
      });
      return interaction.editReply(
        `Google Sheets full sync complete — wrote **${count}** training session row(s) to tab \`${config.sheets.tabName}\`.`
      );
    } catch (err) {
      return interaction.editReply(
        `Google Sheets sync failed: \`${err.message}\``
      );
    }
  }
}

const QUICK_OUTCOME_MAP = {
  passed: 'Passed',
  practice: 'Needs Practice',
  noshow: 'No-Show',
};

async function handleSessionRsvpButton(interaction, db) {
  const parts = interaction.customId.split(':');
  if (parts.length !== 3 || parts[0] !== 'session_rsvp') return false;

  const [, action, rawId] = parts;
  const sessionId = Number.parseInt(rawId, 10);
  if (!Number.isFinite(sessionId)) return true;

  const session = await db.getSessionById(sessionId);
  if (!session) {
    await interaction.reply({
      content: 'This training session could not be found.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (session.status !== 'Scheduled') {
    await interaction.reply({
      content: `Session **${session.session_code}** is already **${session.status}**.`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const userId = interaction.user.id;
  const isTrainee = userId === session.trainee_id;
  const isAssignedMentor = userId === session.mentor_id;

  if (!isTrainee && !isAssignedMentor) {
    await interaction.reply({
      content: 'Only the assigned Trainee or Mentor for this session can use these buttons.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const actorLabel = isTrainee ? session.trainee_tag : session.mentor_tag;
  const statusText =
    action === 'ready'
      ? '**confirmed Ready**'
      : 'reported **Running Late (+10 minutes)**';
  const otherUserId = isTrainee ? session.mentor_id : session.trainee_id;
  const roleLabel = isTrainee ? 'Trainee' : 'Mentor';

  const noticeEmbed = {
    color: action === 'ready' ? 0x16a34a : 0xd97706,
    title:
      action === 'ready'
        ? `Attendance Confirmed — ${session.session_code}`
        : `Running Late Notice — ${session.session_code}`,
    description: `${roleLabel} **${actorLabel}** (<@${userId}>) ${statusText} for session **${session.session_code}** (*${session.topic}*).`,
    timestamp: new Date().toISOString(),
  };

  const notifyTasks = [];
  if (otherUserId && otherUserId !== userId) {
    notifyTasks.push(
      sendUserDmOrFallback(interaction.client, {
        userId: otherUserId,
        embed: noticeEmbed,
        session,
        skipFallbackChannel: true,
      })
    );
  }
  if (config.discord.reminderChannelId || config.discord.reminderFallbackChannelId) {
    const chId =
      config.discord.reminderChannelId || config.discord.reminderFallbackChannelId;
    notifyTasks.push(
      interaction.client.channels
        .fetch(chId)
        .then((ch) =>
          ch && ch.isTextBased()
            ? ch.send({
                content: otherUserId ? `<@${otherUserId}>` : undefined,
                embeds: [noticeEmbed],
              })
            : null
        )
        .catch(() => null)
    );
  }

  await interaction.reply({
    content:
      action === 'ready'
        ? `Got it! We've let the other party know you are **Ready** for **${session.session_code}**.`
        : `Noted! We've let the other party know you are **Running Late (+10m)** for **${session.session_code}**.`,
    flags: MessageFlags.Ephemeral,
  });

  await Promise.all(notifyTasks);
  return true;
}

async function handleSessionQuickCompleteButton(interaction, db) {
  const parts = interaction.customId.split(':');
  if (parts.length !== 3 || parts[0] !== 'session_quick') return false;

  const [, outcomeKey, rawId] = parts;
  const outcome = QUICK_OUTCOME_MAP[outcomeKey];
  const sessionId = Number.parseInt(rawId, 10);
  if (!outcome || !Number.isFinite(sessionId)) return true;

  const session = await db.getSessionById(sessionId);
  if (!session) {
    await interaction.reply({
      content: 'This training session could not be found.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const isAssignedMentor = interaction.user.id === session.mentor_id;
  if (!isAssignedMentor && !isMentor(interaction.member, config)) {
    await interaction.reply({
      content: 'Only the assigned Mentor (or Training Staff) can close out this session.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (session.status !== 'Scheduled') {
    await interaction.reply({
      content: `Session **${session.session_code}** is already closed as **${session.status}**.`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const modal = new ModalBuilder()
    .setCustomId(`session_quick_modal:${outcomeKey}:${sessionId}`)
    .setTitle(`Close ${session.session_code} — ${outcome}`.slice(0, 45));

  const remarksInput = new TextInputBuilder()
    .setCustomId('remarks')
    .setLabel('Debrief Remarks (optional, sent to trainee)')
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1000)
    .setPlaceholder('Leave blank if no remarks needed...')
    .setRequired(false);

  const staffNotesInput = new TextInputBuilder()
    .setCustomId('staff_notes')
    .setLabel('Internal Staff Notes (optional, private)')
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1000)
    .setPlaceholder('Mentor/Admin-only notes...')
    .setRequired(false);

  modal.addComponents(
    new ActionRowBuilder().addComponents(remarksInput),
    new ActionRowBuilder().addComponents(staffNotesInput)
  );

  await interaction.showModal(modal);
  return true;
}

async function handleSessionQuickCompleteModal(interaction, db) {
  const parts = interaction.customId.split(':');
  if (parts.length !== 3 || parts[0] !== 'session_quick_modal') return false;

  const [, outcomeKey, rawId] = parts;
  const outcome = QUICK_OUTCOME_MAP[outcomeKey];
  const sessionId = Number.parseInt(rawId, 10);
  if (!outcome || !Number.isFinite(sessionId)) return true;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const existing = await db.getSessionById(sessionId);
  if (!existing) {
    await interaction.editReply('This training session could not be found.');
    return true;
  }

  if (existing.status !== 'Scheduled') {
    await interaction.editReply(
      `Session **${existing.session_code}** is already **${existing.status}**.`
    );
    return true;
  }

  const remarks = interaction.fields.getTextInputValue('remarks').trim() || null;
  const staffNotes =
    interaction.fields.getTextInputValue('staff_notes').trim() || null;
  const callerLabel = await resolveMemberLabel(interaction, interaction.user);

  const completed = await db.completeSession(existing.id, {
    status: outcome,
    remarks,
    staffNotes,
    updatedById: interaction.user.id,
    updatedByTag: callerLabel,
  });

  const tasks = [
    upsertTrainingLogMessage(interaction.client, completed, db),
    syncSessionRow(completed),
  ];

  if (config.reminders.dmTraineeOnComplete) {
    const debriefEmbed = buildDmEmbed({ type: 'debrief', session: completed });
    tasks.push(
      sendUserDmOrFallback(interaction.client, {
        userId: completed.trainee_id,
        embed: debriefEmbed,
        session: completed,
      })
    );
  }

  const [logRes, sheetRes, dmRes] = await Promise.all(tasks);

  // Best-effort disable buttons on the original nudge DM
  if (interaction.message?.edit) {
    await interaction.message.edit({ components: [] }).catch(() => {});
  }

  logAudit(interaction, {
    action: `Quick Complete (Nudge) — ${completed.session_code}`,
    category: completed.status === 'Passed' ? 'create' : 'warn',
    fields: [
      { name: 'Outcome', value: completed.status, inline: true },
      { name: 'Trainee', value: completed.trainee_tag, inline: true },
    ],
  });

  const lines = [
    `Closed **${completed.session_code}** as **${completed.status}**.`,
    `• **#training-log:** ${logRes.posted ? `Updated (${logRes.action})` : `Skipped (${logRes.reason})`}`,
    `• **Google Sheets:** ${sheetRes.synced ? 'Synced' : `Skipped (${sheetRes.reason})`}`,
  ];
  if (dmRes) {
    lines.push(`• **Trainee Debrief DM:** ${summarizeDelivery([dmRes])}`);
  }

  await interaction.editReply({ content: lines.join('\n') });
  return true;
}

module.exports = {
  buildSessionCommand,
  handleAutocomplete,
  handlePaginationButton,
  handleSessionRsvpButton,
  handleSessionQuickCompleteButton,
  handleSessionQuickCompleteModal,
  handleSessionCommand,
};
