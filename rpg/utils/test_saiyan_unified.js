const assert=require('assert');
const UC=require('./UnifiedCombat');
(async()=>{
 const sock={sendMessage:async()=>{}};
 const ue={name:'Saiyan',class:'Saiyan Warrior',saiyanForm:'Ultra Ego',stats:{hp:100,maxHp:100,atk:100,def:10,speed:100,energy:100,maxEnergy:100},tempBuffs:{}};
 const foe={name:'Foe',stats:{hp:1000,maxHp:1000,atk:10,def:1,speed:1},tempBuffs:{},statusEffects:[]};
 await UC.playTurn(sock,'test',{attacker:ue,defender:foe,move:{name:'Strike',dmgMult:1},result:{damage:50,missed:false,crit:false,synergyNotes:[]},gapMs:0});
 assert.equal(ue.stats.hp,95,'Ultra Ego charges 10% of actual damage dealt');assert.equal(foe.stats.hp,950);
 await UC.playTurn(sock,'test',{attacker:ue,defender:foe,move:{name:'Miss',dmgMult:1},result:{damage:0,missed:true,dodged:true,synergyNotes:[]},gapMs:0});assert.equal(ue.stats.hp,95,'misses do not charge Ultra Ego');
 const attacker={name:'Attacker',stats:{hp:100,maxHp:100,atk:100,def:1,speed:1},tempBuffs:{},statusEffects:[]};
 const step={name:'Saiyan',class:'Saiyan Warrior',saiyanCounterPct:200,saiyanCounterTurns:1,stats:{hp:100,maxHp:100,atk:50,def:10,speed:100,energy:100,maxEnergy:100},tempBuffs:{shield:{immune:true,duration:1}},statusEffects:[]};
 await UC.playTurn(sock,'test',{attacker,defender:step,move:{name:'Attack',dmgMult:1},result:{damage:40,missed:false,crit:false,synergyNotes:[]},gapMs:0});
 assert.equal(step.stats.hp,100,'Instant Step avoids incoming hit');assert(attacker.stats.hp<100,'Instant Step counters attacker');assert(!step.tempBuffs.shield);
 const rpTarget={name:'Target',stats:{hp:100,maxHp:100,atk:50,def:1,speed:1},tempBuffs:{},statusEffects:[]};
 await UC.playTurn(sock,'test',{attacker:ue,defender:rpTarget,move:{name:'Royal Presence',type:'debuff',saiyanEffect:'royalPresence',debuffs:[{stat:'atk',amount:30,duration:2}]},result:{damage:0,missed:false,crit:false,synergyNotes:[]},gapMs:0});
 assert(Object.values(rpTarget.tempBuffs).some(b=>b&&b.stat==='atk'&&b.amount<0),'Royal Presence debuffs even with no direct damage');
 // Archer class contract: true aim ignores low accuracy, blind, and evasion.
const a={class:'Archer',classBase:'Archer',stats:{speed:50,accuracy:1,atk:100},statusEffects:[{type:'blind',duration:3}]};const d={class:'Warrior',stats:{speed:9999,evasion:500},statusEffects:[]};const old=Math.random;Math.random=()=>0.999;const aim=UC.hitCheck(a,d,{accuracy:1});Math.random=old;assert(aim.hit&&aim.chance===100,'Archer attacks must never miss');
console.log('Saiyan UnifiedCombat integration tests passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
