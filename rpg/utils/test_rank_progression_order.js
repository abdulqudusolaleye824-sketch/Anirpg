'use strict';
const assert = require('assert');
const RP = require('./RankPower');
const SS = require('./StatScaling');
const SAS = require('./StatAllocationSystem');
const { AWAKENING_RANKS } = require('./SoloLevelingCore');

function hunter(rank, targetLevel) {
  const b = { ...AWAKENING_RANKS[rank].baseStats };
  const p = {
    name: `Lv${targetLevel} ${rank}`, level: 1, awakenRank: rank,
    stats: { maxHp:b.hp, hp:b.hp, atk:b.atk, def:b.def, magicPower:0, speed:b.speed, maxEnergy:b.maxEnergy, energy:b.maxEnergy, magicResist:0, critChance:2, critDamage:150, lifesteal:0 },
    baseStats: { hp:b.hp, atk:b.atk, def:b.def, magicPower:0, speed:b.speed, maxEnergy:b.maxEnergy, magicResist:0, critChance:2, critDamage:150, lifesteal:0 },
    statAllocations: { hp:0, atk:0, def:0, magicPower:0, magicResist:0, speed:0, critChance:0, critDamage:0, lifesteal:0, energy:0 },
  };
  for (let L=2; L<=targetLevel; L++) { p.level=L; SS.applyLevelGains(p,1); }
  return p;
}

// Same progression contract: 24 S must sit above 18 B on every rank-scaled core stat.
const b18 = hunter('B',18), s24 = hunter('S',24);
assert.ok(RP.mult({awakenRank:'S'}) > RP.mult({awakenRank:'B'}));
for (const k of ['maxHp','atk','def']) assert.ok(s24.stats[k] > b18.stats[k], `${k}: S24 ${s24.stats[k]} did not exceed B18 ${b18.stats[k]}`);

// Level raises the available cap, and every earned point still gives full value.
for (const stat of Object.keys(SAS.STAT_CONFIG)) {
  assert.ok(SAS.getMaxAllocations(stat,24) > SAS.getMaxAllocations(stat,18), `${stat} cap did not grow with level`);
  const pts = Math.min(20, SAS.getMaxAllocations(stat,18));
  assert.strictEqual(SAS.effectiveAllocationPoints(stat,pts,18),pts, `${stat} points were discounted`);
}
assert.strictEqual(SAS.getMaxAllocations('atk',18), Math.floor((40+Math.floor(18*2))*2));

console.log('✅ rank/level progression order and full-value upgrade caps pass (S24 > B18)');
