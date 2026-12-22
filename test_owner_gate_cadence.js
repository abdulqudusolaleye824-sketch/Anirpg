'use strict';
const assert=require('assert');
const {GateManager}=require('./rpg/dungeons/GateManager');const S=require('./handlers/gateSpawner');
const group='12345@g.us',day=new Date(Date.now()+3600000).toISOString().slice(0,10);
const db={users:{},gateSpawnMeta:{[group]:{spawnDay:day,spawnDayCount:999}},activeGates:{},gateSpawns:{[group]:true}};
const get=()=>db,save=()=>{};const sock={user:{id:'100@s.whatsapp.net'},sendMessage:async()=>{},groupMetadata:async()=>({members:[]})};
const oldAnn=S.announceGate,oldCap=S.captureParticipants,oldTimer=global.setTimeout,oldClear=global.clearTimeout;let announced=0;const timers=[];
S.announceGate=async()=>{announced++;return true};S.captureParticipants=async()=>[];global.setTimeout=(fn,delay)=>{const t={fn,delay};timers.push(t);return t};global.clearTimeout=()=>{};
(async()=>{
 await S.spawnGate(sock,group,get,save);assert.equal(announced,0);assert.equal(Object.keys(db.activeGates).length,0);assert(timers[0].delay>0);
 db.system={gateSpawnIntervalHours:2};await S.spawnGate(sock,group,get,save);assert.equal(announced,1);assert.equal(GateManager.getActiveGatesForChat(group).length,1);
 await S.spawnGate(sock,group,get,save);assert.equal(announced,1);assert.equal(GateManager.getActiveGatesForChat(group).length,1);assert(timers.at(-1).delay<=300000);
 console.log('PASS default cap, global timer bypasses cap, unbought gate prevents next spawn');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{S.announceGate=oldAnn;S.captureParticipants=oldCap;global.setTimeout=oldTimer;global.clearTimeout=oldClear});
