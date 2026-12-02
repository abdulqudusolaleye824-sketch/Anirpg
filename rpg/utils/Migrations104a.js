'use strict';

const VERSION = 3;
const LEVEL_GAIN_MULT = { E:1.0, D:1.1, C:1.2, B:1.35, A:1.55, S:1.8, SS:2.7 };
const LEGACY_LEVEL_GAIN_MULT = { E:1.0, D:1.1, C:1.2, B:1.35, A:1.55, S:1.8, SS:1.0 };
function rankKey(player) { const r = String(player?.awakenRank || player?.hunterRank || player?.rank || 'E').toUpperCase(); return LEVEL_GAIN_MULT[r] ? r : 'E'; }
function gains(rank, doubled) {
  const m = doubled ? LEVEL_GAIN_MULT[rank] || 1 : LEGACY_LEVEL_GAIN_MULT[rank] || 1;
  const mult = doubled ? 20 : 10;
  return { hp:Math.floor(mult*m), atk:Math.floor((mult/10)*3*m), def:Math.floor((mult/10)*2*m), energy:Math.floor((mult/10)*5*m) };
}
function apply(db) {
  const summary = { changed:0, skipped:0, levelsBackfilled:0, rawHp:0, rawAtk:0, rawDef:0, rawEnergy:0, rawMagicResist:0 };
  for (const p of Object.values(db?.users || {})) {
    if (!p || typeof p !== 'object' || !p.stats) { summary.skipped++; continue; }
    if (Number(p.progressionStatsVersion) >= VERSION) continue;
    // Old versions used inconsistent fixed/rank-multiplied level grants. Do not
    // retroactively add another grant during this rebalance; future levels use
    // LevelUpManager.LEVEL_GAINS and RankPower exactly once.
    p.progressionStatsVersion = VERSION;
    summary.changed++;
  }
  return summary;
}
module.exports = { VERSION, LEVEL_GAIN_MULT, gains, apply };
