const assert=require('assert');
const GR=require('../dungeons/GateRaid');
const SC=require('./SkillCatalog');
const CE=require('./CrimsonEmpressSystem');
const out=[];const sock={sendMessage:async(_c,t)=>{out.push(t&&t.text||'');}};

function mkEmpress(){
  return {jid:'e@s',name:'Empress',class:'Crimson Empress',classBase:'Crimson Empress',level:30,classQuality:100,rank:'S',
    skills:{active:[],passive:[],library:[]},availableSkills:[],
    stats:{hp:50000,maxHp:150000,atk:21500,def:8000,speed:5500,energy:5000,maxEnergy:5200,critChance:0,critDamage:150,accuracy:100,magicPower:0},domain:{unlocked:true,class:'Crimson Empress',idx:0,level:1,name:'Crimson Territory'},
    tempBuffs:{},statusEffects:[],inventory:{},classSkills:[],crimsonEmpress:{raidId:'g:1',authority:0,authorityByEnemy:{},authorityPctByEnemy:{},conquest:0,domainKills:0,counterTurn:-1,lastStandUsed:false,turn:0}};
}
(async()=>{
  // The raid skill resolver must find a Crimson skill by name on a fresh Empress.
  const p=mkEmpress();
  const roster=SC.buildRoster('Crimson Empress');
  const SR=require('./SkillRunes');
  for(const r of roster) SR.learn(p,r.name);
  p.classSkills=roster.map(r=>({name:r.name,level:5}));
  p.skills.active=roster.filter(r=>r.type!=='passive').map(r=>({name:r.name,level:5}));
  const catA=mkEmpress(),catB=mkEmpress();catA.jid='catA@s';catB.jid='catB@s';
  for(const actor of [catA,catB]){for(const r of roster)SR.learn(actor,r.name);actor.classSkills=roster.map(r=>({name:r.name,level:5}));actor.skills.active=roster.filter(r=>r.type!=='passive').map(r=>({name:r.name,level:5}));}
  const catRandom=Math.random;Math.random=()=>0.999;
  const catBase=GR.playerDamage(catA,'Sanguine Cataclysm',{name:'Other',stats:{hp:100000,maxHp:100000,def:0},tempBuffs:{},statusEffects:[]});
  const catBonus=GR.playerDamage(catB,'Sanguine Cataclysm',{name:'King',_crimsonHighestHpTarget:true,_crimsonHighestHpName:'King',stats:{hp:100000,maxHp:100000,def:0},tempBuffs:{},statusEffects:[]});
  Math.random=catRandom;
  assert.equal(catBase.drained,0,'Cataclysm does not accidentally infer an HP drain');
  assert.equal(catBonus.damage,Math.floor(catBase.damage*1.25),'highest-HP Cataclysm target receives the contract bonus');
  const hand=mkEmpress();hand.jid='hand@s';hand.stats.critChance=50;hand.stats.critDamage=200;
  for(const r of roster)SR.learn(hand,r.name);hand.classSkills=roster.map(r=>({name:r.name,level:5}));hand.skills.active=roster.filter(r=>r.type!=='passive').map(r=>({name:r.name,level:5}));
  const oldRandom=Math.random;const critRolls=[0.1,0.9,0.1,0.99,0.99];Math.random=()=>critRolls.shift()??0.99;
  const handResult=GR.playerDamage(hand,`Empress's Hand of Onslaught`,{name:'Dummy',stats:{hp:100000,maxHp:100000,def:0,speed:0},tempBuffs:{},statusEffects:[]});
  Math.random=oldRandom;
  assert.deepEqual(handResult.hitBreakdown.map(h=>h.crit),[true,false,true],'each Onslaught strike rolls its own critical chance');
  assert(handResult.crimsonFinalHitApplied&&handResult.hitBreakdown.length===3,'final-strike bonus is applied to the third hit exactly once');
  assert(handResult.synergyNotes.some(x=>/Three strikes resolve separately/.test(x)),'three-hit damage breakdown is reported');
  const ally={name:'Ally',stats:{hp:500,maxHp:1000,energy:0,maxEnergy:500},tempBuffs:{},statusEffects:[]};
  GR.playerDamage.partyAllies=[ally];
  const authority=GR.playerDamage(p,'Absolute Imperial Authority',null);
  GR.playerDamage.partyAllies=[];
  assert(authority.skillUsed,'party energy support resolves in GateRaid');
  assert(ally.tempBuffs['Absolute Imperial Authority:energyRegen'],'party Energy regeneration reaches ally');
  assert(ally.tempBuffs['Absolute Imperial Authority:energyDiscount'],'party Energy discount reaches ally');
  const UC=require('./UnifiedCombat');
  UC.tickStatuses(ally);
  assert.equal(ally.stats.energy,150,'buffed ally regenerates Energy from Absolute Imperial Authority');
  const decree=mkEmpress();decree.jid='decree@s';for(const r of roster)SR.learn(decree,r.name);decree.classSkills=roster.map(r=>({name:r.name,level:5}));decree.skills.active=roster.filter(r=>r.type!=='passive').map(r=>({name:r.name,level:5}));
  const enemy={name:'Marked Beast',stats:{hp:50000,maxHp:50000},tempBuffs:{a:{stat:'atk',amount:20,duration:3},b:{stat:'def',amount:10,duration:2}},statusEffects:[]};
  const teammate={name:'Ally',stats:{hp:500,maxHp:1000},tempBuffs:{c:{stat:'speed',amount:15,duration:4},d:{stat:'critChance',amount:10,duration:1}},statusEffects:[]};
  const decreeSkill=GR.playerDamage(decree,`Empress's Final Decree`,enemy).skillUsed;
  await UC.playTurn(sock,'c',{attacker:decree,defender:enemy,move:{name:decreeSkill.name,isSkill:true,crimsonEffect:decreeSkill.crimsonEffect,crimsonContract:decreeSkill.crimsonContract},result:{damage:100,missed:false,crit:false},gapMs:0,allies:[teammate]});
  assert.equal(Object.keys(enemy.tempBuffs).length,0,'Final Decree removes eligible target buffs');
  assert.equal(Object.keys(teammate.tempBuffs).length,0,'Final Decree removes eligible teammate buffs');
  assert.equal(Object.values(decree.tempBuffs).filter(b=>b&&b.source==='Final Decree').length,4,'Final Decree transfers target and teammate buffs up to Lv.5 cap');
  const target={name:'Beast',isBoss:false,hp:200000,maxHp:200000,stats:{hp:200000,maxHp:200000,atk:5000,def:2000,speed:800},statusEffects:[],tempBuffs:{}};
  const bloodBeforeStrike=p.stats.energy;
  const expectedBloodCost=SC.effectiveCost(SC.resolveSkill(p,'Crimson Consumption').entry,p);
  const res=GR.playerDamage(p,'Crimson Consumption',target);
  assert(!res.blocked,res.reason);
  assert(res.damage>0);
  assert.equal(res.skillUsed.name,'Crimson Consumption');
  assert.equal(res.skillUsed.damagePct,840,'Lv.5 contract damage reaches the raid engine');
  assert.equal(p.stats.energy,bloodBeforeStrike-expectedBloodCost,'Lv.5 Blood cost uses active party energy discount');

  // Damage over the boss ceiling: use the shared engine so Blood, Authority and afflictions land.
  const mon={name:'Beast',stats:{hp:200000,maxHp:200000},statusEffects:[]};
  const DS=require('./DomainSystem'); const arena={kind:'raid',domain:null}; assert(DS.expand(arena,p,[p],[mon]).ok); const energyBeforeDomainHit=p.stats.energy;
  await UC.playTurn(sock,'c',{attacker:p,defender:mon,move:{name:res.skillUsed.name,isSkill:true,crimsonEffect:res.skillUsed.crimsonEffect,crimsonContract:res.skillUsed.crimsonContract,statuses:res.skillUsed.statuses||[]},result:{damage:res.damage,missed:false,crit:false},gapMs:0,inRaid:true,raidId:'g:1'});
  assert.equal(CE.raidState(p).authority,15,'Authority capped per enemy');
  assert(p.stats.energy>energyBeforeDomainHit,'Blood Extraction returned up to 5% while domain active');

  // Imperial debuffs land on the raid target.
  const mark={name:'Imperial Mark',isSkill:true,crimsonEffect:'mark',crimsonContract:CE.skillContract('Imperial Mark',5),debuffs:SC.scaleEntry(roster.find(r=>r.name==='Imperial Mark'),5).debuffs};
  await UC.playTurn(sock,'c',{attacker:p,defender:mon,move:mark,result:{damage:400,missed:false,crit:false},gapMs:0,inRaid:true,raidId:'g:1'});
  assert.equal(mon.tempBuffs['Imperial Mark:damageTaken'].amount,30,'damage amplification (+30% taken)');
  assert.equal(CE.markAmp(mon),30,'Bleed amplification');

  // Raid reset clears raid-scoped state.
  const db={users:{'e@s':p}};
  GR.resetCrimsonRaid(db,{raid:{members:[{id:'e@s'}]}});
  assert.equal(p.crimsonEmpress,undefined,'raid state resets on raid end');
  console.log('Crimson Empress raid integration tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
