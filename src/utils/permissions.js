const { PermissionFlagsBits } = require('discord.js');

function hasAnyRole(member, roleIds) {
  if (!member || !member.roles || !Array.isArray(roleIds) || roleIds.length === 0) {
    return false;
  }
  if (member.roles.cache) {
    return roleIds.some((roleId) => member.roles.cache.has(roleId));
  }
  if (Array.isArray(member.roles)) {
    return roleIds.some((roleId) => member.roles.includes(roleId));
  }
  return false;
}

function isServerAdmin(member) {
  if (!member || !member.permissions) return false;
  if (typeof member.permissions.has === 'function') {
    return member.permissions.has(PermissionFlagsBits.Administrator);
  }
  return false;
}

function isAdmin(member, config) {
  return isServerAdmin(member) || hasAnyRole(member, config.discord.adminRoleIds);
}

function isMentor(member, config) {
  return isAdmin(member, config) || hasAnyRole(member, config.discord.mentorRoleIds);
}

function formatUserLabel(user, member = null) {
  if (member) {
    const nickname = typeof member.nickname === 'string' ? member.nickname.trim() : '';
    if (nickname) return nickname;
    const displayName =
      typeof member.displayName === 'string' ? member.displayName.trim() : '';
    if (displayName) return displayName;
    if (!user && member.user) user = member.user;
  }
  if (!user) return 'Unknown User';
  const globalName = typeof user.globalName === 'string' ? user.globalName.trim() : '';
  if (globalName) return globalName;
  return user.username || user.tag || String(user.id || 'unknown');
}

async function resolveMemberLabel(interaction, user, optionName = null) {
  if (!user) return 'Unknown User';
  let member = optionName ? interaction.options?.getMember?.(optionName) : null;
  if (!member && interaction.user && user.id === interaction.user.id) {
    member = interaction.member || null;
  }
  if (!member && interaction.guild?.members) {
    member =
      interaction.guild.members.cache?.get(user.id) ||
      (await interaction.guild.members.fetch(user.id).catch(() => null));
  }
  return formatUserLabel(user, member);
}

module.exports = {
  isAdmin,
  isMentor,
  formatUserLabel,
  resolveMemberLabel,
};
