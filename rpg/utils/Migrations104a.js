'use strict';

const VERSION = 2;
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
  const users = db?.users || {};
  let rankPower;
  try { rankPower = require('./RankPower'); } catch (_) { rankPower = { mult:() => 1 }; }
  const legacyMrGain = rank => 2 + Math.max(0, ['F','E','D','C','B','A','S','SS'].indexOf(rank) - 1);
  for (const p of Object.values(users)) {
    if (!p || typeof p !== 'object' || !p.stats || !p.baseStats) { summary.skipped++; continue; }
    if (Number(p.progressionStatsVersion) >= VERSION) continue;
    const levels = Math.max(0, Math.floor(Number(p.level) || 1) - 1);
    const rank = rankKey(p);
    const old = gains(rank, false), next = gains(rank, true);
    const d = { hp:(next.hp-old.hp)*levels, atk:(next.atk-old.atk)*levels, def:(next.def-old.def)*levels, energy:(next.energy-old.energy)*levels };
    d.magicResist = legacyMrGain(rank) * levels;
    const required = ['hp','atk','def','maxEnergy'];
    if (required.some(k => !Number.isFinite(Number(p.baseStats[k])) || !Number.isFinite(Number(k === 'hp' ? p.stats.maxHp : k === 'maxEnergy' ? p.stats.maxEnergy : p.stats[k])))) { summary.skipped++; continue; }
    const rm = Math.max(1, Number(rankPower.mult(p)) || 1);
    // Plan all writes first so a malformed profile is skipped atomically.
    const b0 = { hp:Number(p.baseStats.hp), atk:Number(p.baseStats.atk), def:Number(p.baseStats.def), energy:Number(p.baseStats.maxEnergy) };
    p.baseStats.hp = b0.hp + d.hp; p.baseStats.atk = b0.atk + d.atk; p.baseStats.def = b0.def + d.def; p.baseStats.maxEnergy = b0.energy + d.energy;
    p.stats.maxHp = Number(p.stats.maxHp) + Math.round(p.baseStats.hp * rm) - Math.round(b0.hp * rm);
    p.stats.atk = Number(p.stats.atk) + Math.round(p.baseStats.atk * rm) - Math.round(b0.atk * rm);
    p.stats.def = Number(p.stats.def) + Math.round(p.baseStats.def * rm) - Math.round(b0.def * rm);
    p.stats.maxEnergy = Number(p.stats.maxEnergy) + d.energy;
    if (d.magicResist) {
      p.baseStats.magicResist = (Number(p.baseStats.magicResist) || 0) + d.magicResist;
      p.stats.magicResist = (Number(p.stats.magicResist) || 0) + d.magicResist;
    }
    p.progressionStatsVersion = VERSION;
    summary.changed++; summary.levelsBackfilled += levels;
    summary.rawHp += d.hp; summary.rawAtk += d.atk; summary.rawDef += d.def; summary.rawEnergy += d.energy; summary.rawMagicResist += d.magicResist;
  }
  return summary;
}
module.exports = { VERSION, LEVEL_GAIN_MULT, gains, apply };
