const crypto = require('crypto');
const {
  SlashCommandBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ChannelType,
  MessageFlags,
} = require('discord.js');
const { config } = require('../config');
const { isAdmin, formatUserLabel } = require('../utils/permissions');

const DRAFT_TTL_MS = 30 * 60 * 1000;
const drafts = new Map();

const ANNOUNCE_TYPES = {
  general: { label: 'General Notice', color: 0x0f2942 },
  training: { label: 'Training Notice', color: 0x1d6fd8 },
  event: { label: 'Event / Exercise', color: 0x0f766e },
  recruitment: { label: 'Recruitment', color: 0x16a34a },
  urgent: { label: 'Urgent Alert', color: 0xdc2626 },
};

function cleanupDrafts() {
  const now = Date.now();
  for (const [token, entry] of drafts.entries()) {
    if (now - entry.createdAt > DRAFT_TTL_MS) {
      drafts.delete(token);
    }
  }
}

function isValidHttpUrl(raw) {
  if (!raw) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function buildAnnounceCommand() {
  return new SlashCommandBuilder()
    .setName('announce')
    .setDescription('[Admin] Compose & preview a branded vHKGFS announcement')
    .setDMPermission(false)
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Target channel (defaults to current channel)')
        .addChannelTypes(
          ChannelType.GuildText,
          ChannelType.GuildAnnouncement,
          ChannelType.PublicThread,
          ChannelType.PrivateThread
        )
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('type')
        .setDescription('Announcement style & color')
        .setRequired(false)
        .addChoices(
          { name: 'General Notice (Navy Blue)', value: 'general' },
          { name: 'Training Notice (Sky Blue)', value: 'training' },
          { name: 'Event / Exercise (Teal)', value: 'event' },
          { name: 'Recruitment (Green)', value: 'recruitment' },
          { name: 'Urgent Alert (Red)', value: 'urgent' }
        )
    )
    .addStringOption((opt) =>
      opt
        .setName('ping')
        .setDescription('Optional mention ping')
        .setRequired(false)
        .addChoices(
          { name: 'None', value: 'none' },
          { name: '@everyone', value: 'everyone' },
          { name: '@here', value: 'here' },
          { name: 'Specific Role (pick role option)', value: 'role' }
        )
    )
    .addRoleOption((opt) =>
      opt
        .setName('role')
        .setDescription('Role to ping when ping is set to Specific Role (or used directly)')
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('image')
        .setDescription('Optional banner/image URL (https://...)')
        .setRequired(false)
    );
}

function buildPingPayload({ ping, roleId }) {
  if (ping === 'everyone') {
    return {
      content: '@everyone',
      allowedMentions: { parse: ['everyone'] },
    };
  }
  if (ping === 'here') {
    return {
      content: '@here',
      allowedMentions: { parse: ['everyone'] },
    };
  }
  if (roleId && (ping === 'role' || !ping || ping === 'none')) {
    return {
      content: `<@&${roleId}>`,
      allowedMentions: { roles: [roleId] },
    };
  }
  return {
    content: undefined,
    allowedMentions: { parse: [] },
  };
}

function buildAnnouncementPayload(draft) {
  const style = ANNOUNCE_TYPES[draft.type] || ANNOUNCE_TYPES.general;

  const embed = new EmbedBuilder()
    .setColor(style.color)
    .setAuthor({ name: `vHKGFS • ${style.label}` })
    .setTitle(draft.title)
    .setDescription(draft.body)
    .setFooter({
      text: draft.footerText
        ? `${draft.footerText} • Posted by ${draft.authorTag}`
        : `vHKGFS Operations • Posted by ${draft.authorTag}`,
    })
    .setTimestamp();

  if (draft.imageUrl) {
    embed.setImage(draft.imageUrl);
  }

  const components = [];
  if (draft.buttonLabel && draft.buttonUrl) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel(draft.buttonLabel)
          .setURL(draft.buttonUrl)
      )
    );
  }

  const pingPayload = buildPingPayload({
    ping: draft.ping,
    roleId: draft.roleId,
  });

  return {
    ...(pingPayload.content ? { content: pingPayload.content } : {}),
    embeds: [embed],
    components,
    allowedMentions: pingPayload.allowedMentions,
  };
}

function buildPreviewControls(token) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`announce_send:${token}`)
      .setLabel('Send Announcement')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`announce_cancel:${token}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );
}

async function handleAnnounceCommand(interaction) {
  if (!isAdmin(interaction.member, config)) {
    return interaction.reply({
      content:
        'You do not have permission to use `/announce`. Required: **Admin** role.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const targetChannel =
    interaction.options.getChannel('channel') || interaction.channel;
  const type = interaction.options.getString('type') || 'general';
  const ping = interaction.options.getString('ping') || 'none';
  const role = interaction.options.getRole('role');
  const imageRaw = interaction.options.getString('image')?.trim() || '';

  if (ping === 'role' && !role) {
    return interaction.reply({
      content:
        'You selected `ping: Specific Role` — please also pick a `role` option.',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (imageRaw && !isValidHttpUrl(imageRaw)) {
    return interaction.reply({
      content:
        'Invalid `image` URL. Please provide a full `https://` or `http://` image link.',
      flags: MessageFlags.Ephemeral,
    });
  }

  cleanupDrafts();
  const token = crypto.randomBytes(6).toString('hex');
  drafts.set(token, {
    ownerId: interaction.user.id,
    authorTag: formatUserLabel(interaction.user, interaction.member),
    guildId: interaction.guildId,
    channelId: targetChannel.id,
    type,
    ping,
    roleId: role?.id || null,
    imageUrl: imageRaw || null,
    createdAt: Date.now(),
    readyToSend: false,
  });

  const modal = new ModalBuilder()
    .setCustomId(`announce_modal:${token}`)
    .setTitle('Compose vHKGFS Announcement');

  const titleInput = new TextInputBuilder()
    .setCustomId('title')
    .setLabel('Announcement Title')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(256)
    .setPlaceholder('e.g. Joint SAR Exercise — Sai Kung')
    .setRequired(true);

  const bodyInput = new TextInputBuilder()
    .setCustomId('body')
    .setLabel('Message Body (supports Markdown & timestamps)')
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(4000)
    .setPlaceholder('Write your announcement message here...')
    .setRequired(true);

  const footerInput = new TextInputBuilder()
    .setCustomId('footer_text')
    .setLabel('Custom Footer Note (optional)')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(120)
    .setPlaceholder('e.g. vHKGFS Operations Department')
    .setRequired(false);

  const buttonLabelInput = new TextInputBuilder()
    .setCustomId('button_label')
    .setLabel('Link Button Label (optional)')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(80)
    .setPlaceholder('e.g. View Briefing / Apply Now')
    .setRequired(false);

  const buttonUrlInput = new TextInputBuilder()
    .setCustomId('button_url')
    .setLabel('Link Button URL (optional, https://...)')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(512)
    .setPlaceholder('https://vhkgfs.org')
    .setRequired(false);

  modal.addComponents(
    new ActionRowBuilder().addComponents(titleInput),
    new ActionRowBuilder().addComponents(bodyInput),
    new ActionRowBuilder().addComponents(footerInput),
    new ActionRowBuilder().addComponents(buttonLabelInput),
    new ActionRowBuilder().addComponents(buttonUrlInput)
  );

  await interaction.showModal(modal);
}

async function handleAnnounceModal(interaction) {
  if (!interaction.customId.startsWith('announce_modal:')) return false;

  const token = interaction.customId.split(':')[1];
  const draft = drafts.get(token);

  if (!draft) {
    await interaction.reply({
      content: 'This announcement draft has expired. Please run `/announce` again.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.user.id !== draft.ownerId) {
    await interaction.reply({
      content: 'Only the Admin who started this announcement can submit it.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const title = interaction.fields.getTextInputValue('title').trim();
  const body = interaction.fields.getTextInputValue('body').trim();
  const footerText =
    interaction.fields.getTextInputValue('footer_text').trim() || null;
  const buttonLabel =
    interaction.fields.getTextInputValue('button_label').trim() || null;
  const buttonUrl =
    interaction.fields.getTextInputValue('button_url').trim() || null;

  if ((buttonLabel && !buttonUrl) || (!buttonLabel && buttonUrl)) {
    await interaction.reply({
      content:
        'To add a link button, fill in **both** `Link Button Label` and `Link Button URL` (or leave both blank).',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (buttonUrl && !isValidHttpUrl(buttonUrl)) {
    await interaction.reply({
      content:
        'Invalid `Link Button URL`. Please provide a full `https://` or `http://` link.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  draft.title = title;
  draft.body = body;
  draft.footerText = footerText;
  draft.buttonLabel = buttonLabel;
  draft.buttonUrl = buttonUrl;
  draft.readyToSend = true;
  draft.createdAt = Date.now();

  const payload = buildAnnouncementPayload(draft);
  const pingLabel =
    draft.ping === 'everyone'
      ? '@everyone'
      : draft.ping === 'here'
        ? '@here'
        : draft.roleId
          ? `<@&${draft.roleId}>`
          : 'None';

  const previewNote = [
    `**Preview — Only you can see this**`,
    `Target channel: <#${draft.channelId}> | Ping: **${pingLabel}**`,
    payload.content ? `Message ping: ${payload.content}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  await interaction.reply({
    content: previewNote,
    embeds: payload.embeds,
    components: [...payload.components, buildPreviewControls(token)],
    allowedMentions: { parse: [] },
    flags: MessageFlags.Ephemeral,
  });

  return true;
}

async function handleAnnounceButton(interaction) {
  const parts = interaction.customId.split(':');
  if (parts.length !== 2) return false;
  const [action, token] = parts;
  if (action !== 'announce_send' && action !== 'announce_cancel') return false;

  const draft = drafts.get(token);
  if (!draft) {
    await interaction.reply({
      content: 'This announcement draft has expired or was already processed.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.user.id !== draft.ownerId && !isAdmin(interaction.member, config)) {
    await interaction.reply({
      content: 'Only the Admin who composed this announcement can send or cancel it.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === 'announce_cancel') {
    drafts.delete(token);
    await interaction.update({
      content: 'Announcement cancelled. Nothing was posted.',
      embeds: [],
      components: [],
    });
    return true;
  }

  if (!draft.readyToSend) {
    await interaction.reply({
      content: 'Draft is not ready to send. Please run `/announce` again.',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  await interaction.deferUpdate();

  let targetChannel;
  try {
    targetChannel = await interaction.client.channels.fetch(draft.channelId);
  } catch (err) {
    await interaction.editReply({
      content: `Could not access target channel <#${draft.channelId}>: \`${err.message}\``,
      embeds: [],
      components: [],
    });
    return true;
  }

  if (!targetChannel || !targetChannel.isTextBased()) {
    await interaction.editReply({
      content: `Target channel <#${draft.channelId}> is not a text-based channel.`,
      embeds: [],
      components: [],
    });
    return true;
  }

  try {
    const payload = buildAnnouncementPayload(draft);
    const sent = await targetChannel.send(payload);
    drafts.delete(token);

    await interaction.editReply({
      content: `Announcement posted to <#${targetChannel.id}>! [Jump to message](${sent.url})`,
      embeds: [],
      components: [],
    });
  } catch (err) {
    console.error('Failed to send announcement:', err);
    await interaction.editReply({
      content: `Failed to post announcement to <#${targetChannel.id}>: \`${err.message}\``,
      components: [buildPreviewControls(token)],
    });
  }

  return true;
}

module.exports = {
  buildAnnounceCommand,
  buildAnnouncementPayload,
  handleAnnounceCommand,
  handleAnnounceModal,
  handleAnnounceButton,
};
