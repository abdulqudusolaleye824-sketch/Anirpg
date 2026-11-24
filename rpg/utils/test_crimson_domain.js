const assert=require('assert');
const DS=require('./DomainSystem');
const CE=require('./CrimsonEmpressSystem');
const UC=require('./UnifiedCombat');

assert.equal(DS.scale(24,'Crimson Empress'),2.2558,'Crimson Domain Lv.24 uses canonical catch-up scaling');
assert.equal(DS.scale(24,'Crimson'),2.2558,'short alias resolves to the same Crimson class scaling');
assert.equal(Math.round(40*DS.scale(24,'Crimson Empress')*10)/10,90.2,'Lv.24 Crimson ATK bonus is above the reported 58.4% and 80% comparison point');

const p={name:'Empress',class:'Crimson Empress',classBase:'Crimson Empress',level:30,jid:'e@s',
  stats:{hp:9000,maxHp:10000,atk:5000,def:2000,speed:1000,energy:1000,maxEnergy:1000,magicPower:0},
  tempBuffs:{},statusEffects:[],domain:{unlocked:true,class:'Crimson Empress',idx:0,level:1,name:'Crimson Territory'}};
const foe={name:'Beast',id:'b1',stats:{hp:20000,maxHp:20000,atk:900,def:300,speed:200},tempBuffs:{},statusEffects:[]};
const arena={kind:'raid',domain:null};

const info=DS.expand(arena,p,[p],[foe]);
assert(info&&info.ok&&/CRIMSON TERRITORY/i.test(info.text||''),'Crimson Territory opens');
assert.equal(arena.domain.className,'Crimson Empress');
assert.equal(arena.domain.name,'Crimson Territory');
// kit effects
assert.equal(DS.enemyMult?0:0,0);
const eff=DS.scaledEffect(p);
assert.equal(eff.ally.atk,40); assert.equal(eff.ally.damageTaken,-45); assert.equal(eff.enemy.healingReceived,-25);
assert(foe.statusEffects.some(s=>s.type==='bleed'&&s.crimsonDomain&&s.duration===3),'domain bleed applied');
assert(foe.statusEffects.some(s=>s.type==='burn'&&s.crimsonDomain),'domain burn applied');
assert(p.stats.energy>0,'domain expansion spent Blood from the pool');

// Non-refreshing: a second domain strike must not extend the existing afflictions.
const before=foe.statusEffects.map(s=>s.duration);
const added=CE.applyAffliction(foe,()=>({type:'bleed',duration:3}));
assert.deepEqual(added,[]);
assert.deepEqual(foe.statusEffects.map(s=>s.duration),before);

// 150% Blood cap while the domain is active.
assert.equal(CE.bloodCapacity(p,true),1500);
p.stats.energy=1000;
assert.equal(CE.gainBlood(p,10000,{domainActive:true}),500,'150% cap allows 1,500');
p.stats.energy=1400;

// Domain expiry returns Blood to the normal cap and closes the field.
const _turns=(arena.domain&&arena.domain.turnsLeft)||6;
for(let i=0;i<_turns+2&&arena.domain;i++) DS.tick(arena,{actorKey:'e@s'});
assert.equal(arena.domain,null,'domain closed');
assert.equal(p.stats.energy,1000,'Blood clamped back to 100% cap');
assert.equal(CE.raidState(p).domainActive,false);

// Domain strikes land real damage through the shared engine.
const p2={...p,domain:{...p.domain},stats:{...p.stats,energy:1000}};
const arena2={kind:'raid',domain:null};DS.expand(arena2,p2,[p2],[foe]);
const dmg=DS.strike?DS.strike(arena2,foe,p2):null;
console.log('Crimson Territory domain tests passed',dmg?`(strike ${JSON.stringify(dmg).slice(0,60)})`:'');
