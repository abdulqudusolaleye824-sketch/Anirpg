'use strict';
// A participating IQ does not emit Baileys groups.update. A missing/empty
// response is ambiguous, not proof that all memberships disappeared.
const CACHE_MS = 120000, CONFIRM_MS = 300000, BACKOFF_MS = 600000, TIMEOUT_MS = 15000;
const cache = new Map(), pending = new Map(), blockedUntil = new Map(), absentSince = new Map();
function online(s) { return !!(s?.user?.id && s.ws?.isOpen !== false && !(typeof s.ws?.readyState === 'number' && s.ws.readyState !== 1)); }
function parse(result) {
  const node = Array.isArray(result?.content) && result.content.find(x => x?.tag === 'groups');
  if (!node || !Array.isArray(node.content) || !node.content.length) throw new Error('unverifiable membership response');
  const groups = new Map();
  for (const n of node.content) {
    if (n?.tag !== 'group') continue;
    const raw=String(n.attrs?.id || ''), id=raw.includes('@') ? raw : raw+'@g.us';
    if (!/^\d+(?:-\d+)?@g\.us$/.test(id) || groups.has(id)) throw new Error('invalid membership response');
    groups.set(id, { id, name: String(n.attrs?.subject || '').trim() });
  }
  if (!groups.size) throw new Error('empty membership response cannot be verified');
  return groups;
}
async function fetch(key, sock) {
  const now=Date.now(), identity=String(sock?.user?.id || '');
  if (!online(sock)) return {error:'offline'};
  const old=cache.get(key);
  if (old && old.identity===identity && now-old.at<CACHE_MS) return {...old, cached:true};
  if (pending.has(key)) return pending.get(key);
  const until=blockedUntil.get(key)||0;
  if (now<until) return {error:`rate limited; retry after ${Math.ceil((until-now)/60000)} min`};
  if (typeof sock.query !== 'function') return {error:'membership query unavailable'};
  const operation=(async()=>{
    const startedAt=Date.now(); let timer;
    try {
      const query=sock.query({tag:'iq',attrs:{to:'@g.us',xmlns:'w:g2',type:'get'},content:[{tag:'participating',attrs:{},content:[{tag:'participants',attrs:{}},{tag:'description',attrs:{}}]}]});
      const result=await Promise.race([query,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timed out')),TIMEOUT_MS);})]);
      if (!online(sock) || String(sock.user?.id||'') !== identity) throw new Error('connection changed');
      const item={identity, startedAt, at:Date.now(), groups:parse(result), cached:false}; cache.set(key,item); blockedUntil.delete(key); return item;
    } catch(e) {
      const text=String(e?.message||e||'unknown');
      if (Number(e?.output?.statusCode || e?.statusCode)===429 || /rate.?overlimit|rate.?limit|too many|429/i.test(text)) { blockedUntil.set(key,Date.now()+BACKOFF_MS); return {error:'rate limited; wait at least 10 min'}; }
      return {error: /timed out/.test(text)?'membership check timed out':'membership check failed or response incomplete'};
    } finally {clearTimeout(timer);}
  })();
  pending.set(key,operation);try{return await operation;}finally{if(pending.get(key)===operation)pending.delete(key);}
}
function isProtectedMain(db, gid, entry) {
  return !!(entry?.mainSerial || db?.astralGroups?.[gid]?.isMain ||
    (db?.announceGC===gid && db?.groupGuardAllow?.[gid]));
}
// Stable global serials in a separate registry: never claim a membership or
// add a group to GroupGuard's allowlist. Existing /joingc serials are reused.
function isReservedMainSerial(db, serial) {
  return Object.values(db?.mainGroupSerials||{}).some(v=>Number(v?.serial)===Number(serial));
}
function ensureMainSerial(db, gid, name, silent) {
  if (!isProtectedMain(db,gid) || !/^\d+(?:-\d+)?@g\.us$/.test(gid)) return null;
  if (!db.mainGroupSerials || typeof db.mainGroupSerials!=='object') db.mainGroupSerials={};
  const reserved=db.mainGroupSerials[gid];
  if(reserved) return {entry:{...reserved,groupId:gid,silent:!!silent},created:false};
  const existing=Object.values(db.botJoinedGCs||{}).find(e=>e?.groupId===gid && Number.isInteger(Number(e.serial)) && Number(e.serial)>0 && !!e.silent===!!silent);
  if(existing) return {entry:existing,created:false};
  let serial=1;while((db.botJoinedGCs||{})[serial] || isReservedMainSerial(db,serial))serial++;
  const entry={serial,name:name||'Unknown group'};db.mainGroupSerials[gid]=entry;
  return {entry:{...entry,groupId:gid,silent:!!silent},created:true};
}
function reconcile(db, key, result, save) {
  if (!result?.groups || result.cached) return {removed:0, pending:0};
  let removed=0, waiting=0; const now=result.at;
  for(const [serial,e] of Object.entries(db.botJoinedGCs||{})) {
    if (!e || String(e.botKey||'').toLowerCase()!==String(key).toLowerCase() || !e.groupId || isProtectedMain(db,e.groupId,e)) continue;
    const marker=JSON.stringify([key,result.identity,serial,e.groupId,e.joinedAt||null]);
    if(result.groups.has(e.groupId)) { absentSince.delete(marker); continue; }
    // A scan that began before this record was added cannot prove departure.
    if (Number(e.joinedAt)>result.startedAt) continue;
    const first=absentSince.get(marker);
    if (!first) {absentSince.set(marker,now);waiting++;continue;}
    if(now-first<CONFIRM_MS) {waiting++;continue;}
    if(db.botJoinedGCs[serial]!==e) continue;
    delete db.botJoinedGCs[serial]; absentSince.delete(marker); removed++;
  }
  if(removed) { const used=Object.keys(db.botJoinedGCs||{}).map(Number).filter(Number.isFinite);db.gcSerialCounter=used.length?Math.max(...used):0; if(typeof save==='function') save(); }
  return {removed,pending:waiting};
}
module.exports={online,parse,fetch,reconcile,isProtectedMain,ensureMainSerial,isReservedMainSerial};
