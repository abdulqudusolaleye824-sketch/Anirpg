'use strict';
const assert = require('assert');
const Mig = require('./Migrations104c');
const SAS = require('./StatAllocationSystem');
const SS = require('./StatScaling');
const { AWAKENING_RANKS } = require('./SoloLevelingCore');
function make(rank,level,raw) {
  return {
    name:`${rank}${level}`,level,awakenRank:rank,
    stats:{maxHp:raw.hp,hp:raw.hp,atk:raw.atk,def:raw.def,speed:raw.speed,maxEnergy:raw.energy,energy:raw.energy,magicPower:0,magicResist:0,critChance:5,critDamage:150,lifesteal:0},
    baseStats:{hp:raw.hp,atk:raw.atk,def:raw.def,speed:raw.speed,maxEnergy:raw.energy,magicPower:0,magicResist:0,critChance:5,critDamage:150,lifesteal:0},
    statAllocations:{hp:0,atk:0,def:0,magicPower:0,magicResist:0,speed:0,critChance:0,critDamage:0,lifesteal:0,energy:0},upgradePoints:0,
  };
}
const b18=make('B',18,{hp:127646,atk:8614,def:13700,speed:1015,energy:402});
const s24=make('S',24,{hp:61202,atk:930,def:1098,speed:264,energy:665});
const bBefore=SS.snapshot(b18), sBefore=SS.snapshot(s24);
const db={users:{b18,s24}};
const r=Mig.run(db);
assert.strictEqual(r.already,false);
assert.ok(r.normalized>0,'legacy inflated/under-floor baselines should be corrected');
for (const k of ['maxHp','atk','def','speed','maxEnergy']) {
  assert.ok(s24.stats[k]>b18.stats[k],`${k}: S24 ${s24.stats[k]} did not exceed B18 ${b18.stats[k]} after repair`);
}
assert.ok(b18._rankNormalization104c.previousBaseStats.atk>b18.baseStats.atk,'original base needs rollback snapshot');
assert.ok(b18.stats.atk < bBefore.atk,'inflated legacy B base should normalize downward');
assert.ok(s24.stats.maxHp > sBefore.maxHp,'under-floor higher-rank base should be lifted');
assert.strictEqual(Mig.run(db).already,true,'migration should run once');
// Newly created canonical profiles already meet the floor and stay stable.
const rd=AWAKENING_RANKS.S.baseStats;
assert.ok(s24.baseStats.hp >= rd.hp);
console.log('✅ 104c normalizes rank/level base inflation, lifts low S floors, preserves original base snapshot, and enforces S24 > B18');
