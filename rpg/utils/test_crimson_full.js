const assert=require('assert');
const SC=require('./SkillCatalog');
const CE=require('./CrimsonEmpressSystem');
const roster=SC.buildRoster('Crimson Empress');
const by=n=>roster.find(r=>r.name===n);
const at=(n,lv)=>SC.scaleEntry(by(n),lv);

// Lv.1 contract
assert.equal(at('Crimson Consumption',1).damagePct,590);
assert.equal(at('Crimson Consumption',5).damagePct,840);
assert.equal(at('Crimson Consumption',5).energyCost,60); // endpoints preserved; effectiveCost interpolates
assert.equal(at('Crimson Shackles',5).damagePct,420);
assert.deepEqual(at('Crimson Shackles',1).debuffs,[{stat:'atk',amount:10,duration:1},{stat:'def',amount:7,duration:1}]);
assert.deepEqual(at('Crimson Shackles',5).debuffs,[{stat:'atk',amount:50,duration:3},{stat:'def',amount:35,duration:3}]);
assert.deepEqual(at('Crimson Bloodstorm',5).statuses,[{type:'bleed',chance:100,duration:3,pctPerTurn:.08}]);
assert.equal(at('Crimson Bloodstorm',1).hits,6);
assert.equal(at("Empress's Hand of Onslaught",5).crimsonContract.finalHitBonus,100);
assert.equal(at('Empress\'s Final Decree',5).buffLimit,4);
assert.deepEqual(at('Blood Miasma',5).debuffs,[{stat:'healingReceived',amount:50,duration:3}]);
assert.deepEqual(at("Crown of Diminished Fate",5).debuffs,[{stat:'critChance',amount:20,duration:3},{stat:'critDamage',amount:30,duration:3}]);
assert.equal(at('Decree of Eternal Subjugation',5).statuses[0].type,'silence');
assert.equal(at('Decree of Eternal Subjugation',5).statuses[0].bossImmune,true);
assert.equal(at('Blood Overdrive',1).selfEnergyCostPct,50);
assert.equal(at('Blood Overdrive',1).immuneTurns,3);
assert.equal(at('Blood Overdrive',1).exhaustion.stats.find(s=>s.stat==='atk').amount,-75);
assert.deepEqual(at('Crown of Ascension',5).buffs,[{stat:'atk',amount:65,duration:5},{stat:'def',amount:40,duration:5},{stat:'speed',amount:35,duration:5}]);
assert.equal(at('Crown of Ascension',5).damageTakenPct,85);
assert.equal(at('Crimson Covenant',5).party,true);
assert.equal(at('Crimson Covenant',5).healOnDamagePct,10);
assert.equal(at('Crown of Carnage',5).buffs[0].amount,30);
assert.equal(at('Absolute Imperial Authority',5).energyRegenPct,30);
assert.equal(at('Absolute Imperial Authority',5).energyDiscountPct,15);
assert.equal(at('Imperial Blood Rebirth',5).healingPct,35);
assert.equal(at('Imperial Blood Rebirth',5).cleanse,2);
assert.equal(at('Imperial Blood Rebirth',1).freeAction,true);
assert.equal(at("Sanguine Cataclysm",1).immunityPierce,true);
assert.equal(at('Imperial Mark',5).debuffs[0].amount,30);
assert.equal(at('Sanguine Harvest',5).drainPct,25);
assert.equal(at('Sanguine Harvest',5).drainHealPct,62);
assert.equal(at('Sanguine Harvest',5).bloodRestore,40);

// Engine-runtime helpers
assert.equal(CE.finalHitBonus({hits:3,crimsonContract:{hits:3,finalHitBonus:50}},900),150);
const t={stats:{maxHp:1000},statusEffects:[{type:'bleed',duration:2,pctPerTurn:.04,crimsonDomain:true}],tempBuffs:{}};
const c=CE.consumeBleed(t,{crimsonContract:{bleedConversion:1.25}});
assert.equal(c.added,135); // 1000*0.04*2*1.35=108 → ×1.25
assert.equal(t.statusEffects.length,0);
const atk={tempBuffs:{}},def={tempBuffs:{a:{stat:'atk',amount:20,duration:3},b:{stat:'def',amount:15,duration:3},c:{stat:'speed',amount:10,duration:3}}};
assert.deepEqual(CE.stealBuffs(atk,def,2),['ATK','DEF']);
assert.equal(Object.keys(def.tempBuffs).length,1);
const p={class:'Crimson Empress',classBase:'Crimson Empress',level:30,stats:{hp:500,maxHp:1000,energy:100,maxEnergy:1000}};
CE.beginRaid(p,'g:1');
assert.equal(CE.authorityFromDamage(p,1000,1000,'a'),15);
CE.beginRaid(p); assert.equal(CE.raidState(p).authority,15); // same raid keeps progress
CE.beginRaid(p,'g:2'); assert.equal(CE.raidState(p).authority,0); // new raid resets
console.log('Crimson Empress contract + runtime helper tests passed');
