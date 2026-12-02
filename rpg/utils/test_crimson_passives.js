const assert=require('assert');
const UC=require('./UnifiedCombat');
const CE=require('./CrimsonEmpressSystem');
const CP=require('./ClassPower');

const out=[];const sock={sendMessage:async(_c,t)=>{out.push(t&&t.text||'');}};
const mk=(over={})=>({name:'Empress',class:'Crimson Empress',classBase:'Crimson Empress',level:100,jid:'e@s',
  stats:{hp:9000,maxHp:10000,atk:20000,def:4000,speed:2000,energy:0,maxEnergy:1000},tempBuffs:{},statusEffects:[],...over});
const foe=(over={})=>({name:'Foe',id:'f',stats:{hp:100000,maxHp:100000,atk:9000,def:2000,speed:900},tempBuffs:{},statusEffects:[],...over});

(async()=>{
  // Passive stat block: cumulative stage bonuses + 25% of DEF as flat ATK (Crown of Ruin).
  const pm=CP.passiveMultipliers(mk());
  assert.equal(pm.atk,30); assert.equal(pm.def,5); assert.equal(pm.speed,5+20); assert.equal(pm.lifesteal,5+20);
  assert.equal(pm.atkFlat,1000); assert.equal(pm.dmgTaken,-35); assert.equal(pm.crimsonJudgment,true);
  assert.equal(pm.crimsonRoyalBlood,true); assert.equal(pm.crimsonDominion,true); assert.equal(pm.crimsonReprisal,true);

  // Empress's Judgment executes non-boss enemies below 30% HP.
  let p=mk({level:25}), f=foe({stats:{hp:29000,maxHp:100000,atk:1,def:1,speed:1}});
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:{name:'Crimson Consumption',isSkill:true},result:{damage:500,missed:false,crit:false},gapMs:0});
  assert.equal(f.stats.hp,0,'below-30% non-boss is executed');
  // …but never a boss, who instead takes +20% under 15%.
  f=foe({isBoss:true,stats:{hp:14000,maxHp:100000,atk:1,def:1,speed:1}});
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:{name:"Empress's Hand of Onslaught",isSkill:true},result:{damage:1000,missed:false,crit:false},gapMs:0});
  assert.equal(f.stats.hp,14000-1200,'boss judgment +20%');

  // Royal Blood: 20% of physical damage returns as HP, overflow becomes a 20% max-HP shield.
  p=mk({level:30,stats:{hp:9900,maxHp:10000,atk:20000,def:4000,speed:2000,energy:0,maxEnergy:1000}}); f=foe();
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:{name:'Strike'},result:{damage:1000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.hp,10000);
  assert(p.tempBuffs.shield&&p.tempBuffs.shield.amount===100,'overflow healing becomes a shield (capped at 20% max HP)');

  // Empress's Dominion: a >10% max-HP hit takes an extra 15% off, once per turn.
  p=mk({level:50}); p.crimsonEmpress={turn:5,authority:0,authorityByEnemy:{},conquest:0,domainKills:0,counterTurn:-1,lastStandUsed:false};
  await UC.playTurn(sock,'c',{attacker:foe(),defender:p,move:{name:'Slam'},result:{damage:2000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.hp,9000-1700,'15% extra reduction on a heavy hit');
  await UC.playTurn(sock,'c',{attacker:foe(),defender:p,move:{name:'Slam'},result:{damage:2000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.hp,7300-2000,'second hit in the same turn is not reduced twice');

  // Crown's Reprisal: one DEF-based counter per turn, never chained.
  p=mk({level:100});
  CE.beginRaid(p,'r1');
  p.crimsonEmpress.turn=3; p.crimsonEmpress.counterTurn=-1;
  let atk=foe({stats:{hp:100000,maxHp:100000,atk:9000,def:2000,speed:900}});
  await UC.playTurn(sock,'c',{attacker:atk,defender:p,move:{name:'Slam'},result:{damage:100,missed:false,crit:false},gapMs:0});
  const afterFirst=atk.stats.hp;
  assert.equal(afterFirst,100000-4000,'counter for 100% DEF');
  await UC.playTurn(sock,'c',{attacker:atk,defender:p,move:{name:'Slam'},result:{damage:100,missed:false,crit:false},gapMs:0});
  assert.equal(atk.stats.hp,afterFirst,'no second counter in the same turn');

  // The Empress's Last Stand: once in any battle; CombatReset re-arms it for the next battle.
  p=mk({level:15,stats:{hp:100,maxHp:10000,atk:1,def:1,speed:1,energy:0,maxEnergy:100}});
  await UC.playTurn(sock,'c',{attacker:foe(),defender:p,move:{name:'Slam'},result:{damage:5000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.hp,1,'survives lethal damage at 1 HP in a raid');
  p.stats.hp=100;
  await UC.playTurn(sock,'c',{attacker:foe(),defender:p,move:{name:'Slam'},result:{damage:5000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.hp,0,'only once per raid');
  p=mk({level:15,stats:{hp:100,maxHp:10000,atk:1,def:1,speed:1,energy:0,maxEnergy:100}});
  await UC.playTurn(sock,'c',{attacker:foe(),defender:p,move:{name:'Slam'},result:{damage:5000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.hp,1,'Last Stand also works outside raids');
  require('./CombatReset').clearForBattle(p); p.stats.hp=100;
  await UC.playTurn(sock,'c',{attacker:foe(),defender:p,move:{name:'Slam'},result:{damage:5000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.hp,1,'new battle resets the one-use safeguard');

  // Imperial Tenacity: status thresholds.
  const t={level:20,classBase:'Crimson Empress',stats:{hp:8000,maxHp:10000}};
  assert.equal(CE.statusResistance(t,'stun').immune,true,'immune above 75%');
  t.stats.hp=6000; assert.equal(CE.statusResistance(t,'stun').immune,false);
  t.stats.hp=4000; assert.equal(CE.statusResistance(t,'stun').resist,50);
  assert.equal(CE.statusResistance(t,'slow').resist,60);

  // Blood Miasma halves incoming healing; domain bleed adds another 25%.
  const hurt={tempBuffs:{'Blood Miasma:healingReceived':{stat:'healingReceived',amount:-50,duration:2}},statusEffects:[]};
  assert.equal(CE.healReceivedMult(hurt),0.5);
  hurt.statusEffects=[{type:'bleed',duration:2,crimsonDomain:true}];
  assert.equal(CE.healReceivedMult(hurt),0.25);
  console.log('Crimson Empress passive tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
