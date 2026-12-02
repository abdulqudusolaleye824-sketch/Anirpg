'use strict';
const assert=require('assert');
const CS=require('./rpg/utils/ClassSystem');
const SC=require('./rpg/utils/SkillCatalog');
assert.strictEqual(CS.resolveClassName('Saiyan'),'Saiyan Warrior');
assert(!CS.rollableClasses().includes('Saiyan Warrior'),'custom-only class must never awaken randomly');
const def=CS.CLASS_DATA['Saiyan Warrior'];assert.strictEqual(def.customOnly,true);assert.strictEqual(def.qualityFixed,100);assert.deepStrictEqual(def.maxBonuses,{hp:280,atk:150,def:60,speed:60,maxEnergy:60});
const roster=SC.buildRoster('Saiyan Warrior');assert.strictEqual(roster.length,31);assert.strictEqual(SC.levelBonus({level:2,levelScaling:'compound'}).dmgMult,1.75);assert.strictEqual(SC.effectiveCost({...roster[0],level:2},{class:'Saiyan Warrior',classQuality:100}),26);
const _genki=roster.find(x=>x.saiyanEffect==='genkiBomb');assert.deepStrictEqual(_genki.buffs,[]);assert.deepStrictEqual(_genki.debuffs,[]);assert.strictEqual(_genki.cleanse,false);assert(_genki.description.includes('Charge for 1 turn')&&!_genki.description.includes('Mechanics:'));
const _blood=roster.find(x=>x.saiyanEffect==='eliteBloodline');assert.strictEqual(_blood.healingPct,0);assert.deepStrictEqual(_blood.buffs,[]);
assert(SC.isAoe(roster.find(x=>x.name==='Saiyan Final Flash')));assert(SC.isAoe(_genki));
assert.strictEqual(roster.filter(x=>x.saiyanEffect==='transformForm').length,15);
for(const e of roster.filter(x=>x.saiyanEffect==='transformForm')){assert(e.requiredLevel>0);assert.strictEqual(e.energyCost,0);assert.strictEqual(e.unlocksAtLevel,e.requiredLevel);}
const p={class:'Saiyan Warrior',classBase:'Saiyan Warrior',classQuality:100,level:5,stats:{hp:500,maxHp:500,atk:100,def:40,speed:50,energy:100,maxEnergy:100},skills:{active:[],passive:[],locked:[],unlockedOverrides:[],learned:[]},availableSkills:[]};
const sync=SC.syncPlayerSkills(p);assert(sync.unlocked>=2);assert(p.skills.active.some(x=>x.name==='Great Ape'));assert(p.skills.active.some(x=>x.name==='Super Saiyan'));assert(p.skills.locked.some(x=>x.name==='Mastered Ultra Instinct'));
const rp={...p,class:null,classBase:null,classQuality:null,classBonusApplied:null,skills:{active:[],passive:[],locked:[],unlockedOverrides:[],learned:[]},availableSkills:[]};const r=CS.reconClass(rp,{className:'Saiyan',quality:100});assert.strictEqual(r.success,true);assert.strictEqual(r.className,'Saiyan Warrior');assert.strictEqual(rp.energyType,'Ki');const pm=require('./rpg/utils/ClassPower').passiveMultipliers(rp);assert.strictEqual(pm.atk,75);assert.strictEqual(pm.speed,40);assert.strictEqual(pm.dmgTaken,-35);assert.strictEqual(pm.crit,15);assert.strictEqual(pm.critDamage,25);
assert(require('./rpg/utils/GearSystem').effectiveMaxHp(rp)>=Math.floor(rp.stats.maxHp*1.19)); const _regen={class:'Saiyan Warrior',awakenRank:'E',stats:{energy:0,maxEnergy:100},_battleEnergyAt:Date.now()-10000}; assert.strictEqual(require('./rpg/utils/RegenManager').raidTurnEnergy(_regen),5); assert(_regen._battleEnergyFrac>0.45); console.log('Saiyan class roster/recon tests passed');
