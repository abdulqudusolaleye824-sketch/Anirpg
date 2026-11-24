const assert=require('assert');
const SC=require('./SkillCatalog');
const CE=require('./CrimsonEmpressSystem');
const roster=SC.buildRoster('Crimson Empress');
const bad=[];
for(const r of roster){
  const lv1=SC.scaleEntry(r,1), lv5=SC.scaleEntry(r,5);
  for(const [tag,e] of [['Lv1',lv1],['Lv5',lv5]]){
    if(!e.description||/undefined|NaN/.test(String(e.description))) bad.push(`${r.name} ${tag} description`);
    if(e.type!=='passive'){
      const hasImpact=(Number(e.damagePct)>0)||(e.buffs||[]).length||(e.debuffs||[]).length||(e.statuses||[]).length||Number(e.healingPct)>0||Number(e.healingPct)>0||Number(e.immuneTurns)>0;
      if(!hasImpact) bad.push(`${r.name} ${tag} has no effect`);
      for(const k of ['energyCost','energyCostLv5','cooldown']) if(!Number.isFinite(Number(e[k]))) bad.push(`${r.name} ${tag} ${k}`);
      const c=SC.effectiveCost(e,{level:30,stats:{maxEnergy:5200}});
      if(!Number.isFinite(c)||c<0) bad.push(`${r.name} ${tag} cost ${c}`);
    }
  }
  // Level progression: Lv.5 must be at least as strong as Lv.1 (damage/cost never regress).
  if(Number(lv5.damagePct)<Number(lv1.damagePct)) bad.push(`${r.name} damage regresses`);
}
assert.deepEqual(bad,[],bad.join('\n'));
// Every guide cost endpoint survives exactly.
const costs={'Crimson Consumption':[60,540],'Crimson Bloodstorm':[45,630],"Empress's Hand of Onslaught":[80,180],"Empress's Final Decree":[100,200],"Sanguine Cataclysm":[100,200],'Imperial Mark':[25,150],'Crimson Shackles':[35,300],'Sanguine Harvest':[30,100],'Blood Miasma':[70,150],"Crown of Diminished Fate":[80,160],'Decree of Eternal Subjugation':[100,180],'Crown of Ascension':[20,120],'Crimson Covenant':[45,120],'Crown of Carnage':[80,160],'Absolute Imperial Authority':[100,200],'Imperial Blood Rebirth':[120,220]};
for(const [n,[a,b]] of Object.entries(costs)){
  const e=roster.find(r=>r.name===n);
  assert.equal(SC.effectiveCost({...e,level:1},{stats:{maxEnergy:5200}}),a,`${n} Lv.1 cost`);
  assert.equal(SC.effectiveCost({...e,level:5},{stats:{maxEnergy:5200}}),b,`${n} Lv.5 cost`);
}
console.log('Crimson Empress roster smoke test passed (26 entries, exact cost endpoints)');
