const assert=require('assert');
const UC=require('./UnifiedCombat');
const SC=require('./SkillCatalog');
const CE=require('./CrimsonEmpressSystem');
const IC=require('./ImprovedCombat');
const DS=require('./DomainSystem');
const TF=require('./Transformation');

const out=[];const sock={sendMessage:async(_c,t)=>{out.push(t&&t.text||'');}};
const roster=SC.buildRoster('Crimson Empress');
const by=n=>roster.find(r=>r.name===n);
const moveOf=(n,lv)=>SC.scaleEntry(by(n),lv);

function mkEmpress(over={}){
  return {name:'Empress',class:'Crimson Empress',classBase:'Crimson Empress',level:100,jid:'e@s',
    stats:{hp:50000,maxHp:100000,atk:20000,def:8000,speed:5000,energy:1000,maxEnergy:1200,critChance:0},
    tempBuffs:{},statusEffects:[],...over};
}
function mkFoe(over={}){
  return {name:'Foe',id:'foe',isBoss:false,stats:{hp:100000,maxHp:100000,atk:5000,def:2000,speed:1000},tempBuffs:{},statusEffects:[],...over};
}

(async()=>{
  // 1) Blood Extraction is domain-only and capped to 5% of actual HP damage.
  let p=mkEmpress(), f=mkFoe();
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:{name:'Strike',isSkill:false,dmgMult:1},result:{damage:1000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.energy,1000,'no Blood Extraction without the domain');
  p.domain={unlocked:true,class:'Crimson Empress',idx:0,level:1,name:'Crimson Territory'};
  const arena={kind:'raid',domain:null}; assert(DS.expand(arena,p,[p],[f]).ok);
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:{name:'Strike',isSkill:false,dmgMult:1},result:{damage:1000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.energy,700,'domain extraction returns exactly 5% of damage');

  // 2) Crimson Bloodstorm applies a 3-turn 4% bleed that the domain does not refresh.
  p=mkEmpress(); f=mkFoe();
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:moveOf('Crimson Bloodstorm',1),result:{damage:900,missed:false,crit:false},gapMs:0});
  const bleed=f.statusEffects.find(s=>s.type==='bleed');
  assert(bleed,'bleed applied'); assert.equal(bleed.duration,3);
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:moveOf('Crimson Bloodstorm',1),result:{damage:900,missed:false,crit:false},gapMs:0});
  assert.equal(f.statusEffects.filter(s=>s.type==='bleed').length,1);

  // 3) Imperial Mark amplifies damage taken; Crown of Diminished Fate debuffs crit stats.
  p=mkEmpress(); f=mkFoe();
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:moveOf('Imperial Mark',5),result:{damage:500,missed:false,crit:false},gapMs:0});
  assert(f.tempBuffs['Imperial Mark:damageTaken'],'mark applied');
  assert.equal(CE.markAmp(f),30,'mark amplifies Bleed by +30% at Lv.5');
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:moveOf("Crown of Diminished Fate",5),result:{damage:0,missed:false,crit:false},gapMs:0});
  assert.equal(f.tempBuffs["Crown of Diminished Fate:critChance"].amount,-20);
  assert.equal(f.tempBuffs["Crown of Diminished Fate:critDamage"].amount,-30);

  // 4) Empress's Hand of Onslaught's final strike carries its bonus.
  p=mkEmpress(); f=mkFoe();
  const tMove=moveOf("Empress's Hand of Onslaught",5);
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:tMove,result:{damage:900,missed:false,crit:false},gapMs:0});
  const hit=out.join('\n');
  assert(/final strike/i.test(hit),'final strike bonus logged');

  // 5) Blood Overdrive: 50% Blood cost, damage immunity, deferred exhaustion.
  p=mkEmpress(); f=mkFoe();
  assert.equal(SC.effectiveCost(moveOf('Blood Overdrive',1),p),600);
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:moveOf('Blood Overdrive',1),result:{damage:0,missed:false,crit:false},gapMs:0});
  assert(p.tempBuffs.shield&&p.tempBuffs.shield.immune,'damage immunity from Overdrive');
  assert(p.transform&&p.transform.crimson&&p.transform.turnsLeft===7,'Blood Overdrive is a tracked transformation');
  assert.equal(p.stats.atk,40000,'transformation doubles ATK');
  assert.equal(p.stats.maxHp,200000,'Monster-like transformation doubles max HP');
  assert.equal(p.stats.hp,100000,'current HP scales with the doubled max-HP form');
  assert(!p.tempBuffs['Blood Overdrive:exhaustAfter'],'post-form exhaustion is not active early');
  await UC.playTurn(sock,'c',{attacker:f,defender:p,move:{name:'Slam'},result:{damage:5000,missed:false,crit:false},gapMs:0});
  assert.equal(p.stats.hp,100000,'immunity absorbed the hit while current HP is scaled by the form');
  for(let i=0;i<7;i++)TF.tick(p);
  assert(!p.transform,'form expires after six turns');
  assert.equal(p.stats.atk,20000,'attack returns to pre-transformation value');
  assert.equal(p.stats.maxHp,100000,'max HP returns to its pre-transformation value');
  assert.equal(p.tempBuffs['bloodExhaustion:atk'].amount,-75,'listed exhaustion starts after the form ends');

  // 6) Immunity pierce bypasses the immune shield but leaves it intact.
  p=mkEmpress(); f=mkFoe({tempBuffs:{shield:{amount:1e9,pct:1,duration:4,immune:true}}});
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:moveOf("Sanguine Cataclysm",1),result:{damage:700,missed:false,crit:false},gapMs:0});
  assert.equal(f.stats.hp,99300,'pierced immune damage');
  assert(f.tempBuffs.shield&&f.tempBuffs.shield.immune,'immunity remains');

  // 7) Final Decree steals buffs.
  p=mkEmpress(); f=mkFoe({tempBuffs:{a:{stat:'atk',amount:30,duration:3},b:{stat:'def',amount:20,duration:2}}});
  await UC.playTurn(sock,'c',{attacker:p,defender:f,move:moveOf("Empress's Final Decree",5),result:{damage:600,missed:false,crit:false},gapMs:0});
  assert.equal(Object.keys(f.tempBuffs).length,0,'both buffs taken at Lv.5');
  assert(Object.values(p.tempBuffs).some(b=>b&&b.stat==='atk'),'attacker keeps stolen buff');

  // 8) Crimson Covenant: heal on damage once per turn, suppressed healing counted.
  p=mkEmpress(); const ally=mkEmpress({name:'Ally',stats:{hp:50000,maxHp:100000,atk:1,def:1,speed:1,maxEnergy:100,energy:0},tempBuffs:{cov:{stat:'healOnDamage',amount:10,duration:4,usedTurn:null}}});
  await UC.playTurn(sock,'c',{attacker:f,defender:ally,move:{name:'Slam'},result:{damage:10000,missed:false,crit:false},gapMs:0,turn:1});
  assert.equal(ally.stats.hp,50000,'10% max HP healed back');

  // 9) Absolute Imperial Authority: Energy regeneration and discount, never HP regeneration.
  p=mkEmpress(); p.tempBuffs.regen1={stat:'energyRegen',amount:30,duration:3};
  p.stats.energy=100;
  UC.tickStatuses(p);
  assert.equal(p.stats.energy,460,'+30% max energy per turn');
  const authority=moveOf('Absolute Imperial Authority',1);assert.equal(authority.healingPct,0);assert.equal(authority.regen,null);assert.equal(authority.energyRegenPct,15);assert.match(authority.description,/Energy regeneration/);assert.doesNotMatch(authority.description,/heals 15% max HP/i);
  p.tempBuffs.discount={stat:'energyDiscount',amount:-15,duration:3};
  assert.equal(SC.effectiveCost(moveOf('Crimson Consumption',1),p),51,'15% cheaper');

  // 10) Rebirth heals and cleanses.
  p=mkEmpress(); p.stats.hp=1000; p.statusEffects=[{type:'burn',duration:2},{type:'poison',duration:3}];
  const reb=moveOf('Imperial Blood Rebirth',5);
  assert.equal(reb.healingPct,35,'35% max HP heal contract');
  SC.applySupportFields(reb,p,p,{name:'Empress'});
  assert.equal(p.statusEffects.length,0,'1/2 debuffs cleansed (2 at Lv.5)');

  console.log('Crimson Empress combat integration tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
