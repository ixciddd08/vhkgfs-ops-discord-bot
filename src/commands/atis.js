const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const { config } = require('../config');
const { isAdmin } = require('../utils/permissions');

const ATIS_URL = 'https://atis.cad.gov.hk/ATIS/ATISweb/atis.php';
const REFRESH_COOLDOWN_MS = 30 * 1000;

let lastAtisMessage = null;
let lastAtisKey = '';
let lastRefreshAtMs = 0;
let autoUpdaterHandle = null;

function buildAtisCommand() {
  return new SlashCommandBuilder()
    .setName('atis')
    .setDescription('[Admin] Show Hong Kong (VHHH) Departure & Arrival ATIS')
    .setDMPermission(false);
}

/**
 * Fetches and parses Hong Kong (VHHH) A-ATIS and D-ATIS from CAD ATISweb.
 */
async function fetchHongKongAtis() {
  const res = await fetch(ATIS_URL, {
    headers: {
      'User-Agent': 'vHKGFS-Ops-Discord-Bot/1.0',
    },
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from CAD ATISweb`);
  }

  const html = await res.text();

  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|td|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();

  const arrivalMatch = text.match(
    /(?:VHHH\s+ARR(?:IVAL)?\s+ATIS|A-ATIS|ARRIVAL\s+ATIS)[\s\S]*?(?=(?:VHHH\s+DEP(?:ARTURE)?\s+ATIS|D-ATIS|DEPARTURE\s+ATIS|$))/i
  );
  const departureMatch = text.match(
    /(?:VHHH\s+DEP(?:ARTURE)?\s+ATIS|D-ATIS|DEPARTURE\s+ATIS)[\s\S]*/i
  );

  const cleanBlock = (raw) =>
    raw
      .replace(/Remarks:[\s\S]*/i, '')
      .replace(/\n\s*DEPARTURE\s*$/i, '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, 750);

  const arrival = arrivalMatch ? cleanBlock(arrivalMatch[0]) : null;
  const departure = departureMatch ? cleanBlock(departureMatch[0]) : null;

  return { arrival, departure, rawFallback: text.slice(0, 1500) };
}

/**
 * Builds the Discord message payload matching the vHKGFS ATIS layout.
 */
function buildAtisMessage({ arrival, departure, rawFallback }) {
  const unixNow = Math.floor(Date.now() / 1000);

  const depInfo = departure?.match(/ATIS\s+([A-Z])\b/i)?.[1];
  const arrInfo = arrival?.match(/ATIS\s+([A-Z])\b/i)?.[1];
  const qnh = (departure || arrival)?.match(/QNH\s+(\d{3,4}HPA)/i)?.[1];

  const summaryParts = [];
  if (depInfo) summaryParts.push(`DEP Info **${depInfo}**`);
  if (arrInfo) summaryParts.push(`ARR Info **${arrInfo}**`);
  if (qnh) summaryParts.push(`QNH **${qnh}**`);

  const lines = [
    summaryParts.length > 0
      ? `**vHKGFS • Hong Kong (VHHH)** — ${summaryParts.join(' | ')}`
      : `**vHKGFS • Hong Kong (VHHH) ATIS**`,
    '',
  ];

  if (departure || arrival) {
    lines.push('### VHHH Departure ATIS:');
    lines.push(`\`\`\`\n${departure || 'Unavailable'}\n\`\`\``);
    lines.push('### VHHH Arrival ATIS:');
    lines.push(`\`\`\`\n${arrival || 'Unavailable'}\n\`\`\``);
  } else {
    lines.push('### VHHH ATIS:');
    lines.push(`\`\`\`\n${rawFallback}\n\`\`\``);
  }

  lines.push(`[View on CAD](<${ATIS_URL}>)`);
  lines.push(`Last updated: <t:${unixNow}:F>`);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('refresh_atis')
      .setLabel('Refresh ATIS')
      .setStyle(ButtonStyle.Primary)
  );

  return {
    content: lines.join('\n').slice(0, 2000),
    components: [row],
  };
}

function startAtisAutoUpdater() {
  stopAtisAutoUpdater();
  const intervalMs = config.atis.updateIntervalMinutes * 60 * 1000;

  autoUpdaterHandle = setInterval(async () => {
    if (!lastAtisMessage) return;
    try {
      const data = await fetchHongKongAtis();
      const newKey = `${data.departure || ''}|${data.arrival || ''}`;
      if (newKey && newKey !== lastAtisKey) {
        lastAtisKey = newKey;
        await lastAtisMessage.edit(buildAtisMessage(data));
        console.log('Auto-updated ATIS message.');
      }
    } catch (err) {
      console.error('Auto-update ATIS failed:', err.message);
    }
  }, intervalMs);

  console.log(
    `ATIS auto-updater started (every ${config.atis.updateIntervalMinutes} min).`
  );
}

function stopAtisAutoUpdater() {
  if (autoUpdaterHandle) {
    clearInterval(autoUpdaterHandle);
    autoUpdaterHandle = null;
  }
}

async function handleAtisCommand(interaction) {
  if (!isAdmin(interaction.member, config)) {
    return interaction.reply({
      content:
        'You do not have permission to use `/atis`. Required: **Admin** role.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const data = await fetchHongKongAtis();
    lastAtisKey = `${data.departure || ''}|${data.arrival || ''}`;
    lastRefreshAtMs = Date.now();
    lastAtisMessage = await interaction.channel.send(buildAtisMessage(data));
    await interaction.editReply('ATIS posted!');
  } catch (err) {
    console.error('Error fetching ATIS:', err);
    await interaction.editReply(
      `Failed to fetch Hong Kong ATIS from CAD ATISweb: \`${err.message}\``
    );
  }
}

async function handleAtisRefreshButton(interaction) {
  const remainingMs = REFRESH_COOLDOWN_MS - (Date.now() - lastRefreshAtMs);
  if (remainingMs > 0) {
    const waitSec = Math.ceil(remainingMs / 1000);
    return interaction.reply({
      content: `ATIS was just refreshed—please wait **${waitSec}s** before refreshing again.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferUpdate();
  try {
    lastRefreshAtMs = Date.now();
    const data = await fetchHongKongAtis();
    lastAtisKey = `${data.departure || ''}|${data.arrival || ''}`;
    await interaction.editReply(buildAtisMessage(data));
  } catch (err) {
    console.error('Error refreshing ATIS:', err);
  }
}

module.exports = {
  buildAtisCommand,
  fetchHongKongAtis,
  buildAtisMessage,
  startAtisAutoUpdater,
  stopAtisAutoUpdater,
  handleAtisCommand,
  handleAtisRefreshButton,
};
