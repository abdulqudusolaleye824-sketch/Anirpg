// ═══════════════════════════════════════════════════════════════
// GroupGuard — Push #77/#79
// Bots may only sit in groups that were (a) joined with /joingc, (b)
// registered with /setgroup (db.astralGroups), or (c) belong to a WhatsApp
// COMMUNITY that contains any allowed group (community parent + its
// announcement group + linked sub-groups are all one family).
//
// Push #79: the first version compared raw JIDs and did not know about
// communities → the bots left the Astra community (and its announcement
// group) while staying in the sub-groups. Community parents / announcement
// groups are NEVER left automatically now, and the auto-sweep is opt-in
// (db.groupGuardAuto = true) — the owner runs /gcsweep to leave strays.
// ═══════════════════════════════════════════════════════════════
'use strict';

const _lastSweep = {};
const SWEEP_MIN_GAP = 10 * 60 * 1000;

// Push #96h-u: PER-BOT. A /joingc group is allowed only for the bot that joined
// it (entry.botKey); a bot added by hand to the same GC is a stray and gets
// swept. /setgroup groups (astralGroups) and explicit allows stay shared.
function allowedSet(db, personalityKey) {
  const ok = new Set();
  try { for (const e of Object.values(db.botJoinedGCs || {})) if (e && e.groupId && (!personalityKey || !e.botKey || e.botKey === personalityKey)) ok.add(e.groupId); } catch (e) {}
  try { for (const gid of Object.keys(db.astralGroups || {})) ok.add(gid); } catch (e) {}
  try { for (const [gid, v] of Object.entries(db.groupGuardAllow || {})) if (v) ok.add(gid); } catch (e) {}
  return ok;
}

function isCommunityLike(meta) {
  if (!meta) return false;
  return !!(meta.isCommunity || meta.isCommunityAnnounce || meta.announce === true && meta.isCommunityAnnounce !== false && meta.linkedParent);
}

/**
 * Decide, for every group the socket is in, whether it is allowed.
 * groups = result of groupFetchAllParticipating() (id -> metadata).
 */
function classify(db, groups, personalityKey) {
  const ok = allowedSet(db, personalityKey);
  const allowedParents = new Set();
  // Any allowed group that is linked to a community → that community is allowed.
  for (const [gid, m] of Object.entries(groups || {})) {
    if (ok.has(gid) && m && m.linkedParent) allowedParents.add(m.linkedParent);
    if (ok.has(gid) && m && m.isCommunity) allowedParents.add(gid);
  }
  const out = { keep: [], leave: [] };
  for (const [gid, m] of Object.entries(groups || {})) {
    if (db && db.groupGuardDisabled) { out.keep.push(gid); continue; }
    if (ok.has(gid)) { out.keep.push(gid); continue; }
    if (m && (m.isCommunity || m.isCommunityAnnounce)) { out.keep.push(gid); continue; } // never auto-leave a community shell
    if (m && m.linkedParent && allowedParents.has(m.linkedParent)) { out.keep.push(gid); continue; }
    out.leave.push(gid);
  }
  return out;
}

function isAllowed(db, groupId, personalityKey) {
  if (!groupId || !String(groupId).endsWith('@g.us')) return true;
  if (db && db.groupGuardDisabled) return true;
  return allowedSet(db, personalityKey).has(groupId);
}

async function leaveIfUntracked(sock, db, groupId, why = 'untracked', personalityKey) {
  if (isAllowed(db, groupId, personalityKey)) return false;
  // Push #79: when added to a group, check community membership via metadata
  // before leaving — a sub-group of an allowed community is fine.
  try {
    const meta = await sock.groupMetadata(groupId);
    if (meta && (meta.isCommunity || meta.isCommunityAnnounce)) return false;
    if (meta && meta.linkedParent) {
      const all = await sock.groupFetchAllParticipating();
      const c = classify(db, { ...(all || {}), [groupId]: meta });
      if (c.keep.includes(groupId)) return false;
    }
  } catch (e) {}
  try {
    try { await sock.sendMessage(groupId, { text: '👋 This group is not registered with the Astra network. Bots only stay in groups added by a moderator via /joingc or /setgroup.' }); } catch (e) {}
    await sock.groupLeave(groupId);
    console.log(`[GroupGuard] left ${groupId} (${why})`);
    return true;
  } catch (e) {
    console.error(`[GroupGuard] leave ${groupId} failed:`, e.message);
    return false;
  }
}

/** Sweep every group this socket participates in; leave the untracked ones. */
async function sweep(sock, db, personalityKey = '?', opts = {}) {
  if (!sock || typeof sock.groupFetchAllParticipating !== 'function') return { checked: 0, left: [] };
  if (db && db.groupGuardDisabled) return { checked: 0, left: [], disabled: true };
  const now = Date.now();
  if (!opts.force && _lastSweep[personalityKey] && now - _lastSweep[personalityKey] < SWEEP_MIN_GAP) return { checked: 0, left: [], skipped: true };
  _lastSweep[personalityKey] = now;
  let groups = {};
  try { groups = await sock.groupFetchAllParticipating(); } catch (e) { return { checked: 0, left: [], error: e.message }; }
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return { checked: 0, left: [], error: 'invalid group list from WhatsApp' };
  const c = classify(db, groups, personalityKey && personalityKey !== '?' ? personalityKey : undefined);
  const left = [];
  const failed = [];
  if (opts.dryRun) return { checked: Object.keys(groups).length, left: [], wouldLeave: c.leave.map((id) => ({ id, name: groups[id]?.subject || '' })), kept: c.keep.map((id) => ({ id, name: groups[id]?.subject || '' })) };
  for (const gid of c.leave) {
    try {
      try { await sock.sendMessage(gid, { text: '👋 This group is not registered with the Astra network. Bots only stay in groups added by a moderator via /joingc or /setgroup.' }); } catch (e) {}
      await sock.groupLeave(gid);
      left.push({ id: gid, name: groups[gid]?.subject || '' });
      console.log(`[GroupGuard] left ${gid} (sweep:${personalityKey})`);
    } catch (e) { failed.push({ id: gid, name: groups[gid]?.subject || '', error: String(e?.message || e) }); console.error(`[GroupGuard] leave ${gid} failed:`, e.message); }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { checked: Object.keys(groups).length, left, failed };
}

// Push #96h-v: an Owner adding a bot by hand == /joingc for that bot (tracked, lowest free serial).
function trackJoin(db, groupId, personalityKey, byJid, sock) {
  if (!db.botJoinedGCs || typeof db.botJoinedGCs !== 'object') db.botJoinedGCs = {};
  const joined = db.botJoinedGCs;
  const dup = Object.values(joined).find(e => e && e.groupId === groupId && (!e.botKey || e.botKey === personalityKey));
  if (dup) return dup;
  let serial = 1; while (joined[serial] || require('./GroupMembershipList').isReservedMainSerial(db, serial)) serial++;
  db.gcSerialCounter = Math.max(db.gcSerialCounter || 0, serial);
  joined[serial] = { serial, groupId, name: 'Unknown group', link: null, code: null, botKey: personalityKey, joinedAt: Date.now(), joinedBy: String(byJid || '').split(':')[0].split('@')[0], silent: false, viaAdd: true };
  try { if (sock && typeof sock.groupMetadata === 'function') sock.groupMetadata(groupId).then(m => { if (m && m.subject && joined[serial]) joined[serial].name = m.subject; }).catch(() => {}); } catch (e) {}
  return joined[serial];
}
function isMainGroup(db, groupId) {
  try { if (db.announceGC === groupId && db.groupGuardAllow && db.groupGuardAllow[groupId]) return true; const e = (db.astralGroups || {})[groupId]; return !!(e && e.isMain); } catch (e) { return false; } // Push #96h-z18: `/setspace announcement --main` counts as main
}
// Push #96h-v: every connected bot leaves `groupId`; tracking entries for it are dropped.
async function leaveAllBots(sockets, db, groupId, why = 'staff left', saveDatabase) {
  const left = [];
  for (const [key, s] of Object.entries(sockets || {})) {
    if (!s || !s.user?.id) continue;
    try { await s.groupMetadata(groupId); } catch (e) { continue; } // not in it
    try { if (!left.length) await s.sendMessage(groupId, { text: `👋 The Astra staff have left this group — the bots are leaving too (${why}).` }, { asSelf: true }); } catch (e) {}
    try { await s.groupLeave(groupId); left.push(key); console.log(`[GroupGuard] ${key} left ${groupId} (${why})`); } catch (e) { console.error(`[GroupGuard] ${key} leave ${groupId} failed:`, e.message); }
    await new Promise(r => setTimeout(r, 1200));
  }
  try { const j = db.botJoinedGCs || {}; for (const k of Object.keys(j)) if (j[k] && j[k].groupId === groupId) delete j[k]; const used = Object.keys(j).map(Number).filter(Number.isFinite); db.gcSerialCounter = used.length ? Math.max(...used) : 0; if (typeof saveDatabase === 'function') saveDatabase(); } catch (e) {}
  return left;
}
module.exports = { allowedSet, isAllowed, classify, leaveIfUntracked, sweep, trackJoin, isMainGroup, leaveAllBots };
