const {
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const { config } = require('../config');
const { isAdmin, isMentor } = require('../utils/permissions');

function buildHelpCommand() {
  return new SlashCommandBuilder()
    .setName('help')
    .setDescription('Show all available vHKGFS Operation Bot commands')
    .setDMPermission(false)
    .addStringOption((opt) =>
      opt
        .setName('category')
        .setDescription('Filter commands by category')
        .setRequired(false)
        .addChoices(
          { name: 'All Available Commands', value: 'all' },
          { name: 'Operations (/atis)', value: 'ops' },
          { name: 'Training Tracker (/session)', value: 'training' },
          { name: 'Crew Roster (/roster)', value: 'roster' },
          { name: 'Applications (/apply)', value: 'apply' },
          { name: 'Bot Administration (/bot)', value: 'bot' }
        )
    )
    .addBooleanOption((opt) =>
      opt
        .setName('post_publicly')
        .setDescription('[Admin] Post this command list publicly in the current channel')
        .setRequired(false)
    );
}

async function handleHelpCommand(interaction) {
  const category = interaction.options.getString('category') || 'all';
  const postPubliclyOpt = Boolean(interaction.options.getBoolean('post_publicly'));

  const callerIsAdmin = isAdmin(interaction.member, config);
  const callerIsMentor = isMentor(interaction.member, config);
  const isPublic = postPubliclyOpt && callerIsAdmin;

  const showMentor = callerIsMentor || isPublic;
  const showAdmin = callerIsAdmin || isPublic;

  const embed = new EmbedBuilder()
    .setColor(0x1d6fd8)
    .setTitle('vHKGFS Operations Bot — Available Commands')
    .setDescription(
      isPublic
        ? 'Complete command reference for **vHKGFS Operation**. All training times use **UTC (Zulu)**.'
        : `Showing commands available for your role (**${callerIsAdmin ? 'Admin' : callerIsMentor ? 'Mentor' : 'Member / Trainee'}**). All training times use **UTC (Zulu)**.`
    )
    .setFooter({
      text: 'Tip: Use /help category:<section> to filter • UTC format example: 2026-12-26 13:00',
    })
    .setTimestamp();

  // 1. Operations
  if (category === 'all' || category === 'ops') {
    const opsLines = ['`/help [category]` — Show this command reference'];
    if (showAdmin) {
      opsLines.push(
        '`/atis` *(Admin)* — Post live Hong Kong (VHHH) Departure & Arrival ATIS with auto-refresh',
        '`/announce send` *(Admin)* — Compose & preview a branded vHKGFS announcement via modal',
        '`/announce edit` *(Admin)* — Edit an existing announcement posted by this bot'
      );
    }
    embed.addFields({
      name: 'Operations & General',
      value: opsLines.join('\n'),
      inline: false,
    });
  }

  // 2. Training Tracker
  if (category === 'all' || category === 'training') {
    const traineeLines = [
      '`/session mine` — View your own upcoming & past training sessions',
      '`/session view <id>` — View details of a training session',
    ];
    embed.addFields({
      name: 'Training Tracker (Everyone)',
      value: traineeLines.join('\n'),
      inline: false,
    });

    if (showMentor) {
      const mentorLines = [
        '`/session add` — Schedule a new session (UTC time; auto-links Forum thread)',
        '`/session edit <id>` — Modify time, topic, aircraft, mentor, trainee, or notes',
        '`/session complete <id>` — Log outcome (`Passed`, `Needs Practice`, `No-Show`) & debrief',
        '`/session cancel <id>` — Mark a session `Cancelled` (preserves record & stops reminders)',
        '`/session list` — View upcoming scheduled sessions',
        '`/session all` — Browse full training record with filters & pagination',
        '`/session history <trainee>` — View a trainee\'s complete training history',
        '`/session stats` — View training totals, pass rate, overdue sessions & mentor counts',
      ];
      embed.addFields({
        name: 'Training Tracker (Mentor / Training Staff)',
        value: mentorLines.join('\n'),
        inline: false,
      });
    }

    if (showAdmin) {
      embed.addFields({
        name: 'Training Tracker (Admin)',
        value: [
          '`/session export [status]` — Export training records as a `.csv` file',
          '`/session sync-sheets` — Re-sync all MySQL training rows to Google Sheets',
        ].join('\n'),
        inline: false,
      });
    }
  }

  // 3. Crew Roster
  if ((category === 'all' || category === 'roster') && (showMentor || showAdmin)) {
    const rosterLines = [];
    if (showMentor) {
      rosterLines.push('`/roster list [filter]` — View the live vHKGFS Crew Roster');
    }
    if (showAdmin) {
      rosterLines.push(
        '`/roster add` — Add a new crew member to the Roster Google Sheet',
        '`/roster status <member> <active>` — Toggle Active / Inactive status',
        '`/roster remove <member>` — Remove a crew member from the Roster'
      );
    }
    embed.addFields({
      name: 'Crew Operations Roster (roster.vhkgfs.org)',
      value: rosterLines.join('\n'),
      inline: false,
    });
  } else if (category === 'roster') {
    embed.addFields({
      name: 'Crew Operations Roster',
      value: 'Roster management commands require the **Mentor** or **Admin** role.',
      inline: false,
    });
  }

  // 4. Applications
  if (category === 'all' || category === 'apply') {
    const applyLines = [
      '`/apply status <ref_id> <verify>` — Check your application status privately',
    ];
    if (showAdmin) {
      applyLines.push(
        '`/apply list [status]` *(Admin)* — List applications & quiz scores',
        '`/apply view <ref_id>` *(Admin)* — View full application & quiz breakdown',
        '`/apply decide <ref_id> <status>` *(Admin)* — Approve, reject, or reset + optional DM',
        '`/apply recruitment <open|close>` *(Admin)* — Open or close recruitment live',
        '`/apply sync-sheets` *(Admin)* — Sync all applications to the Application Log sheet'
      );
    }
    embed.addFields({
      name: 'Applications (apply.vhkgfs.org)',
      value: applyLines.join('\n'),
      inline: false,
    });
  }

  // 5. Bot Administration
  if ((category === 'all' || category === 'bot') && (showMentor || showAdmin)) {
    const botLines = [];
    if (showMentor) {
      botLines.push(
        '`/bot status` — Show live uptime, MySQL, Google Sheets, Roster & channel status'
      );
    }
    if (showAdmin) {
      botLines.push('`/bot restart` — Gracefully restart the bot process');
    }
    embed.addFields({
      name: 'Bot Administration',
      value: botLines.join('\n'),
      inline: false,
    });
  } else if (category === 'bot') {
    embed.addFields({
      name: 'Bot Administration',
      value: 'Bot administration commands require the **Mentor** or **Admin** role.',
      inline: false,
    });
  }

  return interaction.reply({
    embeds: [embed],
    ...(isPublic ? {} : { flags: MessageFlags.Ephemeral }),
  });
}

module.exports = {
  buildHelpCommand,
  handleHelpCommand,
};
