// A primary-owner departure is a persistent no-rejoin marker, not a deletion of
// group configuration. A failed WhatsApp fetch/leave is NEVER treated as success.
'use strict';
const { OWNER_JID, COOWNER_JID, COOWNER_PHONE } = require('../../utils/constants');
const inFlight = new Set();
const bare = id => String(id || '').split('@')[0].split(':')[0];
function isPrimaryOwner(db, participant) {
  const fields = typeof participant === 'string' ? [participant] : [participant?.id, participant?.jid, participant?.phoneNumber, participant?.lid];
  const owner = bare(OWNER_JID);
  if (!owner) return false;
  const ids = new Set([owner]);
  const map = db?.lidMap || {};
  if (map[owner]) ids.add(bare(map[owner]));
  // The configured co-owner phone is the primary owner's phone only if the
  // two configured LID identities are the same; never merge unrelated owners.
  if (bare(COOWNER_JID) === owner && COOWNER_PHONE) ids.add(bare(COOWNER_PHONE));
  for (const value of fields) {
    const id = bare(value);
    if (id && (ids.has(id) || (map[id] && ids.has(bare(map[id]))))) return true;
  }
  return false;
}
function blocked(db, gid) { return !!(gid && db?.ownerDepartureGroups?.[gid]); }
function mark(db, gid, save) {
  if (!gid || !String(gid).endsWith('@g.us')) return false;
  if (!db.ownerDepartureGroups || typeof db.ownerDepartureGroups !== 'object') db.ownerDepartureGroups = {};
  if (db.ownerDepartureGroups[gid]) return false;
  db.ownerDepartureGroups[gid] = { leftAt: Date.now() };
  if (typeof save === 'function') save();
  return true;
}
function clear(db, gid, save) {
  if (!blocked(db, gid)) return false;
  delete db.ownerDepartureGroups[gid];
  if (typeof save === 'function') save();
  return true;
}
async function reconcile(sock, db, key) {
  if (!sock?.user?.id || typeof sock.groupFetchAllParticipating !== 'function' || typeof sock.groupLeave !== 'function') return { error: 'bot unavailable' };
  if (inFlight.has(key)) return { skipped: true };
  inFlight.add(key);
  const left = [], failed = [];
  try {
    let timer;
    const groups = await Promise.race([
      sock.groupFetchAllParticipating(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('group list timed out')), 20000); if (timer.unref) timer.unref(); }),
    ]).finally(() => clearTimeout(timer));
    if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return { error: 'invalid group list' };
    for (const gid of Object.keys(groups)) {
      // Recheck immediately before acting in case the owner rejoined while
      // the network fetch was in progress.
      if (!blocked(db, gid)) continue;
      try { await sock.groupLeave(gid); left.push(gid); }
      catch (e) { failed.push({ groupId: gid, error: String(e?.message || e) }); }
    }
    return { left, failed };
  } catch (e) { return { error: String(e?.message || e) }; }
  finally { inFlight.delete(key); }
}
module.exports = { isPrimaryOwner, blocked, mark, clear, reconcile };
