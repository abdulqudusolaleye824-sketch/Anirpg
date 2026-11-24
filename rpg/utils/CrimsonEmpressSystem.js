'use strict';
// Explicit, testable state/mechanics for Crimson Empress. Combat engines call these
// helpers; no global/random or database dependencies are required.
const MAX_AUTHORITY=90, MAX_AUTHORITY_PER_ENEMY=15, MAX_CONQUEST=50, MAX_DOMAIN_KILLS=15;
function isEmpress(p){if(!p)return false;const raw=p.classBase||p.class||'';try{return require('./ClassSystem').resolveClassName(raw)==='Crimson Empress';}catch(e){return String(raw).toLowerCase()==='crimson empress';}}
function raidState(p){if(!p.crimsonEmpress||typeof p.crimsonEmpress!=='object')p.crimsonEmpress={};return p.crimsonEmpress;}
function beginRaid(p,raidId=null){if(!isEmpress(p))return null;const cur=raidState(p);if(raidId==null?Object.keys(cur).length>0:String(cur.raidId)===String(raidId))return cur;p.crimsonEmpress={raidId:raidId==null?null:String(raidId),authority:0,authorityByEnemy:{},authorityPctByEnemy:{},conquest:0,raidKills:0,lastStandUsed:false,domainKills:0,turn:0,counterTurn:-1};return p.crimsonEmpress;}
function stage(p){const a=Math.max(0,Math.min(MAX_AUTHORITY,Number(raidState(p).authority)||0));return a>=90?3:a>=50?2:1;}
function authorityFromDamage(p,damage,targetMaxHp,targetKey){if(!isEmpress(p)||!(damage>0)||!(targetMaxHp>0))return 0;const s=raidState(p);s.authorityByEnemy=s.authorityByEnemy||{};s.authorityPctByEnemy=s.authorityPctByEnemy||{};const k=String(targetKey||'unknown');const before=Number(s.authorityByEnemy[k])||0;if(before>=MAX_AUTHORITY_PER_ENEMY)return 0;const acc=(Number(s.authorityPctByEnemy[k])||0)+damage/targetMaxHp*100;const whole=Math.floor(acc+1e-9);s.authorityPctByEnemy[k]=acc-whole;const earned=Math.min(MAX_AUTHORITY_PER_ENEMY-before,whole);if(earned<=0)return 0;s.authorityByEnemy[k]=before+earned;s.authority=Math.min(MAX_AUTHORITY,(Number(s.authority)||0)+earned);return earned;}
function attackPowerPct(p,domainActive=false){const s=raidState(p);return (stage(p)>=1?30:0)+(stage(p)>=2?50:0)+(stage(p)>=3?70:0)+Math.min(MAX_CONQUEST,Number(s.conquest)||0)+(domainActive?Math.min(30,(Number(s.domainKills)||0)*2):0);}
function stageBonuses(p){const n=stage(p);return {stage:n,atk:[0,30,80,150][n],def:[0,5,17,37][n],speed:[0,5,15,35][n],lifesteal:[0,5,17,37][n]};}
function onKill(p,{inRaid=false,inDomain=false,maxHp=null}={}){if(!isEmpress(p))return {heal:0,atk:0,domainAtk:0};const s=raidState(p);let atk=0,domainAtk=0;if(inRaid&&stage(p)>=3&&Number(s.conquest)<MAX_CONQUEST){s.conquest=Math.min(MAX_CONQUEST,(Number(s.conquest)||0)+1);atk=1;}let heal=0;if(inDomain){s.domainKills=Math.min(MAX_DOMAIN_KILLS,(Number(s.domainKills)||0)+1);domainAtk=Math.min(30,s.domainKills*2);const mx=Number(maxHp)||Number(p.stats?.maxHp)||100;heal=Math.floor(mx*.15);p.stats.hp=Math.min(mx,(Number(p.stats.hp)||0)+heal);}return {heal,atk:atk+domainAtk,domainAtk};}
function bloodCapacity(p,domainActive=false){const max=Math.max(0,Number(p?.stats?.maxEnergy)||Number(p?.stats?.maxKi)||0);return Math.floor(max*(domainActive?1.5:1));}
function gainBlood(p,damage,{domainActive=false}={}){if(!isEmpress(p)||!domainActive||!(damage>0)||!p.stats)return 0;const cap=bloodCapacity(p,domainActive),before=Math.max(0,Number(p.stats.energy)||0),gain=Math.floor(damage*.05);p.stats.energy=Math.min(cap,before+gain);return p.stats.energy-before;}
function recordCombatHit(p,target,damage,{inRaid=false,raidId=null,domainActive=false}={}){
  if(!isEmpress(p)||!(damage>0))return {authority:0,blood:0};
  if(inRaid)beginRaid(p,raidId);
  const maxHp=Number(target?.stats?.maxHp??target?.maxHp)||0;
  const key=target?.id||target?.jid||target?.name||'enemy';
  const authority=inRaid?authorityFromDamage(p,damage,maxHp,key):0;
  const blood=domainActive?gainBlood(p,damage,{domainActive:true}):0;
  return {authority,blood};
}
function recordKill(p,{inRaid=false,inDomain=false,maxHp=null,domainTurns=0}={}){
  const out=onKill(p,{inRaid,inDomain,maxHp});
  if(out.domainAtk>0&&p){p.tempBuffs=p.tempBuffs||{};const key='domain:crimsonExecution';const d=p.tempBuffs[key]||{stat:'atk',amount:0,duration:Math.max(1,Number(domainTurns)||1)+1,source:'Crimson Execution'};d.amount=Math.min(30,(Number(d.amount)||0)+2);d.duration=Math.max(Number(d.duration)||0,Math.max(1,Number(domainTurns)||1)+1);p.tempBuffs[key]=d;}
  return out;
}
function endDomain(p){if(!isEmpress(p)||!p.stats)return 0;const cap=bloodCapacity(p,false),old=Math.max(0,Number(p.stats.energy)||0);p.stats.energy=Math.min(old,cap);const s=raidState(p);s.domainActive=false;s.domainKills=0;return old-p.stats.energy;}
function applyAffliction(target,applyStatus=null){if(!target)return [];target.statusEffects=Array.isArray(target.statusEffects)?target.statusEffects:[];const out=[];for(const type of ['bleed','burn']){if(target.statusEffects.some(e=>e&&String(e.type).toLowerCase()===type&&(Number(e.duration)||0)>0))continue;let status=null;if(typeof applyStatus==='function')status=applyStatus(type);else{status={type,duration:3,source:'Crimson Empress'};target.statusEffects.push(status);}if(status){status.pctPerTurn=0.04;status.source='Crimson Empress';status.crimsonDomain=true;out.push(type);}}return out;}
function statusResistance(p,type){if(!isEmpress(p))return {immune:false,resist:0};const lv=Number(p.level)||1,hp=Number(p.stats?.hp)||0,mx=Number(p.stats?.maxHp)||100,pct=mx>0?100*hp/mx:100,t=String(type||'').toLowerCase();if(lv<20)return {immune:false,resist:0};if(pct>75&&['stun','root','trueslow','slow'].includes(t))return {immune:true,resist:100};if(pct<50){if(t==='stun'||t==='root')return {immune:false,resist:50};if(t==='trueslow'||t==='slow')return {immune:false,resist:60};}return {immune:false,resist:0};}
function skillExecution(p,entry,target){if(!isEmpress(p)||Number(p.level)<25||!entry||entry.isPassive||!target)return false;const boss=!!(target.isBoss||target.boss||target.isRaidBoss);const hp=Number(target.stats?.hp??target.hp)||0,mx=Number(target.stats?.maxHp??target.maxHp)||0;if(boss)return false;return mx>0&&hp>0&&hp/mx<=.30;}
function bossJudgmentMult(p,target){if(!isEmpress(p)||Number(p.level)<25||!target||!(target.isBoss||target.boss||target.isRaidBoss))return 1;const hp=Number(target.stats?.hp??target.hp)||0,mx=Number(target.stats?.maxHp??target.maxHp)||0;return mx>0&&hp/mx<=.15?1.2:1;}
function shouldLastStand(p,inCombat=true){if(!isEmpress(p)||!inCombat)return false;const owner=p._real||p;const inEvent=!!p._eventAvatar;const marker=inEvent?(p._st||owner.eventStats):owner;if(!marker)return false;const used=inEvent?!!marker.crimsonLastStandUsed:!!marker._crimsonLastStandUsed;if(used)return false;if(inEvent)marker.crimsonLastStandUsed=true;else marker._crimsonLastStandUsed=true;const s=raidState(owner);s.lastStandUsed=true;if(p.stats)p.stats.hp=1;return true;}
function beginTurn(p){if(isEmpress(p)){const s=raidState(p);s.turn=(Number(s.turn)||0)+1;}}
function counterReady(p){if(!isEmpress(p))return false;const s=raidState(p);if(s.counterTurn===s.turn)return false;s.counterTurn=s.turn;return true;}
function healReceivedMult(target){if(!target)return 1;let cut=0;for(const v of Object.values(target.tempBuffs||{}))if(v&&v.stat==='healingReceived'&&(Number(v.duration)||0)>0)cut+=Math.max(0,-Number(v.amount)||0);const bleeding=(target.statusEffects||[]).some(e=>e&&String(e.type).toLowerCase()==='bleed'&&e.crimsonDomain&&(Number(e.duration)||0)>0);if(bleeding)cut+=25;return Math.max(0,1-Math.min(100,cut)/100);}
function clearRaid(p){if(isEmpress(p))delete p.crimsonEmpress;}
function markAmp(target){const v=(target&&target.tempBuffs||{});let n=0;for(const k of Object.keys(v))if(k.indexOf('crimsonMark')===0&&v[k]&&(Number(v[k].duration)||0)>0)n+=Math.max(0,Number(v[k].amount)||0);return n;}

// ── Skill contracts: the guide's numbers, Lv.1 → Lv.5 ───────────────────────
// Every array field is [level1, level5]; scalars are constant at all levels.
const SKILL_ALIASES={
  "Scarlet Throne's Dominion":'Crown of Diminished Fate',
  "Imperial Bloodstorm's Dominion":'Sanguine Cataclysm',
  'Sovereign Precision':'Crown of Carnage',
  'Imperial Suppression':'Crimson Shackles',
  'Royal Blood Suppression':'Blood Miasma',
  'Crimson Throne':"Empress's Hand of Onslaught",
};
function canonicalSkillName(name){const n=String(name||'').trim();return SKILL_ALIASES[n]||n;}

const SKILL_CONTRACTS={
 'Crimson Consumption':{effect:'consumeBleed',singleTarget:true,damage:[590,840],cost:[60,540],cooldown:5,bleedConversion:[1,1.25],rank:'S'},
 'Crimson Bloodstorm':{effect:'bloodstorm',damage:[250,450],cost:[45,630],cooldown:4,hits:6,areaTarget:true,dot:{type:'bleed',pct:[4,8],duration:3},rank:'S'},
 "Empress's Hand of Onslaught":{effect:'tripleStrike',damage:[300,480],cost:[80,180],cooldown:4,hits:3,finalHitBonus:[50,100],rank:'S'},
 "Empress's Final Decree":{effect:'stealBuffs',damage:[350,650],cost:[100,200],cooldown:5,buffLimit:[2,4],rank:'S'},
 "Sanguine Cataclysm":{effect:'immunityPierceAoE',damage:[250,425],cost:[100,200],cooldown:5,areaTarget:true,immunityPierce:true,highestHpBonus:25,noDot:true,rank:'S'},
 'Imperial Mark':{effect:'mark',damage:[150,250],cost:[25,150],cooldown:3,debuffs:[{stat:'damageTaken',amount:[15,30],duration:[3,5]}],markAmp:[15,30],rank:'S'},
 'Crimson Shackles':{effect:'suppress',damage:[50,420],cost:[35,300],cooldown:5,areaTarget:true,debuffs:[{stat:'atk',amount:[10,50],duration:[1,3]},{stat:'def',amount:[7,35],duration:[1,3]}],rank:'S'},
 'Sanguine Harvest':{effect:'sanguineHarvest',singleTarget:true,damage:[180,320],cost:[30,100],cooldown:0,drainPct:[10,25],drainHealPct:[30,62],bloodRestore:[10,40],debuffs:[{stat:'speed',amount:[15,30],duration:2}]},
 'Blood Miasma':{effect:'healingSuppression',type:'debuff',cost:[70,150],cooldown:5,areaTarget:true,debuffs:[{stat:'healingReceived',amount:[25,50],duration:[2,3]}],rank:'S'},
 "Crown of Diminished Fate":{effect:'critSuppression',type:'debuff',cost:[80,160],cooldown:5,areaTarget:true,debuffs:[{stat:'critChance',amount:[10,20],duration:[2,3]},{stat:'critDamage',amount:[15,30],duration:[2,3]}],rank:'S'},
 'Decree of Eternal Subjugation':{effect:'skillLock',damage:[300,550],cost:[100,180],cooldown:5,debuffs:[{stat:'atk',amount:[20,40],duration:[2,3]}],statuses:[{type:'silence',chance:100,duration:[2,3],bossImmune:true}],rank:'S'},
 'Blood Overdrive':{effect:'overdrive',type:'buff',transformation:true,formName:'Blood Overdrive',costPct:50,cooldown:5,immuneTurns:3,exhaustion:{duration:4,stats:[{stat:'atk',amount:-75},{stat:'def',amount:-25},{stat:'speed',amount:-30},{stat:'lifesteal',amount:-50}]}}, 
 'Crown of Ascension':{effect:'crownAscension',type:'buff',cost:[20,120],cooldown:6,buffs:[{stat:'atk',amount:[35,65],duration:5},{stat:'def',amount:[20,40],duration:5},{stat:'speed',amount:[20,35],duration:5}],damageTakenPct:[60,85],damageTakenTurns:5,rank:'S'},
 'Crimson Covenant':{effect:'covenant',type:'buff',cost:[45,120],cooldown:7,party:true,buffs:[{stat:'atk',amount:[20,45],duration:5},{stat:'def',amount:[15,25],duration:5},{stat:'speed',amount:[10,20],duration:5}],healOnDamagePct:[5,10],rank:'S'},
 'Crown of Carnage':{effect:'precision',type:'buff',cost:[80,160],cooldown:5,buffs:[{stat:'critChance',amount:[10,30],duration:5},{stat:'critDamage',amount:[15,35],duration:5}],rank:'S'},
 'Absolute Imperial Authority':{effect:'partyEnergy',type:'buff',cost:[100,200],cooldown:6,party:true,energyRegenPct:[15,30],energyDiscountPct:[5,15],duration:5,rank:'S'},
 'Imperial Blood Rebirth':{effect:'rebirth',type:'heal',cost:[120,220],cooldown:5,healingPct:[20,35],cleanse:[1,2],freeAction:true,rank:'S'},
};

function mixAt(v,lv){return Array.isArray(v)?v[0]+(v[1]-v[0])*(lv-1)/4:v;}
function skillContract(name,level=1){
  const c=SKILL_CONTRACTS[canonicalSkillName(name)];if(!c)return null;
  const lv=Math.max(1,Math.min(5,Number(level)||1));
  const out={};
  for(const [k,v] of Object.entries(c)){
    if(k==='cost'){out[k]=Array.isArray(v)?v.slice():v;}
    else if(k==='buffs'||k==='debuffs'){out[k]=(v||[]).map(b=>({...b,amount:mixAt(b.amount,lv),duration:mixAt(b.duration,lv)}));}
    else if(k==='statuses'){out[k]=(v||[]).map(st=>({...st,duration:mixAt(st.duration,lv)}));}
    else if(k==='dot'){out[k]={...v,pct:mixAt(v.pct,lv)};}
    else if(k==='exhaustion'){out[k]={duration:v.duration,stats:(v.stats||[]).map(st=>({...st}))};}
    else if(Array.isArray(v)){out[k]=mixAt(v,lv);}
    else out[k]=v;
  }
  return out;
}

function applySkillContract(entry,level){
  if(!entry)return entry;
  const c=skillContract(entry.name,level||entry.level||1);
  if(!c)return entry;
  entry.crimsonEffect=c.effect||null;
  entry.crimsonContract=c;
  // Crimson contracts are the source of truth; discard unrelated generic-prose
  // inferences (notably false HP drains from words such as "enemy" and "damage").
  if(c.drainPct==null)entry.drainPct=0;
  if(c.drainHealPct==null)entry.drainHealPct=0;
  if(c.healingPct==null)entry.healingPct=0;
  if(c.lifestealPct==null)entry.lifestealPct=0;
  if(c.selfCostPct==null)entry.selfCostPct=0;
  if(c.transformation){entry.crimsonTransformation=true;entry.formName=c.formName||entry.name;}

  if(c.damage!=null&&Number(c.damage)>0)entry.damagePct=Math.round(Number(c.damage));
  if(c.costPct){entry.selfEnergyCostPct=Number(c.costPct);entry.energyCost=0;entry.energyCostLv5=0;}
  if(c.cost){entry.energyCost=Math.round(c.cost[0]);entry.energyCostLv5=Math.round(c.cost[1]);}
  if(c.cooldown!=null)entry.cooldown=Number(c.cooldown);
  if(c.areaTarget)entry.areaTarget=true;
  if(c.rank)entry.rankReq=c.rank;
  if(c.hits)entry.hits=Number(c.hits);
  if(c.singleTarget)entry.singleTarget=true;
  if(c.type)entry.type=c.type;
  if(c.buffs&&c.buffs.length)entry.buffs=c.buffs.map(b=>({stat:b.stat,amount:Math.round(b.amount),duration:Math.round(b.duration)}));
  if(c.debuffs&&c.debuffs.length)entry.debuffs=c.debuffs.map(b=>({stat:b.stat,amount:Math.round(b.amount),duration:Math.round(b.duration)}));
  if(c.statuses&&c.statuses.length)entry.statuses=c.statuses.map(s=>({type:s.type,chance:s.chance,duration:Math.round(s.duration),bossImmune:!!s.bossImmune}));
  if(c.dot&&!c.noDot)entry.statuses=[{type:c.dot.type,chance:100,duration:Math.round(c.dot.duration),pctPerTurn:Number(c.dot.pct)/100}];
  if(c.immuneTurns!=null)entry.immuneTurns=Math.round(c.immuneTurns);
  if(c.damageTakenPct!=null)entry.damageTakenPct=Math.round(c.damageTakenPct);
  if(c.damageTakenTurns!=null)entry.damageTakenTurns=Math.round(c.damageTakenTurns);
  if(c.healingPct!=null)entry.healingPct=Math.round(c.healingPct);
  if(c.cleanse!=null)entry.cleanse=Math.round(c.cleanse);
  if(c.drainPct!=null)entry.drainPct=Math.round(c.drainPct);
  if(c.drainHealPct!=null)entry.drainHealPct=Math.round(c.drainHealPct);
  if(c.healOnDamagePct!=null)entry.healOnDamagePct=Math.round(c.healOnDamagePct);
  if(c.energyRegenPct!=null)entry.energyRegenPct=Math.round(c.energyRegenPct);
  if(c.energyDiscountPct!=null)entry.energyDiscountPct=Math.round(c.energyDiscountPct);
  if(c.energyRegenPct!=null)entry.healingPct=0;
  if(c.party)entry.party=true;
  if(c.freeAction)entry.freeAction=true;
  if(c.immunityPierce)entry.immunityPierce=true;
  if(c.markAmp!=null)entry.crimsonMarkAmp=Math.round(c.markAmp);
  if(c.bloodRestore!=null)entry.bloodRestore=Math.round(c.bloodRestore);
  if(c.buffLimit!=null)entry.buffLimit=Math.round(c.buffLimit);
  if(c.exhaustion)entry.exhaustion={duration:c.exhaustion.duration,stats:c.exhaustion.stats};
  entry.crimsonLevel=Math.max(1,Math.min(5,Number(level)||entry.level||1));
  return entry;
}
// scaleEntry() hands every other class a generic +% per level; the guide's exact
// Lv.1/Lv.5 pairs are contractual, so Crimson entries are rebuilt from the contract.
function scaleCrimsonEntry(entry,level){
  const lv=Math.max(1,Math.min(5,Number(level)||1));
  const out=applySkillContract({...entry},lv);
  out.level=lv;
  out.effectScaled=out.effect;
  return out;
}
function finalHitBonus(move,damage){
  const c=(move&&move.crimsonContract)||null;
  const hits=Number(move&&move.hits)||Number(c&&c.hits)||0;
  const bonus=Number(c&&c.finalHitBonus)||0;
  if(!hits||!bonus||!(damage>0))return 0;
  return Math.floor(damage/hits*bonus/100);
}
function consumeBleed(defender,move){
  const c=(move&&move.crimsonContract)||{};
  const conv=Number(c.bleedConversion)||1;
  let bank=0;const mx=Number(defender?.stats?.maxHp??defender?.maxHp)||0;
  if(!Array.isArray(defender?.statusEffects))return {added:0,note:null};
  defender.statusEffects=defender.statusEffects.filter(st=>{
    if(!st||String(st.type||'').toLowerCase()!=='bleed'||!(Number(st.duration)>0))return true;
    const pct=Number(st.pctPerTurn)||0.04;
    bank+=mx*pct*Number(st.duration)*(st.crimsonDomain?1.35:1)*(1+markAmp(defender)/100);
    return false;
  });
  const added=Math.floor(bank*conv);
  return {added,note:added>0?`🩸 Crimson Consumption converts ${added} remaining Bleed damage`:null};
}
function stealBuffs(attacker,defender,limit){
  const n=Math.max(1,Number(limit)||1);
  const out=[];
  if(!attacker||!defender||!defender.tempBuffs)return out;
  attacker.tempBuffs=attacker.tempBuffs||{};
  for(const [k,v] of Object.entries(defender.tempBuffs)){
    if(out.length>=n)break;
    if(!v||(Number(v.duration)||0)<=0||v.permanent||v.immune)continue;
    if(!v.stat)continue;
    const key='stolen:'+String(v.stat)+':'+out.length;
    const existing=Object.values(attacker.tempBuffs).find(x=>x&&x.stat===v.stat);
    if(existing){existing.duration=Math.max(Number(existing.duration)||0,Number(v.duration)||0);}
    else attacker.tempBuffs[key]={stat:v.stat,amount:Number(v.amount)||0,duration:Number(v.duration)||1,source:'Final Decree'};
    delete defender.tempBuffs[k];
    out.push(String(v.stat).toUpperCase());
  }
  return out;
}

// Idempotent self-support carried by a move (immunity / damage reduction / energy
// regen / discount / heal-on-damage / deferred exhaustion). Engines that already
// applied the support contract simply overwrite the same buff keys.
function applySelfSupport(move,actor){
  const notes=[];if(!move||!actor)return notes;
  actor.tempBuffs=actor.tempBuffs||{};
  const tag=move.name||'skill';
  if(move.crimsonTransformation||move.crimsonEffect==='overdrive'){try{const TF=require('./Transformation');if(!TF.active(actor)?.crimson){const tr=TF.applyCrimson(actor,move);if(tr.ok)notes.push(...tr.lines);else notes.push(`❌ ${tr.error}`);}}catch(e){notes.push('❌ Blood Overdrive transformation could not start.');}}
  if(Number(move.immuneTurns)>0){
    actor.tempBuffs.shield={amount:1e9,pct:1,duration:Number(move.immuneTurns)+1,source:`${tag} (immunity)`,immune:true};
    notes.push(`🛡️ *${actor.name||'Caster'}* is IMMUNE to damage for ${move.immuneTurns} turn${Number(move.immuneTurns)===1?'':'s'}`);
  }
  if(Number(move.damageTakenPct)>0){
    actor.tempBuffs[`${tag}:dr`]={stat:'damageTaken',amount:-Math.abs(Number(move.damageTakenPct)),duration:(Number(move.damageTakenTurns)||3)+1};
    notes.push(`🧱 *${actor.name||'Caster'}* takes ${move.damageTakenPct}% less damage for ${move.damageTakenTurns||3} turns`);
  }
  if(Number(move.energyRegenPct)>0){
    actor.tempBuffs[`${tag}:energyRegen`]={stat:'energyRegen',amount:Number(move.energyRegenPct),duration:(Number(move.duration)||5)+1,source:tag};
    notes.push(`⚡ *${actor.name||'Caster'}* regenerates ${move.energyRegenPct}% max energy per turn`);
  }
  if(Number(move.energyDiscountPct)>0){
    actor.tempBuffs[`${tag}:energyDiscount`]={stat:'energyDiscount',amount:-Math.abs(Number(move.energyDiscountPct)),duration:(Number(move.duration)||5)+1,source:tag};
    notes.push(`⚡ *${actor.name||'Caster'}* skill costs -${move.energyDiscountPct}%`);
  }
  if(Number(move.healOnDamagePct)>0){
    actor.tempBuffs[`${tag}:healOnDamage`]={stat:'healOnDamage',amount:Number(move.healOnDamagePct),duration:(Number(move.duration)||5)+1,source:tag,usedTurn:null};
    if(!move.party)notes.push(`💞 *${actor.name||'Caster'}* heals ${move.healOnDamagePct}% max HP when damaged`);
  }
  if(move.exhaustion&&!move.crimsonTransformation){
    actor.tempBuffs[`${tag}:exhaustAfter`]={stat:'exhaustAfter',duration:7,stats:move.exhaustion.stats,turns:Number(move.exhaustion.duration)||4,source:tag};
  }
  return notes;
}

module.exports={isEmpress,raidState,beginRaid,stage,authorityFromDamage,stageBonuses,attackPowerPct,onKill,bloodCapacity,gainBlood,endDomain,applyAffliction,shouldLastStand,beginTurn,counterReady,clearRaid,healReceivedMult,statusResistance,skillExecution,bossJudgmentMult,markAmp,
 MAX_AUTHORITY,MAX_AUTHORITY_PER_ENEMY,MAX_CONQUEST,MAX_DOMAIN_KILLS,recordCombatHit,recordKill,
 SKILL_CONTRACTS,SKILL_ALIASES,canonicalSkillName,skillContract,applySkillContract,scaleCrimsonEntry,finalHitBonus,consumeBleed,stealBuffs,applySelfSupport};
