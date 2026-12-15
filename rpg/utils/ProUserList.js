'use strict';
const snapshots = new Map();
const bare = jid => String(jid || '').split('@')[0].split(':')[0];
function list(db, now=Date.now()) {
  return Object.entries(db.users || {}).filter(([,u])=>u && (u.isPro || u.proStatus) && u.proExpiresAt && u.proExpiresAt>now)
    .map(([key,user])=>({key, bare:bare(key).replace(/[^0-9]/g,''), user, expiresAt:user.proExpiresAt||0}))
    .sort((a,b)=>b.expiresAt-a.expiresAt);
}
function remember(sender, items, now=Date.now()) { snapshots.set(bare(sender), { at:now, keys:items.map(x=>x.key) }); }
function lookup(sender, serial, now=Date.now()) {
  const s=snapshots.get(bare(sender));
  if (!s || now-s.at>10*60*1000) return { error:'Run /prousers first, then /viewpro within 10 minutes.' };
  if (!Number.isSafeInteger(serial) || serial<1 || serial>s.keys.length) return { error:`Serial must be between 1 and ${s.keys.length}.` };
  return { key:s.keys[serial-1], at:s.at };
}
module.exports={list,remember,lookup};
