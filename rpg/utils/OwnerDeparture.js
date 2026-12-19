// Primary-owner membership guard. Unknown membership is never treated as
// absence; group metadata or an explicitly confirmed departure is required.
'use strict';
const { OWNER_JID, COOWNER_JID, COOWNER_PHONE } = require('../../utils/constants');
const inFlight = new Set(), scans = new Set(), epochs = new Map(), pendingLeaves = new Map();
const RETRY_LEAVE_MS = 60 * 60 * 1000;
const CONFIRM_GAP_MS = 15 * 1000;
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
function seats(db) { if (!db.ownerGuardSeats || typeof db.ownerGuardSeats !== 'object') db.ownerGuardSeats={}; return db.ownerGuardSeats; }
function seatKey(key,gid) { return `${String(key)}|${gid}`; }
function persist(save) { if(typeof save==='function') save(); }
function noteBotAdded(db,key,gid,save) {
  // Only a real add event for this bot re-arms a confirmed seat. A stale
  // participating snapshot must not repeatedly re-arm completed exits.
  const id=seatKey(key,gid), seat=seats(db)[id];
  if (!seat || seat.state!=='confirmed') return false;
  delete seats(db)[id];persist(save);return true;
}
function queueExit(db,seat,save) {
  if (!Array.isArray(db.ownerExitNotices)) db.ownerExitNotices=[];
  if (seat.noticeQueued) return;
  seat.noticeQueued=true;
  db.ownerExitNotices.push({ gid:seat.gid, bot:seat.bot, name:seat.name, at:Date.now(), noticeId:seat.id, delivery:'ready' });
  persist(save);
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
// A successful send can time out locally after WhatsApp has accepted it.
// Do not resend ambiguous deliveries; hold for a late acknowledgement or
// operator review, rather than flooding the owner.
async function flushNotices(sock,db,save) {
  if (flushing || !sock?.user?.id || !Array.isArray(db.ownerExitNotices)) return {skipped:true};
  // Legacy notices predate idempotent tracking: retain them for review, not replay.
  const item=db.ownerExitNotices.find(x=>x && x.noticeId && x.delivery==='ready');
  if (!item) return {skipped:true};
  flushing=true; item.delivery='sending'; item.attemptedAt=Date.now(); persist(save);
  const text=`🛡️ *BOT LEFT A GROUP*\nThe primary bot owner was not present. No message was posted in the group.\n\n• ${item.name || item.gid} (${item.gid}) — ${item.bot}`;
  try {
    const operation=Promise.resolve().then(()=>sock.sendMessage(ownerDm(db),{text})).then(result=>{
      if (!result || result.dropped || result.rateDropped || !result.key?.id) {
        item.delivery='ready'; item.lastError='send was not acknowledged'; persist(save); return false;
      }
      const index=db.ownerExitNotices.indexOf(item);if(index!==-1) db.ownerExitNotices.splice(index,1);
      persist(save);return true;
    }, e=>{item.delivery='uncertain';item.lastError=String(e?.message||e);persist(save);return false;});
    const sent=await timed(()=>operation);
    return sent?{sent:1}:{error:'owner DM not acknowledged'};
  } catch(e) {
    // Leave as sending: the original operation may still complete, and a
    // second send on a different socket would duplicate it.
    return {error:String(e?.message||e)};
  } finally { flushing=false; }
}
// Check the raw participating response: Baileys can turn a missing groups
// node into {}, which must never be treated as proof of a successful exit.
async function participating(sock) {
  if (typeof sock.query!=='function') return null;
  try {
    const result=await timed(()=>sock.query({tag:'iq',attrs:{to:'@g.us',xmlns:'w:g2',type:'get'},content:[{tag:'participating',attrs:{},content:[{tag:'participants',attrs:{}},{tag:'description',attrs:{}}]}]}));
    const node=Array.isArray(result?.content) && result.content.find(x=>x?.tag==='groups');
    if (!node || !Array.isArray(node.content) || !node.content.length) return null;
    const ids=[];for(const group of node.content){if(group?.tag!=='group')continue;const v=String(group.attrs?.id||'');if(!v)return null;const id=v.includes('@')?v:v+'@g.us';if(!/^\d+(?:-\d+)?@g\.us$/.test(id))return null;ids.push(id);}
    return ids.length?new Set(ids):null;
  } catch(e) { return null; }
}
async function leaveWithNotification(sock,db,key,gid,name,save,waitMs=20000) {
  const id=seatKey(key,gid), cycle=db.ownerDepartureGroups?.[gid]?.leftAt;
  if (!cycle) return {error:'group is not guarded'};
  const all=seats(db);let seat=all[id];
  if (!seat || seat.cycle!==cycle) seat=all[id]={id:`${key}|${gid}|${cycle}`,bot:key,gid,cycle,name:String(name||gid).slice(0,100),requestedAt:0,state:'new',noticeQueued:false};
  if(seat.state==='confirmed') return {skipped:true};
  if(pendingLeaves.has(id)) return {pending:true};
  if(seat.requestedAt && Date.now()-seat.requestedAt<RETRY_LEAVE_MS) return {pending:true};
  seat.requestedAt=Date.now();seat.state='requested';seat.acknowledged=false;seat.missingAt=0;persist(save);
  const entry={sock};
  const operation=Promise.resolve().then(()=>sock.groupLeave(gid)).then(()=>{seat.state='awaiting-confirmation';seat.acknowledged=true;persist(save);return true;},e=>{seat.state='uncertain';seat.lastError=String(e?.message||e);persist(save);return false;}).finally(()=>{if(pendingLeaves.get(id)===entry)pendingLeaves.delete(id)});
  entry.operation=operation;pendingLeaves.set(id,entry);
  try { const ok=await timed(()=>operation,waitMs);return ok?{requested:true}:{error:'leave request failed or uncertain'}; }
  catch(e) {seat.state='uncertain';persist(save);return {error:String(e?.message||e)};}
}
async function reconcile(sock, db, key, save) {
  if (!sock?.user?.id || typeof sock.groupFetchAllParticipating!=='function' || typeof sock.groupLeave!=='function') return {error:'bot unavailable'};
  if (inFlight.has(key)) return {skipped:true};
  inFlight.add(key);const left=[],failed=[];
  try {
    // No groupFetchAllParticipating here: its groups.update side effect can
    // trigger other join logic. Use a validated raw response instead.
    const groups=await participating(sock);
    if (!groups) { await flushNotices(sock,db,save); return {error:'group membership list unknown'}; }
    for (const seat of Object.values(seats(db))) {
      if (seat.bot!==key || seat.state==='confirmed' || !seat.requestedAt || seat.acknowledged!==true) continue;
      if (groups.has(seat.gid)) { if(seat.missingAt){seat.missingAt=0;persist(save)};continue; }
      if (!seat.missingAt) {seat.missingAt=Date.now();persist(save);continue;}
      if (Date.now()-seat.missingAt<CONFIRM_GAP_MS) continue;
      seat.state='confirmed';seat.confirmedAt=Date.now();queueExit(db,seat,save);left.push(seat.gid);
    }
    for (const gid of groups) {
      if(!blocked(db,gid))continue;
      const generation=epoch(gid),check=await membership(sock,db,gid),state=check.state;
      if(generation!==epoch(gid))continue;
      if(state==='present'){clear(db,gid,save);continue;}
      if(state!=='absent'){failed.push({groupId:gid,error:'owner membership unknown'});continue;}
      if(!blocked(db,gid)||generation!==epoch(gid))continue;
      const outcome=await leaveWithNotification(sock,db,key,gid,check.meta?.subject,save);
      if(outcome.error) failed.push({groupId:gid,error:outcome.error});
    }
    await flushNotices(sock,db,save);return {left,failed};
  } catch(e) {return {error:String(e?.message||e)};}
  finally {inFlight.delete(key);}
}
// A fresh membership scan on connect and once per hour thereafter. Each
// connected bot checks every group it is actually in, including main groups
// and community groups. Reconfirmation before leaving is done by reconcile.
async function scan(sock,db,key,save) {
  if (!sock?.user?.id || typeof sock.groupFetchAllParticipating!=='function' || typeof sock.groupMetadata!=='function') return {error:'bot unavailable'};
  if (scans.has(key)) return {skipped:true};
  scans.add(key); let checked=0,unknown=0,absent=0;
  try {
    const groups=await participating(sock);
    if (!groups) return {error:'group membership list unknown'};
    for (const gid of groups) {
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
module.exports={isPrimaryOwner,presence,ownerDm,blocked,mark,clear,reconcile,scan,flushNotices,verifyFromSockets,membership,leaveWithNotification,participating,noteBotAdded};
