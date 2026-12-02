'use strict';
// One-time rank/level baseline repair. Old stat rebuild paths could bake the
// already rank-multiplied live stat back into baseStats; B-rank profiles then
// carried raw ATK/DEF many times above their rank/level baseline while some
// higher-rank profiles remained below it. Normalize only the permanent base
// layer, keep class bonuses and allocated points separate, and snapshot the
// original state so a pre-deploy DB backup plus this record can restore it.
const KEY = 'allocation_rank_progression_104c';
const BASE_CEILING_MULT = 2; // allow up to +100% legacy headroom on rank-scaled core stats
const BASE_CEILING_BY_STAT = { speed: 1 }; // speed is not rank-multiplied, so keep it on the exact rank/level ladder
const STAT_BASE = { hp:'hp', atk:'atk', def:'def', speed:'speed', energy:'maxEnergy' };
function run(db) {
  if (!db || !db.users) return { changed: 0, normalized: 0, skipped: 0, already: false };
  db.migrations = db.migrations || {};
  if (db.migrations[KEY]) return { changed: 0, normalized: 0, skipped: 0, already: true };
  const SAS = require('./StatAllocationSystem');
  const SS = require('./StatScaling');
  const CP = require('./ClassPower');
  const RP = require('./RankPower');
  const { AWAKENING_RANKS } = require('./SoloLevelingCore');
  let changed = 0, normalized = 0, skipped = 0;
  for (const p of Object.values(db.users)) {
    if (!p || !p.stats) { skipped++; continue; }
    const before = SS.snapshot(p);
    try {
      SAS.initializeStatAllocations(p);
      if (p.class) CP.ensureClassBonuses(p);
      SS.ensureBase(p);
      const beforeBaseStats = { ...p.baseStats };
      const rank = RP.rankOf(p), rankData = AWAKENING_RANKS[rank] || AWAKENING_RANKS.E;
      const b = rankData.baseStats || {}, G = SS.LEVEL_GAINS;
      const L = Math.max(0, (Number(p.level) || 1) - 1);
      const classAdded = (p.classBonusApplied && p.classBonusApplied.bonuses) || {};
      let touched = false;
      for (const [stat, key] of Object.entries(STAT_BASE)) {
        const start = Number(b[key]) || 0, perLevel = stat === 'energy' ? G.energy : (G[key] || 0);
        if (!(start > 0)) continue;
        const baseline = start + L * perLevel;
        const bonusKey = key === 'hp' ? 'maxHp' : key;
        const classBonus = Number(classAdded[bonusKey]) || 0;
        const recorded = Number(p.baseStats[key]) || 0;
        const pure = Math.max(0, recorded - classBonus);
        // Never leave a profile below the rank/level floor; cap inherited base
        // inflation at 2× that floor. UP, gear, titles and class bonuses remain
        // distinct layers and are not erased by this repair.
        const ceilingMult = BASE_CEILING_BY_STAT[stat] || BASE_CEILING_MULT;
        const normalizedBase = Math.max(baseline, Math.min(pure, baseline * ceilingMult));
        const next = Math.round(normalizedBase + classBonus);
        if (Math.abs(next - recorded) > 1) {
          p.baseStats[key] = next;
          touched = true;
          normalized++;
        }
      }
      if (touched) {
        p._rankNormalization104c = {
          at: Date.now(), rank, level: Number(p.level) || 1,
          previousBaseStats: beforeBaseStats,
          beforeStats: before,
        };
        SAS.applyAllocationsToStats(p);
      } else {
        // Still rebuild so the restored linear allocation rule is live for every
        // profile; rank normalization above ensures legacy values cannot swamp it.
        SAS.applyAllocationsToStats(p);
      }
      const after = SS.snapshot(p);
      if (Object.keys(after).some(k => Number(after[k]) !== Number(before[k]))) changed++;
    } catch (e) { skipped++; }
  }
  db.migrations[KEY] = { at: Date.now(), changed, normalized, skipped, baseCeilingMult: BASE_CEILING_MULT };
  return { changed, normalized, skipped, already: false };
}
module.exports = { KEY, BASE_CEILING_MULT, run };
