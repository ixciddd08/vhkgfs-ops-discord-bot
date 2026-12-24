const { EmbedBuilder } = require('discord.js');
const { config } = require('../config');

function buildForumWelcomeMessage({ ownerId, pingMentors = false, mentorRoleIds = [] }) {
  const mentorMentions =
    pingMentors && mentorRoleIds.length > 0
      ? mentorRoleIds.map((id) => `<@&${id}>`).join(' ')
      : '';

  const contentParts = [];
  if (ownerId) contentParts.push(`<@${ownerId}>`);
  if (mentorMentions) contentParts.push(mentorMentions);

  const embed = new EmbedBuilder()
    .setColor(0x1d6fd8)
    .setTitle('Welcome to vHKGFS Training Requests')
    .setDescription(
      [
        'Thanks for opening a training request! A Mentor will review your post shortly.',
        '',
        'To help us schedule faster, please make sure your post includes:',
        '• **Fleet:** `Rotary` or `Fixed Wing`',
        '• **Availability (UTC):** preferred date(s) & time range',
        '• **Notes:** anything specific you would like to practice',
        '',
        '*Mentors: once a time is confirmed, run **`/session add`** right inside this thread to automatically link it, log it, and schedule 30m / 5m reminders.*',
      ].join('\n')
    )
    .setFooter({ text: 'vHKGFS Training Department' })
    .setTimestamp();

  return {
    ...(contentParts.length > 0 ? { content: contentParts.join(' ') } : {}),
    embeds: [embed],
    allowedMentions: {
      users: ownerId ? [ownerId] : [],
      roles: pingMentors ? mentorRoleIds : [],
    },
  };
}

async function handleForumThreadCreate(thread) {
  const targetForumId = config.discord.trainingForumChannelId;
  if (!targetForumId) return false;
  if (!thread || thread.parentId !== targetForumId) return false;

  try {
    // Small delay so Discord finishes creating the starter message cleanly
    await new Promise((resolve) => setTimeout(resolve, 1500));

    const payload = buildForumWelcomeMessage({
      ownerId: thread.ownerId || null,
      pingMentors: config.discord.trainingForumPingMentors,
      mentorRoleIds: config.discord.mentorRoleIds,
    });

    await thread.send(payload);
    console.log(
      `Posted training forum auto-template in thread "${thread.name}" (${thread.id}).`
    );
    return true;
  } catch (err) {
    console.error(
      `Failed to post training forum auto-template in thread ${thread.id}: ${err.message}`
    );
    return false;
  }
}

module.exports = {
  buildForumWelcomeMessage,
  handleForumThreadCreate,
};
