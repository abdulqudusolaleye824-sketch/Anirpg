const assert=require('assert');
const CP=require("./ClassPower");
const p={class:'Archer',classBase:'Archer',classQuality:90,level:20,awakenRank:'S',
 baseStats:{hp:47133,atk:14134,def:7807,speed:9793,magicPower:0,maxEnergy:681},
 stats:{hp:2441559,maxHp:2037977,atk:638152,def:334725,speed:9893,magicPower:1.468507063746666e26,energy:981,maxEnergy:981},
 statAllocations:{hp:16,atk:150,def:0,magicPower:40,speed:50,energy:60},
 classBonusApplied:{cls:'Archer',quality:90,bonuses:{maxHp:45792,atk:13733,def:7585,speed:9515,maxEnergy:31},base:true}};
const expected=CP.classBonuses(p).magicPower;
assert(expected>0 && expected<20000,`class magic bonus should be allocation-scaled, got ${expected}`);
CP.ensureClassBonuses(p);
assert(Number.isFinite(p.stats.magicPower)&&p.stats.magicPower<100000,`corrupt power should be recalculated, got ${p.stats.magicPower}`);
assert(p.classBonusApplied.bonuses.magicPower<20000);
console.log('magic-power feedback regression passed:',{classBonus:p.classBonusApplied.bonuses.magicPower,repairedStat:p.stats.magicPower});
