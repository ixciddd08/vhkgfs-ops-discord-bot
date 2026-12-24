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

function formatUserLabel(user) {
  if (!user) return 'Unknown User';
  const username = user.username || user.tag || String(user.id || 'unknown');
  if (user.globalName && user.globalName !== username) {
    return `${user.globalName} (@${username})`;
  }
  return `@${username}`;
}

module.exports = {
  isAdmin,
  isMentor,
  formatUserLabel,
};
