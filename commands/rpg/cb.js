'use strict';

const Perms = require('../../utils/permissions');
const GKM = require('../../rpg/dungeons/GateKeyManager');
const GR = require('../../rpg/dungeons/GateRaid');
const CombatReset = require('../../rpg/utils/CombatReset');

function jidOf(msg) {
  const c = msg?.message?.extendedTextMessage?.contextInfo || msg?.message?.imageMessage?.contextInfo || msg?.message?.videoMessage?.contextInfo || {};
  return c.mentionedJid?.[0] || c.participant || null;
}
function norm(j) { return GKM.normaliseJid(j); }
function findPlayer(db, jid) {
  if (!db?.users || !jid) return null;
  const bare = norm(jid);
  if (db.users[jid]) return { id: jid, player: db.users[jid] };
  const key = Object.keys(db.users).find(k => norm(k) === bare || norm(db.users[k]?.jid || db.users[k]?.id) === bare);
  return key ? { id: key, player: db.users[key] } : null;
}
function same(a, b) { return !!norm(a) && norm(a) === norm(b); }
function clearTeamBattle(targetId, db) {
  let cleared = false;
  try {
    const TP = require('../../rpg/utils/TeamPvp');
    for (const [id, battle] of TP._battles || []) {
      const members = [...(battle.A?.members || []), ...(battle.B?.members || [])];
      if (!members.some(j => same(j, targetId))) continue;
      battle.ended = true; battle.status = 'ended';
      for (const j of members) {
        const found = findPlayer(db, j);
        if (found?.player?.pvpBattle?.teamBattleId === id) found.player.pvpBattle = null;
      }
      TP._battles.delete(id);
      for (const [chatId, lobby] of TP._lobbies || []) if (lobby.battleId === id) TP._lobbies.delete(chatId);
      cleared = true;
    }
    for (const [chatId, lobby] of TP._lobbies || []) {
      const before = [...(lobby.A || []), ...(lobby.B || [])].length;
      lobby.A = (lobby.A || []).filter(j => !same(j, targetId));
      lobby.B = (lobby.B || []).filter(j => !same(j, targetId));
      if (lobby.leader && same(lobby.leader, targetId)) lobby.leader = lobby.A[0] || lobby.B[0] || null;
      if (before !== lobby.A.length + lobby.B.length) cleared = true;
      if (!lobby.A.length && !lobby.B.length) TP._lobbies.delete(chatId);
    }
  } catch (e) {}
  return cleared;
}
function clearPartyBattles(targetId, db) {
  let cleared = false;
  for (const [id, party] of Object.entries(db.parties || {})) {
    const members = party.members || [];
    const has = members.some(m => same(typeof m === 'object' ? (m.id || m.jid) : m, targetId));
    if (!has) continue;
    party.members = members.filter(m => !same(typeof m === 'object' ? (m.id || m.jid) : m, targetId));
    if (party.leader && same(party.leader, targetId)) party.leader = party.members[0]?.id || party.members[0] || null;
    if (db.partyBattles?.[id] || db.partyBattles?.[party.id]) {
      const battleId = db.partyBattles[id] ? id : party.id;
      const battle = db.partyBattles[battleId];
      if (battle) { battle.members = (battle.members || []).filter(m => !same(typeof m === 'object' ? (m.id || m.jid) : m, targetId)); battle.status = battle.members?.length ? battle.status : 'ended'; if (!battle.members?.length) delete db.partyBattles[battleId]; }
    }
    cleared = true;
  }
  return cleared;
}
function resetCooldownFields(p) {
  // Clear combat cooldown keys only; preserve unrelated timers such as aura farming.
  p.cooldowns = { ...(p.cooldowns || {}), pvp: 0, gate: 0, raid: 0, instance: 0, dungeon: 0, boss: 0 };
  p.attackCooldowns = {};
  p.skillCooldowns = {};
  p.lastSkillUse = {};
  p.battleCooldowns = {};
  if (p.skills && typeof p.skills === 'object' && !Array.isArray(p.skills)) p.skills.cooldowns = {};
  if (p.dungeon) p.dungeon.cooldownUntil = 0;
  if (p.boss) p.boss.cooldownUntil = 0;
}

module.exports = {
  name: 'cb',
  aliases: ['clearbattle'],
  description: 'MOD: clear a hunter’s battle state and cooldowns',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    if (!Perms.isBotMod(db, sender)) return sock.sendMessage(chatId, { text: '❌ MODS ONLY.' }, { quoted: msg });
    const targetJid = jidOf(msg) || args.find(a => /@/.test(a)) || null;
    if (!targetJid) return sock.sendMessage(chatId, { text: 'Usage: */cb @hunter* or reply to their message with */cb*.' }, { quoted: msg });
    if (Perms.isBotOwner(db, targetJid)) return sock.sendMessage(chatId, { text: '❌ Owners cannot be targeted.' }, { quoted: msg });
    const found = findPlayer(db, targetJid);
    if (!found) return sock.sendMessage(chatId, { text: '❌ That hunter is not registered.' }, { quoted: msg });
    const { id, player: p } = found;
    const report = [];
    const matches = (a, b) => same(a, b);

    // PvP, including reciprocal state and timed invites.
    let pvpCleared = false;
    if (p.pvpBattle) { p.pvpBattle = null; pvpCleared = true; }
    for (const other of Object.values(db.users || {})) {
      if (other && other !== p && other.pvpBattle && matches(other.pvpBattle.opponentId, id)) { other.pvpBattle = null; pvpCleared = true; }
    }
    if (pvpCleared) report.push('PvP state');
    for (const [key, c] of Object.entries(db.pendingChallenges || {})) {
      if (c && (matches(c.challenger || c.challengerId, id) || matches(c.target || c.targetId, id))) { delete db.pendingChallenges[key]; report.push('challenge'); }
    }
    if (clearTeamBattle(id, db)) report.push('team PvP');

    // Raid roster sweep includes live and persisted gates, including red gates.
    let raidCount = 0;
    try { raidCount = GR.evictFromAllRaids(id, db); } catch (e) {}
    if (raidCount) report.push(`gate/raid roster${raidCount === 1 ? '' : 's'} (${raidCount})`);

    // Instance, labyrinth, solo dungeon/boss and persisted profile switches.
    if (p.instance?.active) report.push('instance');
    if (p.labyrinth?.active) report.push('labyrinth');
    if (p.dungeon?.currentBattle) report.push('solo dungeon');
    if (p.boss?.currentBattle || p.currentBossBattle) report.push('boss');
    p.instance = null; p.labyrinth = null;
    if (p.dungeon) p.dungeon.currentBattle = null;
    if (p.boss) p.boss.currentBattle = null;
    p.currentBossBattle = null;
    if (clearPartyBattles(id, db)) report.push('party dungeon');
    p.inBattle = false; p.inGate = false; p.currentGateId = null; p.gateRaid = null;
    p.inDungeon = false; p.inBoss = false; p.inBossBattle = false;
    p.activeDungeon = null; p.activeBoss = null; p.battle = null;

    // One synchronous state mutation, one persistence call: no intermediate “half-cleared” profile.
    CombatReset.clearForBattle(p);
    resetCooldownFields(p);
    p._battleEnergyAt = 0; p._battleEnergyFrac = 0; p._battleEnergyPauseUntil = 0;
    saveDatabase();
    const label = p.name || id.split('@')[0];
    const details = report.length ? report.join(', ') : 'stale battle flags';
    try { await sock.sendMessage(chatId, { text: `✅ *${label}* is out of battle. Cleared: ${details}. All battle cooldowns reset; HP/energy were not changed.`, mentions: [id] }, { quoted: msg }); } catch (e) {}
  },
};
