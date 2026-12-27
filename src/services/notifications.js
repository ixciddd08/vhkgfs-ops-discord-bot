const { config } = require('../config');
const { buildTrainingLogEmbed, buildDmEmbed } = require('./embeds');

async function sendUserDmOrFallback(
  client,
  { userId, embed, session, skipFallbackChannel = false, components = [] }
) {
  const extraPayload = components.length > 0 ? { components } : {};
  try {
    const user = await client.users.fetch(userId);
    await user.send({ embeds: [embed], ...extraPayload });
    return { userId, deliveredVia: 'dm' };
  } catch (dmErr) {
    // Fallback 1: linked forum thread
    if (session?.forum_thread_id) {
      try {
        const thread = await client.channels.fetch(session.forum_thread_id);
        if (thread && thread.isTextBased()) {
          await thread.send({
            content: `<@${userId}> *(Your Discord DMs appear closed, posting your training notice here)*`,
            embeds: [embed],
            ...extraPayload,
          });
          return { userId, deliveredVia: 'thread' };
        }
      } catch (threadErr) {
        console.warn(
          `Fallback thread notify failed for user ${userId} (${session.session_code}): ${threadErr.message}`
        );
      }
    }

    // Fallback 2: configured fallback channel
    if (!skipFallbackChannel && config.discord.reminderFallbackChannelId) {
      try {
        const ch = await client.channels.fetch(
          config.discord.reminderFallbackChannelId
        );
        if (ch && ch.isTextBased()) {
          await ch.send({
            content: `<@${userId}> *(Unable to DM — training notice)*`,
            embeds: [embed],
            ...extraPayload,
          });
          return { userId, deliveredVia: 'fallback_channel' };
        }
      } catch (chErr) {
        console.warn(
          `Fallback channel notify failed for user ${userId}: ${chErr.message}`
        );
      }
    }

    console.warn(
      `Could not DM user ${userId} for ${session?.session_code || 'session'}: ${dmErr.message}`
    );
    return { userId, deliveredVia: 'failed', error: dmErr.message };
  }
}

async function postReminderChannelMessage(client, { session, embed, components = [] }) {
  const channelId =
    config.discord.reminderChannelId ||
    config.discord.reminderFallbackChannelId;
  if (!channelId) return { posted: false, reason: 'REMINDER_CHANNEL_ID not configured' };

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased()) {
      return { posted: false, reason: 'Reminder channel is not text-based' };
    }

    const mentions = Array.from(
      new Set([session.trainee_id, session.mentor_id].filter(Boolean))
    )
      .map((id) => `<@${id}>`)
      .join(' ');

    await channel.send({
      content: mentions,
      embeds: [embed],
      ...(components.length > 0 ? { components } : {}),
    });
    return { posted: true, channelId };
  } catch (err) {
    console.error(
      `Failed to post reminder to channel (${channelId}) for ${session.session_code}: ${err.message}`
    );
    return { posted: false, reason: err.message };
  }
}

async function notifyParticipants(
  client,
  { session, type, extra = {}, skipFallbackChannel = false, components = [] }
) {
  const embed = buildDmEmbed({ type, session, extra });
  const recipientIds = Array.from(
    new Set([session.trainee_id, session.mentor_id].filter(Boolean))
  );

  const results = [];
  for (const userId of recipientIds) {
    const res = await sendUserDmOrFallback(client, {
      userId,
      embed,
      session,
      skipFallbackChannel,
      components,
    });
    results.push(res);
  }
  return results;
}

async function upsertTrainingLogMessage(client, session, db) {
  const targetChannelId =
    session.log_channel_id || config.discord.trainingLogChannelId;

  if (!targetChannelId) {
    return { posted: false, reason: 'TRAINING_LOG_CHANNEL_ID not configured' };
  }

  let channel;
  try {
    channel = await client.channels.fetch(targetChannelId);
  } catch (err) {
    console.error(
      `Failed to fetch training log channel (${targetChannelId}): ${err.message}`
    );
    return { posted: false, reason: err.message };
  }

  if (!channel || !channel.isTextBased()) {
    return { posted: false, reason: 'Configured training log channel is not text-based' };
  }

  const embed = buildTrainingLogEmbed(session);

  // Edit original message in place if we already have a message ID
  if (session.log_message_id) {
    try {
      const existingMsg = await channel.messages.fetch(session.log_message_id);
      await existingMsg.edit({ embeds: [embed] });
      return {
        posted: true,
        action: 'edited',
        channelId: channel.id,
        messageId: existingMsg.id,
      };
    } catch (editErr) {
      console.warn(
        `Original #training-log message ${session.log_message_id} for ${session.session_code} could not be edited (${editErr.message}); posting a fresh log message.`
      );
    }
  }

  try {
    const sent = await channel.send({ embeds: [embed] });
    await db.setLogMessage(session.id, channel.id, sent.id);
    return {
      posted: true,
      action: 'created',
      channelId: channel.id,
      messageId: sent.id,
    };
  } catch (sendErr) {
    console.error(
      `Failed to post #training-log message for ${session.session_code}: ${sendErr.message}`
    );
    return { posted: false, reason: sendErr.message };
  }
}

async function postThreadConfirmation(threadChannel, session) {
  if (!threadChannel || !threadChannel.isThread || !threadChannel.isThread()) {
    return false;
  }
  try {
    const embed = buildTrainingLogEmbed(session);
    await threadChannel.send({
      content: `Training session **${session.session_code}** scheduled for <@${session.trainee_id}> with <@${session.mentor_id}>.`,
      embeds: [embed],
    });
    return true;
  } catch (err) {
    console.warn(
      `Could not post confirmation in thread ${threadChannel.id}: ${err.message}`
    );
    return false;
  }
}

function summarizeDelivery(results) {
  if (!results || results.length === 0) return 'No recipients';
  return results
    .map((r) => {
      if (r.deliveredVia === 'dm') return `<@${r.userId}>: DM sent`;
      if (r.deliveredVia === 'thread') return `<@${r.userId}>: DMs closed (notified in thread)`;
      if (r.deliveredVia === 'fallback_channel')
        return `<@${r.userId}>: DMs closed (notified in fallback channel)`;
      return `<@${r.userId}>: DM failed`;
    })
    .join(' | ');
}

module.exports = {
  sendUserDmOrFallback,
  postReminderChannelMessage,
  notifyParticipants,
  upsertTrainingLogMessage,
  postThreadConfirmation,
  summarizeDelivery,
};
