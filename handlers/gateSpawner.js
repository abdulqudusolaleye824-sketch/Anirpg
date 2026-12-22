const { GateManager } = require('../rpg/dungeons/GateManager');
const path = require('path');
const fs = require('fs');

function levelToRank(avgLevel) {
  if (avgLevel >= 160) return 'S';
  if (avgLevel >= 120) return 'A';
  if (avgLevel >= 90)  return 'B';
  if (avgLevel >= 60)  return 'C';
  if (avgLevel >= 30)  return 'D';
  if (avgLevel >= 10)  return 'E';
  return 'E';
}

function gateImage(rank) {
  return GateManager.getGateImage(rank);
}

function gateCaption(gate) {
  const id = gate.id;
  const isBoth = gate.currency === 'both' || ['B','A','S','SS'].includes(gate.rank);
  const priceLine = gate.isFree
    ? `「GATE PRICE: FREE」`
    : isBoth
      ? `「GATE PRICE: ${gate.purchasePrice.toLocaleString()} 💠 Nexus + ${gate.manaPrice.toLocaleString()} 💎 Mana Stones」`
      : `「GATE PRICE: ${gate.purchasePrice.toLocaleString()} 💠 Nexus」`;
  const gateIdLine = `「GATE ID: ${id}」`;
  const buyInstruction = `🛒 BUY COMMAND: Reply to this message with /gate buy`;

  if (gate.rank === 'E' || gate.rank === 'D' || gate.rank === 'C') {
    const article = (gate.rank === 'E') ? 'An' : 'A';
    return [
      `╭━━━━━━━「 GATE ALERT 」━━━━━━━╮`,
      `A dimensional rift has appeared.`,
      ``,
      `${article} **${gate.rank}-Rank Gate** has manifested in the area.`,
      ``,
      `Hunters are advised to proceed with caution.`,
      ``,
      `「GATE STATUS: ACTIVE」`,
      `「THREAT LEVEL: ${gate.rank}」`,
      gateIdLine,
      priceLine,
      ``,
      buyInstruction,
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
    ].join('\n');
  }

  if (gate.rank === 'B') {
    return [
      `╭━━━━━━━「 GATE ALERT 」━━━━━━━╮`,
      `A dimensional rift has appeared.`,
      ``,
      `A **B-Rank Gate** has manifested.`,
      ``,
      `The energy radiating from the Gate is considerably stronger than normal.`,
      ``,
      `Hunters are advised to prepare accordingly.`,
      ``,
      `「GATE STATUS: ACTIVE」`,
      `「THREAT LEVEL: B」`,
      gateIdLine,
      priceLine,
      ``,
      buyInstruction,
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
    ].join('\n');
  }

  if (gate.rank === 'A') {
    return [
      `╭━━━━━━━「 GATE ALERT 」━━━━━━━╮`,
      `A dimensional rift has appeared.`,
      ``,
      `An **A-Rank Gate** has manifested.`,
      ``,
      `A powerful presence can be detected beyond the rift.`,
      ``,
      `Hunters are advised to exercise extreme caution.`,
      ``,
      `「GATE STATUS: ACTIVE」`,
      `「THREAT LEVEL: A」`,
      gateIdLine,
      priceLine,
      ``,
      buyInstruction,
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
    ].join('\n');
  }

  const isDisaster = gate.rank === 'DISASTER';
  const isSS = String(gate.rank || '').toUpperCase() === 'SS';
  const _thr = isDisaster ? 'DISASTER' : isSS ? 'SS' : 'S';
  return [
    `╔════════「 ⚠️ SYSTEM WARNING ⚠️ 」════════╗`,
    ``,
    `**ANOMALY DETECTED.**`,
    ``,
    `A dimensional rift of **extraordinary magnitude** has appeared.`,
    ``,
    `The Gate's energy output is rapidly exceeding measurable limits.`,
    ``,
    `A **${isDisaster ? 'DISASTER-CLASS' : _thr}-Rank Gate** has manifested.`,
    ``,
    `All nearby hunters are advised to **evacuate immediately.**`,
    ``,
    `「GATE STATUS: ⚠️ CRITICAL」`,
    `「THREAT LEVEL: ${_thr}」`,
    `「ANOMALY INDEX: ████████」`,
    gateIdLine,
    priceLine,
    ``,
    buyInstruction,
    ``,
    `**Whatever lies beyond this Gate...**`,
    `**is not something to be taken lightly.**`,
    ``,
    `╚══════════════════════════════════════╝`,
  ].join('\n');
}

const PENALTY_TRIGGER_MS   = 23 * 60 * 60 * 1000;
const PENALTY_DURATION_MS  = 48 * 60 * 60 * 1000;
const GATE_LOCK_MS         = 24 * 60 * 60 * 1000;

// ── Push #68: gate spawn cadence ────────────────────────────────────────────
// Exactly ONE gate per 2-hour WAT window (midnight–2am → 1 gate, 2am–4am →
// 1 gate, ... 22–24 → 1 gate), dropping at a RANDOM moment inside the window.
// WAT = UTC+1 (the game's house timezone).
const WAT_OFFSET_MS = 3600000;
const WINDOW_MS     = 2 * 60 * 60 * 1000;
const MIN_LEAD_MS   = 10 * 60 * 1000; // never schedule a spawn <10min out
// Owner (12-02): gates per dungeon GC per day are capped. Public GCs get 5 gates a day;
// Pro GCs get 7. Counted per WAT calendar day and persisted in db.gateSpawnMeta[chatId].
const DAILY_GATE_CAP = 5;
const PRO_DAILY_GATE_CAP = 7;
function gateDayKey(now = Date.now()) { return new Date(now + WAT_OFFSET_MS).toISOString().slice(0, 10); } // WAT calendar day
function isProGCNow(db, chatId) { try { return require('../rpg/utils/ProGC').isProGC(db, chatId); } catch (e) { return false; } }

class GateSpawner {
  static activeTimers = {};
  static activeContexts = {};
  static manualTimers = {};
  static manualInFlight = new Set();
  // batch-23 (legacy): gates every 30–45 min — superseded by Push #68 windows.
  static SPAWN_MIN_INTERVAL = 30;
  static SPAWN_MAX_INTERVAL = 45;

  static watWindowIndex(now = Date.now()) {
    return Math.floor((now + WAT_OFFSET_MS) / WINDOW_MS);
  }
  static windowRange(idx) {
    const start = idx * WINDOW_MS - WAT_OFFSET_MS;
    return { start, end: start + WINDOW_MS };
  }

  static initialize(sock, chatId, getDatabase, saveDatabase) {
    if (!sock) return;
    if (this.activeTimers[chatId]) return;
    this.activeContexts[chatId] = { sock, getDatabase, saveDatabase };
    // Batch-50: restart wiped the static maps — heal them first.
    try { GateManager.rehydrateFromDb(getDatabase()); } catch (e) {}
    // Batch-50: resume a persisted countdown instead of rolling fresh.
    try {
      const db = getDatabase();
      const meta = (db.gateSpawnMeta && db.gateSpawnMeta[chatId]) || {};
      if (meta.nextSpawnAt && meta.nextSpawnAt > Date.now()) {
        const wait = meta.nextSpawnAt - Date.now();
        console.log(`[GATE] Resumed spawn countdown for ${chatId}: ${Math.ceil(wait / 60000)} min left`);
        this.activeTimers[chatId] = setTimeout(() => {
          this.spawnGate(sock, chatId, getDatabase, saveDatabase);
        }, wait);
        return;
      }
      if (meta.nextSpawnAt && meta.nextSpawnAt <= Date.now()) {
        console.log(`[GATE] Spawn overdue for ${chatId} — firing in 45s`);
        this.activeTimers[chatId] = setTimeout(() => {
          this.spawnGate(sock, chatId, getDatabase, saveDatabase);
        }, 45000);
        return;
      }
    } catch (e) {}
    this.scheduleNextGate(sock, chatId, getDatabase, saveDatabase);
  }

  static hasUnboughtGate(chatId) {
    const gates = GateManager.gatesByChat?.[chatId] || [];
    for (const gid of gates) {
      const g = GateManager.activeGates?.[gid];
      if (g && g.chatId === chatId && !g.owned && !g.purchased && !g.isFree && !g.cleared && !g.broken && g.active) return g;
    }
    return null;
  }

  static scheduleNextGate(sock, chatId, getDatabase, saveDatabase, _now = Date.now()) {
    // A timer change may race an in-flight announcement. Keep one timer per chat.
    if (this.activeTimers[chatId]) clearTimeout(this.activeTimers[chatId]);
    delete this.activeTimers[chatId];
    const now = _now;
    const db = getDatabase();
    if (!db.gateSpawnMeta) db.gateSpawnMeta = {};
    const meta = db.gateSpawnMeta[chatId] = db.gateSpawnMeta[chatId] || {};

    // Owner-set global cadence: fixed intervals, persisted across restart.
    // The unbought-gate lock still applies; daily caps are bypassed only while set.
    const hours = Number(db.system?.gateSpawnIntervalHours);
    if (Number.isFinite(hours) && hours >= 0.1 && hours <= 168) {
      const targetAt = now + hours * 60 * 60 * 1000;
      meta.nextSpawnAt = targetAt;
      meta.spawnWindow = null;
      this.activeTimers[chatId] = setTimeout(() => this.spawnGate(sock, chatId, getDatabase, saveDatabase), Math.max(1000, targetAt - Date.now()));
      if (saveDatabase) saveDatabase();
      return;
    }

    // Resume a valid persisted countdown (Batch-50): still in the future and
    // inside the CURRENT 2h window.
    const curIdx = this.watWindowIndex(now);
    const cur = this.windowRange(curIdx);
    if (meta.nextSpawnAt && meta.nextSpawnAt > now && meta.nextSpawnAt <= cur.end) {
      const wait = meta.nextSpawnAt - now;
      console.log(`[GATE] Resuming in-window spawn for ${chatId}: ${Math.ceil(wait / 60000)} min left`);
      this.activeTimers[chatId] = setTimeout(() => {
        this.spawnGate(sock, chatId, getDatabase, saveDatabase);
      }, wait);
      return;
    }

    // Push #68: pick ONE random moment — in the current window if ≥10 min of
    // it remain, otherwise in the next window. One spawn per window.
    let targetAt, targetIdx;
    if (cur.end - now > MIN_LEAD_MS) {
      const earliest = now + MIN_LEAD_MS;
      targetAt = earliest + Math.random() * Math.max(0, cur.end - earliest);
      targetIdx = curIdx;
    } else {
      const nxt = this.windowRange(curIdx + 1);
      targetAt = nxt.start + Math.random() * (WINDOW_MS - MIN_LEAD_MS);
      targetIdx = curIdx + 1;
    }
    const wait = Math.max(1000, targetAt - now);

    console.log(`[GATE] Next gate in ${Math.ceil(wait / 60000)} minutes (2h window ${targetIdx}) for ${chatId}`);
    this.activeTimers[chatId] = setTimeout(() => {
      this.spawnGate(sock, chatId, getDatabase, saveDatabase);
    }, wait);
    // Persist the countdown so restarts resume it (Batch-50).
    meta.nextSpawnAt = targetAt;
    meta.spawnWindow = targetIdx;
    try { if (saveDatabase) saveDatabase(); } catch (e) {}
  }

  static checkUnboughtLock(chatId, db) {
    const meta = (db.gateSpawnMeta && db.gateSpawnMeta[chatId]) || {};
    const now = Date.now();
    const unbought = this.hasUnboughtGate(chatId);
    if (!unbought || unbought.isFree) return false;

    const elapsed = now - unbought.spawnTime;
    if (elapsed >= PENALTY_TRIGGER_MS && !meta.penaltyApplied) {
      this.applyXpPenalty(db, meta, unbought);
    }
    if (elapsed < GATE_LOCK_MS) {
      const remaining = GATE_LOCK_MS - elapsed;
      console.log(`[GATE] ${chatId}: unbought gate ${unbought.id} → locked ${Math.ceil(remaining/60000)}min before next spawn`);
      return true;
    }
    unbought.broken = true;
    unbought.active = false;
    return false;
  }

  static async captureParticipants(sock, chatId, db) {
    const jids = new Set();
    try {
      const meta = await sock.groupMetadata(chatId);
      for (const m of meta.members || []) if (m.id) jids.add(m.id.split('@')[0] + '@s.whatsapp.net');
    } catch (e) {}
    if (!jids.size) {
      for (const [jid, p] of Object.entries(db.users || {})) {
        if (p.lastActive && Date.now() - p.lastActive < 86400000) jids.add(jid);
      }
    }
    return [...jids];
  }

  static applyXpPenalty(db, meta, gate) {
    const anchor = gate.spawnTime || Date.now();
    const until = anchor + PENALTY_DURATION_MS;
    const jids = meta.penaltyParticipants || meta.lastParticipants || [];
    let marked = 0;
    for (const jid of jids) {
      const p = db.users?.[jid];
      if (p && !p.gmImmune) {
        p.xpPenaltyAt    = anchor;
        p.xpPenaltyUntil = until;
        marked++;
      }
    }
    meta.penaltyApplied = true;
    console.log(`[GATE] ${gate.chatId}: gate ${gate.id} unbought 23h → −70% XP penalty on ${marked} member(s)`);
  }

  // z24: timers capture the socket that was alive when spawning was enabled. After a reconnect that
  // object is dead ("Connection Closed" on relay) → the image went out via a fallback and the Buy
  // button never rendered (two messages). Always resolve a LIVE socket at spawn time: same bot if it
  // reconnected, otherwise the host bot.
  static liveSocket(sock) {
    try {
      const MSM = require('../bots/MultiSocketManager');
      const all = MSM.getAllSockets ? (MSM.getAllSockets() || {}) : {};
      const alive = (s) => !!(s && s.user && s.user.id && !(s.ws && typeof s.ws.isOpen === 'boolean' && !s.ws.isOpen) && !(s.ws && typeof s.ws.readyState === 'number' && s.ws.readyState !== 1));
      const me = String(sock?.user?.id || '').split(':')[0].split('@')[0];
      const same = Object.values(all).find((s) => s && alive(s) && String(s.user.id).split(':')[0].split('@')[0] === me);
      if (same) return same;
      const host = MSM.getHostSocket ? MSM.getHostSocket() : null;
      if (alive(host)) return host;
      const any = Object.values(all).find(alive);
      if (any) return any;
    } catch (e) {}
    return sock;
  }

  static async spawnGate(sock, chatId, getDatabase, saveDatabase) {
    const db = getDatabase();
    // 10-30 (owner): a /stop-ped group is paused — no gate spawns until /start or /switch (the schedule simply skips this tick).
    try { if (require('../bots/PersonalityManager').isStopped(chatId)) { console.log(`[GATE] ${chatId} is stopped — spawn skipped`); return; } } catch (e) {}
    sock = this.liveSocket(sock);
    // Owner (12-02): daily gate cap — 5/day in public, 7/day in Pro GCs (WAT day).
    try {
      if (!db.gateSpawnMeta) db.gateSpawnMeta = {};
      const dayTop = gateDayKey();
      const metaTop = db.gateSpawnMeta[chatId] = db.gateSpawnMeta[chatId] || {};
      if (metaTop.spawnDay !== dayTop) { metaTop.spawnDay = dayTop; metaTop.spawnDayCount = 0; }
      const dailyCap = isProGCNow(db, chatId) ? PRO_DAILY_GATE_CAP : DAILY_GATE_CAP;
      const customHours = Number(db.system?.gateSpawnIntervalHours);
      const customCadence = Number.isFinite(customHours) && customHours >= 0.1 && customHours <= 168;
      if (!customCadence && (metaTop.spawnDayCount || 0) >= dailyCap) {
        // Quota spent — wake after midnight WAT (+5min grace) instead of every 2h window.
        const nowW = Date.now();
        const d = new Date(nowW + WAT_OFFSET_MS);
        const midnightWAT = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - WAT_OFFSET_MS + 5 * 60 * 1000;
        metaTop.nextSpawnAt = midnightWAT;
        try { if (saveDatabase) saveDatabase(); } catch (e) {}
        console.log(`[GATE] ${chatId}: daily cap ${dailyCap} reached (${metaTop.spawnDayCount}/${dailyCap}) — next spawn after midnight WAT`);
        this.activeTimers[chatId] = setTimeout(() => { this.spawnGate(sock, chatId, getDatabase, saveDatabase); }, Math.max(1000, midnightWAT - nowW));
        return;
      }
    } catch (e) { console.error('[GATE] daily cap check failed (allowing spawn):', e.message); }

    if (this.checkUnboughtLock(chatId, db)) {
      this.activeTimers[chatId] = setTimeout(() => {
        const h = Number(getDatabase().system?.gateSpawnIntervalHours);
        if (Number.isFinite(h) && h >= 0.1 && h <= 168) this.spawnGate(sock, chatId, getDatabase, saveDatabase);
        else this.scheduleNextGate(sock, chatId, getDatabase, saveDatabase);
      }, Math.max(Math.min(5 * 60 * 1000, GATE_LOCK_MS), 10 * 1000));
      return;
    }

    const players = Object.values(db.users || {}).filter(p => p.lastActive && Date.now() - p.lastActive < 86400000);
    const avgLevel = players.length > 0 ? Math.floor(players.reduce((s,p) => s + (p.level||0), 0) / players.length) : 1;

    let gate = GateManager.spawnGate(chatId, levelToRank(avgLevel));
    // Push #87: Pro GC never gets E/D/C gates — reroll as B/A/S.
    try {
      const ProGC = require('../rpg/utils/ProGC');
      if (ProGC.isProGC(db, chatId) && ['E', 'D', 'C'].includes(gate.rank)) {
        const forced = ProGC.rollPremiumRank();
        const _orig = GateManager.rollGateRank;
        GateManager.rollGateRank = () => forced;
        try { gate = GateManager.spawnGate(chatId, forced); } finally { GateManager.rollGateRank = _orig; }
      }
    } catch (e) {}
    // Push #88q: S-rank gates in PUBLIC groups are rare — at most one every
    // 3 days across all public GCs (Pro GC keeps its own B/A/S roll).
    try {
      const ProGC = require('../rpg/utils/ProGC');
      const S_GATE_EVERY_MS = 3 * 24 * 60 * 60 * 1000;
      if (!ProGC.isProGC(db, chatId) && gate.rank === 'S') {
        const lastS = Number(db.sGateLastAt) || 0;
        if (Date.now() - lastS < S_GATE_EVERY_MS) {
          const _orig = GateManager.rollGateRank;
          const _oldId = gate.id;
          GateManager.rollGateRank = () => 'A';
          try { gate = GateManager.spawnGate(chatId, 'A'); } finally { GateManager.rollGateRank = _orig; }
          try { delete GateManager.activeGates[_oldId]; if (GateManager.gatesByChat[chatId]) GateManager.gatesByChat[chatId] = GateManager.gatesByChat[chatId].filter(id => id !== _oldId); } catch (e) {}
        } else {
          db.sGateLastAt = Date.now();
        }
      }
    } catch (e) {}
    // Batch-50: spawned gates lived only in memory — a restart wiped
    // unbought gates. Persist immediately (same bucket raids use).
    try {
      if (!db.activeGates) db.activeGates = {};
      db.activeGates[gate.id] = gate;
      if (saveDatabase) saveDatabase();
    } catch (e) {}

    if (!db.gateSpawnMeta) db.gateSpawnMeta = {};
    const meta = db.gateSpawnMeta[chatId] = db.gateSpawnMeta[chatId] || {};
    const daySpawn = gateDayKey();
    if (meta.spawnDay !== daySpawn) { meta.spawnDay = daySpawn; meta.spawnDayCount = 0; }
    meta.spawnDayCount = (meta.spawnDayCount || 0) + 1; // Owner (12-02): daily cap counter (rolls off at WAT midnight)
    try { if (saveDatabase) saveDatabase(); } catch (e) {}
    if (!gate.isFree) {
      meta.lastBuyableGateId = gate.id;
      meta.lastUnboughtSpawnAt = gate.spawnTime;
      meta.penaltyApplied = false;
    }
    // Push #68: stamp the window this gate occupied (one per window).
    try { meta.lastSpawnWindow = this.watWindowIndex(gate.spawnTime); meta.nextSpawnAt = null; } catch (e) {}
    if (!meta.penaltyParticipants) meta.penaltyParticipants = await this.captureParticipants(sock, chatId, db);

    await this.announceGate(sock, chatId, gate);

    if (this.activeTimers[chatId]) {
      this.scheduleNextGate(sock, chatId, getDatabase, saveDatabase);
    }
  }

  static async announceGate(sock, chatId, gate) {
    try {
      const imagePath = gateImage(gate.rank);
      const caption = gateCaption(gate);
      // Push #96h-n: the gate spawn carries a tap-to-BUY button (image header + button when the
      // socket can upload media; plain image/text fallback otherwise).
      let _btnSent = false;
      try {
        const B = require('../utils/buttons');
        const _img = fs.existsSync(imagePath) ? fs.readFileSync(imagePath) : null;
        if (B && B.sendButtons) { await B.sendButtons(sock, chatId, { text: caption, ...(_img ? { image: _img, mimetype: 'image/jpeg' } : {}), buttons: B.quickReplies([[`🛒 Buy ${gate.rank}-Rank Gate`.slice(0, 20), `/gate buy ${gate.id}`]]), noMenuFallback: true }); _btnSent = true; }
      } catch (e) { _btnSent = false; }
      if (!_btnSent) {
        if (fs.existsSync(imagePath)) {
          const imageBuffer = fs.readFileSync(imagePath);
          await sock.sendMessage(chatId, { image: imageBuffer, mimetype: 'image/jpeg', caption: caption });
        } else {
          await sock.sendMessage(chatId, { text: caption });
        }
      }
      console.log(`[GATE] Spawned ${gate.rank}-rank gate ${gate.id} in ${chatId} with image`);
      return true;
    } catch (error) {
      console.error('[GATE] Failed to announce gate with image:', error);
      return false;
    }

  }

  // Re-arm all currently initialised eligible groups from the moment of change.
  static setGlobalInterval(hours, getDatabase, saveDatabase) {
    const db = getDatabase();
    db.system = db.system || {};
    if (hours === null) delete db.system.gateSpawnIntervalHours;
    else db.system.gateSpawnIntervalHours = hours;
    db.gateSpawnMeta = db.gateSpawnMeta || {};
    for (const [chatId, enabled] of Object.entries(db.gateSpawns || {})) {
      if (!enabled || !chatId.endsWith('@g.us')) continue;
      const meta = db.gateSpawnMeta[chatId] = db.gateSpawnMeta[chatId] || {};
      meta.nextSpawnAt = hours === null ? null : Date.now() + hours * 60 * 60 * 1000;
    }
    for (const [chatId, ctx] of Object.entries(this.activeContexts)) {
      if (this.activeTimers[chatId]) clearTimeout(this.activeTimers[chatId]);
      delete this.activeTimers[chatId];
      if (db.gateSpawns?.[chatId] !== true) continue;
      db.gateSpawnMeta = db.gateSpawnMeta || {};
      db.gateSpawnMeta[chatId] = db.gateSpawnMeta[chatId] || {};
      db.gateSpawnMeta[chatId].nextSpawnAt = null;
      this.scheduleNextGate(ctx.sock, chatId, ctx.getDatabase, ctx.saveDatabase);
    }
    if (saveDatabase) saveDatabase();
  }

  // Owner commands persist a delayed request before arming it. Existing gates
  // are only retired after the new announcement is sent; paid gates are untouched.
  static queueManual(sock, chatId, rank, getDatabase, saveDatabase, delayMs = 10000) {
    const db = getDatabase();
    db.gateManualSpawns = db.gateManualSpawns || {};
    if (db.gateManualSpawns[chatId]) return false;
    db.gateManualSpawns[chatId] = { rank, dueAt: Date.now() + delayMs, requestedAt: Date.now() };
    if (saveDatabase) saveDatabase();
    this.armManual(sock, chatId, getDatabase, saveDatabase);
    return true;
  }

  static restoreManual(sock, getDatabase, saveDatabase) {
    const pending = getDatabase().gateManualSpawns || {};
    for (const chatId of Object.keys(pending)) {
      if (chatId.endsWith('@g.us')) this.armManual(sock, chatId, getDatabase, saveDatabase);
    }
  }

  static armManual(sock, chatId, getDatabase, saveDatabase) {
    const pending = getDatabase().gateManualSpawns?.[chatId];
    if (!pending || this.manualTimers[chatId] || this.manualInFlight.has(chatId)) return;
    const delay = Math.max(0, Number(pending.dueAt) - Date.now());
    this.manualTimers[chatId] = setTimeout(async () => {
      delete this.manualTimers[chatId];
      if (this.manualInFlight.has(chatId)) return;
      this.manualInFlight.add(chatId);
      try { await this.executeManual(sock, chatId, getDatabase, saveDatabase); }
      catch (e) { console.error('[GATE] owner spawn error:', e.message); }
      finally {
        this.manualInFlight.delete(chatId);
        const retry = getDatabase().gateManualSpawns?.[chatId];
        if (retry) {
          retry.dueAt = Date.now() + 60000;
          if (saveDatabase) saveDatabase();
          this.armManual(sock, chatId, getDatabase, saveDatabase);
        }
      }
    }, delay);
  }

  static async executeManual(sock, chatId, getDatabase, saveDatabase) {
    const db = getDatabase();
    const pending = db.gateManualSpawns?.[chatId];
    if (!pending) return;
    sock = this.liveSocket(sock);
    GateManager.rehydrateFromDb(db);
    db.activeGates = db.activeGates || {};
    let gate = pending.gateId && GateManager.getGate(pending.gateId);
    if (!gate) {
      gate = GateManager.spawnGate(chatId, pending.rank, pending.rank);
      pending.gateId = gate.id;
      db.activeGates[gate.id] = gate;
      if (saveDatabase) saveDatabase();
    }
    const delivered = await this.announceGate(sock, chatId, gate);
    if (!delivered) {
      // Retain the pending record and new gate for a retry; do not remove an
      // existing unbought gate after a failed announcement.
      try { await sock.sendMessage(chatId, { text: `❌ Could not announce the ${pending.rank}-rank gate. The previous gate was not replaced; the request will retry in about a minute.` }); } catch (e) {}
      return;
    }
    // A player may have bought an older gate during the send: never touch it.
    for (const old of GateManager.getActiveGatesForChat(chatId)) {
      if (old.id === gate.id || old.purchased || old.owned) continue;
      old.active = false; old.broken = true;
      if (db.activeGates[old.id]) { db.activeGates[old.id].active = false; db.activeGates[old.id].broken = true; }
    }
    db.gateSpawnMeta = db.gateSpawnMeta || {};
    const meta = db.gateSpawnMeta[chatId] = db.gateSpawnMeta[chatId] || {};
    meta.lastBuyableGateId = gate.id;
    meta.lastUnboughtSpawnAt = gate.spawnTime;
    meta.penaltyApplied = false;
    meta.penaltyParticipants = await this.captureParticipants(sock, chatId, db);
    delete db.gateManualSpawns[chatId];
    if (saveDatabase) saveDatabase();
  }

  static stop(chatId) {
    if (this.activeTimers[chatId]) {
      clearTimeout(this.activeTimers[chatId]);
      delete this.activeTimers[chatId];
    }
    delete this.activeContexts[chatId];
  }
}

module.exports = GateSpawner;
