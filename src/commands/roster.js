const {
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const { config } = require('../config');
const { isAdmin, isMentor, formatUserLabel } = require('../utils/permissions');
const {
  isRosterEnabled,
  addRosterMember,
  updateRosterStatus,
  removeRosterMember,
  listRosterMembers,
} = require('../services/roster');
const { logAudit } = require('../services/audit');

// Short in-memory cache so Discord autocomplete feels instant
let cachedMembers = [];
let cachedAtMs = 0;
const CACHE_TTL_MS = 15_000;

function invalidateCache() {
  cachedAtMs = 0;
}

async function getMembersForAutocomplete() {
  const now = Date.now();
  if (cachedMembers.length > 0 && now - cachedAtMs < CACHE_TTL_MS) {
    return cachedMembers;
  }
  const { members } = await listRosterMembers();
  cachedMembers = members;
  cachedAtMs = now;
  return members;
}

function naturalCallsignCompare(a, b) {
  return String(a.callsign || '').localeCompare(String(b.callsign || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

function buildRosterCommand() {
  return new SlashCommandBuilder()
    .setName('roster')
    .setDescription('Manage the vHKGFS Crew Operations Roster (synced with roster.vhkgfs.org)')
    .setDMPermission(false)

    // /roster add
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('[Admin] Add a new crew member to the vHKGFS Roster')
        .addStringOption((opt) =>
          opt
            .setName('name')
            .setDescription('Pilot full name (e.g. John Doe)')
            .setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('vatsim_cid')
            .setDescription('6–8 digit VATSIM CID (e.g. 1234567)')
            .setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName('callsign')
            .setDescription('vHKGFS Callsign / ID (e.g. GFS99)')
            .setRequired(true)
        )
        .addBooleanOption((opt) =>
          opt
            .setName('active')
            .setDescription('Set Active duty status (defaults to True)')
            .setRequired(false)
        )
    )

    // /roster status
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('[Admin] Toggle a crew member between Active and Inactive')
        .addStringOption((opt) =>
          opt
            .setName('member')
            .setDescription('Callsign, VATSIM CID, or Name')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addBooleanOption((opt) =>
          opt
            .setName('active')
            .setDescription('True = Active, False = Inactive')
            .setRequired(true)
        )
    )

    // /roster remove
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('[Admin] Remove a crew member from the vHKGFS Roster')
        .addStringOption((opt) =>
          opt
            .setName('member')
            .setDescription('Callsign, VATSIM CID, or Name')
            .setRequired(true)
            .setAutocomplete(true)
        )
    )

    // /roster list
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('[Mentor/Admin] View the current vHKGFS Crew Roster')
        .addStringOption((opt) =>
          opt
            .setName('filter')
            .setDescription('Optional status filter')
            .setRequired(false)
            .addChoices(
              { name: 'All Crew', value: 'all' },
              { name: 'Active Only', value: 'active' },
              { name: 'Inactive Only', value: 'inactive' }
            )
        )
    );
}

async function handleRosterAutocomplete(interaction) {
  if (!isRosterEnabled()) {
    return interaction.respond([]);
  }
  const focused = interaction.options.getFocused(true);
  if (focused.name !== 'member') {
    return interaction.respond([]);
  }

  try {
    const query = String(focused.value || '').trim().toLowerCase();
    const members = await getMembersForAutocomplete();
    const filtered = members
      .filter((m) => {
        if (!query) return true;
        return (
          m.callsign.toLowerCase().includes(query) ||
          m.name.toLowerCase().includes(query) ||
          m.vatsimCid.includes(query)
        );
      })
      .sort(naturalCallsignCompare)
      .slice(0, 25);

    const choices = filtered.map((m) => ({
      name: `${m.callsign} • ${m.name} (${m.vatsimCid}) [${m.active ? 'Active' : 'Inactive'}]`.slice(
        0,
        100
      ),
      value: m.callsign || m.vatsimCid,
    }));

    return interaction.respond(choices);
  } catch (err) {
    console.error('Roster autocomplete error:', err.message);
    return interaction.respond([]);
  }
}

async function handleRosterCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  const member = interaction.member;

  if (!isRosterEnabled()) {
    return interaction.reply({
      content:
        'Crew Roster sync is not enabled yet. Set `ROSTER_SHEETS_SPREADSHEET_ID` in your Environment Variables and restart the bot.',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (sub === 'list') {
    if (!isMentor(member, config)) {
      return interaction.reply({
        content:
          'You do not have permission to view the roster via command. Required: **Mentor / Admin** role.',
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const filter = interaction.options.getString('filter') || 'all';
    const data = await listRosterMembers();

    let rows = [...data.members].sort(naturalCallsignCompare);
    if (filter === 'active') rows = rows.filter((m) => m.active);
    if (filter === 'inactive') rows = rows.filter((m) => !m.active);

    const lines = rows.map(
      (m) =>
        `\`${m.callsign.padEnd(6, ' ')}\` **${m.name}** — CID \`${m.vatsimCid}\` (${m.active ? 'Active' : 'Inactive'})`
    );

    const description =
      lines.length > 0
        ? lines.join('\n').slice(0, 3900)
        : 'No crew members matched this filter.';

    const embed = new EmbedBuilder()
      .setColor(0x1d6fd8)
      .setTitle('vHKGFS Crew Operations Roster')
      .setDescription(description)
      .addFields(
        { name: 'Total Crew', value: `**${data.members.length}**`, inline: true },
        { name: 'Active Duty', value: `**${data.activeCount}**`, inline: true },
        { name: 'Inactive', value: `**${data.inactiveCount}**`, inline: true }
      )
      .setFooter({
        text: `${data.lastUpdated} • Live on roster.vhkgfs.org`,
      })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  }

  // All write commands (add, status, remove) require Admin
  if (!isAdmin(member, config)) {
    return interaction.reply({
      content:
        'You do not have permission to modify the vHKGFS Roster. Required: **Admin** role.',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (sub === 'add') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const name = interaction.options.getString('name', true);
    const vatsimCid = interaction.options.getString('vatsim_cid', true);
    const callsign = interaction.options.getString('callsign', true);
    const activeOpt = interaction.options.getBoolean('active');
    const active = activeOpt === null ? true : activeOpt;

    const added = await addRosterMember({ name, vatsimCid, callsign, active });
    invalidateCache();

    logAudit(interaction, {
      action: `/roster add — ${added.callsign}`,
      category: 'create',
      fields: [
        { name: 'Name', value: added.name, inline: true },
        { name: 'VATSIM CID', value: `\`${added.vatsimCid}\``, inline: true },
        { name: 'Active', value: added.active ? 'TRUE' : 'FALSE', inline: true },
      ],
    });

    const embed = new EmbedBuilder()
      .setColor(0x16a34a)
      .setTitle(`Added to vHKGFS Roster — ${added.callsign}`)
      .addFields(
        { name: 'Name', value: added.name, inline: true },
        { name: 'VATSIM CID', value: `\`${added.vatsimCid}\``, inline: true },
        { name: 'Callsign / ID', value: `\`${added.callsign}\``, inline: true },
        {
          name: 'Status',
          value: added.active ? '**Active (TRUE)**' : '**Inactive (FALSE)**',
          inline: true,
        },
        { name: 'Total Crew', value: `**${added.totalCrew}**`, inline: true },
        { name: 'Sheet Footer', value: `\`${added.lastUpdated}\``, inline: true }
      )
      .setFooter({
        text: `Updated by ${formatUserLabel(interaction.user, interaction.member)} • Live on roster.vhkgfs.org`,
      })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === 'status') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const identifier = interaction.options.getString('member', true);
    const active = interaction.options.getBoolean('active', true);

    const updated = await updateRosterStatus(identifier, active);
    invalidateCache();

    logAudit(interaction, {
      action: `/roster status — ${updated.callsign}`,
      category: 'warn',
      fields: [
        { name: 'Name', value: updated.name, inline: true },
        {
          name: 'Change',
          value: `${updated.previousActive ? 'Active' : 'Inactive'} → **${updated.active ? 'Active' : 'Inactive'}**`,
          inline: true,
        },
      ],
    });

    const embed = new EmbedBuilder()
      .setColor(updated.active ? 0x16a34a : 0xd97706)
      .setTitle(`Roster Status Updated — ${updated.callsign}`)
      .addFields(
        { name: 'Pilot', value: `${updated.name} (CID \`${updated.vatsimCid}\`)`, inline: false },
        {
          name: 'Status Change',
          value: `${updated.previousActive ? 'Active' : 'Inactive'} → **${updated.active ? 'Active' : 'Inactive'}**`,
          inline: true,
        },
        { name: 'Sheet Footer', value: `\`${updated.lastUpdated}\``, inline: true }
      )
      .setFooter({
        text: `Updated by ${formatUserLabel(interaction.user, interaction.member)} • Live on roster.vhkgfs.org`,
      })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === 'remove') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const identifier = interaction.options.getString('member', true);
    const result = await removeRosterMember(identifier);
    invalidateCache();

    logAudit(interaction, {
      action: `/roster remove — ${result.removed.callsign}`,
      category: 'danger',
      fields: [
        { name: 'Name', value: result.removed.name, inline: true },
        { name: 'VATSIM CID', value: `\`${result.removed.vatsimCid}\``, inline: true },
      ],
    });

    const embed = new EmbedBuilder()
      .setColor(0x991b1b)
      .setTitle(`Removed from vHKGFS Roster — ${result.removed.callsign}`)
      .addFields(
        { name: 'Name', value: result.removed.name, inline: true },
        { name: 'VATSIM CID', value: `\`${result.removed.vatsimCid}\``, inline: true },
        { name: 'Remaining Crew', value: `**${result.totalCrew}**`, inline: true },
        { name: 'Sheet Footer', value: `\`${result.lastUpdated}\``, inline: false }
      )
      .setFooter({
        text: `Removed by ${formatUserLabel(interaction.user, interaction.member)} • Live on roster.vhkgfs.org`,
      })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  }
}

module.exports = {
  buildRosterCommand,
  handleRosterAutocomplete,
  handleRosterCommand,
};
