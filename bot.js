require("dotenv").config();

const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { Client, GatewayIntentBits, EmbedBuilder } = require("discord.js");

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

const TOKEN = process.env.DISCORD_TOKEN;
const OVERVIEW_CHANNEL_ID = process.env.OVERVIEW_CHANNEL_ID;
const VILLAGE_LOG_CHANNEL_ID = process.env.VILLAGE_LOG_CHANNEL_ID;
const PLAYER_NAME = process.env.PLAYER_NAME;
const WORLD_BASE_URL = process.env.WORLD_BASE_URL;

const VILLAGE_INTERVAL_MINUTES = 10;
const STATE_FILE = path.join(__dirname, "state.json");

function defaultState() {
  return {
    overviewMessageId: null,

    initializedVillages: false,
    lastVillageIds: [],
    lastVillageOwnersById: {},

    lastOverviewBash: {
      all: null,
      att: null,
      def: null,
    },

    dayKey: null,
    dayStartBash: {
      all: null,
      att: null,
      def: null,
    },

    dayVillageStats: {
      gainedCount: 0,
      lostCount: 0,
      gainedList: [],
      lostList: [],
    },

    postedVillageEvents: [],
    lastHourlyJustinTextHourKey: null,
  };
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    return defaultState();
  }

  try {
    return { ...defaultState(), ...JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) };
  } catch {
    return defaultState();
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
}

async function fetchText(url) {
  const res = await axios.get(url, {
    timeout: 20000,
    responseType: "text",
  });
  return res.data;
}

function nowDate() {
  return new Date();
}

function nowString() {
  return nowDate().toLocaleString("de-DE");
}

function timeString() {
  return nowDate().toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function currentDayKey() {
  const d = nowDate();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function currentHourKey() {
  const d = nowDate();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  return `${y}-${m}-${day}-${h}`;
}

function formatNumber(num) {
  if (num === null || num === undefined || Number.isNaN(num)) {
    return "nicht verfügbar";
  }
  return Number(num).toLocaleString("de-DE");
}

function formatDiff(num) {
  if (num === null || num === undefined || Number.isNaN(num)) {
    return "0";
  }
  const sign = num > 0 ? "+" : "";
  return `${sign}${Number(num).toLocaleString("de-DE")}`;
}

function getDisplayOwnerName(name) {
  if (!name || name === "Barbarendorf / unbekannt") {
    return "Bubi";
  }
  return name;
}

function prunePostedVillageEvents(state) {
  const now = Date.now();
  const keepMs = 1000 * 60 * 60 * 24 * 7;
  state.postedVillageEvents = state.postedVillageEvents.filter(
    (e) => now - e.ts < keepMs
  );
}

function makeVillageEventKey(type, villageId, otherPlayerName) {
  return `${type}:${villageId}:${otherPlayerName || "unknown"}`;
}

function wasEventPosted(state, key) {
  return state.postedVillageEvents.some((e) => e.key === key);
}

function markEventPosted(state, key) {
  state.postedVillageEvents.push({
    key,
    ts: Date.now(),
  });
}

function resetDailyStateIfNeeded(state, currentBash) {
  const today = currentDayKey();

  if (state.dayKey !== today) {
    state.dayKey = today;
    state.dayStartBash = {
      all: currentBash.allBash,
      att: currentBash.attBash,
      def: currentBash.defBash,
    };
    state.dayVillageStats = {
      gainedCount: 0,
      lostCount: 0,
      gainedList: [],
      lostList: [],
    };
  }
}

async function getPlayers() {
  const txt = await fetchText(`${WORLD_BASE_URL}/player.txt`);
  const lines = txt.split("\n").filter(Boolean);

  const playersById = new Map();
  let currentPlayer = null;

  for (const line of lines) {
    const [id, name, tribeId, villages, points, rank] = line.split(",");

    const player = {
      id,
      name,
      tribeId,
      villages: Number(villages),
      points: Number(points),
      rank: Number(rank),
    };

    playersById.set(id, player);

    if (name === PLAYER_NAME) {
      currentPlayer = player;
    }
  }

  if (!currentPlayer) {
    throw new Error(`Spieler "${PLAYER_NAME}" nicht gefunden.`);
  }

  return { playersById, currentPlayer };
}

async function getVillages() {
  const txt = await fetchText(`${WORLD_BASE_URL}/village.txt`);
  const lines = txt.split("\n").filter(Boolean);

  const villages = [];
  const villagesById = new Map();

  for (const line of lines) {
    const [id, name, x, y, ownerId, points] = line.split(",");

    const village = {
      id,
      name,
      x: Number(x),
      y: Number(y),
      ownerId,
      points: Number(points),
    };

    villages.push(village);
    villagesById.set(id, village);
  }

  return { villages, villagesById };
}

function parseRankingLine(line) {
  const parts = line.split(",");

  if (parts.length >= 3) {
    return {
      rank: Number(parts[0]),
      playerId: parts[1],
      points: Number(parts[2]),
    };
  }

  if (parts.length >= 2) {
    return {
      rank: null,
      playerId: parts[0],
      points: Number(parts[1]),
    };
  }

  return null;
}

async function readRankingFile(url, playerId) {
  try {
    const txt = await fetchText(url);
    const lines = txt.split("\n").filter(Boolean);

    for (const line of lines) {
      const parsed = parseRankingLine(line);
      if (!parsed) continue;
      if (parsed.playerId === playerId) {
        return parsed.points;
      }
    }
  } catch {
    return null;
  }

  return null;
}

async function getBashPoints(playerId) {
  const att = await readRankingFile(`${WORLD_BASE_URL}/kill_att.txt`, playerId);
  const def = await readRankingFile(`${WORLD_BASE_URL}/kill_def.txt`, playerId);
  const all = await readRankingFile(`${WORLD_BASE_URL}/kill_all.txt`, playerId);

  return {
    attBash: att,
    defBash: def,
    allBash: all,
  };
}

function getOwnedVillages(allVillages, playerId) {
  return allVillages.filter((v) => v.ownerId === playerId);
}

function diffVillages(oldIds, currentVillages) {
  const oldSet = new Set(oldIds);
  const currentSet = new Set(currentVillages.map((v) => v.id));

  const gained = currentVillages.filter((v) => !oldSet.has(v.id));
  const lostIds = [...oldSet].filter((id) => !currentSet.has(id));

  return { gained, lostIds };
}

function buildVillageOwnersMap(villages) {
  const owners = {};
  for (const village of villages) {
    owners[village.id] = village.ownerId || null;
  }
  return owners;
}

function pushUniqueDayEvent(list, line, max = 20) {
  if (!list.includes(line)) {
    list.unshift(line);
    if (list.length > max) list.length = max;
  }
}

function formatEventList(list) {
  if (!list || !list.length) return "keine";
  return list.join("\n");
}

function buildOverviewEmbed(player, bash, dailyBash, diff, dayVillageStats) {
  return new EmbedBuilder()
    .setColor(0xF39C12)
    .setTitle("📊 Statistik 251")
    .setDescription(
      [
        `**Spieler:** ${player.name}`,
        `**Rang:** ${formatNumber(player.rank)}`,
        `**Punkte:** ${formatNumber(player.points)}`,
        `**Dörfer:** ${formatNumber(player.villages)}`,
        ``,
        `## ⚔️ Bashpunkte gesamt`,
        `**Gesamt:** ${formatNumber(bash.allBash)}`,
        `**Off:** ${formatNumber(bash.attBash)}`,
        `**Deff:** ${formatNumber(bash.defBash)}`,
        ``,
        `## 📅 Heutige Bashpunkte ab 00:00`,
        `**Gesamt heute:** ${formatNumber(dailyBash.all)}`,
        `**Off heute:** ${formatNumber(dailyBash.att)}`,
        `**Deff heute:** ${formatNumber(dailyBash.def)}`,
        ``,
        `## 🔥 Zuwachs seit letzter Aktualisierung`,
        `**Gesamt Δ:** ${formatDiff(diff.all)}`,
        `**Off Δ:** ${formatDiff(diff.att)}`,
        `**Deff Δ:** ${formatDiff(diff.def)}`,
        ``,
        `## 🟢 Heute eroberte Dörfer`,
        `**Anzahl:** ${formatNumber(dayVillageStats.gainedCount)}`,
        `${formatEventList(dayVillageStats.gainedList)}`,
        ``,
        `## 🔴 Heute verlorene Dörfer`,
        `**Anzahl:** ${formatNumber(dayVillageStats.lostCount)}`,
        `${formatEventList(dayVillageStats.lostList)}`,
        ``,
        `**Letztes Update:** ${nowString()}`,
        ``,
        `*Nicht so Hasch Freundchen!*`,
      ].join("\n")
    );
}

function buildGainEmbed(village, previousOwnerName) {
  return new EmbedBuilder()
    .setColor(0x2ECC71)
    .setTitle("🟢 EROBERT")
    .setDescription(
      `${timeString()} - (${village.x}|${village.y}) - ${village.name} - ${getDisplayOwnerName(previousOwnerName)}`
    );
}

function buildLossEmbed(village, newOwnerName) {
  return new EmbedBuilder()
    .setColor(0xE74C3C)
    .setTitle("🔴 VERLOREN")
    .setDescription(
      `${timeString()} - (${village?.x ?? "?"}|${village?.y ?? "?"}) - ${village?.name || "Unbekannt"} - ${getDisplayOwnerName(newOwnerName)}`
    );
}

async function upsertOverviewMessage(channel, state, embed) {
  if (!state.overviewMessageId) {
    const msg = await channel.send({ embeds: [embed] });
    state.overviewMessageId = msg.id;
    saveState(state);
    return;
  }

  try {
    const msg = await channel.messages.fetch(state.overviewMessageId);
    await msg.edit({ embeds: [embed] });
  } catch {
    const msg = await channel.send({ embeds: [embed] });
    state.overviewMessageId = msg.id;
    saveState(state);
  }
}

async function runOverviewUpdate() {
  const state = loadState();
  const { currentPlayer } = await getPlayers();
  const bash = await getBashPoints(currentPlayer.id);

  resetDailyStateIfNeeded(state, bash);

  const diff = {
    all:
      state.lastOverviewBash.all === null || bash.allBash === null
        ? 0
        : bash.allBash - state.lastOverviewBash.all,
    att:
      state.lastOverviewBash.att === null || bash.attBash === null
        ? 0
        : bash.attBash - state.lastOverviewBash.att,
    def:
      state.lastOverviewBash.def === null || bash.defBash === null
        ? 0
        : bash.defBash - state.lastOverviewBash.def,
  };

  const dailyBash = {
    all:
      state.dayStartBash.all === null || bash.allBash === null
        ? 0
        : bash.allBash - state.dayStartBash.all,
    att:
      state.dayStartBash.att === null || bash.attBash === null
        ? 0
        : bash.attBash - state.dayStartBash.att,
    def:
      state.dayStartBash.def === null || bash.defBash === null
        ? 0
        : bash.defBash - state.dayStartBash.def,
  };

  const overviewChannel = await client.channels.fetch(OVERVIEW_CHANNEL_ID);
  const embed = buildOverviewEmbed(
    currentPlayer,
    bash,
    dailyBash,
    diff,
    state.dayVillageStats
  );

  await upsertOverviewMessage(overviewChannel, state, embed);

  state.lastOverviewBash = {
    all: bash.allBash,
    att: bash.attBash,
    def: bash.defBash,
  };

  saveState(state);
  console.log(`[${new Date().toISOString()}] Übersicht aktualisiert`);
}

async function runVillageUpdate() {
  const state = loadState();
  prunePostedVillageEvents(state);

  const [{ playersById, currentPlayer }, { villages, villagesById }] = await Promise.all([
    getPlayers(),
    getVillages(),
  ]);

  const bash = await getBashPoints(currentPlayer.id);
  resetDailyStateIfNeeded(state, bash);

  const villageLogChannel = await client.channels.fetch(VILLAGE_LOG_CHANNEL_ID);
  const ownedVillages = getOwnedVillages(villages, currentPlayer.id);
  const currentOwnersById = buildVillageOwnersMap(villages);

  if (!state.initializedVillages) {
    state.lastVillageIds = ownedVillages.map((v) => v.id);
    state.lastVillageOwnersById = currentOwnersById;
    state.initializedVillages = true;
    saveState(state);
    console.log(`[${new Date().toISOString()}] Dorfstatus initialisiert`);
    return;
  }

  const diff = diffVillages(state.lastVillageIds, ownedVillages);
  const gained = diff.gained;
  const lostIds = diff.lostIds;

  for (const village of gained) {
    const currentVillage = villagesById.get(village.id) || village;
    const previousOwnerId = state.lastVillageOwnersById[village.id];
    const previousOwner = previousOwnerId ? playersById.get(previousOwnerId) : null;
    const previousOwnerName = previousOwner?.name || "Bubi";

    const line = `${timeString()} - (${currentVillage.x}|${currentVillage.y}) - ${currentVillage.name} - ${getDisplayOwnerName(previousOwnerName)}`;
    const eventKey = makeVillageEventKey("gain", village.id, previousOwnerName);

    if (!wasEventPosted(state, eventKey)) {
      await villageLogChannel.send({
        embeds: [buildGainEmbed(currentVillage, previousOwnerName)],
      });
      markEventPosted(state, eventKey);
    }

    state.dayVillageStats.gainedCount += 1;
    pushUniqueDayEvent(state.dayVillageStats.gainedList, line);
  }

  for (const lostId of lostIds) {
    const village = villagesById.get(lostId);
    const newOwner = village?.ownerId ? playersById.get(village.ownerId) : null;
    const newOwnerName = newOwner?.name || "Bubi";

    const line = `${timeString()} - (${village?.x ?? "?"}|${village?.y ?? "?"}) - ${village?.name || "Unbekannt"} - ${getDisplayOwnerName(newOwnerName)}`;
    const eventKey = makeVillageEventKey("loss", lostId, newOwnerName);

    if (!wasEventPosted(state, eventKey)) {
      await villageLogChannel.send({
        embeds: [buildLossEmbed(village, newOwnerName)],
      });
      markEventPosted(state, eventKey);
    }

    state.dayVillageStats.lostCount += 1;
    pushUniqueDayEvent(state.dayVillageStats.lostList, line);
  }

  const minute = nowDate().getMinutes();
  if (minute < 10) {
    const hourKey = currentHourKey();
    if (state.lastHourlyJustinTextHourKey !== hourKey) {
      await villageLogChannel.send("Keiner ist so Kuschelig wie Justin!");
      state.lastHourlyJustinTextHourKey = hourKey;
    }
  }

  state.lastVillageIds = ownedVillages.map((v) => v.id);
  state.lastVillageOwnersById = currentOwnersById;
  saveState(state);

  console.log(`[${new Date().toISOString()}] Dörfer aktualisiert`);
}

function msUntilNextOverviewRun() {
  const now = new Date();
  const next = new Date(now);

  next.setSeconds(0, 0);

  if (now.getMinutes() < 30) {
    next.setMinutes(30);
  } else {
    next.setHours(next.getHours() + 1);
    next.setMinutes(0);
  }

  return next.getTime() - now.getTime();
}

function scheduleOverviewLoop() {
  const delay = msUntilNextOverviewRun();

  setTimeout(async () => {
    try {
      await runOverviewUpdate();
    } catch (err) {
      console.error("Fehler bei Übersicht:", err.message);
    }

    scheduleOverviewLoop();
  }, delay);
}

client.once("clientReady", async () => {
  console.log(`Bot online als ${client.user.tag}`);

  try {
    await runOverviewUpdate();
  } catch (err) {
    console.error("Fehler bei Übersicht:", err.message);
  }

  try {
    await runVillageUpdate();
  } catch (err) {
    console.error("Fehler bei Dörfern:", err.message);
  }

  scheduleOverviewLoop();

  setInterval(async () => {
    try {
      await runVillageUpdate();
    } catch (err) {
      console.error("Fehler bei Dörfern:", err.message);
    }
  }, VILLAGE_INTERVAL_MINUTES * 60 * 1000);
});

console.log("DISCORD_TOKEN vorhanden:", !!process.env.DISCORD_TOKEN);
console.log("DISCORD_TOKEN Länge:", (process.env.DISCORD_TOKEN || "").length);
console.log(
  "DISCORD_TOKEN Anfang:",
  (process.env.DISCORD_TOKEN || "").slice(0, 8)
);

client.login(TOKEN);