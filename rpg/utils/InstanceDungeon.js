'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// Push #95 — INSTANCE DUNGEONS (Job Change Quests), KEYS and DAILY BOXES
//   • Finishing all 4 daily quests: 10% chance of an INSTANCE KEY — only if
//     the hunter already qualifies for a job they do not hold (keys are bound,
//     never tradeable). Pro hunters additionally choose a Blessed or Cursed
//     box (buttons, in DM).
//   • /instance start [job] consumes a key and opens a DM-only endless
//     dungeon: floor after floor of monsters, every 5th a boss. Reaching the
//     target floor of the chosen job clears its Job Change Quest; keep
//     climbing for extra Job XP / Mana Stones until you fall or leave.
// ═══════════════════════════════════════════════════════════════════════════
const JS = require('./JobSystem');
const KEY_CHANCE = 0.10;

function _pro(p) { try { return require('./UI').isPro(p); } catch (e) { return false; } }
function _max(p) { try { return require('./GearSystem').effectiveMaxHp(p) || p.stats.maxHp || 100; } catch (e) { return (p && p.stats && p.stats.maxHp) || 100; } }
function dayKey(player) { try { return player.dailyQuests && player.dailyQuests.dayKey; } catch (e) { return null; } }

// Jobs the hunter could switch to right now (available and not current).
function eligibleJobs(player) { return JS.questable(player); } // Push #96d: jobs unlock in order — only the next one is questable
function keys(player) { return Math.max(0, Number(player && player.jobKeys) || 0); }

// ── Push #96h-z21: NAMED INSTANCE KEYS ─────────────────────────────────────
// Every key is forged for the boss that guards a specific job's trial. The key carries the boss's name,
// the final floor spawns THAT boss, and /inv lists the keys by name. Keys stay soulbound.
const INSTANCE_BOSSES = {
  wolf_assassin:   { boss: 'Fenrir, the Moonfang',        key: 'Moonfang Key',     emoji: '🐺' },
  brawler:         { boss: 'Gorran the Ironjaw',          key: 'Ironjaw Key',      emoji: '👊' },
  bounty_hunter:   { boss: 'Vesh, the Thousand-Eyed',     key: 'Thousand-Eye Key', emoji: '🏹' },
  beast_tamer:     { boss: 'Mother Kaelith of the Den',   key: 'Den-Mother Key',   emoji: '🐾' },
  alchemist:       { boss: 'Orvax the Quicksilver Lich',  key: 'Quicksilver Key',  emoji: '⚗️' },
  blacksmith:      { boss: 'Brannoc, Forge-Tyrant',       key: 'Forge-Tyrant Key', emoji: '⚒️' },
  enchanter:       { boss: 'Seraphine the Runebound',     key: 'Runebound Key',    emoji: '✨' },
  treasure_hunter: { boss: 'Khazrim, Hoard-Warden',       key: 'Hoard-Warden Key', emoji: '🗺️' },
  dungeon_delver:  { boss: 'The Hollow King',             key: 'Hollow Crown Key', emoji: '🏚️' },
  relic_hunter:    { boss: 'Anzu, Keeper of the Reliquary', key: 'Reliquary Key',  emoji: '🧿' },
  void_walker:     { boss: 'Null, the Unmade',            key: 'Unmade Key',       emoji: '🌑' },
  beast_king:      { boss: 'Ouroboros Primeval',          key: 'Primeval Key',     emoji: '🐉' },
};
const DEFAULT_BOSS = { boss: 'The Gatekeeper', key: 'Gatekeeper Key', emoji: '🗝️' };
function bossFor(jobKey) { return INSTANCE_BOSSES[jobKey] || DEFAULT_BOSS; }
function _keyList(player) { if (!Array.isArray(player.jobKeyList)) player.jobKeyList = []; return player.jobKeyList; }
// Keep the named list and the legacy counter in step (old saves only have the counter).
function syncKeys(player) {
  if (!player) return [];
  const list = _keyList(player); const n = keys(player);
  if (list.length < n) { const el = eligibleJobs(player); const jk = el.length ? el[el.length - 1].key : null; while (list.length < n) list.push(_mkKey(jk)); }
  else if (list.length > n) player.jobKeys = list.length;
  return list;
}
function _mkKey(jobKey) { const b = bossFor(jobKey); return { id: `key-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, job: jobKey || null, name: b.key, boss: b.boss, emoji: b.emoji, soulbound: true, at: Date.now() }; }
// Grant one key (for the hunter's NEXT questable job unless a job is given). Returns the key record.
function grantKey(player, jobKey = null) {
  if (!player) return null;
  syncKeys(player);
  if (!jobKey) { const el = eligibleJobs(player); jobKey = el.length ? el[el.length - 1].key : null; }
  const k = _mkKey(jobKey); _keyList(player).push(k); player.jobKeys = _keyList(player).length;
  return k;
}
function keyLine(k) { return k ? `🗝️ +1 *${k.name}* (bound) — opens the trial of ${k.emoji} *${k.boss}* · /instance start` : `🗝️ +1 Instance Key (bound)`; }
// Named key summary for /inv: [{ name, boss, emoji, count, job }]
function keySummary(player) {
  const out = {}; for (const k of syncKeys(player)) { const n = k.name || 'Instance Key'; if (!out[n]) out[n] = { name: n, boss: k.boss || DEFAULT_BOSS.boss, emoji: k.emoji || '🗝️', job: k.job || null, count: 0 }; out[n].count++; }
  return Object.values(out);
}

// ── Daily completion hook ─────────────────────────────────────────────────
// Returns { lines } to append to the daily message; sends Pro box buttons.
function onDailyComplete(player, sock, jid, chatId) {
  const lines = [];
  if (!player) return { lines };
  const dk = dayKey(player) || new Date().toISOString().slice(0, 10);
  if (player._dailyDoneRewarded === dk) return { lines };
  player._dailyDoneRewarded = dk;
  // Push #96e: Pro hunters get their keys from the boxes; regular hunters roll a
  // hidden 50% daily bonus (UP ≤7 · Nexus · Mana Stones · D/E weapon or gear · key).
  // Push #96h-z20: REGULAR hunters now get a real box every day — a 📦 Regular Box (rare-and-below item
  // or a bound Instance Key) opened with /box open. No more hidden 50% coin-flip.
  if (!_pro(player)) {
    player.regularBoxes = (Number(player.regularBoxes) || 0) + 1;
    lines.push(`📦 *REGULAR BOX* earned — open it with */box open 1 confirm* (rare-or-below item, or an Instance Key)`);
  }
  // Pro: Blessed / Cursed box choice — buttons posted IN THE GROUP (Push #96h-z20: no DM detour).
  if (_pro(player)) {
    player.pendingBoxes = (Number(player.pendingBoxes) || 0) + 1;
    lines.push(`🎁 *PRO BOX* — choose ✨ Blessed or 🖤 Cursed below (or /box blessed · /box cursed) 💎`);
    sendProBoxButtons(player, sock, jid, chatId);
  }
  return { lines };
}
// Push #102f (BUG-036): the box award itself now happens in DailyQuestSystem for EVERY completion path (market
// sells and pool re-syncs used to finish the 4th quest without ever awarding the box); the buttons are sent here.
function sendProBoxButtons(player, sock, jid, chatId) {
  {
    const target = chatId || jid;
    if (sock && target) {
      (async () => {
        try {
          const Buttons = require('../../utils/buttons');
          const text = [`🎁 *DAILY BOX* 💎`, `All 4 daily quests done, *${player.name}*. Fate offers two boxes:`, ``, `✨ *Blessed* — light: Nexus, UP, Mending Stones, potions, a C-Rank weapon, maybe a key.`, `🖤 *Cursed* — dark: bigger jackpots, B/C-Rank weapons, rare materials, keys… or a price.`, ``, `Boxes waiting: ${player.pendingBoxes}`].join('\n');
          await new Promise(r => setTimeout(r, 1200)); // land after the quest summary
          await Buttons.sendButtons(sock, target, { text, buttons: Buttons.quickReplies([['✨ Blessed box', '/box blessed'], ['🖤 Cursed box', '/box cursed']]), mentions: jid ? [jid] : [] });
        } catch (e) { try { await sock.sendMessage(target, { text: `🎁 Daily box ready — /box blessed or /box cursed` }); } catch (e2) {} }
      })();
    }
  }
}

// ── Regular hunter daily bonus (hidden 50% chance) ────────────────────────
const REGULAR_BONUS_CHANCE = 0.50;
function regularBonus(player) {
  if (Math.random() >= REGULAR_BONUS_CHANCE) return { got: false, line: `🎁 Daily bonus: *none today* — the system offered nothing extra. Try again tomorrow.` };
  const lvl = Math.max(1, player.level || 1);
  const pool = ['up', 'nexus', 'stones', 'gear'];
  if (eligibleJobs(player).length) pool.push('key');
  const kind = _pick(pool);
  let what = '';
  if (kind === 'up') { const up = 2 * (1 + Math.floor(Math.random() * 7)); player.upgradePoints = (player.upgradePoints || 0) + up; what = `📈 +${up} Upgrade Point${up === 1 ? '' : 's'}`; }
  else if (kind === 'nexus') { const g = Math.floor((3000 + lvl * 400) * (0.8 + Math.random() * 0.6)); player.gold = (player.gold || 0) + g; what = `💠 +${g.toLocaleString()} Nexus`; }
  else if (kind === 'stones') { const c = Math.floor((150 + lvl * 20) * (0.8 + Math.random() * 0.6)); player.manaCrystals = (player.manaCrystals || 0) + c; what = `💎 +${c.toLocaleString()} Mana Stones`; }
  else if (kind === 'key') { what = keyLine(grantKey(player)); }
  else {
    const rank = Math.random() < 0.6 ? 'E' : 'D';
    let inst = null; try { inst = require('./ArmoryStore').grantRandom(player, rank, null, 'daily_bonus'); } catch (e) {}
    if (inst) what = `${inst.emoji} *${inst.name}* (${rank}-Rank ${inst.isWeapon ? 'weapon' : 'gear'}) — in your bag, /equip`;
    else { const g = Math.floor(2000 + lvl * 300); player.gold = (player.gold || 0) + g; what = `💠 +${g.toLocaleString()} Nexus`; }
  }
  return { got: true, kind, line: `🎁 *DAILY BONUS!* ${what}` };
}

// ── Boxes ─────────────────────────────────────────────────────────────────
function _pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
// Push #96h-z20: 📦 REGULAR BOX — every hunter's daily box. Contents: ONE rare-or-below item (E/D/C gear or
// weapon, potions, mending stone, materials) OR a bound Instance Key (when a job change is open). Never money.
function openRegularBox(player) {
  if (!player) return { ok: false, error: 'No player.' };
  if ((Number(player.regularBoxes) || 0) < 1) return { ok: false, error: 'No regular box waiting — finish all 4 daily quests.' };
  player.regularBoxes -= 1;
  const inv = player.inventory || (player.inventory = {});
  const out = [];
  const r = Math.random();
  const canKey = eligibleJobs(player).length > 0;
  if (canKey && r < 0.18) { out.push(keyLine(grantKey(player))); }
  else if (r < 0.50) {
    const rank = Math.random() < 0.45 ? 'E' : Math.random() < 0.7 ? 'D' : 'C'; // C-rank = rare ceiling
    let inst = null; try { inst = require('./ArmoryStore').grantRandom(player, rank, null, 'regular_box'); } catch (e) {}
    if (inst) out.push(`${inst.emoji} *${inst.name}* (${rank}-Rank ${inst.isWeapon ? 'weapon' : 'gear'}) — in your bag, /equip`);
    else { inv.mendingStones = (inv.mendingStones || 0) + 1; out.push(`🪨 +1 Mending Stone`); }
  }
  else if (r < 0.68) { inv.mediumHealthPotions = (inv.mediumHealthPotions || 0) + 1; out.push(`🧪 +1 Medium Health Potion`); }
  else if (r < 0.80) { inv.mendingStones = (inv.mendingStones || 0) + 1; out.push(`🪨 +1 Mending Stone`); }
  else {
    const rank = Math.random() < 0.5 ? 'D' : 'C';
    let mat = `${rank}-Rank Mana Essence`; try { const { rollBaseMaterial } = require('../data/MonsterDrops'); mat = rollBaseMaterial(rank) || mat; } catch (e) {}
    try { require('./RewardInventory').grantItem(player, { name: mat, type: 'material', rarity: rank === 'C' ? 'rare' : 'uncommon' }, 'regular_box'); } catch (e) {}
    out.push(`🧱 Material: *${mat}*`);
  }
  return { ok: true, kind: 'regular', lines: out, title: '📦 REGULAR BOX' };
}
function openBox(player, kind) {
  const free = (Number(player.freeBoxes) || 0) > 0; // Push #96d: double-dungeon survivor boxes — any tier
  if (!free && !_pro(player)) return { ok: false, error: 'Daily boxes are a *Pro* feature 💎' };
  if ((Number(player.pendingBoxes) || 0) < 1) return { ok: false, error: 'No box waiting — finish all 4 daily quests first.' };
  kind = String(kind || '').toLowerCase();
  if (kind !== 'blessed' && kind !== 'cursed') return { ok: false, error: 'Choose /box blessed or /box cursed.' };
  player.pendingBoxes -= 1; if (free) player.freeBoxes -= 1;
  const lvl = Math.max(1, player.level || 1); const inv = player.inventory || (player.inventory = {});
  const out = [];
  const RI = (() => { try { return require('./RewardInventory'); } catch (e) { return null; } })();
  if (kind === 'blessed') {
    const gold = Math.floor((8000 + lvl * 900) * (0.8 + Math.random() * 0.6)); player.gold = (player.gold || 0) + gold; out.push(`💠 +${gold.toLocaleString()} Nexus`);
    const r = Math.random();
    if (r < 0.15) { let w = null; try { w = require('./ArmoryStore').grantRandom(player, 'C', 'weapon', 'blessed_box'); } catch (e) {} if (w) out.push(`${w.emoji} *${w.name}* (C-Rank weapon) — in your bag`); else { inv.mendingStones = (inv.mendingStones || 0) + 1; out.push(`🪨 +1 Mending Stone`); } } // Push #96e
    else if (r < 0.30) { inv.mendingStones = (inv.mendingStones || 0) + 1; out.push(`🪨 +1 Mending Stone`); }
    else if (r < 0.60) { const up = 2 * (2 + Math.floor(Math.random() * 4)); player.upgradePoints = (player.upgradePoints || 0) + up; out.push(`📈 +${up} Upgrade Points`); }
    else if (r < 0.85) { inv.mediumHealthPotions = (inv.mediumHealthPotions || 0) + 2; out.push(`🧪 +2 Medium Health Potions`); }
    else { inv.higherHealthPotions = (inv.higherHealthPotions || 0) + 1; inv.reviveTokens = (inv.reviveTokens || 0) + 1; out.push(`🧪 +1 Higher Health Potion · ✨ +1 Revive Token`); }
    if (eligibleJobs(player).length && Math.random() < 0.12) { out.push(keyLine(grantKey(player))); }
    if (player.stats) { player.stats.hp = _max(player); out.push(`💚 Fully healed`); }
    return { ok: true, kind, lines: out, title: '✨ BLESSED BOX' };
  }
  // cursed — dark rewards, sometimes with a price
  const r = Math.random();
  if (r < 0.15) { const rk = Math.random() < 0.5 ? 'B' : 'C'; let w = null; try { w = require('./ArmoryStore').grantRandom(player, rk, 'weapon', 'cursed_box'); } catch (e) {} if (w) out.push(`🗡️ Cursed armament: ${w.emoji} *${w.name}* (${rk}-Rank weapon) — in your bag`); else { const gold = Math.floor((25000 + lvl * 2500)); player.gold = (player.gold || 0) + gold; out.push(`🖤 Dark jackpot: +${gold.toLocaleString()} Nexus`); } } // Push #96e
  else if (r < 0.40) { const gold = Math.floor((25000 + lvl * 2500) * (0.8 + Math.random() * 0.8)); player.gold = (player.gold || 0) + gold; out.push(`🖤 Dark jackpot: +${gold.toLocaleString()} Nexus`); }
  else if (r < 0.65) { const up = 2 * (6 + Math.floor(Math.random() * 6)); player.upgradePoints = (player.upgradePoints || 0) + up; out.push(`🩸 Blood-bought power: +${up} Upgrade Points`); }
  else if (r < 0.85) {
    const rank = lvl >= 60 ? 'S' : lvl >= 40 ? 'A' : lvl >= 25 ? 'B' : 'C';
    let mat = `${rank}-Rank Mana Essence`; try { const { rollBaseMaterial } = require('../data/MonsterDrops'); mat = rollBaseMaterial(rank) || mat; } catch (e) {}
    if (RI) RI.grantItem(player, { name: mat, type: 'material', rarity: rank === 'S' ? 'legendary' : rank === 'A' ? 'epic' : 'rare' }, 'cursed_box'); out.push(`🕳️ Cursed relic material: *${mat}*`);
  } else {
    const loss = Math.floor((player.gold || 0) * 0.05); player.gold = Math.max(0, (player.gold || 0) - loss);
    try { require('./StatusEffectManager').applyEffect(player, 'curse', 3); } catch (e) {}
    out.push(`☠️ The box bites back: −${loss.toLocaleString()} 💠 Nexus and a 3-turn CURSE clings to you.`);
  }
  if (eligibleJobs(player).length && Math.random() < 0.20) { out.push(keyLine(grantKey(player))); }
  return { ok: true, kind, lines: out, title: '🖤 CURSED BOX' };
}

// ── Instance dungeon ─────────────────────────────────────────────────────
// Push #96h-z9: a Job Change Quest instance is 10 FLOORS × 5 MONSTERS (the 5th of every floor is that floor's boss;
// floor 10's boss is the Overlord). Clearing floor 10 clears the quest and the instance closes. 2 h hard limit — then it closes itself.
// Push #97: instances are ENDLESS. FLOORS (10) is now only the Job-Change pass mark — the run goes on
// until the hunter dies or /instance leave. No clock; only a 30-minute IDLE auto-exit (so a hunter who
// walked away does not stay "not on this realm" forever). Score + exit bonus scale with the floor reached.
const FLOORS = 10, PER_FLOOR = 5, TIME_LIMIT_MS = 0, IDLE_LIMIT_MS = 30 * 60e3;
const RANK_BY_FLOOR = (f) => f >= 10 ? 'S' : f >= 8 ? 'A' : f >= 6 ? 'B' : f >= 4 ? 'C' : f >= 2 ? 'D' : 'E';
const RAGE_CHANCE = 0.80; // 10-30 (owner): final boss rage form
function targetFloorFor(job) { return FLOORS; }
function timeLeftMs(inst) { return inst && inst.active ? Math.max(0, (inst.lastActAt || inst.startedAt || 0) + IDLE_LIMIT_MS - Date.now()) : 0; }
// Auto-close an instance idle for 30 min. Returns the summary (or null if still open).
function expireCheck(player) { const inst = player && player.instance; if (!inst || !inst.active) return null; if (Date.now() - (inst.lastActAt || inst.startedAt || 0) < IDLE_LIMIT_MS) return null; const sm = end(player, false, { idle: true }); sm.lines.unshift('⏰ *Idle for 30 minutes — the instance closed itself and scored your run.*'); sm.expired = true; return sm; }
// Score + exit bonus (💠 Nexus) for a run. Floors are worth more the deeper you go; death pays half.
function scoreFor(inst, died) { const f = Math.max(1, Number(inst && inst.floor) || 1), k = Math.max(0, Number(inst && inst.kills) || 0); const score = f * 100 + k * 10; const bonus = Math.floor(400 * f * f * (died ? 0.5 : 1)); return { score, bonus, floor: f, kills: k }; }

function makeMonster(player, floor, slot = 1) {
  const rank = RANK_BY_FLOOR(floor);
  let def = null; try { def = require('../data/SoloLevelingMonsters').pickForStrength(rank, 100); } catch (e) {}
  const lvl = Math.max(1, player.level || 1);
  const isBoss = slot >= PER_FLOOR; const finalBoss = isBoss && floor >= FLOORS;
  // Push #103k (owner call): the ladder now climbs EXPONENTIALLY — floors 1–3 stay fair (×1 → ×1.5), floor 7 is ×3.3, floor 10 is
  // ×5.9 and its final boss ×9.5. Floor 10 is meant to be almost impossible.
  const fm = Math.pow(1.22, floor - 1) * (1 + (slot - 1) * 0.02) * (finalBoss ? 1.6 : 1);
  const pAtk = (player.stats && player.stats.atk) || 50, pHp = _max(player), pDef = (player.stats && player.stats.def) || 20;
  // Scaled to the hunter: ~3–4 hits per floor, ~25–35% of their HP lost per
  // floor at Lv.1 of the ladder; deeper floors (and bosses) climb steadily.
  const hp = Math.floor((pAtk * 1.3 + pHp * 0.12) * fm * (isBoss ? 1.5 : 1));
  const atk = Math.floor((pDef * 0.5 + pHp * 0.025 + lvl * 1.5) * fm * (isBoss ? 1.2 : 1));
  const dfn = Math.floor((pAtk * 0.1 + lvl * 1.2) * fm);
  const name = (def && def.name) || _pick(['Shade', 'Ghoul', 'Warg', 'Imp', 'Sentinel']);
  // Push #103k: B+ floors and every floor boss fight with a hunter class kit (BeastClassKit).
  let _kit = []; let _kitClass = null; try { const BCK = require('./BeastClassKit'); const _tmp = { isBoss, rank }; if (BCK.assign(_tmp, rank, { boss: isBoss })) { _kit = BCK.kitMoves(_tmp); _kitClass = _tmp.kitClass; } } catch (e) {}
  return { kitClass: _kitClass, id: `inst_${floor}_${slot}`, name: finalBoss ? ((player.instance && player.instance.bossName) || bossFor(player.instance && player.instance.job).boss) : isBoss ? `${name} Alpha` : name, emoji: isBoss ? '👑' : '👹', level: lvl + floor, rank, isBoss, finalBoss, floor, slot,
    abilities: [...((def && def.skills && def.skills.length) ? def.skills : ['Strike', 'Rend']), ..._kit],
    stats: { hp, maxHp: hp, atk, def: dfn, speed: Math.round((90 + floor * 3) * 1.4) /* Push #96h-c: +40% */ }, statusEffects: [], tempBuffs: {} };
}

function start(player, jobQuery) {
  expireCheck(player);
  if (player.instance && player.instance.active) return { ok: false, error: 'You are already inside an instance — /attack, /attack <id>, /skillcmd <skill>, or /instance leave.' };
  if (keys(player) < 1) return { ok: false, error: 'You need an *Instance Key* — Pro hunters find them in their daily boxes, regular hunters in the daily-quest bonus (when a job change is open to you).' };
  const elig = eligibleJobs(player);
  if (!elig.length) return { ok: false, error: 'No job change is open to you yet — level up to unlock more jobs (/job list).' };
  let job = jobQuery ? JS.findJob(jobQuery) : elig[elig.length - 1];
  if (!job) return { ok: false, error: 'Unknown job — /job list' };
  if (!elig.some(j => j.key === job.key)) return { ok: false, error: `${job.emoji} *${job.name}* is not open to you (${JS.isAvailable(player, job) ? 'already your job' : `unlocks at Lv.${job.unlock}`}).` };
  if ((player.stats?.hp || 0) <= 0) return { ok: false, error: 'You cannot enter an instance while fallen.' };
  // Push #96h-z21: spend the key forged for THIS job if the hunter has one, else the oldest key.
  const _list = syncKeys(player); let _ki = _list.findIndex(k => k && k.job === job.key); if (_ki < 0) _ki = 0;
  const _usedKey = _list.splice(_ki, 1)[0] || _mkKey(job.key);
  player.jobKeys = _list.length;
  const _boss = bossFor(job.key);
  const target = targetFloorFor(job);
  player.instance = { active: true, job: job.key, bossName: _boss.boss, keyName: _usedKey.name, floor: 1, slot: 1, target, kills: 0, startedAt: Date.now(), lastActAt: Date.now(), expiresAt: null, monster: makeMonster(player, 1, 1), passed: false, gold: 0, jobXp: 0, domain: null, turn: 0 };
  return { ok: true, job, target, inst: player.instance };
}

function _buildMove(player, skillQuery) {
  const UC = require('./UnifiedCombat');
  if (!skillQuery) return { move: { ...UC.basicStrike(), name: 'Strike' }, entry: null };
  // Push #96h-z9: /attack <id> — an owned + equipped attack pattern, same rules as regular dungeons.
  if (/^#?\d+$/.test(String(skillQuery).trim())) {
    const n = parseInt(String(skillQuery).replace('#', ''), 10); const ap = player.attackPatterns || { owned: [], equipped: [] };
    if (!(ap.owned || []).includes(n)) return { error: `You don't own Attack Pattern *#${n}* — /attacks shop` };
    if (!(ap.equipped || []).includes(n)) return { error: `Attack Pattern *#${n}* is not equipped — /attacks equip ${n}` };
    const atk = require('./AttackPatternDB').generateAttack(n); if (!atk) return { error: 'Invalid attack pattern number.' };
    try { const cd = UC.isOnCooldown(player, atk.id); if (cd && cd.onCd) return { error: `*${atk.name}* is still on cooldown — ${UC.formatCd(cd.remaining)} left (your turn was NOT used).` }; } catch (e) {}
    return { entry: null, pattern: atk, move: { ...atk, name: atk.name || `Attack #${n}` } };
  }
  const SC = require('./SkillCatalog');
  const r = SC.resolveCastSkill(player, skillQuery, { allowLibrary: true });
  if (!r.ok) return { error: r.error };
  const entry = r.entry || SC.buildRoster(player).find(e => e.name === r.skill.name);
  if (!entry) return { error: 'That skill is not in your unlocked ladder — /skills' };
  const cost = SC.effectiveCost(entry, player);
  if ((player.stats.energy || 0) < cost) return { error: `Not enough ${player.energyType || 'energy'} — *${entry.name}* costs ${cost}, you have ${player.stats.energy || 0}.` };
  const cd = SC.onCooldown ? SC.onCooldown(player, entry) : null; if (cd && cd.ready === false) return { error: `*${entry.name}* is still on cooldown (${Math.ceil((cd.msLeft || 0) / 1000)}s).` };
  const b = SC.levelBonus(entry); const pct = (entry.damagePct || 100) / 100; const st0 = (entry.statuses || [])[0] || null;
  const isSupport = entry.type === 'heal' || entry.type === 'buff' || ((entry.healingPct || 0) > 0 && !(entry.damagePct > 100));
  return { entry, cost, isSupport, move: { name: entry.name, description: entry.description, dmgMult: Math.max(0.25, +(pct * b.dmgMult).toFixed(2)), atkMult: 1.1, defMult: 1.05, critMult: 1.5 + Math.min(0.6, pct * 0.1), accuracy: 90, effect: st0 ? { type: st0.type, chance: st0.chance ?? 60, duration: st0.duration || 2 } : null, buffs: entry.buffs || [], debuffs: entry.debuffs || [], selfDebuffs: entry.selfDebuffs || [] } };
}

// One full round: hunter acts, monster answers. Returns { lines, ended, passed, floorCleared }.
async function act(player, skillQuery, hooks = null) {
  { const ex = expireCheck(player); if (ex) return { ok: true, lines: ex.lines, ended: true, passed: ex.passed, expired: true }; }
  const inst = player.instance;
  if (!inst || !inst.active) return { ok: false, error: 'You are not inside an instance — /instance start' };
  const UC = require('./UnifiedCombat'); const SC = require('./SkillCatalog'); const MSFX = require('./MonsterSkillFX'); const DS = require('./DomainSystem');
  const m = inst.monster; const lines = [];
  // Invalid/unowned moves are refusals, not turns: validate before advancing
  // counters or refreshing activity (the dungeon must not reward bad input).
  const built = _buildMove(player, skillQuery);
  if (built.error) return { ok: false, error: built.error };
  inst.turn = (inst.turn || 0) + 1; inst.lastActAt = Date.now();
  const canAct = UC.canAct ? UC.canAct(player) : { canAct: true };
  if (canAct && canAct.canAct === false) lines.push(`💫 *${player.name}* is ${canAct.reason || 'held'} and cannot act!`);
  else {
    if (built.entry) { player.stats.energy = Math.max(0, (player.stats.energy || 0) - built.cost); try { SC.setCooldown && SC.setCooldown(player, built.entry); } catch (e) {} }
    if (built.pattern) { try { UC.setCooldown(player, built.pattern.id, built.pattern); } catch (e) {} }
    if (built.isSupport) {
      const e = built.entry;
      try { const SS = require('./SaiyanSystem'); if (SS.isSaiyan(player)) { const _pre = SS.prepareSkillEntry(e, player); Object.assign(e, _pre); if (e.saiyanEffect === 'transformForm') { const _tr = SS.cast(player, e.formName || e.name); lines.push(_tr.ok ? SS.transformationLine(_tr.form, player.name) : `❌ ${_tr.error}`); } else SS.noteSkillCast(player, e); } } catch (e2) {} // DJO revamp
      if (e.type === 'heal' || (e.healingPct || 0) > 0) { let _hr=1;try{_hr=require('./CrimsonEmpressSystem').healReceivedMult(player);}catch(err){} const amt = Math.floor(_max(player) * ((e.healingPct || 20) / 100) * (SC.levelBonus(e).healMult || 1) * _hr); const b = player.stats.hp; player.stats.hp = Math.min(_max(player), b + amt); lines.push(`💚 *${e.name}* — +${player.stats.hp - b} HP → ${player.stats.hp}/${_max(player)}`); }
      try { for (const n of UC.applyMoveBuffs({ name: e.name, buffs: e.buffs || [], debuffs: [], selfDebuffs: e.selfDebuffs || [] }, player, player)) lines.push(n); } catch (er) {}
      try { const sf = SC.applySupportFields(e, player, player, { name: player.name }); lines.push(...sf.lines); } catch (er) {}
      try { const TF = require('./Transformation'); if (TF.isTransformSkill(e)) { const tr = TF.cast(player, e); lines.push(...(tr.ok ? tr.lines : [`❌ ${tr.error}`])); } } catch (er) {}
      // 10-30 (owner): buffs / heals are INSTANT in the instance — the beast does not get a turn for them.
      // Energy and cooldowns still apply, so you cannot chain-stack for free.
      inst.turn = Math.max(0, (inst.turn || 1) - 1);
      lines.push(`⚡ _Instant cast — no turn spent. ${m.emoji} ${m.name} waits for your move._`);
      return { ok: true, lines, ended: false, free: true };
    } else {
      // Push #96h-z9: with hooks.strike the command layer plays the strike through UnifiedCombat.playTurn
      // (the same multi-message detail flow as regular dungeons) — damage/statuses are applied there.
      const _mHpBefore = m.stats.hp;
      const played = hooks && typeof hooks.strike === 'function' ? await hooks.strike(built.move, m) : null;
      const res = played ? played.result : UC.calcMoveDamage(player, m, built.move);
      if (!res.damage || res.missed) { if (!played) lines.push(`💨 *${built.move.name}* misses ${m.name}!`); try { JS.noteHit(player, false); } catch (e) {} }
      else {
        let dmg = res.damage;
        if (!played) { m.stats.hp = Math.max(0, m.stats.hp - dmg); try { JS.noteHit(player, true); } catch (e) {} lines.push(`⚔️ *${built.move.name}* hits ${m.emoji} ${m.name} for *${dmg}*${res.crit ? ' 💥 CRIT' : ''} → ${m.stats.hp}/${(()=>{try{return require('./GearSystem').effectiveMaxHp(m);}catch(e){return m.stats.maxHp;}})()}`); }
        if (!played) { try { const fx = UC.tryApplyEffect(built.move, player, m); if (fx) lines.push(`${fx.emoji || '☠️'} ${m.name} is ${fx.name || fx.type} (${fx.duration}t)`); } catch (e) {} }
        if (!played) { try { for (const n of UC.applyMoveBuffs(built.move, player, m)) lines.push(n); } catch (e) {} }
        try { const pm = require('./ClassPower').passiveMultipliers(player); let _tls = 0; for (const v of Object.values(player.tempBuffs || {})) if (v && v.stat === 'lifesteal' && (v.duration || 0) > 0) _tls += Number(v.amount) || 0; const ls = Math.min(100, (player.stats.lifesteal || 0) + (pm.lifesteal || 0) + _tls) / 100; /* Fix (10-26): lifesteal buffs */ if (ls > 0) { const h = Math.floor(dmg * ls); const b = player.stats.hp; player.stats.hp = Math.min(_max(player), b + h); if (player.stats.hp > b) lines.push(`🩸 Lifesteal +${player.stats.hp - b} HP`); } } catch (e) {}
        if (built.entry) { try { const sf = SC.applySupportFields(built.entry, player, player, { name: player.name }); lines.push(...sf.lines); } catch (e) {} }
        // Push #96h-z20: the %-HP and lifesteal CONTRACTS are paid here too (drain X% max HP · heal X% of damage · hybrid heals).
        if (built.entry) {
          try { const hx = SC.applyHpPercents(built.entry, player, m, _max); lines.push(...(hx.lines || [])); } catch (e) {}
          try { const ls = SC.applyLifesteal(built.entry, player, Math.min(dmg, Math.max(0, _mHpBefore || dmg)), _max); if (ls.line) lines.push(ls.line); } catch (e) {}
          try { const hp = Number(built.entry.healingPct) || 0; if (hp > 0 && built.entry.type !== 'heal') { let _hr2 = 1; try { _hr2 = require('./CrimsonEmpressSystem').healReceivedMult(player); } catch (e) {} const b = player.stats.hp; player.stats.hp = Math.min(_max(player), b + Math.floor(_max(player) * hp / 100 * _hr2)); if (player.stats.hp > b) lines.push(`💚 *${built.entry.name}* restores *${player.stats.hp - b}* HP → ${player.stats.hp}/${_max(player)}`); } } catch (e) {}
        }
      }
    }
  }
  // Monster falls?
  if (m.stats.hp <= 0) {
    inst.kills++;
    try { const _df = DS.ownerFell(inst, m, [player]); if (_df) lines.push(_df); } catch (e) {} // Push #96h-z20
    // A kill is still one turn. A hunter's active domain must survive into
    // the next encounter until its own duration expires; an enemy-owned
    // domain has already collapsed above when its owner fell.
    try { const tl = DS.tick(inst); if (tl) lines.push(tl); } catch (e) {}
    const reward = Math.floor((300 + inst.floor * 250 + (player.level || 1) * 20) * (m.isBoss ? 3 : 1));
    player.gold = (player.gold || 0) + reward; inst.gold += reward;
    const jx = JS.gainXp(player, JS.xpFor(m.isBoss ? 'boss' : 'floor'), 'instance'); if (jx) { inst.jobXp += jx.gained; if (jx.levelUp) { lines.push(`🧭 *JOB LEVEL UP!* ${jx.name} → Job Lv.${jx.to} — *${jx.title}*`); lines.push(...JS.runeLines(jx)); } }
    if (m.isBoss) { player.upgradePoints = (player.upgradePoints || 0) + 2; lines.push(`📈 +2 Upgrade Points (floor ${inst.floor} boss)`); }
    lines.push(`☠️ *${m.name} falls!* +${reward.toLocaleString()} 💠 Nexus${jx ? ` · +${jx.gained} Job XP` : ''} · floor ${inst.floor}: ${Math.min(PER_FLOOR, inst.slot)}/${PER_FLOOR} down`);
    try { player.statusEffects = []; } catch (e) {}
    const job = JS.BY_KEY[inst.job];
    const floorCleared = inst.slot >= PER_FLOOR;
    if (floorCleared && inst.floor >= FLOORS && !inst.passed) {
      // Push #97: the pass mark no longer ends the run — the instance is endless. Keep climbing or /instance leave.
      inst.passed = true; player.jobQuest = { cleared: inst.job, at: Date.now(), floor: inst.floor }; try { JS.unlock(player, JS.findJob(inst.job)); } catch (e) {}
      lines.push(`🏆 *JOB CHANGE QUEST CLEARED!* Floor ${FLOORS} conquered — *${job.name}* is yours: /job change ${job.name}`, `♾️ The instance goes on. Every deeper floor raises your exit bonus — die and you keep only half. */instance leave* banks it.`);
    }
    if (floorCleared) {
      // Breather between floors: +20% HP (after a boss: +35%).
      { const b = player.stats.hp; player.stats.hp = Math.min(_max(player), b + Math.floor(_max(player) * (m.isBoss ? 0.35 : 0.2))); if (player.stats.hp > b) lines.push(`💞 You catch your breath: +${player.stats.hp - b} HP`); }
      inst.floor++; inst.slot = 1;
    } else inst.slot++;
    inst.monster = makeMonster(player, inst.floor, inst.slot);
    lines.push(`➡️ *Floor ${inst.floor} · ${inst.slot}/${PER_FLOOR}* — ${inst.monster.emoji} *${inst.monster.name}* [${inst.monster.rank}] HP ${inst.monster.stats.maxHp}${inst.monster.isBoss ? (inst.monster.finalBoss ? ' · 👑 FINAL BOSS' : ' · 👑 FLOOR BOSS') : ''} · ⏳ idle auto-exit in ${Math.ceil(timeLeftMs(inst) / 60000)} min`);
    return { ok: true, lines, floorCleared, bossKill: !!m.isBoss, ended: false };
  }
  // Monster turn
  const mc = UC.canAct ? UC.canAct(m) : { canAct: true };
  try { const st = UC.tickStatuses(player); if (st && st.length) lines.push(...st); } catch (e) {}
  if ((player.stats.hp || 0) <= 0) { let _ail = null; try { _ail = (player.statusEffects || []).map(e => e.name || e.type).filter(Boolean)[0]; } catch (e) {} lines.push(`💀 You succumbed to ${_ail ? `*${_ail}*` : 'your ailments'}!`); } // Push #97 (BUG-007)
  try { const st = UC.tickStatuses(m); if (st && st.length) lines.push(...st); } catch (e) {}
  try { const tl = DS.tick(inst); if (tl) lines.push(tl); } catch (e) {}
  if (m.stats.hp <= 0) return { ok: true, lines: [...lines, `☠️ ${m.name} succumbs to its wounds — strike again to claim the floor.`], ended: false };
  // 10-30 (owner): FINAL BOSS RAGE FORM — the moment the floor-10 Overlord drops to half HP it rolls ONCE (80%):
  // it heals a quarter of its HP, ATK ×1.6, DEF ×1.3, SPD ×1.2, and its name carries the rage. One-off, no cure.
  try {
    if (m.finalBoss && !m._rageRolled && (m.stats.hp || 0) > 0 && m.stats.hp <= (m.stats.maxHp || 1) * 0.5) {
      m._rageRolled = true;
      if (Math.random() < RAGE_CHANCE) {
        m.raged = true; const heal = Math.floor((m.stats.maxHp || 0) * 0.25);
        m.stats.hp = Math.min(m.stats.maxHp || m.stats.hp, m.stats.hp + heal);
        m.stats.atk = Math.floor((m.stats.atk || 1) * 1.6); m.stats.def = Math.floor((m.stats.def || 0) * 1.3); m.stats.speed = Math.floor((m.stats.speed || 10) * 1.2);
        m.statusEffects = []; const old = m.name; m.name = `${old} ⟪RAGE FORM⟫`;
        lines.push(`🔥🔥 *${old} ENTERS RAGE FORM!* 🔥🔥`, `The Overlord's wounds knit shut (+${heal.toLocaleString()} HP → ${m.stats.hp}/${m.stats.maxHp}) and every ailment burns away.`, `⚔️ ATK ×1.6 · 🛡️ DEF ×1.3 · 💨 SPD ×1.2 — *this is the real fight.*`);
      } else lines.push(`😤 ${m.emoji} ${m.name} staggers — its rage fails to take hold.`);
    }
  } catch (e) {}
  if (mc && mc.canAct === false) lines.push(`🧊 ${m.emoji} ${m.name} is ${mc.reason || 'held'} and cannot move!`);
  else if ((player.stats.hp || 0) > 0) {
    const _pk = Math.random() < 0.7 && m.abilities.length ? MSFX.pickMoves(m.abilities, null) : { support: null, attack: null }; // Push #96h-l: support moves are free
    if (_pk.support) { try { lines.push(...MSFX.supportStep(m, player, _pk.support).blocks); } catch (e) {} }
    const ability = _pk.attack;
    const abilityName = ability ? (typeof ability === 'string' ? ability : ability.name) : null;
    const c = ability ? MSFX.resolve(ability) : null;
    let mAtk = m.stats.atk; try { mAtk = Math.floor(mAtk * (1 + UC.tempBuffPct(m, 'atk') / 100)); } catch (e) {}
    const pm = (() => { try { return require('./ClassPower').passiveMultipliers(player); } catch (e) { return {}; } })();
    let pDef = (player.stats.def || 0); try { pDef += require('./GearSystem').getEquippedBonuses(player).def || 0; } catch (e) {}
    try { pDef = Math.floor(pDef * (1 + (pm.def || 0) / 100) * (1 + UC.tempBuffPct(player, 'def') / 100)); } catch (e) {}
    if (c && c.pierce) pDef = Math.floor(pDef * (1 - c.pierce / 100));
    const dodge = UC.dodgeChance({ stats: { speed: m.stats.speed, atk: mAtk }, statusEffects: m.statusEffects }, player, pm);
    let _mAcc = 1; try { _mAcc = require('./StatusEffectManager').getStatModifiers(m).accuracyMod; } catch (e) {}
    if (_mAcc < 1 && Math.random() >= _mAcc) lines.push(`🌫️ ${m.emoji} ${m.name} is BLIND — ${abilityName ? `*${abilityName}*` : 'its attack'} swings wide!`); // Push #96h-j
    else if (Math.random() * 100 < dodge) lines.push(`💨 ${m.emoji} ${m.name} ${abilityName ? `uses *${abilityName}*` : 'attacks'} — you dodge!`);
    else {
      let dmg = Math.max(Math.floor(_max(player) * 0.03), Math.floor(mAtk * (c ? c.mult : 1) * (0.85 + Math.random() * 0.3)) - Math.floor(pDef * 0.4));
      dmg = Math.floor(dmg * (1 + (pm.dmgTaken || 0) / 100) * (1 + (pm.job && pm.job.monsterDmgTaken || 0) / 100));
      try { require('./JobSystem').noteStruck(player); } catch (e) {} // Push #96: Brawler counter window
      try { dmg = Math.floor(dmg * (1 + UC.tempBuffPct(player, 'damageTaken') / 100) * UC.weakenTakenMult(player)); } catch (e) {}
      try { const NX = require('./Necromancy'); const ab = NX.absorb(player, dmg); if (ab.absorbed > 0) { dmg = ab.dmg; lines.push(NX.shieldLine(ab, player.name) || `🛡️ Absorbed ${ab.absorbed}`); } } catch (e) {}
      player.stats.hp = Math.max(0, player.stats.hp - dmg);
      if (pm.surviveLethal && player.stats.hp <= 0 && !player._undyingVigorUsed) { player.stats.hp = 1; player._undyingVigorUsed = true; lines.push(`🛡️ *Undying will!* You survive at 1 HP.`); }
      lines.push(`${m.emoji} ${m.name} ${abilityName ? `uses *${abilityName}*` : 'attacks'} — you take *${dmg}* → ${player.stats.hp}/${_max(player)}`);
      if (pm.reflect > 0 && dmg > 0) { const r = Math.max(1, Math.floor(dmg * pm.reflect / 100)); m.stats.hp = Math.max(0, m.stats.hp - r); lines.push(`🔁 Reflected *${r}*`); }
      try { if (dmg > 0) { const rf = UC.reflectDamage(player, m, dmg); if (rf && rf.back > 0) lines.push(rf.line); } } catch (e) {}
      if (ability && player.stats.hp > 0) { try { const fx = MSFX.apply(m, player, ability, dmg); lines.push(...fx.lines); } catch (e) {} }
    }
    // Push #96h-z9: in a solo instance a beast expands its domain at most ONCE (boss 50%, others 15%) — a 10-floor run must stay clearable with every move chosen by hand.
    try { if (m._domainArmedAt) { const dl = DS.monsterTry(inst, m, [player], { boss: m.isBoss, rank: m.rank, armed: true }); m._domCast = true; if (dl) lines.push(dl); } else if (!m._domCast) { const dl = DS.monsterWarn(inst, m, [player], { boss: m.isBoss, rank: m.rank, forceChance: m.isBoss ? 0.5 : 0.15 }); if (dl) lines.push(dl); else if (Math.random() < 0.5) m._domCast = true; } } catch (e) {} // Push #103b: warn one turn, unfold the next
  }
  if ((player.stats.hp || 0) <= 0) {
    player.stats.hp = 1; // the instance is a trial, not a grave
    const summary = end(player, false, { died: true });
    return { ok: true, lines: [...lines, `💀 *You fall on floor ${summary.floor}.*`, ...summary.lines], ended: true, passed: summary.passed, died: true }; // Push #103k: died flag → reawakening roll in the command
  }
  return { ok: true, lines, ended: false };
}

function end(player, voluntary, opts = {}) {
  const inst = player.instance; if (!inst || !inst.active) return { lines: ['Not inside an instance.'], floor: inst && inst.last ? inst.last.floor : 0, passed: !!(inst && inst.last && inst.last.passed) };
  const job = JS.BY_KEY[inst.job];
  // Push #97: score + exit bonus computed ON EXIT (death pays half). No leaderboard — your run is yours.
  const sc = scoreFor(inst, !!opts.died); player.gold = (player.gold || 0) + sc.bonus; inst.gold += sc.bonus;
  const best = Math.max(Number(player.instanceBestFloor) || 0, inst.floor); player.instanceBestFloor = best;
  const lines = [`📜 *INSTANCE ${voluntary ? 'LEFT' : 'OVER'}* — ${job ? job.emoji + ' ' + job.name : ''} quest · floor ${inst.floor} · ${inst.kills} kills`, `🏁 Score *${sc.score.toLocaleString()}* · exit bonus *+${sc.bonus.toLocaleString()} 💠*${opts.died ? ' (halved — you fell)' : ''} · personal best floor ${best}`, `💠 ${inst.gold.toLocaleString()} Nexus total · 🧭 ${inst.jobXp} Job XP`, inst.passed ? `🏆 Quest cleared — /job change ${job ? job.name : ''}` : `❌ Quest failed — all ${FLOORS} floors (${PER_FLOOR} monsters each) must fall within 2 h. Another key, another try.`];
  player.instance = { active: false, last: { job: inst.job, floor: inst.floor, passed: inst.passed, score: sc.score, bonus: sc.bonus, at: Date.now() } };
  try { require('./CombatReset').clearForBattle(player); } catch (e) {} // Push #96h-z20: nothing from the instance carries out
  return { lines, floor: inst.floor, passed: inst.passed };
}

function status(player) {
  expireCheck(player);
  const inst = player.instance;
  if (!inst || !inst.active) return null;
  const job = JS.BY_KEY[inst.job]; const m = inst.monster;
  return [`🏚️ *INSTANCE — ${job.emoji} ${job.name.toUpperCase()} QUEST*`, `Floor *${inst.floor}* ♾️ (pass mark ${FLOORS}${inst.passed ? ' ✅' : ''}) · monster ${inst.slot || 1}/${PER_FLOOR} · kills ${inst.kills} · exit bonus now *+${scoreFor(inst, false).bonus.toLocaleString()} 💠* · idle timer ${Math.ceil(timeLeftMs(inst) / 60000)} min`, `⚔️ /attack · /attack <id> · /skillcmd <skill> · /instance leave`, `${m.emoji} *${m.name}* [${m.rank}]${m.isBoss ? ' 👑' : ''} — HP ${m.stats.hp}/${(()=>{try{return require('./GearSystem').effectiveMaxHp(m);}catch(e){return m.stats.maxHp;}})()}`, `❤️ You: ${player.stats.hp}/${_max(player)} · ⚡ ${player.stats.energy}/${player.stats.maxEnergy}`, `⚔️ /instance attack · ✨ /instance skill <name> · 🌌 /domain expand · 🚪 /instance leave`].join('\n');
}

module.exports = {
  sendProBoxButtons, FLOORS, PER_FLOOR, TIME_LIMIT_MS, IDLE_LIMIT_MS, scoreFor, timeLeftMs, expireCheck, regularBonus, REGULAR_BONUS_CHANCE, KEY_CHANCE, eligibleJobs, keys, onDailyComplete, openBox, openRegularBox, INSTANCE_BOSSES, bossFor, grantKey, syncKeys, keySummary, keyLine, targetFloorFor, makeMonster, start, act, end, status };
