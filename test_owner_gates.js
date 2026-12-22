'use strict';
const assert = require('assert');
const { GateManager } = require('./rpg/dungeons/GateManager');
const S = require('./handlers/gateSpawner');
const spawn = require('./commands/rpg/spawngate');
const timer = require('./commands/rpg/gatetimer');
const owner = '111222333@s.whatsapp.net', stranger = '888999000@s.whatsapp.net';
const group = '12345@g.us';
let db = {botOwners:[owner], users:{}, gateSpawns:{[group]:true}, gateSpawnMeta:{}, activeGates:{}};
const get=()=>db, save=()=>{writes++}; let writes=0;
const calls=[];const sock={user:{id:'100@s.whatsapp.net'},sendMessage:async(to,body)=>{calls.push({to,body});return {key:{id:'m'}};},groupMetadata:async()=>({members:[]})};
const msg=(id=group)=>({key:{remoteJid:id},message:{}});
const realSetTimeout=global.setTimeout, realClearTimeout=global.clearTimeout, oldAnnounce=S.announceGate, oldCapture=S.captureParticipants;
const timers=[];global.setTimeout=(fn,delay)=>{const t={fn,delay,cleared:false};timers.push(t);return t;};global.clearTimeout=t=>{t.cleared=true;};
function reset(){GateManager.activeGates={};GateManager.gatesByChat={};S.activeTimers={};S.activeContexts={};S.manualTimers={};S.manualInFlight=new Set();timers.length=0;calls.length=0;writes=0;db={botOwners:[owner],users:{},gateSpawns:{[group]:true},gateSpawnMeta:{},activeGates:{}};}
(async()=>{
 reset(); await spawn.execute(sock,msg(),['--S'],get,save,stranger);assert(!db.gateManualSpawns);assert.match(calls.at(-1).body.text,/Only bot owners/);
 await spawn.execute(sock,msg('111@s.whatsapp.net'),['--S'],get,save,owner);assert(!db.gateManualSpawns);assert.match(calls.at(-1).body.text,/group/);
 await spawn.execute(sock,msg(),['--rank','NOPE'],get,save,owner);assert(!db.gateManualSpawns);
 await spawn.execute(sock,msg(),['--rank','S'],get,save,owner);assert.equal(db.gateManualSpawns[group].rank,'S');assert(timers[0].delay <= 10000 && timers[0].delay >= 9900);assert(writes>0);
 await spawn.execute(sock,msg(),['--E'],get,save,owner);assert.equal(db.gateManualSpawns[group].rank,'S');assert.match(calls.at(-1).body.text,/already scheduled/);
 reset();const old=GateManager.spawnGate(group,'E','E');db.activeGates[old.id]=old;const owned=GateManager.spawnGate(group,'D','D');owned.owned=true;owned.purchased=true;db.activeGates[owned.id]=owned;
 S.announceGate=async()=>true;S.captureParticipants=async()=>[];
 assert(S.queueManual(sock,group,'SS',get,save));await S.executeManual(sock,group,get,save);
 const fresh=GateManager.getActiveGatesForChat(group);assert.equal(fresh.length,1);assert.equal(fresh[0].rank,'SS');assert(old.broken&&!old.active);assert(owned.purchased&&!owned.broken);assert(!db.gateManualSpawns[group]);assert.equal(db.gateSpawnMeta[group].lastBuyableGateId,fresh[0].id);
 reset();const prior=GateManager.spawnGate(group,'E','E');db.activeGates[prior.id]=prior;S.announceGate=async()=>false;assert(S.queueManual(sock,group,'A',get,save));await S.executeManual(sock,group,get,save);assert(prior.active&&!prior.broken);assert(db.gateManualSpawns[group]);const pendingId=db.gateManualSpawns[group].gateId;
 S.announceGate=async()=>true;await S.executeManual(sock,group,get,save);assert.equal(GateManager.getActiveGatesForChat(group)[0].id,pendingId);assert(!db.gateManualSpawns[group]);
 reset();S.announceGate=async()=>false;S.queueManual(sock,group,'B',get,save);await timers[0].fn();assert(db.gateManualSpawns[group]);assert.equal(timers.length,2);assert(timers[1].delay<=60000 && timers[1].delay>=59900);
 reset();S.announceGate=async()=>true;for(const rank of ['E','D','C','B','A','S','SS']) { const g=GateManager.spawnGate(group,rank,rank);assert.equal(g.rank,rank);assert.equal(g.active,true); }assert.throws(()=>GateManager.spawnGate(group,'E','SSS'));
 reset();await timer.execute(sock,msg(),['--2'],get,save,stranger);assert(!db.system);await timer.execute(sock,msg(),['--0'],get,save,owner);assert(!db.system);await timer.execute(sock,msg(),['--169'],get,save,owner);assert(!db.system);
 S.initialize(sock,group,get,save);assert(S.activeTimers[group]);const oldTimer=S.activeTimers[group];await timer.execute(sock,msg(),['--1.5'],get,save,owner);assert.equal(db.system.gateSpawnIntervalHours,1.5);assert(oldTimer.cleared);assert(Math.abs(db.gateSpawnMeta[group].nextSpawnAt-Date.now()-5400000)<1000);assert(S.activeTimers[group].delay <= 5400000 && S.activeTimers[group].delay >= 5399900);const existing=S.activeTimers[group];S.scheduleNextGate(sock,group,get,save);assert(existing.cleared);assert(S.activeTimers[group]!==existing);
 const offline='456@g.us';db.gateSpawns[offline]=true;await timer.execute(sock,msg(),['--3'],get,save,owner);assert(db.gateSpawnMeta[offline].nextSpawnAt>Date.now()+10790000);
 await timer.execute(sock,msg(),['--default'],get,save,owner);assert(!('gateSpawnIntervalHours' in db.system));assert.equal(db.gateSpawnMeta[offline].nextSpawnAt,null);
 // Manual countdown is restored after an application restart.
 reset();S.queueManual(sock,group,'C',get,save);const due=db.gateManualSpawns[group].dueAt;S.manualTimers={};timers.length=0;S.restoreManual(sock,get,save);assert.equal(timers.length,1);assert(timers[0].delay<=10000&&timers[0].delay>=0);assert.equal(db.gateManualSpawns[group].dueAt,due);
 console.log('PASS owner access, invalid input, ten-second queue, duplicate queue, rank forcing E–SS, unbought replacement, paid-gate safety, failed-announcement retry, global timer update/reset, offline group scheduling, restart rearming');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{global.setTimeout=realSetTimeout;global.clearTimeout=realClearTimeout;S.announceGate=oldAnnounce;S.captureParticipants=oldCapture;});
