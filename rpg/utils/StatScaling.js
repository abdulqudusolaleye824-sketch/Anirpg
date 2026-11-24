'use strict';
// ═══════════════════════════════════════════════════════════════
// STAT SCALING — the ONE stat formula for the whole game
// ═══════════════════════════════════════════════════════════════
// Every stat-influencing entity writes into ONE of these layers, in this
// exact order. Nothing writes directly to `stats` except this module:
//
//   LAYER 1  pure base            baseStats.*                 (register, level gains, /bleep setbase)
//   LAYER 2  class bonus          baseStats.* (recorded in classBonusApplied)   ← ClassPower
//   LAYER 3  rank multiplier      × RankPower.MULT  (hp, atk, def, magicPower)
//   LAYER 4  upgrade allocations  + effectivePoints × valuePerPoint × RankPower.upMult
//   LAYER 5  active transformations (Saiyan forms, Monster forms) × form multiplier
//   LAYER 6  in-combat buffs/debuffs (tempBuffs, statuses)      ← combat engine, not persisted
//
// stats.maxHp = round((baseStats.hp) × rankMult) + allocHp × upMult
// stats.atk   = round((baseStats.atk) × rankMult) + allocAtk × upMult   (same for def / magicPower)
// stats.speed / crit / lifesteal / magicResist = baseStats.* + allocation bonus
// LAYER 5 is applied/reverted by SaiyanSystem.reapplyFormStats() so a rebuild
// in LAYER 3–4 can never eat or double-count a transformation.
//
// LEVEL GAINS: one table (LEVEL_GAINS) for every level-up path. Gains are added
// to LAYER 1 (pure base) only — LAYER 3 then scales them by rank, once.
// ═══════════════════════════════════════════════════════════════

const LEVEL_GAINS = Object.freeze({ hp: 500, atk: 25, def: 35, speed: 5, energy: 5 });
const CORE = ['maxHp', 'atk', 'def', 'magicPower', 'speed', 'maxEnergy', 'magicResist', 'critChance', 'critDamage', 'lifesteal'];
const RANK_SCALED = ['hp', 'atk', 'def', 'magicPower'];

function _SAS() { try { return require('./StatAllocationSystem'); } catch (e) { return null; } }
function _RP() { try { return require('./RankPower'); } catch (e) { return null; } }
function rankMult(player) { try { return (_RP() || {}).mult ? _RP().mult(player) || 1 : 1; } catch (e) { return 1; } }
function upMult(player) { try { return (_RP() || {}).upMult ? _RP().upMult(player) || 1 : 1; } catch (e) { return 1; } }

/** Live copy of the core stats (for before/after comparisons). */
function snapshot(player) {
  const s = (player && player.stats) || {};
  const out = {};
  for (const k of CORE) out[k] = Number(s[k]) || 0;
  return out;
}

/**
 * Pure base = baseStats (LAYER 1+2). Created on demand: if a legacy record has
 * no baseStats, the class bonus recorded in classBonusApplied is removed from
 * the live value first so the bonus is never baked into the pure base twice.
 */
function ensureBase(player) {
  if (!player) return null;
  if (!player.stats) player.stats = {};
  if (player.baseStats && typeof player.baseStats === 'object') return player.baseStats;
  const s = player.stats;
  const applied = (player.classBonusApplied && player.classBonusApplied.bonuses) || {};
  player.baseStats = {
    hp: Math.max(1, (Number(s.maxHp) || 100) - (Number(applied.maxHp) || 0)),
    atk: Math.max(0, (Number(s.atk) || 10) - (Number(applied.atk) || 0)),
    def: Math.max(0, (Number(s.def) || 5) - (Number(applied.def) || 0)),
    magicPower: Math.max(0, (Number(s.magicPower) || 0) - (Number(applied.magicPower) || 0)),
    speed: Math.max(0, (Number(s.speed) || 100) - (Number(applied.speed) || 0)),
    critChance: Number(s.critChance) || 0,
    critDamage: Number(s.critDamage) || 0,
    lifesteal: Number(s.lifesteal) || 0,
    magicResist: Number(s.magicResist) || 0,
    maxEnergy: Math.max(1, (Number(s.maxEnergy) || 100) - (Number(applied.maxEnergy) || 0)),
  };
  return player.baseStats;
}

/** Rebuild every derived stat from the canonical layer stack. */
function recompute(player) {
  if (!player || !player.stats) return player;
  ensureBase(player);
  try { const SAS = _SAS(); if (SAS && SAS.applyAllocationsToStats) SAS.applyAllocationsToStats(player); } catch (e) {}
  // LAYER 5: an active form is re-laid on the fresh numbers by StatAllocationSystem,
  // but run it here too for paths that bypass that call.
  try { require('./SaiyanSystem').reapplyFormStats(player); } catch (e) {}
  return player;
}

/** Level gains for this player's rank — the ONE table, scaled once by rank at LAYER 3. */
function levelGains() { return { ...LEVEL_GAINS }; }

/**
 * Apply one (or N) level-up gains to LAYER 1 and rebuild. Returns the gains that
 * were written to the pure base (their live effect is ×rankMult larger).
 */
function applyLevelGains(player, levels = 1, opts = {}) {
  if (!player || !player.stats) return null;
  const base = ensureBase(player);
  const n = Math.max(1, Number(levels) || 1);
  const g = levelGains();
  const before = snapshot(player);
  base.hp = (Number(base.hp) || 0) + g.hp * n;
  base.atk = (Number(base.atk) || 0) + g.atk * n;
  base.def = (Number(base.def) || 0) + g.def * n;
  base.speed = (Number(base.speed) || 0) + g.speed * n;
  base.maxEnergy = (Number(base.maxEnergy) || 0) + g.energy * n;
  recompute(player);
  // Fill the pools by the same amount the level actually grew them.
  const hpGain = Math.max(0, (Number(player.stats.maxHp) || 0) - (Number(before.maxHp) || 0));
  const enGain = Math.max(0, (Number(player.stats.maxEnergy) || 0) - (Number(before.maxEnergy) || 0));
  player.stats.hp = Math.min(effectiveMaxHp(player), (Number(player.stats.hp) || 0) + hpGain);
  player.stats.energy = Math.min(Number(player.stats.maxEnergy) || 0, (Number(player.stats.energy) || 0) + enGain);
  if (opts.guaranteeNoLoss !== false) noRegression(player, before);
  return { gains: g, levels: n, before, after: snapshot(player) };
}

/** HP ceiling including gear/titles/passives — never a hard dependency. */
function effectiveMaxHp(player) {
  try { return require('./GearSystem').effectiveMaxHp(player); } catch (e) { return Number(player && player.stats && player.stats.maxHp) || 1; }
}

/**
 * Safety net for level-up paths: a level may never REDUCE a core stat. If a
 * legacy record drifts (old builds wrote gains into `stats` only, so the next
 * rebuild dropped them), the shortfall is lifted into the pure base and the
 * hunter keeps — and surpasses — what they had before the level.
 */
function noRegression(player, before) {
  if (!player || !player.stats || !before) return false;
  const base = ensureBase(player);
  const m = Math.max(1, rankMult(player));
  let fixed = false;
  for (const key of CORE) {
    const live = Number(player.stats[key]) || 0;
    const was = Number(before[key]) || 0;
    if (was <= live + 1) continue;
    const baseKey = key === 'maxHp' ? 'hp' : key;
    const short = was - live;
    const bump = RANK_SCALED.includes(baseKey) ? Math.ceil(short / m) : short;
    base[baseKey] = (Number(base[baseKey]) || 0) + bump;
    fixed = true;
  }
  if (fixed) recompute(player);
  return fixed;
}

/**
 * One-time reconciliation (run once per hunter at boot). Rebuilds the canonical
 * stack and, if a hunter's LIVE value was higher than the canonical one (legacy
 * double-applied bonuses), lifts the pure base so nothing is ever nerfed by the
 * migration. Transformed hunters are skipped until their form ends.
 */
function reconcile(player) {
  if (!player || !player.stats) return { changed: false, skipped: 'no-stats' };
  if (player.statSyncedV1) return { changed: false };
  if (player.saiyanForm || player.transform) return { changed: false, skipped: 'form' };
  const before = snapshot(player);
  recompute(player);
  const base = ensureBase(player);
  const m = Math.max(1, rankMult(player));
  let changed = false;
  for (const key of CORE) {
    const live = Number(player.stats[key]) || 0;
    const was = Number(before[key]) || 0;
    if (was <= live + 1) continue;
    const baseKey = key === 'maxHp' ? 'hp' : key;
    const short = was - live;
    base[baseKey] = (Number(base[baseKey]) || 0) + (RANK_SCALED.includes(baseKey) ? Math.ceil(short / m) : short);
    changed = true;
  }
  if (changed) recompute(player);
  player.statSyncedV1 = true;
  return { changed, before, after: snapshot(player) };
}

/** Documented layer breakdown (used by tests and owner audits — not a player command). */
function breakdown(player) {
  const base = ensureBase(player);
  const m = rankMult(player), um = upMult(player);
  const alloc = (player.statAllocations || {});
  const cfg = (() => { try { return require('./StatAllocationSystem').STAT_CONFIG || {}; } catch (e) { return {}; } })();
  const eff = (k) => { try { return require('./StatAllocationSystem').effectiveAllocationPoints(k, Number(alloc[k]) || 0, Number(player.level) || 1); } catch (e) { return Number(alloc[k]) || 0; } };
  const out = {};
  for (const k of ['hp', 'atk', 'def', 'magicPower', 'speed', 'maxEnergy']) {
    const b = Number(base[k]) || 0;
    const per = Number((cfg[k === 'hp' ? 'hp' : k] || {}).valuePerPoint) || 0;
    const allocBonus = Math.round(eff(k) * per);
    const scaled = RANK_SCALED.includes(k);
    out[k] = {
      base: b,
      rankMult: scaled ? m : 1,
      afterRank: scaled ? Math.round(b * m) : b,
      allocationBonus: scaled ? Math.round(allocBonus * um) : allocBonus,
      final: (scaled ? Math.round(b * m) : b) + (scaled ? Math.round(allocBonus * um) : allocBonus),
    };
  }
  return out;
}

module.exports = {
  LEVEL_GAINS, CORE, RANK_SCALED,
  ensureBase, rankMult, upMult, snapshot, recompute, levelGains, applyLevelGains,
  effectiveMaxHp, noRegression, reconcile, breakdown,
};
