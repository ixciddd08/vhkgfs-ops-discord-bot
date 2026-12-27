const {
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const { config } = require('../config');
const { isAdmin, isMentor, formatUserLabel } = require('../utils/permissions');
const { formatUtc } = require('../utils/time');
const { version } = require('../../package.json');
const { logAudit } = require('../services/audit');

function buildBotCommand() {
  return new SlashCommandBuilder()
    .setName('bot')
    .setDescription('vHKGFS Operations Bot administration commands')
    .setDMPermission(false)
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('[Mentor/Admin] Show live bot health, uptime, MySQL, Sheets & channels')
    )
    .addSubcommand((sub) =>
      sub
        .setName('restart')
        .setDescription('[Admin] Restart the vHKGFS Operations Bot process')
    );
}

function formatUptime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  if (mins > 0 || hours > 0 || days > 0) parts.push(`${mins}m`);
  parts.push(`${secs}s`);
  return parts.join(' ');
}

async function handleBotCommand(interaction, runtime) {
  const sub = interaction.options.getSubcommand();
  const member = interaction.member;

  if (sub === 'status') {
    if (!isMentor(member, config)) {
      return interaction.reply({
        content:
          'You do not have permission to use this command. Required: **Mentor / Admin** role.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const status = runtime.getStatus();
    const reminderChannelId =
      config.discord.reminderChannelId ||
      config.discord.reminderFallbackChannelId;

    const embed = new EmbedBuilder()
      .setColor(status.dbReady ? 0x16a34a : 0xd97706)
      .setTitle('vHKGFS Operations Bot — Live Status')
      .addFields(
        {
          name: 'Bot & Uptime',
          value: `Online (\`${interaction.client.user.tag}\`) — **v${version}**\nUptime: **${formatUptime(Date.now() - status.startedAt)}** | Node \`${process.version}\``,
          inline: false,
        },
        {
          name: 'MySQL Database',
          value: status.dbReady
            ? `Connected (\`${config.mysql.database}\`)`
            : `Not Connected (${status.mysqlError || 'Check env vars'})`,
          inline: true,
        },
        {
          name: 'Google Sheets Sync',
          value: status.sheetsEnabled
            ? `Enabled (\`${config.sheets.tabName}\`)`
            : 'Disabled / Not Connected',
          inline: true,
        },
        {
          name: 'Crew Roster Sync',
          value: status.rosterEnabled
            ? `Enabled (\`${config.sheets.rosterTabName}\`)`
            : 'Disabled (set `ROSTER_SHEETS_SPREADSHEET_ID`)',
          inline: true,
        },
        {
          name: 'Applications (apply.vhkgfs.org)',
          value: status.applyReady
            ? `Connected (\`${config.apply.database}\`)${config.apply.logChannelId ? `\nAlerts → <#${config.apply.logChannelId}>` : ''}${status.applySheetsEnabled ? `\nSheet → \`${config.apply.sheetsTabName}\`` : ''}`
            : 'Disabled (set `APPLY_MYSQL_DATABASE`)',
          inline: true,
        },
        {
          name: 'ATIS Module',
          value: `Active (auto-refresh every **${config.atis.updateIntervalMinutes}m**)`,
          inline: true,
        },
        {
          name: 'Training Log Channel',
          value: config.discord.trainingLogChannelId
            ? `<#${config.discord.trainingLogChannelId}>`
            : 'Not configured',
          inline: true,
        },
        {
          name: 'Training Forum Auto-Template',
          value: config.discord.trainingForumChannelId
            ? `<#${config.discord.trainingForumChannelId}> (Ping Mentors: **${config.discord.trainingForumPingMentors ? 'On' : 'Off'}**)`
            : 'Disabled (set `TRAINING_FORUM_CHANNEL_ID`)',
          inline: true,
        },
        {
          name: 'Reminder Channel',
          value: reminderChannelId
            ? `<#${reminderChannelId}> (+ DMs)`
            : 'DMs only',
          inline: true,
        },
        {
          name: 'Audit Log Channel',
          value: config.discord.auditLogChannelId
            ? `<#${config.discord.auditLogChannelId}>`
            : 'Disabled (set `AUDIT_LOG_CHANNEL_ID`)',
          inline: true,
        },
        {
          name: 'Reminders & Nudge',
          value: `**${config.reminders.firstMinutes}m** & **${config.reminders.secondMinutes}m** before | Mentor nudge: **${config.reminders.nudgeAfterMinutes}m** after`,
          inline: false,
        }
      )
      .setFooter({ text: `Current UTC: ${formatUtc(new Date())}` })
      .setTimestamp();

    return interaction.reply({
      embeds: [embed],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (sub === 'restart') {
    if (!isAdmin(member, config)) {
      return interaction.reply({
        content:
          'You do not have permission to restart the bot. Required: **Admin** role.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const actor = formatUserLabel(interaction.user, interaction.member);
    console.log(`Restart requested via /bot restart by ${actor} (${interaction.user.id})`);

    await logAudit(interaction, {
      action: '/bot restart',
      category: 'warn',
      summary: 'Graceful bot restart triggered from Discord.',
    });

    await interaction.reply({
      content:
        'Restarting **vHKGFS Operation** now… Your host container will automatically bring the bot back online in a few seconds.',
      flags: MessageFlags.Ephemeral,
    });

    // Small delay so Discord receives the reply cleanly before process exit
    setTimeout(() => {
      runtime.restart();
    }, 1000);
  }
}

module.exports = {
  buildBotCommand,
  handleBotCommand,
};
