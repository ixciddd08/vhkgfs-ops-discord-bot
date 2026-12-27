const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { config } = require('../config');
const { buildDmEmbed } = require('./embeds');
const {
  notifyParticipants,
  postReminderChannelMessage,
  sendUserDmOrFallback,
} = require('./notifications');

let intervalHandle = null;
let initialTimeoutHandle = null;
let isTicking = false;

function buildReminderButtons(sessionId) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`session_rsvp:ready:${sessionId}`)
        .setLabel('Confirm Ready')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`session_rsvp:late:${sessionId}`)
        .setLabel('Running Late (+10m)')
        .setStyle(ButtonStyle.Secondary)
    ),
  ];
}

function buildNudgeButtons(sessionId) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`session_quick:passed:${sessionId}`)
        .setLabel('Passed')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`session_quick:practice:${sessionId}`)
        .setLabel('Needs Practice')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`session_quick:noshow:${sessionId}`)
        .setLabel('No-Show')
        .setStyle(ButtonStyle.Danger)
    ),
  ];
}

async function dispatchReminder(client, session, minutesBefore) {
  const reminderEmbed = buildDmEmbed({
    type: 'reminder',
    session,
    extra: { minutesBefore },
  });
  const components = buildReminderButtons(session.id);

  const channelRes = await postReminderChannelMessage(client, {
    session,
    embed: reminderEmbed,
    components,
  });

  await notifyParticipants(client, {
    session,
    type: 'reminder',
    extra: { minutesBefore },
    skipFallbackChannel: channelRes.posted,
    components,
  });
}

async function runSchedulerTick(client, db) {
  if (isTicking) return;
  isTicking = true;

  try {
    // 1. Pre-session reminders (default 30 min & 5 min before start)
    const { dueFirst, dueSecond } = await db.getDueReminders(
      config.reminders.firstMinutes,
      config.reminders.secondMinutes
    );

    for (const session of dueFirst) {
      const claimed = await db.claimFlag(session.id, 'reminded_30m');
      if (!claimed) continue;
      console.log(
        `Sending ${config.reminders.firstMinutes}m reminder for ${session.session_code}`
      );
      await dispatchReminder(client, session, config.reminders.firstMinutes);
    }

    for (const session of dueSecond) {
      const claimed = await db.claimFlag(session.id, 'reminded_5m');
      if (!claimed) continue;
      console.log(
        `Sending ${config.reminders.secondMinutes}m reminder for ${session.session_code}`
      );
      await dispatchReminder(client, session, config.reminders.secondMinutes);
    }

    // 2. Post-session mentor auto-nudge (default 2 hours after start if still Scheduled)
    if (config.reminders.nudgeAfterMinutes > 0) {
      const dueNudges = await db.getDueNudges(config.reminders.nudgeAfterMinutes);
      for (const session of dueNudges) {
        const claimed = await db.claimFlag(session.id, 'nudge_sent');
        if (!claimed) continue;
        console.log(
          `Sending mentor auto-nudge for unclosed session ${session.session_code}`
        );
        const nudgeEmbed = buildDmEmbed({ type: 'nudge', session });
        await sendUserDmOrFallback(client, {
          userId: session.mentor_id,
          embed: nudgeEmbed,
          session,
          components: buildNudgeButtons(session.id),
        });
      }
    }
  } catch (err) {
    console.error(`Scheduler tick error: ${err.message}`);
  } finally {
    isTicking = false;
  }
}

function startScheduler(client, db) {
  stopScheduler();
  const intervalMs = config.reminders.intervalSeconds * 1000;

  initialTimeoutHandle = setTimeout(() => {
    runSchedulerTick(client, db);
  }, 5000);

  intervalHandle = setInterval(() => {
    runSchedulerTick(client, db);
  }, intervalMs);

  console.log(
    `Scheduler started (every ${config.reminders.intervalSeconds}s | reminders: ${config.reminders.firstMinutes}m & ${config.reminders.secondMinutes}m | mentor nudge: ${config.reminders.nudgeAfterMinutes}m after start).`
  );
}

function stopScheduler() {
  if (initialTimeoutHandle) {
    clearTimeout(initialTimeoutHandle);
    initialTimeoutHandle = null;
  }
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = {
  buildReminderButtons,
  buildNudgeButtons,
  startScheduler,
  stopScheduler,
  runSchedulerTick,
};
