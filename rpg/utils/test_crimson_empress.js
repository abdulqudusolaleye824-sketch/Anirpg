const assert = require('assert');
const CS = require('./ClassSystem');
const SC = require('./SkillCatalog');
const CE = require('./CrimsonEmpressSystem');
const CP = require('./ClassPower');
const DS = require('./DomainSystem');

assert.equal(CS.resolveClassName('Crimson Empress'), 'Crimson Empress');
assert(CS.isExclusiveClass('Crimson Empress'));
assert(!CS.rollableClasses().includes('Crimson Empress'));
const def = CS.CLASS_DATA['Crimson Empress'];
const roster = SC.buildRoster('Crimson Empress');
assert.equal(def.rarity, 'mythic');
assert.equal(def.qualityFixed, 100);
assert.equal(def.skills.length, 26);
assert.deepEqual(def.maxBonuses, { hp:75000, atk:21500, def:17500, speed:100, maxEnergy:200, critDamage:9, lifesteal:9 });
const classStats = CP.classBonuses({class:'Crimson Empress',classBase:'Crimson Empress',classQuality:100,level:29,stats:{maxHp:1000},baseStats:{hp:1000}});
assert.equal(classStats.critDamage, 9, 'class grant includes +9 Crit Damage');
assert.equal(classStats.lifesteal, 9, 'class grant includes +9 Lifesteal');
assert.equal(roster.length, 26);
assert.deepEqual(roster.map(x => x.unlocksAtLevel), def.skills.map(x => x.unlockLevel));
assert.equal(roster[0].name, 'Throne of Absolute Supremacy');
assert.equal(roster[25].name, 'Imperial Blood Rebirth');

const p = { class:'Crimson Empress', classBase:'Crimson Empress', level:30, stats:{ hp:500, maxHp:1000, energy:100, maxEnergy:1000 } };
assert.equal(SC.effectiveCost({...roster[9], level:1}, p), 60);
assert.equal(SC.effectiveCost({...roster[9], level:5}, p), 540);
assert.equal(SC.effectiveCost({...roster[10], level:5}, p), 630);
assert.equal(SC.effectiveCost({...roster[20], level:1}, p), 500);
assert.equal(roster[9].damagePct, 590);
assert.equal(roster[9].damagePctLv5, 840);
assert.equal(CE.skillContract('Crimson Consumption', 5).damage, 840);

CE.beginRaid(p, 'gate-1');
assert.deepEqual(CE.stageBonuses(p),{stage:1,atk:30,def:5,speed:5,lifesteal:5},'Stage I is always active');
p.crimsonEmpress.authority=50;
assert.deepEqual(CE.stageBonuses(p),{stage:2,atk:80,def:17,speed:15,lifesteal:17},'Stage II bonuses are cumulative');
p.crimsonEmpress.authority=90;
assert.deepEqual(CE.stageBonuses(p),{stage:3,atk:150,def:37,speed:35,lifesteal:37},'Stage III bonuses are cumulative');
const conquest={class:'Crimson Empress',classBase:'Crimson Empress',stats:{hp:50,maxHp:100},tempBuffs:{}};CE.beginRaid(conquest,'conquest-test');conquest.crimsonEmpress.authority=90;
for(let i=0;i<55;i++)CE.recordKill(conquest,{inRaid:true});
assert.equal(conquest.crimsonEmpress.conquest,50,'all direct/AoE/DoT raid kill hooks share the +50% cap');
CE.beginRaid(p,'gate-1');p.crimsonEmpress.authority=0;
assert.equal(CE.authorityFromDamage(p, 5, 1000, 'm1'), 0);
assert.equal(CE.authorityFromDamage(p, 5, 1000, 'm1'), 1); // sub-1% hits accumulate
assert.equal(CE.authorityFromDamage(p, 1000, 1000, 'm1'), 14); // per-enemy cap
assert.equal(CE.authorityFromDamage(p, 1000, 1000, 'm1'), 0);
for (let i=2; i<=5; i++) CE.authorityFromDamage(p, 150, 1000, `m${i}`);
assert.equal(CE.stage(p), 2);
const pm = CP.passiveMultipliers(p);
assert.equal(pm.atk, 80); // Stage I + II
assert.equal(pm.def, 17);

const target = { maxHp:1000, statusEffects:[] };
assert.deepEqual(CE.applyAffliction(target), ['bleed','burn']);
assert.equal(target.statusEffects[0].pctPerTurn, .04);
assert.deepEqual(CE.applyAffliction(target), []); // active effects do not refresh
assert.equal(CE.gainBlood(p, 200, {domainActive:true}), 10);
assert.equal(CE.bloodCapacity(p, true), 1500);
p.stats.energy = 1200;
assert.equal(CE.endDomain(p), 200);
assert.equal(p.stats.energy, 1000);
assert.equal(CE.shouldLastStand(p, true), true);
assert.equal(p.stats.hp, 1);
assert.equal(CE.shouldLastStand(p, true), false);
const eventOwner={class:'Crimson Empress',classBase:'Crimson Empress',stats:{hp:900,maxHp:1000},eventStats:{crimsonLastStandUsed:false}};
const eventAvatar={...eventOwner,stats:{...eventOwner.stats},_eventAvatar:true,_real:eventOwner,_st:eventOwner.eventStats};
assert.equal(CE.shouldLastStand(eventAvatar,true),true,'event-mode fatal hits consume Last Stand');
assert.equal(CE.shouldLastStand({...eventAvatar,stats:{hp:900,maxHp:1000}},true),false,'event Last Stand remains consumed across fresh combat avatars');
assert.equal(eventOwner.eventStats.crimsonLastStandUsed,true,'event raid marker persists on event state');

p.domain = { unlocked:true, class:'Crimson Empress', idx:0, level:1, name:'Crimson Territory' };
const domain = DS.scaledEffect(p);
assert.equal(domain.shown, 'Crimson Territory');
assert.equal(domain.ally.atk, 40);
assert.equal(domain.ally.def, 30);
assert.equal(domain.enemy.atk, -20);
assert.equal(domain.enemy.healingReceived, -25);
assert.equal(CE.healReceivedMult({tempBuffs:{x:{stat:'healingReceived',amount:-25,duration:2}},statusEffects:[{type:'bleed',duration:2,crimsonDomain:true}]}), .5);
console.log('Crimson Empress focused tests passed');
