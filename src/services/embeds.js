const { EmbedBuilder } = require('discord.js');
const {
  formatUtc,
  toUnixSeconds,
  formatDiscordFullAndRelative,
} = require('../utils/time');

const STATUS_STYLE = {
  Scheduled: { color: 0x1d6fd8, badge: 'Scheduled' },
  Passed: { color: 0x16a34a, badge: 'Passed' },
  'Needs Practice': { color: 0xd97706, badge: 'Needs Practice' },
  'No-Show': { color: 0xea580c, badge: 'No-Show' },
  Cancelled: { color: 0x991b1b, badge: 'Cancelled' },
};

function getStatusStyle(status) {
  return STATUS_STYLE[status] || { color: 0x475569, badge: status || 'Unknown' };
}

function truncate(str, maxLen = 1000) {
  if (!str) return '';
  const s = String(str);
  return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s;
}

function buildSessionEmbed(session, { includeStaffNotes = false, titlePrefix = '' } = {}) {
  const style = getStatusStyle(session.status);
  const title = `${titlePrefix}${session.session_code} • ${style.badge}`;

  const embed = new EmbedBuilder()
    .setColor(style.color)
    .setTitle(title)
    .addFields(
      {
        name: 'Trainee',
        value: `<@${session.trainee_id}>\n\`${session.trainee_tag}\``,
        inline: true,
      },
      {
        name: 'Mentor',
        value: `<@${session.mentor_id}>\n\`${session.mentor_tag}\``,
        inline: true,
      },
      {
        name: 'Status',
        value: `**${style.badge}**`,
        inline: true,
      },
      {
        name: 'Scheduled Time (UTC & Local)',
        value: formatDiscordFullAndRelative(session.scheduled_date || session.scheduled_at),
        inline: false,
      },
      {
        name: 'Topic / Module',
        value: truncate(session.topic, 1024),
        inline: true,
      },
      {
        name: 'Aircraft / Fleet',
        value: session.aircraft ? truncate(session.aircraft, 256) : 'Not specified',
        inline: true,
      }
    )
    .setFooter({
      text: `vHKGFS Training Log • Updated by ${session.updated_by_tag || session.created_by_tag}`,
    })
    .setTimestamp(session.updated_date || session.created_date || new Date());

  if (session.notes) {
    embed.addFields({
      name: 'Session Notes',
      value: truncate(session.notes, 1024),
      inline: false,
    });
  }

  if (session.forum_thread_url) {
    embed.addFields({
      name: 'Request Thread',
      value: `[Open Discord Forum Thread](${session.forum_thread_url})`,
      inline: false,
    });
  }

  if (session.remarks) {
    embed.addFields({
      name: 'Debrief Remarks',
      value: truncate(session.remarks, 1024),
      inline: false,
    });
  }

  if (includeStaffNotes && session.staff_notes) {
    embed.addFields({
      name: 'Internal Staff Notes (Mentor/Admin Only)',
      value: truncate(session.staff_notes, 1024),
      inline: false,
    });
  }

  if (session.status === 'Cancelled' && session.cancel_reason) {
    embed.addFields({
      name: 'Cancellation Reason',
      value: truncate(session.cancel_reason, 1024),
      inline: false,
    });
  }

  if (session.completed_at) {
    const label = session.status === 'Cancelled' ? 'Cancelled At' : 'Completed At';
    const unix = toUnixSeconds(session.completed_date || session.completed_at);
    embed.addFields({
      name: label,
      value: `${formatUtc(session.completed_date || session.completed_at)} (<t:${unix}:R>)`,
      inline: false,
    });
  }

  return embed;
}

function buildTrainingLogEmbed(session) {
  return buildSessionEmbed(session, {
    includeStaffNotes: false,
    titlePrefix: 'Training Session ',
  });
}

function buildDmEmbed({ type, session, extra = {} }) {
  const unix = toUnixSeconds(session.scheduled_date || session.scheduled_at);
  const utcStr = formatUtc(session.scheduled_date || session.scheduled_at);

  const baseFields = [
    { name: 'Session ID', value: `\`${session.session_code}\``, inline: true },
    { name: 'Trainee', value: `<@${session.trainee_id}>`, inline: true },
    { name: 'Mentor', value: `<@${session.mentor_id}>`, inline: true },
    {
      name: 'Date & Time',
      value: `**${utcStr}**\n<t:${unix}:F> (<t:${unix}:R>)`,
      inline: false,
    },
    { name: 'Topic / Module', value: truncate(session.topic, 1024), inline: true },
    {
      name: 'Aircraft',
      value: session.aircraft ? truncate(session.aircraft, 256) : 'Not specified',
      inline: true,
    },
  ];

  if (session.notes) {
    baseFields.push({
      name: 'Notes',
      value: truncate(session.notes, 1024),
      inline: false,
    });
  }

  if (session.forum_thread_url) {
    baseFields.push({
      name: 'Request Thread',
      value: `[Jump to Forum Thread](${session.forum_thread_url})`,
      inline: false,
    });
  }

  if (type === 'scheduled') {
    return new EmbedBuilder()
      .setColor(0x1d6fd8)
      .setTitle(`Training Session Scheduled — ${session.session_code}`)
      .setDescription(
        'Your vHKGFS training session has been scheduled. You will receive automatic reminders **30 minutes** and **5 minutes** before start time.'
      )
      .addFields(baseFields)
      .setFooter({ text: 'vHKGFS Training Department' })
      .setTimestamp();
  }

  if (type === 'updated') {
    const desc = extra.changesSummary
      ? `Your training session details were updated:\n${extra.changesSummary}`
      : 'Your vHKGFS training session details have been updated.';
    return new EmbedBuilder()
      .setColor(0x0284c7)
      .setTitle(`Training Session Updated — ${session.session_code}`)
      .setDescription(truncate(desc, 1500))
      .addFields(baseFields)
      .setFooter({ text: 'vHKGFS Training Department' })
      .setTimestamp();
  }

  if (type === 'cancelled') {
    const fields = [...baseFields];
    if (session.cancel_reason) {
      fields.push({
        name: 'Reason',
        value: truncate(session.cancel_reason, 1024),
        inline: false,
      });
    }
    return new EmbedBuilder()
      .setColor(0x991b1b)
      .setTitle(`Training Session Cancelled — ${session.session_code}`)
      .setDescription(
        'This training session has been marked as **Cancelled**. Any scheduled reminders have been stopped.'
      )
      .addFields(fields)
      .setFooter({ text: 'vHKGFS Training Department' })
      .setTimestamp();
  }

  if (type === 'reminder') {
    const mins = extra.minutesBefore || 30;
    const isUrgent = mins <= 10;
    return new EmbedBuilder()
      .setColor(isUrgent ? 0xea580c : 0x2563eb)
      .setTitle(
        `Reminder (${mins} min) — ${session.session_code}`
      )
      .setDescription(
        isUrgent
          ? `Your vHKGFS training session starts in **${mins} minutes** (<t:${unix}:R>)! Please join Discord / briefing now.`
          : `Heads up! Your vHKGFS training session starts in **${mins} minutes** (<t:${unix}:R>).`
      )
      .addFields(baseFields)
      .setFooter({ text: 'vHKGFS Training Department • Automated Reminder' })
      .setTimestamp();
  }

  if (type === 'debrief') {
    const style = getStatusStyle(session.status);
    const fields = [
      { name: 'Session ID', value: `\`${session.session_code}\``, inline: true },
      { name: 'Outcome', value: `**${style.badge}**`, inline: true },
      { name: 'Mentor', value: `<@${session.mentor_id}>`, inline: true },
      { name: 'Topic / Module', value: truncate(session.topic, 1024), inline: true },
      {
        name: 'Aircraft',
        value: session.aircraft ? truncate(session.aircraft, 256) : 'Not specified',
        inline: true,
      },
      { name: 'Session Date (UTC)', value: utcStr, inline: true },
    ];
    if (session.remarks) {
      fields.push({
        name: 'Mentor Debrief Remarks',
        value: truncate(session.remarks, 1024),
        inline: false,
      });
    }
    return new EmbedBuilder()
      .setColor(style.color)
      .setTitle(`Training Debrief — ${session.session_code}`)
      .setDescription(
        'Your vHKGFS training session has been logged. Here is your debrief summary:'
      )
      .addFields(fields)
      .setFooter({ text: 'vHKGFS Training Department' })
      .setTimestamp();
  }

  if (type === 'nudge') {
    return new EmbedBuilder()
      .setColor(0xd97706)
      .setTitle(`Action Needed: Close Out ${session.session_code}`)
      .setDescription(
        `Session **${session.session_code}** with <@${session.trainee_id}> started <t:${unix}:R> and is still marked **Scheduled**.\n\nPlease run \`/session complete id:${session.session_code}\` to log the outcome, or \`/session cancel id:${session.session_code}\` if it did not take place.`
      )
      .addFields(baseFields)
      .setFooter({ text: 'vHKGFS Training Department • Automated Mentor Nudge' })
      .setTimestamp();
  }

  return buildTrainingLogEmbed(session);
}

function buildSessionListEmbed({
  title,
  rows,
  page,
  totalPages,
  total,
  filterSummary = '',
}) {
  const embed = new EmbedBuilder()
    .setColor(0x1d6fd8)
    .setTitle(title)
    .setFooter({
      text: `Page ${page}/${totalPages} • ${total} session(s) total • Use /session view <id> for full details`,
    })
    .setTimestamp();

  if (filterSummary) {
    embed.setDescription(`**Filters:** ${filterSummary}`);
  }

  if (!rows || rows.length === 0) {
    embed.addFields({
      name: 'No Sessions Found',
      value: 'No training sessions matched the current filter.',
    });
    return embed;
  }

  for (const s of rows) {
    const unix = toUnixSeconds(s.scheduled_date || s.scheduled_at);
    const utcStr = formatUtc(s.scheduled_date || s.scheduled_at);
    const aircraftPart = s.aircraft ? ` | ${s.aircraft}` : '';
    const lines = [
      `**Topic:** ${truncate(s.topic, 140)}${aircraftPart}`,
      `**Trainee:** <@${s.trainee_id}> • **Mentor:** <@${s.mentor_id}>`,
      `**Time:** \`${utcStr}\` (<t:${unix}:R>)`,
    ];
    if (s.remarks) {
      lines.push(`**Remarks:** ${truncate(s.remarks, 140)}`);
    } else if (s.status === 'Cancelled' && s.cancel_reason) {
      lines.push(`**Cancel Reason:** ${truncate(s.cancel_reason, 140)}`);
    }

    embed.addFields({
      name: `${s.session_code} — [${s.status}]`,
      value: lines.join('\n'),
      inline: false,
    });
  }

  return embed;
}

function buildStatsEmbed(stats) {
  const completedTotal =
    (stats.counts.Passed || 0) + (stats.counts['Needs Practice'] || 0);
  const passRate =
    completedTotal > 0
      ? `${Math.round(((stats.counts.Passed || 0) / completedTotal) * 100)}%`
      : 'N/A';

  const mentorLines =
    stats.mentors.length > 0
      ? stats.mentors
          .map(
            (m, i) =>
              `${i + 1}. <@${m.mentorId}> — **${m.total}** total (${m.completed} completed)`
          )
          .join('\n')
      : 'No mentor activity recorded yet.';

  return new EmbedBuilder()
    .setColor(0x0f766e)
    .setTitle('vHKGFS Training Statistics Overview')
    .addFields(
      {
        name: 'Total Records',
        value: `**${stats.total}**`,
        inline: true,
      },
      {
        name: 'Upcoming Scheduled',
        value: `**${stats.upcoming}**`,
        inline: true,
      },
      {
        name: 'Overdue (Unclosed)',
        value: stats.overdue > 0 ? `**${stats.overdue}** (needs \`/session complete\`)` : '**0**',
        inline: true,
      },
      {
        name: 'Outcome Breakdown',
        value: [
          `Passed: **${stats.counts.Passed || 0}**`,
          `Needs Practice: **${stats.counts['Needs Practice'] || 0}**`,
          `No-Show: **${stats.counts['No-Show'] || 0}**`,
          `Cancelled: **${stats.counts.Cancelled || 0}**`,
          `Pass Rate (Passed / Completed): **${passRate}**`,
        ].join('\n'),
        inline: false,
      },
      {
        name: 'Top Active Mentors (excl. Cancelled)',
        value: mentorLines,
        inline: false,
      }
    )
    .setFooter({ text: 'vHKGFS Training Department' })
    .setTimestamp();
}

module.exports = {
  STATUS_STYLE,
  buildSessionEmbed,
  buildTrainingLogEmbed,
  buildDmEmbed,
  buildSessionListEmbed,
  buildStatsEmbed,
};
