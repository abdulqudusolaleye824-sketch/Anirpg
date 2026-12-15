// Primary-owner membership guard. Unknown membership is never treated as
// absence; group metadata or an explicitly confirmed departure is required.
'use strict';
const { OWNER_JID, COOWNER_JID, COOWNER_PHONE } = require('../../utils/constants');
const inFlight = new Set(), scans = new Set(), epochs = new Map(), pendingLeaves = new Map();
const OWNER_GUARD_PAUSED = true; // emergency pause; no automatic departures or exit notices
const epoch = gid => epochs.get(gid) || 0;
function bump(gid) { epochs.set(gid,epoch(gid)+1); }
let flushing = false;
const bare = id => String(id || '').split('@')[0].split(':')[0];
function mode(id) { const d=String(id||'').split('@')[1]||''; return d==='lid'?'lid':(d==='s.whatsapp.net'||d==='c.us')?'pn':null; }
function ownerIdentities(db) {
  const out={lid:new Set(),pn:new Set()};
  function add(j) { const k=mode(j); if(k && bare(j)) out[k].add(bare(j)); }
  add(OWNER_JID);
  const k=mode(OWNER_JID), n=bare(OWNER_JID), alt=db?.lidMap?.[n];
  if (alt && k) out[k==='lid'?'pn':'lid'].add(bare(alt));
  if (bare(COOWNER_JID)===n && mode(COOWNER_JID)===k) add(COOWNER_PHONE);
  return out;
}
function fields(p) { return typeof p==='string'?[p]:[p?.id,p?.jid,p?.phoneNumber,p?.lid]; }
function isPrimaryOwner(db, participant) {
  const ids=ownerIdentities(db);
  return fields(participant).some(j=>{const k=mode(j),n=bare(j);return !!n&&(k ? ids[k].has(n) : ids.lid.has(n)||ids.pn.has(n));});
}
// WhatsApp's rc14 groupMetadata returns { id, addressingMode, size,
// participants:[{id, phoneNumber?, lid?}] }. A missing, partial, malformed,
// or differently-addressed list cannot establish absence.
function presence(db, gid, meta) {
  if (!meta || meta.id !== gid || !Array.isArray(meta.participants) || !meta.participants.length) return 'unknown';
  if (meta.participants.some(p=>isPrimaryOwner(db,p))) return 'present';
  // Baileys fills a missing size from this same list; that is not independent
  // completeness evidence. Only a raw WhatsApp response carrying size may
  // establish absence. Normal groupMetadata always remains unknown here.
  if (meta._ownerGuardExplicitSize !== true || !Number.isSafeInteger(meta.size) || meta.size !== meta.participants.length) return 'unknown';
  const k=meta.addressingMode;
  if ((k!=='lid' && k!=='pn') || !ownerIdentities(db)[k].size) return 'unknown';
  const primary = meta.participants.map(p => fields(p).find(j => mode(j)===k && /^\d+$/.test(bare(j))));
  if (primary.some(j => !j) || new Set(primary.map(bare)).size !== primary.length) return 'unknown';
  return 'absent';
}
function blocked(db, gid) { return !!(gid && db?.ownerDepartureGroups?.[gid]); }
function mark(db, gid, save) {
  if (!gid || !String(gid).endsWith('@g.us')) return false;
  bump(gid);
  if (!db.ownerDepartureGroups || typeof db.ownerDepartureGroups !== 'object') db.ownerDepartureGroups = {};
  if (db.ownerDepartureGroups[gid]) return false;
  db.ownerDepartureGroups[gid] = { leftAt: Date.now() };
  if (typeof save === 'function') save();
  return true;
}
function clear(db, gid, save) {
  if (gid) bump(gid); // even an unmarked owner-return event invalidates in-flight scans
  if (!blocked(db, gid)) return false;
  delete db.ownerDepartureGroups[gid];
  if (typeof save === 'function') save();
  return true;
}
function ownerDm(db) {
  const ids=ownerIdentities(db);
  const pn=[...ids.pn][0];
  return pn ? `${pn}@s.whatsapp.net` : OWNER_JID;
}
function queueExit(db,gid,key,name,save) {
  if (!Array.isArray(db.ownerExitNotices)) db.ownerExitNotices=[];
  db.ownerExitNotices.push({ gid, bot:String(key||'bot'), name:String(name||gid).slice(0,100), at:Date.now() });
  if (typeof save==='function') save();
}
async function timed(fn,ms=20000) {
  let timer;
  return Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{ timer=setTimeout(()=>reject(Error('WhatsApp request timed out')),ms);if(timer.unref)timer.unref(); })]).finally(()=>clearTimeout(timer));
}
// Inspect the original protocol response: rc14 discards whether size and
// addressing_mode actually existed. Never infer absence from the parsed fallback.
async function membership(sock,db,gid) {
  let meta;
  try { meta=await timed(()=>sock.groupMetadata(gid),8000); } catch(e) { return {state:'unknown'}; }
  if (presence(db,gid,meta)==='present') return {state:'present',meta};
  if (typeof sock.query !== 'function') return {state:'unknown',meta};
  try {
    const res=await timed(()=>sock.query({tag:'iq',attrs:{type:'get',xmlns:'w:g2',to:gid},content:[{tag:'query',attrs:{request:'interactive'}}]}),8000);
    const node=Array.isArray(res?.content) && res.content.find(x=>x?.tag==='group');
    const a=node?.attrs || {}, actualId=String(a.id||'');
    if ((actualId.includes('@')?actualId:actualId+'@g.us')!==gid || !/^[1-9]\d*$/.test(String(a.size||'')) || !['pn','lid'].includes(a.addressing_mode)) return {state:'unknown',meta};
    const participants=(Array.isArray(node.content)?node.content:[]).filter(x=>x?.tag==='participant').map(x=>({id:x.attrs?.jid,phoneNumber:x.attrs?.phone_number,lid:x.attrs?.lid}));
    const raw={id:gid,subject:a.subject,size:Number(a.size),addressingMode:a.addressing_mode,participants,_ownerGuardExplicitSize:true};
    return {state:presence(db,gid,raw),meta:raw};
  } catch(e) { return {state:'unknown',meta}; }
}
async function verifyFromSockets(db,gid,sockets) {
  const list=[...new Set(Object.values(sockets || {}).filter(s=>s?.user?.id && typeof s.groupMetadata==='function'))];
  const results=await Promise.all(list.map(async sock=>(await membership(sock,db,gid)).state));
  return results.includes('present')?'present':results.includes('absent')?'absent':'unknown';
}
async function flushNotices(sock,db,save) {
  if (flushing || !sock?.user?.id || !Array.isArray(db.ownerExitNotices) || !db.ownerExitNotices.length) return { skipped:true };
  flushing=true;
  try {
    const pending=db.ownerExitNotices.slice(0,30);
    const text=['🛡️ *BOTS LEFT GROUPS*','The primary bot owner was not present. No message was posted in the groups.','',...pending.map(e=>`• ${e.name} (${e.gid}) — ${e.bot}`),...(db.ownerExitNotices.length>pending.length?[`…and ${db.ownerExitNotices.length-pending.length} more queued.`]:[])].join('\n');
    const result=await timed(()=>sock.sendMessage(ownerDm(db),{text}));
    // A null/dropped response is not success. Retain the queue for retry.
    if (!result || result.dropped || !result.key?.id) return { error:'owner DM not acknowledged' };
    db.ownerExitNotices.splice(0,pending.length);
    if (typeof save==='function') save();
    return { sent:pending.length };
  } catch(e) { return { error:String(e?.message||e) }; }
  finally { flushing=false; }
}
// A timed-out WhatsApp request may still succeed later. Keep the underlying
// operation alive and record/notify that eventual acknowledgement instead of
// silently forgetting a bot that left after the timeout. Do not issue another
// leave on this same socket while its prior request is still unresolved.
async function leaveWithNotification(sock,db,key,gid,name,save,waitMs=20000) {
  const id=String(key)+'|'+gid, existing=pendingLeaves.get(id);
  if (existing?.sock===sock) return {pending:true};
  const entry={sock};
  const operation=Promise.resolve().then(()=>sock.groupLeave(gid)).then(()=>{
    queueExit(db,gid,key,name,save);
    flushNotices(sock,db,save).catch(()=>{});
    return true;
  }).finally(()=>{if (pendingLeaves.get(id)===entry) pendingLeaves.delete(id);});
  entry.operation=operation;pendingLeaves.set(id,entry);
  try { await timed(()=>operation,waitMs); return {left:true}; }
  catch(e) { return {error:String(e?.message||e)}; }
}
async function reconcile(sock, db, key, save) {
  // Incident containment: pause automatic leave/notice retries until the
  // repeated-notice fault is resolved. Keep markers and queued notices intact.
  if (OWNER_GUARD_PAUSED) return { paused: true, left: [], failed: [] };
  if (!sock?.user?.id || typeof sock.groupFetchAllParticipating !== 'function' || typeof sock.groupLeave !== 'function') return { error:'bot unavailable' };
  if (inFlight.has(key)) return { skipped:true };
  inFlight.add(key); const left=[],failed=[];
  try {
    const groups=await timed(()=>sock.groupFetchAllParticipating());
    if (!groups || typeof groups!=='object' || Array.isArray(groups)) return { error:'invalid group list' };
    for (const [gid,info] of Object.entries(groups)) {
      if (!blocked(db,gid)) continue;
      const generation=epoch(gid);
      const check=await membership(sock,db,gid); const m=check.meta || {}; const state=check.state;
      if (generation!==epoch(gid)) continue;
      if (state==='present') { clear(db,gid,save);continue; }
      if (state!=='absent') { failed.push({groupId:gid,error:'owner membership unknown'});continue; }
      if (!blocked(db,gid) || generation!==epoch(gid)) continue;
      const outcome=await leaveWithNotification(sock,db,key,gid,m.subject||info?.subject,save);
      if (outcome.left) left.push(gid); else failed.push({groupId:gid,error:outcome.error || 'leave request still pending'});
    }
    await flushNotices(sock,db,save);
    return {left,failed};
  } catch(e) { return {error:String(e?.message||e)}; }
  finally { inFlight.delete(key); }
}
// A fresh membership scan on connect and once per hour thereafter. Each
// connected bot checks every group it is actually in, including main groups
// and community groups. Reconfirmation before leaving is done by reconcile.
async function scan(sock,db,key,save) {
  // Paused together with reconcile: no membership sweep or automatic leave.
  if (OWNER_GUARD_PAUSED) return { paused: true, checked: 0, unknown: 0, absent: 0 };
  if (!sock?.user?.id || typeof sock.groupFetchAllParticipating!=='function' || typeof sock.groupMetadata!=='function') return {error:'bot unavailable'};
  if (scans.has(key)) return {skipped:true};
  scans.add(key); let checked=0,unknown=0,absent=0;
  try {
    const groups=await timed(()=>sock.groupFetchAllParticipating());
    if (!groups || typeof groups!=='object' || Array.isArray(groups)) return {error:'invalid group list'};
    for (const [gid,info] of Object.entries(groups)) {
      if (!gid.endsWith('@g.us')) continue;
      const generation=epoch(gid);
      // The participating-list snapshot can predate an owner event; use it
      // only for discovery, never to clear or create a marker.
      const state=(await membership(sock,db,gid)).state;
      checked++;
      if (generation!==epoch(gid)) { unknown++; continue; }
      if (state==='present') clear(db,gid,save);
      else if (state==='absent') { mark(db,gid,save); absent++; }
      else unknown++;
    }
    const result=await reconcile(sock,db,key,save);
    return {checked,unknown,absent,...result};
  } catch(e) { return {error:String(e?.message||e)}; }
  finally { scans.delete(key); }
}
module.exports={isPrimaryOwner,presence,ownerDm,blocked,mark,clear,reconcile,scan,flushNotices,verifyFromSockets,membership,leaveWithNotification};
