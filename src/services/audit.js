const { EmbedBuilder } = require('discord.js');
const { config } = require('../config');
const { formatUserLabel } = require('../utils/permissions');

const AUDIT_COLORS = {
  create: 0x16a34a,
  update: 0x1d6fd8,
  warn: 0xd97706,
  danger: 0xdc2626,
  neutral: 0x475569,
};

function buildAuditEmbed({ action, actor, actorId = null, category = 'neutral', summary = '', fields = [] }) {
  const embed = new EmbedBuilder()
    .setColor(AUDIT_COLORS[category] ?? AUDIT_COLORS.neutral)
    .setTitle(`Audit Log • ${action}`)
    .setTimestamp();

  const lines = [];
  if (actor) {
    lines.push(actorId ? `**By:** ${actor} (<@${actorId}>)` : `**By:** ${actor}`);
  }
  if (summary) {
    lines.push(summary);
  }
  if (lines.length > 0) {
    embed.setDescription(lines.join('\n').slice(0, 4000));
  }

  if (Array.isArray(fields) && fields.length > 0) {
    embed.addFields(
      fields.slice(0, 12).map((f) => ({
        name: String(f.name || 'Detail').slice(0, 256),
        value: String(f.value || '—').slice(0, 1024),
        inline: Boolean(f.inline),
      }))
    );
  }

  embed.setFooter({ text: 'vHKGFS Operations Bot • Staff Audit Log' });
  return embed;
}

async function logAudit(
  interactionOrClient,
  { action, category = 'neutral', summary = '', fields = [], actor = null, actorId = null }
) {
  const channelId = config.discord.auditLogChannelId;
  if (!channelId) return false;

  const isInteraction = Boolean(interactionOrClient?.client && interactionOrClient?.user);
  const client = isInteraction ? interactionOrClient.client : interactionOrClient;
  if (!client?.channels) return false;

  const resolvedActor =
    actor ||
    (isInteraction
      ? formatUserLabel(interactionOrClient.user, interactionOrClient.member)
      : 'System');
  const resolvedActorId = actorId || (isInteraction ? interactionOrClient.user.id : null);

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased()) return false;

    const embed = buildAuditEmbed({
      action,
      actor: resolvedActor,
      actorId: resolvedActorId,
      category,
      summary,
      fields,
    });

    await channel.send({
      embeds: [embed],
      allowedMentions: { parse: [] },
    });
    return true;
  } catch (err) {
    console.warn(`Audit log failed (${action}): ${err.message}`);
    return false;
  }
}

module.exports = {
  buildAuditEmbed,
  logAudit,
};
