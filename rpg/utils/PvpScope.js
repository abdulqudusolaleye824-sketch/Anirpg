// ═══════════════════════════════════════════════════════════════
// PvP SCOPE — a duel lives ONLY in the GC it started in (owner, 12-02).
//
// A pvpBattle record carries chatId (the group the challenge was accepted
// in). In any other chat the duel does not exist: /attack, /skill, /ap and
// every PvP gate behave exactly as they do out of battle — the duellists
// meet again in their home GC. Nothing from the duel leaks elsewhere.
//
// Legacy records with no chatId (created before this update) are treated
// as visible everywhere so live fights are never frozen mid-battle.
// ═══════════════════════════════════════════════════════════════
'use strict';

function inPvpHere(player, chatId) {
  const b = player && player.pvpBattle;
  if (!b || !b.opponentId) return false;
  if (!b.chatId) return true;            // legacy record — keep old behaviour until the duel ends
  if (!chatId) return true;              // caller has no chat context (internal ticks) — keep old behaviour
  return b.chatId === chatId;
}

// Same check for the team-battle pair stored under the same object.
function teamBattleHere(player, chatId) {
  return inPvpHere(player, chatId);
}

module.exports = { inPvpHere, teamBattleHere };
