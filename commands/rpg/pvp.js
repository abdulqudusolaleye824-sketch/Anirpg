// ═══════════════════════════════════════════════════════════════
// /pvp — Turn-by-Turn Unautomated PvP Battle System
//
// Commands:
//   /pvp challenge @user (or reply) — Issue challenge with chunky guide
//   /pvp accept                      — Accept pending challenge
//   /pvp reject / /pvp decline       — Reject pending challenge
//   /pvp attack [pattern_id]         — Choose attack / attack pattern
//   /pvp skill [name]                — Choose class skill
//   /pvp status                      — View current battle HP / state
//   /pvp surrender                   — Surrender match
//   /pvp rank                        — View ELO rank and record
// ═══════════════════════════════════════════════════════════════

'use strict';

const DB = require('../../rpg/utils/AttackPatternDB');
const _effMax = (pl) => { try { return require('../../rpg/utils/GearSystem').effectiveMaxHp(pl); } catch (e) { return (pl && pl.stats && pl.stats.maxHp) || 100; } }; // Push #87: gear/title HP is real HP
const Buttons = (()=>{ try { return require('../../utils/buttons'); } catch(e){ return null; } })();

function bare(jid) {
  return String(jid || '').split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
}

function getTargetJid(msg) {
  const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
  if (mentioned) return mentioned;
  const quotedParticipant = msg.message?.extendedTextMessage?.contextInfo?.participant;
  if (quotedParticipant) return quotedParticipant;
  return null;
}

function getClassName(player) {
  if (!player || !player.class) return 'No Class';
  if (typeof player.class === 'string') return player.class;
  if (typeof player.class === 'object') return player.class.name || 'No Class';
  return 'No Class';
}

function getPlayerName(player, fallback = 'Hunter') {
  if (!player) return fallback;
  return player.name || fallback;
}

const PVP_RANKS = [
  { name: 'Unranked',    emoji: '⚪', minElo: 0    },
  { name: 'Bronze',      emoji: '🥉', minElo: 800  },
  { name: 'Silver',      emoji: '🥈', minElo: 1000 },
  { name: 'Gold',        emoji: '🥇', minElo: 1200 },
  { name: 'Platinum',    emoji: '💠', minElo: 1400 },
  { name: 'Diamond',     emoji: '💎', minElo: 1600 },
  { name: 'Master',      emoji: '🏆', minElo: 1800 },
  { name: 'Grandmaster', emoji: '👑', minElo: 2000 },
  { name: 'Legend',      emoji: '🌟', minElo: 2200 },
];

function getPvpRank(elo) {
  const e = elo || 1000;
  let r = PVP_RANKS[0];
  for (const rank of PVP_RANKS) if (e >= rank.minElo) r = rank;
  return r;
}

module.exports = {
  name: 'pvp',
  aliases: ['duel', 'fight'],
  description: '⚔️ Challenge players to turn-by-turn unautomated PvP combat',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key?.remoteJid;
    let db = getDatabase();
    if (!db) db = {};
    if (!db.users) db.users = {};
    if (!db.pendingChallenges) db.pendingChallenges = {};
    const player = db.users?.[sender];

    if (!player) {
      return sock.sendMessage(chatId, { text: '❌ You need to register first!' }, { quoted: msg });
    }
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    let sub = (args[0] || 'help').toLowerCase();

    if (!db.pendingChallenges) db.pendingChallenges = {};

    // ── /pvp challenge @user or reply ────────────────────────────
    if (sub === 'challenge' || sub === 'duel') {
      const targetJid = getTargetJid(msg);
      if (!targetJid) {
        return sock.sendMessage(chatId, { text: '❌ Tag a user or reply to their message to challenge them!\nUsage: /pvp challenge @user' }, { quoted: msg });
      }

      if (bare(targetJid) === bare(sender)) {
        return sock.sendMessage(chatId, { text: '❌ You cannot challenge yourself!' }, { quoted: msg });
      }

      const opp = db.users?.[targetJid];
      if (!opp) {
        return sock.sendMessage(chatId, { text: '❌ That player is not registered!' }, { quoted: msg });
      }

      if (player.pvpBattle) {
        return sock.sendMessage(chatId, { text: '❌ You are already in an active PvP battle!' }, { quoted: msg });
      }

      if (opp.pvpBattle) {
        return sock.sendMessage(chatId, { text: '❌ That player is already in a battle!' }, { quoted: msg });
      }
      // Push #88f: no PvP while raiding / in a dungeon (either side).
      { const _bz = _busyElsewhere(player, db, chatId); if (_bz) return sock.sendMessage(chatId, { text: `❌ You are in a *${_bz}* right now — finish it (or leave) before duelling.` }, { quoted: msg });
        const _bo = _busyElsewhere(opp, db, chatId); if (_bo) return sock.sendMessage(chatId, { text: `❌ That player is in a *${_bo}* right now and can't be challenged.` }, { quoted: msg }); }

      db.pendingChallenges[targetJid] = { challengerId: sender, chatId, timestamp: Date.now() };
      try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(player, 'pvpChallenge', 1, sock, sender, chatId); } catch (e) {} // Push #102f: challenges count for the Arena Fighter quest
      saveDatabase();

      const challengerRank = getPvpRank(player.pvpElo);
      const targetRank = getPvpRank(opp.pvpElo);

      const guideText = [
        ...(pro ? [UI.PRO_BAR, `⚔️ *PVP CHALLENGE ISSUED!* 💎`, UI.PRO_BAR] : [`⚔️ *PVP CHALLENGE ISSUED!*`, UI.FREE_BAR]),
        `👤 *Challenger:* ${challengerRank.emoji} ${getPlayerName(player)} [${getClassName(player)} Lv.${player.level || 1}]`,
        `🎯 *Target:* ${targetRank.emoji} @${targetJid.split('@')[0]}`,
        ``,
        `📖 *HOW PVP COMBAT WORKS:*`,
        `• *Turn-by-Turn Resolution:* Both players pick a move each turn.`,
        `• *Speed Priority:* The faster player's move executes first.`,
        `• *Sequential Breakdown:* Damage and move explanations are delivered in sequential messages.`,
        `• *Commands:*`,
        `  - */attack* or */attack <pattern_id>* (e.g. /attack 734)`,
        `  - */skill* or class skill trigger command (e.g. /heal, /call, /rage)`,
        `• Combat continues turn by turn until a player's HP reaches 0!`,
        ``,
        `⏰ *60 seconds to respond!*`,
        `✅ */pvp accept* — Accept challenge`,
        `❌ */pvp reject* — Decline challenge`,
        ...(pro ? [FRAME, UI.PRO_MINI, `💎 *PRO SCOUT* — ELO ${player.pvpElo || 1000} (you) vs ${opp.pvpElo || 1000} (${targetRank.name})`] : [FRAME, UI.upsell()]),
      ].join('\n');

      // One-tap Accept / Reject (numbered-menu fallback happens inside).
      try {
        if (Buttons?.sendButtons) {
          await Buttons.sendButtons(sock, chatId, {
            text: guideText,
            mentions: [targetJid],
            buttons: Buttons.quickReplies([[`✅ Accept`, `/pvp accept`], [`❌ Reject`, `/pvp reject`]]),
          }, msg);
          return;
        }
      } catch (e) { console.error('pvp buttons send failed:', e.message); }
      return sock.sendMessage(chatId, { text: guideText, mentions: [targetJid] }, { quoted: msg });
    }

    // ── /pvp accept ──────────────────────────────────────────────
    if (sub === 'accept') {
      if (!db.pendingChallenges) db.pendingChallenges = {};
      const challenge = db.pendingChallenges[sender];
      if (!challenge) {
        return sock.sendMessage(chatId, { text: '❌ You have no pending PvP challenges.' }, { quoted: msg });
      }

      const challenger = db.users?.[challenge.challengerId];

      // Owner (12-02): a duel is bound to the GC the challenge was issued in.
      if (challenge.chatId && challenge.chatId !== chatId) {
        saveDatabase();
        return sock.sendMessage(chatId, { text: '❌ This challenge belongs to another group — it can only be accepted there.' }, { quoted: msg });
      }
      delete db.pendingChallenges[sender];

      if (!challenger) {
        saveDatabase();
        return sock.sendMessage(chatId, { text: '❌ Challenger is no longer available.' }, { quoted: msg });
      }

      let _inTeam = false; try { const TP = require('../../rpg/utils/TeamPvp'); _inTeam = !!(TP.battleOfPlayer(sender) || TP.battleOfPlayer(challenge.challengerId)); } catch (e) {} // Push #96: benched team fighters can't start side duels
      if (challenger.pvpBattle || player.pvpBattle || _inTeam) {
        saveDatabase();
        return sock.sendMessage(chatId, { text: '❌ One of the players is already in a battle!' }, { quoted: msg });
      }
      { const _bz = _busyElsewhere(player, db, chatId) || _busyElsewhere(challenger, db, chatId); if (_bz) { saveDatabase(); return sock.sendMessage(chatId, { text: `❌ Can't start — one of you is in a *${_bz}* right now.` }, { quoted: msg }); } }

      // Initialize battle state
      // Push #92b: nothing carries INTO a duel either — statuses, buffs,
      // transformation recoil and cooldowns from the last fight are wiped.
      try { const CR = require('../../rpg/utils/CombatReset'); CR.clearForBattle(challenger); CR.clearForBattle(player); } catch (e) {}
      const _arenaChat = challenge.chatId || chatId; // 12-02: duel bound to the challenge's GC
      challenger.pvpBattle = { opponentId: sender, turn: 1, pendingAction: null, chatId: _arenaChat };
      player.pvpBattle = { opponentId: challenge.challengerId, turn: 1, pendingAction: null, chatId: _arenaChat };

      saveDatabase();

      // Turn order uses EFFECTIVE speed: base + equipped gear + weapon.
      const _spdOf = (p, id) => { // Push #103a: same formula as the fight (gear + weapon + title + pet)
        let g = 0, t = 0, pet = 0;
        try { g = require('../../rpg/utils/GearSystem').getEquippedBonuses(p).speed || 0; } catch (e) {}
        try { t = require('../../rpg/utils/TitleSystem').getEquippedBoost(p).speed || 0; } catch (e) {}
        try { pet = require('../../rpg/utils/PetCombat').spdBonus(id) || 0; } catch (e) {}
        const raw=(p.stats?.speed||50)+g+(p.weapon?.speed||0)+t+pet;
        let pm={speed:0,formSpeed:1},sm={speedMod:1},tb=0;
        try{pm=require('../../rpg/utils/ClassPower').passiveMultipliers(p);}catch(e){}
        try{sm=require('../../rpg/utils/StatusEffectManager').getStatModifiers(p);}catch(e){}
        try{tb=require('../../rpg/utils/UnifiedCombat').tempBuffPct(p,'speed');}catch(e){}
        return raw*(1+(pm.speed||0)/100)*(pm.formSpeed||1)*(sm.speedMod||1)*Math.max(0.1,1+tb/100);
      };
      const p1Spd = _spdOf(challenger, challenge.challengerId);
      const p2Spd = _spdOf(player, sender);

      const cPro = UI.isPro(challenger);
      let _eff1 = null, _eff2 = null;
      try { const GE = require('../../rpg/utils/GearSystem'); _eff1 = GE.getEffectiveStats(challenger); _eff2 = GE.getEffectiveStats(player); } catch (e) {}
      const stats1 = [
        ...(cPro ? [UI.PRO_BAR, `⚔️ *FIGHTER 1 BATTLE STATS* 💎`, UI.PRO_BAR] : [`⚔️ *FIGHTER 1 BATTLE STATS*`, UI.FREE_BAR]),
        `👤 Name: *${getPlayerName(challenger)}*`,
        `🎭 Class: *${getClassName(challenger)}* (Lv.${challenger.level || 1})`,
        `⭐ ELO: ${challenger.pvpElo || 1000}`,
        `❤️ HP: ${challenger.stats?.hp || 100}/${_effMax(challenger)}`,
        `⚔️ ATK: ${_eff1 ? _eff1.atk : (challenger.stats?.atk || 10)} | 🛡️ DEF: ${_eff1 ? _eff1.def : (challenger.stats?.def || 5)}`,
        `⚡ Speed: ${p1Spd}`,
        cPro ? UI.PRO_BAR : UI.FREE_BAR,
      ].join('\n');

      const stats2 = [
        ...(pro ? [UI.PRO_BAR, `⚔️ *FIGHTER 2 BATTLE STATS* 💎`, UI.PRO_BAR] : [`⚔️ *FIGHTER 2 BATTLE STATS*`, UI.FREE_BAR]),
        `👤 Name: *${getPlayerName(player)}*`,
        `🎭 Class: *${getClassName(player)}* (Lv.${player.level || 1})`,
        `⭐ ELO: ${player.pvpElo || 1000}`,
        `❤️ HP: ${player.stats?.hp || 100}/${_effMax(player)}`,
        `⚔️ ATK: ${_eff2 ? _eff2.atk : (player.stats?.atk || 10)} | 🛡️ DEF: ${_eff2 ? _eff2.def : (player.stats?.def || 5)}`,
        `⚡ Speed: ${p2Spd}`,
        `${FRAME}`,
      ].join('\n');

      const __challengerPlayer = db.users?.[challenge.challengerId];
      const __senderPlayer = db.users?.[sender];
      const __challengerName = __challengerPlayer ? getPlayerName(__challengerPlayer) : challenge.challengerId.split('@')[0];
      const __senderName = __senderPlayer ? getPlayerName(__senderPlayer) : sender.split('@')[0];
            const startPrompt = [
        ...(pro ? [UI.PRO_BAR, `🎮 *PVP BATTLE STARTED — TURN 1* 💎`, UI.PRO_BAR] : [`🎮 *PVP BATTLE STARTED — TURN 1*`, UI.FREE_BAR]),
        `⚔️ ${__challengerName} vs ${__senderName} — select your move!`,
        ``,
        `📌 *YOUR MOVES:*`,
        `• /attack or /attack <pattern_id>`,
        `• /skill or /<classcmd> (e.g. /heal, /call, /rage)`,
        `${FRAME}`,
      ].join('\n');

      return sock.sendMessage(chatId, {
        sections: [
          { text: stats1, mentions: [challenge.challengerId] },
          { text: stats2, mentions: [sender] },
          { text: startPrompt, mentions: [challenge.challengerId, sender] },
        ]
      });
    }

    // ── /pvp reject / /pvp decline ───────────────────────────────
    if (sub === 'reject' || sub === 'decline') {
      if (!db.pendingChallenges) db.pendingChallenges = {};
      const challenge = db.pendingChallenges[sender];
      if (!challenge) {
        return sock.sendMessage(chatId, { text: '❌ No pending challenge to decline.' }, { quoted: msg });
      }

      delete db.pendingChallenges[sender];
      saveDatabase();

      return sock.sendMessage(chatId, {
        text: `❌ *${getPlayerName(player)}* declined the PvP challenge.`
      }, { quoted: msg });
    }

    // ── /pvp status ──────────────────────────────────────────────
    if (sub === 'status') {
      if (!require('../../rpg/utils/PvpScope').inPvpHere(player, chatId)) {
        return sock.sendMessage(chatId, { text: '❌ You are not in an active PvP battle here.' }, { quoted: msg });
      }

      const opp = db.users?.[player.pvpBattle.opponentId];
      const turn = player.pvpBattle.turn || 1;
      const locked = player.pvpBattle.pendingAction ? '✅ Move locked in' : '⏳ Awaiting move';

      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `⚔️ *PVP BATTLE STATUS — TURN ${turn}* 💎`, UI.PRO_BAR] : [`⚔️ *PVP BATTLE STATUS — TURN ${turn}*`, UI.FREE_BAR]),
          `📌 Your Move: *${locked}*`,
          ``,
          `👤 *${getPlayerName(player)}*: ${player.stats?.hp || 0}/${_effMax(player)} ❤️`,
          `👤 *${getPlayerName(opp, 'Opponent')}*: ${opp?.stats?.hp || 0}/${_effMax(opp)} ❤️`,
          ...(pro ? [FRAME, UI.PRO_MINI, `💎 *PRO READ* — you ${Math.round(100 * (player.stats?.hp || 0) / (_effMax(player)))}% · foe ${Math.round(100 * (opp?.stats?.hp || 0) / (_effMax(opp)))}%`] : [FRAME, UI.upsell()]),
        ].join('\n'),
      }, { quoted: msg });
    }

    // ── /pvp surrender ───────────────────────────────────────────
    if (sub === 'surrender' || sub === 'forfeit') {
      if (!require('../../rpg/utils/PvpScope').inPvpHere(player, chatId)) {
        return sock.sendMessage(chatId, { text: '❌ You are not in an active PvP battle here.' }, { quoted: msg });
      }

      const oppId = player.pvpBattle.opponentId;
      const opp = db.users?.[oppId];
      // Push #96: surrendering inside a TEAM battle only knocks YOU out — your bench fights on.
      if (player.pvpBattle.teamBattleId && opp) {
        await sock.sendMessage(chatId, { text: `🏳️ *${getPlayerName(player)}* surrenders the bout to *${getPlayerName(opp)}*!` }, { quoted: msg });
        return require('../../rpg/utils/TeamPvp').onKnockout(sock, chatId, opp, player, oppId, sender, db, saveDatabase, '');
      }

      player.pvpBattle = null;
      if (opp) opp.pvpBattle = null;
      _pvpCleanup(player); _pvpCleanup(opp);
      try { const RM = require('../../rpg/utils/RegenManager'); RM.endCombat(player); if (opp) RM.endCombat(opp); } catch (e) {}

      // Push #87: a surrender IS a win for the opponent — record + weekly tracking
      // (this path used to skip pvpWins/streak/weekly entirely).
      if (opp) {
        opp.pvpWins = (opp.pvpWins || 0) + 1;
        player.pvpLosses = (player.pvpLosses || 0) + 1;
        opp.pvpStreak = (opp.pvpStreak || 0) + 1;
        player.pvpStreak = 0;
        try {
          const WK = require('./weekly');
          WK.trackWeeklyProgress(opp, 'pvp_win', 1);
          const wc = WK.getPlayerWeekly(opp);
          for (const c of WK.getThisWeeksChallenges()) if (c.type === 'pvp_streak' && !wc.claimed.includes(c.id)) wc.progress[c.id] = Math.min(c.target, Math.max(wc.progress[c.id] || 0, opp.pvpStreak));
          const lc = WK.getPlayerWeekly(player);
          for (const c of WK.getThisWeeksChallenges()) if (c.type === 'pvp_streak' && !lc.claimed.includes(c.id) && (lc.progress[c.id] || 0) < c.target) lc.progress[c.id] = 0;
        } catch (e) {}
      }

      saveDatabase();

      return sock.sendMessage(chatId, {
        text: `🏳️ *${getPlayerName(player)}* surrendered! *${getPlayerName(opp, 'Opponent')}* wins the match!`
      }, { quoted: msg });
    }

    // ── /pvp rank ────────────────────────────────────────────────
    if (sub === 'rank') {
      const elo = player.pvpElo || 1000;
      const rank = getPvpRank(elo);
      const w = player.pvpWins || 0, l = player.pvpLosses || 0;
      const wr = (w + l) ? Math.round(100 * w / (w + l)) : 0;
      const text = UI.card(player, {
        icon: rank.emoji, title: 'PVP RANK & STATS',
        lines: [
          `👤 Hunter: *${getPlayerName(player)}*`,
          `⭐ ELO Rating: *${elo}* (${rank.name})`,
          `📊 Record: ✅ ${w} Wins | ❌ ${l} Losses`,
          `🔥 Win Streak: ${player.pvpStreak || 0}`,
        ],
        proLines: [`💎 *PRO ARENA* — win rate *${wr}%* across ${w + l} bouts`],
        tip: '/pvp challenge @user to climb',
      });
      return sock.sendMessage(chatId, { text }, { quoted: msg });
    }

    // ── IN-BATTLE ACTION SUBMISSION ──────────────────────────────
    if (sub === 'attack' || sub === 'skill') {
      sock = require('../../rpg/utils/PacedSock').paced(sock); // Push #103b/#103f: 2 s between combat messages
      if (!require('../../rpg/utils/PvpScope').inPvpHere(player, chatId)) {
        return sock.sendMessage(chatId, { text: '❌ You are not in a PvP battle here! Challenge someone with /pvp challenge @user' }, { quoted: msg });
      }

      const battle = player.pvpBattle;
      if (battle.pendingAction) {
        return sock.sendMessage(chatId, { text: '⚠️ You have already locked in your move for this turn! Waiting for your opponent...' }, { quoted: msg });
      }

      const oppId = battle.opponentId;
      const opp = db.users?.[oppId];

      if (!opp || !opp.pvpBattle) {
        player.pvpBattle = null;
        saveDatabase();
        return sock.sendMessage(chatId, { text: '❌ Opponent is no longer in battle. Battle ended.' }, { quoted: msg });
      }

      // Push #88x: a BERSERK hunter does not choose — the beast picks the move.
      let _berserkNote = '';
      try {
        const TFp = require('../../rpg/utils/Transformation');
        if (TFp.isBerserk(player)) {
          const pk = TFp.berserkPick(player);
          args = pk.kind === 'skill' ? ['skill', ...String(pk.name).split(' ')] : ['attack', ...(pk.patternId ? [String(pk.patternId)] : [])];
          sub = args[0];
          _berserkNote = `😈 *${player.name}* is BERSERK — the beast chose *${pk.kind === 'skill' ? pk.name : (pk.patternId ? 'Attack Pattern #' + pk.patternId : 'a wild strike')}*!`;
          try { await sock.sendMessage(chatId, { text: _berserkNote }); } catch (e) {}
        }
      } catch (e) {}
      if (sub === 'skill') { const check = require('../../rpg/utils/SkillCatalog').resolveCastSkill(player, args.slice(1).join(' ') || args[1] || '', { allowLibrary: true }); if (check.passive) return sock.sendMessage(chatId, { text: check.error }, { quoted: msg }); }
      // Validate pattern choice: must be owned AND equipped (no free legendaries)
      if (sub === 'attack' && args[1] != null && String(args[1]).trim() !== '') {
        const _pid = parseInt(args[1]);
        if (isNaN(_pid) || _pid < 1 || _pid > 750) {
          return sock.sendMessage(chatId, { text: '❌ Invalid pattern! Usage: /attack <pattern_id 1-750>\nOr plain /attack for a basic strike.' }, { quoted: msg });
        }
        const _owned = player.attackPatterns?.owned || [];
        const _equipped = player.attackPatterns?.equipped || [];
        if (!_owned.includes(_pid)) {
          return sock.sendMessage(chatId, { text: `❌ You don't own Attack #${_pid}!\nAcquire it first: /attacks shop` }, { quoted: msg });
        }
        if (!_equipped.includes(_pid)) {
          return sock.sendMessage(chatId, { text: `❌ Attack #${_pid} is not equipped!\nEquip it first: /attacks equip ${_pid}` }, { quoted: msg });
        }
        // Push #88d: a pattern still on cooldown is REFUSED at lock-in (pick another) —
        // it used to be accepted and then silently "skipped" at resolution.
        const _pcd = UC.isOnCooldown(player, _pid);
        if (_pcd.onCd) {
          return sock.sendMessage(chatId, { text: `⏳ Attack #${_pid} is still on cooldown — ${UC.formatCd(_pcd.remaining)} left.\nPick another equipped pattern, a /skill, or plain /attack for a basic strike. Your turn is NOT locked.` }, { quoted: msg });
        }
      }
      // Push #88d: a FROZEN / STUNNED / PARALYZED hunter cannot lock a move — the
      // turn auto-skips (opponent still acts). No energy, no cooldown spent.
      {
        const _fxL = UC.canAct(player);
        let _zenkaiAct = false; try { _zenkaiAct = /saiyan\s+zenkai\s+surge/i.test(String(args.slice(1).join(' '))); } catch (e) {} // DJO revamp
        if (!_fxL.canAct && !_zenkaiAct) {
          const _lbl = { frozen: '❄️ FROZEN', stunned: '💫 STUNNED', paralyzed: '🔱 PARALYZED', feared: '😱 FEARED' }[_fxL.reason] || '💫 STUNNED';
          battle.pendingAction = { type: 'attack', arg: null, _skip: true, _cc: _fxL.reason };
          saveDatabase();
          await sock.sendMessage(chatId, { text: `${_lbl} — *${player.name}* cannot move this turn! Turn auto-skipped.` }, { quoted: msg });
          const _oppB = opp.pvpBattle;
          if (_oppB && _oppB.pendingAction) { try { await resolveTurn(sock, chatId, player, opp, db, saveDatabase, getDatabase); } catch (e) { console.error('[pvp] cc resolve:', e.message); } }
          return;
        }
      }

      // Skills are validated HERE (at lock-in), spend energy, and respect
      // cooldowns — Push #54. Before this, /pvp accepted any string as a skill
      // name and resolveTurn() manufactured a fake 1.5x move for it: no
      // lookup, no cost, no status effects, and the generic "class-bound
      // skill" text instead of the skill's own description.
      let _lockedSkill = null;
      if (sub === 'skill') {
        const SCv = require('../../rpg/utils/SkillCatalog');
        const _res = SCv.resolveCastSkill(player, args.slice(1).join(' ') || args[1] || '', { allowLibrary: true });
        if (!_res.ok) {
          return sock.sendMessage(chatId, { text: `❌ ${_res.error}\n\n${player.energyColor || '💙'} Energy: ${player.stats?.energy || 0}/${player.stats?.maxEnergy || 0}` }, { quoted: msg });
        }
        const _entry = _res.entry || _res.skill;
        const _genkiRelease = _entry.saiyanEffect === 'genkiBomb' && !!player.saiyanCharging; // DJO revamp: next cast releases (turn-based)
        const _cost = _genkiRelease ? 0 : SCv.effectiveCost(_entry, player);
        if ((player.stats?.energy || 0) < _cost) {
          return sock.sendMessage(chatId, { text: `❌ Not enough ${player.energyType || 'energy'} for *${_entry.name}*!\nNeed ${_cost}, you have ${player.stats?.energy || 0}.\n💡 It refills out of battle only (${require('../../rpg/utils/RegenManager').getEnergyRegenRate(player.awakenRank || 'E')}/s at ${player.awakenRank || 'E'}-Rank).` }, { quoted: msg });
        }
        const _cd = _genkiRelease ? {ready:true} : SCv.onCooldown(player, _entry);
        if (!_cd.ready) {
          return sock.sendMessage(chatId, { text: `⏳ *${_entry.name}* is on cooldown — ${Math.ceil(_cd.msLeft / 1000)}s left.\nUse /skill to see what is ready, or /attack for a basic strike.` }, { quoted: msg });
        }
        { const _hg = require('../../rpg/utils/ClassSnippets').healGate(player, _entry); if (!_hg.ok) return sock.sendMessage(chatId, { text: `❌ ${_hg.error}` }, { quoted: msg }); } // Push #103b
        player.stats.energy = Math.max(0, (player.stats?.energy || 0) - _cost);
        if (!_genkiRelease) SCv.setCooldown(player, _entry);
        try { require('../../rpg/utils/ClassSnippets').noteHeal(player, _entry); } catch (e) {}
        try { const _RM = require('../../rpg/utils/RegenManager'); _RM.markCombatAction(player); _RM.raidTurnEnergy(player); } catch (e) {} // Push #103f
        _lockedSkill = { name: _entry.name, level: _res.skill.level || 1 };
        // Fix (10-30, BUG-221/240): support skills are INSTANT and free of turn cost — one per turn.
        const _isSup = _entry.type === 'heal' || _entry.type === 'buff' || ((_entry.healingPct || 0) > 0 && !(_entry.damagePct > 100));
        if (_isSup) {
          if (false && battle.supportTurn === (battle.turn || 1)) { /* 10-30 (owner): no per-turn limit — energy + cooldowns are the only brakes */ player.stats.energy += _cost; try { SCv.clearCooldown && SCv.clearCooldown(player, _entry); } catch (e) {} return sock.sendMessage(chatId, { text: `❌ One support cast per turn — lock in your attack now (/pvp attack or a damaging skill).` }, { quoted: msg }); }
          battle.supportTurn = battle.turn || 1;
          let _ent2 = { ...(_res.entry || _res.skill), level: _res.skill.level || 1 };
          let _tfLine = null;
          try { const _SS = require('../../rpg/utils/SaiyanSystem');
            if (_SS.isSaiyan(player)) {
              _ent2 = _SS.prepareSkillEntry(_ent2, player);
              if (_ent2.saiyanEffect === 'transformForm') { const _tr = _SS.cast(player, _ent2.formName || _ent2.name); _tfLine = _tr.ok ? _SS.transformationLine(_tr.form, player.name) : `❌ ${_tr.error}`; }
              else _SS.noteSkillCast(player, _ent2);
            }
          } catch (e) {}
          if (_tfLine) { saveDatabase(); return sock.sendMessage(chatId, { text: [`✨ *${player.name}* ascends — instant, no turn spent.`, _tfLine, ``, `⚡ −${_cost} energy · now lock in your move: /pvp attack or /pvp skill <damaging skill>`].join('\n'), mentions: [sender] }, { quoted: msg }); }
          const _mv = applyPvpSupport(_ent2, player, SCv.levelBonus(_ent2), SCv, opp);
          saveDatabase();
          const _lines = [`✨ *${player.name}* casts *${_entry.name}* — instant, no turn spent.`, ...(_mv._supportLines || []), ``, `⚡ −${_cost} energy · now lock in your move: /pvp attack or /pvp skill <damaging skill>`];
          return sock.sendMessage(chatId, { text: _lines.join('\n'), mentions: [sender] }, { quoted: msg });
        }
      }

      // Lock in player's action
      battle.pendingAction = {
        type: sub,
        arg: args[1] || null,
        skillName: sub === 'skill' ? (_lockedSkill?.name || args.slice(1).join(' ')) : null,
        skillLevel: _lockedSkill?.level || null,
        patternId: sub === 'attack' ? args[1] : null,
      };

      saveDatabase();

      // Check if opponent has also locked in move
      if (opp.pvpBattle.pendingAction) {
        return resolveTurn(sock, chatId, player, opp, db, saveDatabase);
      } else {
        battle.turnExpiresAt = Date.now() + 20000;
        const curTurn = battle.turn || 1;
        const meId = sender;
        const myName = getPlayerName(player, 'Hunter');
        const _lockDeadline = Date.now() + 20000;
        const _lockTimer = async () => {
          try {
            const me = db.users?.[meId];
            const them = db.users?.[oppId];
            if (!me?.pvpBattle || !them?.pvpBattle) return;
            if (me.pvpBattle.turn !== curTurn || them.pvpBattle.turn !== curTurn) return;
            if (them.pvpBattle.pendingAction) return; // opponent locked in time
            if (!me.pvpBattle.pendingAction) return; // i was cleared?
            // Push #92c: the bot can't hear the opponent (deaf socket / Bad MAC) → the clock waits, nobody is skipped.
            if (!_pvpCanHear(chatId, [oppId]) && Date.now() < _lockDeadline + PVP_DEAF_GRACE_MS) { me.pvpBattle.turnExpiresAt = Date.now() + 5000; return setTimeout(_lockTimer, 5000); }
            // Opponent timed out — auto-resolve with opponent skipped
            // Create a dummy skipped action for opponent
            them.pvpBattle.pendingAction = { type: 'attack', arg: null, _timedOut: true, _skip: true };
            await resolveTurn(sock, chatId, me, them, db, saveDatabase);
          } catch(e) {}
        };
        setTimeout(_lockTimer, 20000);
        return sock.sendMessage(chatId, {
          text: `✅ *Move locked in!* Waiting for *@${oppId.split('@')[0]}* to choose their move... ⏳ 20s to lock or turn will be skipped.`,
          mentions: [oppId],
        }, { quoted: msg });
      }
    }

    // ── Default Help ─────────────────────────────────────────────
    const helpText = UI.card(player, {
      icon: '⚔️', title: 'PVP BATTLE SYSTEM',
      lines: [
        `Turn-by-Turn Unautomated Duels`,
        ``,
        `📌 *COMMANDS:*`,
        `/pvp challenge @user — Issue challenge (or reply)`,
        `/pvp accept · /pvp reject`,
        `/attack [pattern_id] — Attack in battle`,
        `/skill [name] — Use skill in battle`,
        `/pvp status · /pvp surrender · /pvp rank`,
      ],
      proLines: [`💎 *PRO ARENA* — *${player.pvpWins || 0}W–${player.pvpLosses || 0}L* · ELO *${player.pvpElo || 1000}*`],
      tip: 'Speed strikes first — stack it',
    });
    return sock.sendMessage(chatId, { text: helpText }, { quoted: msg });
  }
};

// ── Turn Resolution Engine — Unified + Cooldown + Slow Drop ────────────────────────────────────────
const UC = require('../../rpg/utils/UnifiedCombat');
const BarSystemPVP = require('../../rpg/utils/BarSystem');
const AttackDBPVP = require('../../rpg/utils/AttackPatternDB');
const UI = require('../../rpg/utils/UI');
// Shared duel display: deluxe frame if EITHER duelist is Pro.
function pvpFrame(p1, p2) {
  try { return (UI.isPro(p1) || UI.isPro(p2)) ? UI.PRO_BAR : UI.FREE_BAR; }
  catch (e) { return UI.FREE_BAR; }
}


// Fix (10-30, BUG-221/240): support casts (heal / buff / transformation / cleanse / shield) resolve the moment they are
// sent — they no longer wait for the opponent and no longer spend the duelist's turn. Shared by the instant path
// (command handler) and the legacy in-turn path. Returns the move descriptor used by resolveTurn.
function applyPvpSupport(entry, player, _b, SCm, opponent) {
        const _sl = [];
  try { const SS=require('../../rpg/utils/SaiyanSystem'); if(SS.isSaiyan(player)) { entry=SS.prepareSkillEntry(entry,player); if(entry.saiyanEffect==='transformForm') { const tr=SS.cast(player,entry.formName||entry.name); _sl.push(tr.ok ? SS.transformationLine(tr.form,player.name) : `❌ ${tr.error}`); } else SS.noteSkillCast(player,entry); } } catch(e) {}
  if (entry.type === 'heal' || (entry.healingPct || 0) > 0) {
    let _hr=1;try{_hr=require('../../rpg/utils/CrimsonEmpressSystem').healReceivedMult(player);}catch(e){}
    const amt = Math.floor(_effMax(player) * ((entry.healingPct || 20) / 100) * (_b.healMult || 1) * _hr);
    const before = player.stats.hp || 0;
    player.stats.hp = Math.min(_effMax(player), before + amt);
    _sl.push(`💚 *${player.name}* +${player.stats.hp - before} HP → ${player.stats.hp}/${_effMax(player)}`);
  }
  const _txt = String(entry.effect || '').toLowerCase();
  if (/remov|clear|cleanse|purif/.test(_txt) && Array.isArray(player.statusEffects) && player.statusEffects.length) { const n = player.statusEffects.length; player.statusEffects = []; _sl.push(`✨ *${player.name}* cleansed (${n} effect${n === 1 ? '' : 's'})`); }
  // Push #88w: Monster-class transformations (×5/×10/×15 all stats) work in duels too.
  try { const TF = require('../../rpg/utils/Transformation'); if (TF.isTransformSkill(entry)) { const _tr = TF.cast(player, entry); _sl.push(...(_tr.ok ? _tr.lines : [`❌ ${_tr.error}`])); } } catch (e) {}
  try { const target=opponent||player; for (const n of UC.applyMoveBuffs({ name: entry.name, buffs: entry.buffs || [], debuffs: entry.debuffs || [], selfDebuffs: entry.selfDebuffs || [] }, player, target)) _sl.push(n); } catch (e) {}
  try { const _sf = SCm.applySupportFields(entry, player, player, { name: player.name }); _sl.push(..._sf.lines); } catch (e) {}
  const _sh = !entry.shieldPct && _txt.match(/shield[^.]*?(\d+)%/);
  if (_sh) { const amt = Math.floor(_effMax(player) * parseInt(_sh[1], 10) / 100); player.tempBuffs = player.tempBuffs || {}; player.tempBuffs.shield = { amount: amt, duration: 4 }; _sl.push(`🛡️ *${player.name}* shielded for ${amt} HP`); }
  return { id: 0, name: entry.name, _support: true, _supportLines: _sl, isHeal: entry.type === 'heal' || (entry.healingPct || 0) > 0,
       description: entry.description, effectText: entry.effect, dmgMult: 0, buffs: [], debuffs: [], statuses: [],
       energyCost: SCm ? SCm.effectiveCost(entry, player) : 0, cooldownMs: SCm ? SCm.cooldownMs(entry) : 15000, cooldownSec: entry.cooldown || 2 };
  }

async function resolveTurn(sock, chatId, p1, p2, db, saveDatabase) {
  const FRAME = pvpFrame(p1, p2);
  if (!db) db = {};
  if (!db.users) db.users = {};
  // Resolve jids for mentions — try to find keys in db.users
  let id1 = null, id2 = null;
  for (const [k,v] of Object.entries(db.users)) {
    if (v === p1) id1 = k;
    if (v === p2) id2 = k;
  }
  // fallback to stored opponentId / pending
  if (!id1 || !String(id1).includes('@')) {
    if (p1.pvpBattle?.opponentId) id1 = p2.pvpBattle?.opponentId ? Object.keys(db.users).find(k=>db.users[k]===p1) || p1.pvpBattle.opponentId : id1;
  }
  if (!id2 || !String(id2).includes('@')) {
    if (p2.pvpBattle?.opponentId) id2 = p1.pvpBattle?.opponentId ? Object.keys(db.users).find(k=>db.users[k]===p2) || p2.pvpBattle.opponentId : id2;
  }
  if (!id1) id1 = p1.jid || p1.id || 'unknown@s.whatsapp.net';
  if (!id2) id2 = p2.jid || p2.id || 'unknown@s.whatsapp.net';
  if (!String(id1).includes('@')) id1 = String(id1) + '@s.whatsapp.net';
  if (!String(id2).includes('@')) id2 = String(id2) + '@s.whatsapp.net';

  const battle1 = p1.pvpBattle;
  const battle2 = p2.pvpBattle;
  const turnNum = (battle1?.turn || battle2?.turn || 1);

  function buildMove(player, act) {
    if (!act) return null;
    if (act.type === 'attack') {
      const pid = parseInt(act.patternId || act.arg);
      if (!isNaN(pid) && pid >= 1 && pid <= 750) {
        // Safety net (lock-in already validated): unowned/unequipped → basic strike
        const _o = player.attackPatterns?.owned || [];
        const _e = player.attackPatterns?.equipped || [];
        if (_o.includes(pid) && _e.includes(pid)) {
          const atk = AttackDBPVP.generateAttack(pid);
          if (atk) return atk;
        }
      }
      return UC.basicStrike();
    }
    if (act.type === 'skill') {
      const skillName = act.skillName || act.arg || 'Skill';
      // Build the move FROM THE SKILL, not from a hardcoded template: its own
      // damage multiplier, its own lore (shown exactly like an attack pattern
      // description), and the status effects its description promises.
      let SCm = null, entry = null;
      try {
        SCm = require('../../rpg/utils/SkillCatalog');
        const r = SCm.resolveCastSkill(player, skillName, { allowLibrary: true });
        if (r.ok) entry = r.entry || SCm.buildRoster(player).find(e => e.name === r.skill.name);
        if (entry && act.skillLevel) entry = { ...entry, level: act.skillLevel };
      } catch (e) {}
      if (entry && require('../../rpg/utils/SaiyanSystem').isSaiyan(player)) {
        const SS=require('../../rpg/utils/SaiyanSystem'); entry=SS.prepareSkillEntry(entry,player);
        if(entry.saiyanEffect==='genkiBomb') {
          const ready=!!player.saiyanCharging; // DJO revamp: turn-based charge
          SS.noteSkillCast(player,entry);
          if(!ready) return {name:entry.name,flavour:'Charging',description:'Charges the Genki Bomb for one turn',dmgMult:0,atkMult:1,defMult:1,speedMult:1,critMult:1,accuracy:100,isSkill:true,saiyanChargeOnly:true,saiyanEffect:'genkiBomb',energyCost:0,cooldownMs:0,cooldownSec:0};
        } else SS.noteSkillCast(player,entry);
      }
      if (!entry) {
        // Grandfathered / unknown name: strike instead of inventing damage.
        return { ...UC.basicStrike(), name: 'Improvised Strike', flavour: 'No technique behind it',
                 description: 'Your chosen skill is not in your unlocked ladder, so the duel falls back to a basic strike. Run /skill to see what you can actually cast.' };
      }
      const _b = SCm ? SCm.levelBonus(entry) : { dmgMult: 1 };
      const pct = (entry.damagePct || 100) / 100;
      const st0 = (entry.statuses || [])[0] || null;
      // Heal/support skills: apply the restore to the caster now and let the
      // strike land at reduced force (the duel has no separate heal phase).
      let healNote = '';
      // Push #88b: exact %-HP drains / self-costs stated in the skill text (opponent = other duelist).
      try {
        const _opp = player === p1 ? p2 : p1;
        const _x = SCm.applyHpPercents(entry, player, _opp);
        if (_x.lines.length) healNote += ' ' + _x.lines.join(' ');
        // Push #94: hybrid strikes keep their support promises (immunity/shield/regen/reflect/cleanse on self).
        if (!(entry.type === 'heal' || entry.type === 'buff')) { const _sf = SCm.applySupportFields(entry, player, player, { name: player.name }); if (_sf.lines.length) healNote += ' ' + _sf.lines.join(' '); }
      } catch (e) {}
      // Push #88f: heal / buff skills are SUPPORT casts in the duel too — they
      // heal / buff / cleanse the caster and deal NO damage (same as dungeons).
      // A debuff that also deals damage (Imperial Mark, Imperial Suppression, Decree…) is a STRIKE,
      // not an instant support cast — otherwise its damage would be silently dropped in duels.
      const _isSupport = entry.type === 'heal' || entry.type === 'buff' || (entry.type === 'debuff' && !(Number(entry.damagePct) > 0)) || ((entry.healingPct || 0) > 0 && !(entry.damagePct > 100));
      if (_isSupport && player.stats) return applyPvpSupport(entry, player, _b, SCm, player === p1 ? p2 : p1);
      // Push #76: buffs/debuffs/statuses ride on the move; UnifiedCombat.playTurn applies them.
      return {
        buffs: entry.buffs || [], debuffs: entry.debuffs || [], statuses: entry.statuses || [], lifestealPct: entry.lifestealPct || 0, // Push #96h-z20
        isSkill: true, // Push #102f: Magic Power scaling in UnifiedCombat
        armorPen: Number(entry.armorPen) || 0, crimsonEffect:entry.crimsonEffect||null, crimsonContract:entry.crimsonContract||null, immunityPierce:!!entry.immunityPierce, saiyanEffect: entry.saiyanEffect || null, executeBelowPct: entry.executeBelowPct || null, saiyanChargeOnly: false, // Saiyan mechanics + defense penetration
        id: 0,
        rank: pct >= 3 ? 'S' : pct >= 2.4 ? 'A' : pct >= 1.8 ? 'B' : pct >= 1.2 ? 'C' : 'D',
        name: entry.name,
        flavour: `${entry.className || 'Class'} technique`,
        description: `${entry.description}${healNote}`,
        effectText: entry.effect,
        animation: entry.animation,
        dmgMult: Math.max(0.25, +(pct * _b.dmgMult).toFixed(2)),
        atkMult: 1.1,
        defMult: 1.05,
        speedMult: 1.05,
        critMult: 1.5 + Math.min(0.6, pct * 0.1),
        accuracy: 90,
        effect: st0 ? { type: st0.type, chance: st0.chance ?? 60, duration: st0.duration || 2 } : null,
        energyCost: SCm ? SCm.effectiveCost(entry, player) : 0,
        cooldownMs: SCm ? SCm.cooldownMs(entry) : 15000,
        cooldownSec: entry.cooldown || 2,
      };
    }
    return UC.basicStrike();
  }

  // Silenced fighters cannot channel skills — downgrade to a basic strike (noted on their segment)
  try {
    const _SEMs = require('../../rpg/utils/StatusEffectManager');
    if (battle1?.pendingAction?.type === 'skill' && _SEMs.isSilenced(p1)) battle1.pendingAction = { type: 'attack', arg: null, _silenced: true };
    if (battle2?.pendingAction?.type === 'skill' && _SEMs.isSilenced(p2)) battle2.pendingAction = { type: 'attack', arg: null, _silenced: true };
  } catch(e){}
  const m1 = buildMove(p1, battle1?.pendingAction);
  const m2 = buildMove(p2, battle2?.pendingAction);
  const name1 = getPlayerName(p1, 'Hunter');
  const name2 = getPlayerName(p2, 'Hunter');

  const act1 = battle1?.pendingAction;
  const act2 = battle2?.pendingAction;
  const _zenkai1 = !!(act1 && /saiyan\s+zenkai\s+surge/i.test(String(act1.skillName || act1.arg || act1.name || ''))); // DJO revamp
  const _zenkai2 = !!(act2 && /saiyan\s+zenkai\s+surge/i.test(String(act2.skillName || act2.arg || act2.name || ''))); // DJO revamp
  const _fx1 = UC.canAct(p1);
  const _fx2 = UC.canAct(p2);
  const cd1 = m1 && m1.id ? UC.isOnCooldown(p1, m1.id) : { onCd: false };
  const cd2 = m2 && m2.id ? UC.isOnCooldown(p2, m2.id) : { onCd: false };

  let res1 = null, res2 = null;
  let p1Skipped = false, p2Skipped = false;
  let skipMsg1 = '', skipMsg2 = '';

  if (act1 && (act1._skip || act1._timedOut)) {
    p1Skipped = true;
    skipMsg1 = act1._cc ? `${({ frozen: '❄️', stunned: '💫', paralyzed: '🔱', feared: '😱' })[act1._cc] || '💫'} *${name1} is ${String(act1._cc).toUpperCase()} and cannot move!* Turn skipped.` : `⏳ *${name1}'s attack failed — no move locked in 20s. Turn skipped (0 dmg, status -1).`;
    res1 = { damage: 0, missed: false, crit: false, effective: 'skipped', _skipped: true };
  } else if (!_fx1.canAct && !_zenkai1) {
    p1Skipped = true;
    { const _m1 = { frozen: ['❄️', 'FROZEN solid'], stunned: ['💫', 'STUNNED'], paralyzed: ['🔱', 'PARALYZED'], feared: ['😱', 'FEARED'] };
      const [_e1, _w1] = _m1[_fx1.reason] || ['💫', 'STUNNED'];
      skipMsg1 = `${_e1} *${name1} is ${_w1} and cannot move!* Turn skipped (0 dmg, status -1).`; }
    res1 = { damage: 0, missed: false, crit: false, effective: 'skipped', _skipped: true };
  } else if (cd1.onCd) {
    p1Skipped = true;
    skipMsg1 = `⏳ *${name1}'s attack failed — still on cooldown* ${UC.formatCd(cd1.remaining)} remaining. Turn skipped (0 dmg, status -1).`;
    res1 = { damage: 0, missed: false, crit: false, effective: 'skipped', _skipped: true };
  }
  if (act2 && (act2._skip || act2._timedOut)) {
    p2Skipped = true;
    skipMsg2 = act2._cc ? `${({ frozen: '❄️', stunned: '💫', paralyzed: '🔱', feared: '😱' })[act2._cc] || '💫'} *${name2} is ${String(act2._cc).toUpperCase()} and cannot move!* Turn skipped.` : `⏳ *${name2}'s attack failed — no move locked in 20s. Turn skipped (0 dmg, status -1).`;
    res2 = { damage: 0, missed: false, crit: false, effective: 'skipped', _skipped: true };
  } else if (!_fx2.canAct && !_zenkai2) {
    p2Skipped = true;
    { const _m2 = { frozen: ['❄️', 'FROZEN solid'], stunned: ['💫', 'STUNNED'], paralyzed: ['🔱', 'PARALYZED'], feared: ['😱', 'FEARED'] };
      const [_e2, _w2] = _m2[_fx2.reason] || ['💫', 'STUNNED'];
      skipMsg2 = `${_e2} *${name2} is ${_w2} and cannot move!* Turn skipped (0 dmg, status -1).`; }
    res2 = { damage: 0, missed: false, crit: false, effective: 'skipped', _skipped: true };
  } else if (cd2.onCd) {
    p2Skipped = true;
    skipMsg2 = `⏳ *${name2}'s attack failed — still on cooldown* ${UC.formatCd(cd2.remaining)} remaining. Turn skipped (0 dmg, status -1).`;
    res2 = { damage: 0, missed: false, crit: false, effective: 'skipped', _skipped: true };
  }

  // Push #55: pets fight in the arena. Before this, PvP only ever called
  // checkPetSacrifice — ATK bonuses, support heals and abilities did nothing.
  const PetCombat = require('../../rpg/utils/PetCombat');
  let _pet1 = null, _pet2 = null;
  try { _pet1 = PetCombat.abilityStrike(id1, p2.stats ? p2 : null, { owner: p1 }); } catch (e) {}
  try { _pet2 = PetCombat.abilityStrike(id2, p1.stats ? p1 : null, { owner: p2 }); } catch (e) {}

  if (!p1Skipped && m1) {
    res1 = UC.calcMoveDamage(p1, p2, m1);
    try {
      const _a = PetCombat.atkBonus(id1) || 0;
      if (_a > 0) { res1.damage = Math.max(1, (res1.damage || 0) + _a); res1.petAtkLine = `🐾 pet +${_a} ATK`; } // Push #102f (BUG-040): the pet's share is shown
      if (_pet1?.damage) { res1.damage = Math.max(1, (res1.damage || 0) + _pet1.damage); res1.petLine = _pet1.line; }
    } catch (e) {}
    if (m1.id) UC.setCooldown(p1, m1.id, m1);
    if (m1.id) { try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(p1, 'pattern', 1, sock, id1, chatId); } catch(e){} }
  }
  if (!p2Skipped && m2) {
    res2 = UC.calcMoveDamage(p2, p1, m2);
    try {
      const _a = PetCombat.atkBonus(id2) || 0;
      if (_a > 0) { res2.damage = Math.max(1, (res2.damage || 0) + _a); res2.petAtkLine = `🐾 pet +${_a} ATK`; } // Push #102f (BUG-040): the pet's share is shown
      if (_pet2?.damage) { res2.damage = Math.max(1, (res2.damage || 0) + _pet2.damage); res2.petLine = _pet2.line; }
    } catch (e) {}
    if (m2.id) UC.setCooldown(p2, m2.id, m2);
    if (m2.id) { try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(p2, 'pattern', 1, sock, id2, chatId); } catch(e){} }
  }

  // Push #87: turn order uses EFFECTIVE speed (base + gear + weapon + title +
  // pet), same as the pre-fight card. Base-only compare let a slower hunter
  // move first; lock-in order never matters — both moves resolve here.
  const _effSpd = (p) => {
    let g = 0, t = 0;
    try { g = require('../../rpg/utils/GearSystem').getEquippedBonuses(p).speed || 0; } catch (e) {}
    try { t = require('../../rpg/utils/TitleSystem').getEquippedBoost(p).speed || 0; } catch (e) {}
    const raw=(p.stats?.speed||50)+g+(p.weapon?.speed||0)+t;
    let pm={speed:0,formSpeed:1},sm={speedMod:1},tb=0;
    try{pm=require('../../rpg/utils/ClassPower').passiveMultipliers(p);}catch(e){}
    try{sm=require('../../rpg/utils/StatusEffectManager').getStatModifiers(p);}catch(e){}
    try{tb=require('../../rpg/utils/UnifiedCombat').tempBuffPct(p,'speed');}catch(e){}
    return raw*(1+(pm.speed||0)/100)*(pm.formSpeed||1)*(sm.speedMod||1)*Math.max(0.1,1+tb/100);
  };
  const p1Spd = (_effSpd(p1) + (PetCombat.spdBonus(id1) || 0)) * (m1?.speedMult || 1);
  const p2Spd = (_effSpd(p2) + (PetCombat.spdBonus(id2) || 0)) * (m2?.speedMult || 1);
  // Push #103a: the faster hunter USUALLY moves first — the slower one gets an upset chance of 30% × (1 − gap),
  // gap = (fast − slow) / fast. Equal speed → 30% (then a coin flip), 50% slower → 15%, twice as slow → ~0%.
  let p1First, _upset = null;
  {
    const fast = Math.max(p1Spd, p2Spd), slow = Math.min(p1Spd, p2Spd);
    const gap = fast > 0 ? (fast - slow) / fast : 0;
    const slowerFirst = Math.random() < 0.30 * Math.max(0, 1 - gap);
    if (p1Spd === p2Spd) p1First = Math.random() < 0.5;
    else { const p1Faster = p1Spd > p2Spd; p1First = slowerFirst ? !p1Faster : p1Faster; if (slowerFirst) _upset = { name: p1First ? name1 : name2, pct: Math.round(gap * 100) }; }
  }
  // Push #96h-s: while a hunter's own domain stands, that caster ALWAYS moves first.
  let _domFirst = null; try { const DS = require('../../rpg/utils/DomainSystem'); const s1 = !!DS.isShielded(p1), s2 = !!DS.isShielded(p2); if (s1 && !s2) { p1First = true; _domFirst = name1; } else if (s2 && !s1) { p1First = false; _domFirst = name2; } } catch (e) {}
  // Push #95: the shared domain record for this pair counts down once per round.
  try { const DS = require('../../rpg/utils/DomainSystem'); const _df = DS.tick(DS.pvpArena(id1, id2)); if (_df) await sock.sendMessage(chatId, { text: _df }); } catch (e) {}
  const order = p1First ? [{p:p1,opp:p2,move:m1,res:res1,name:name1,oppName:name2,skipped:p1Skipped,skipMsg:skipMsg1},
                           {p:p2,opp:p1,move:m2,res:res2,name:name2,oppName:name1,skipped:p2Skipped,skipMsg:skipMsg2}]
                        : [{p:p2,opp:p1,move:m2,res:res2,name:name2,oppName:name1,skipped:p2Skipped,skipMsg:skipMsg2},
                           {p:p1,opp:p2,move:m1,res:res1,name:name1,oppName:name2,skipped:p1Skipped,skipMsg:skipMsg1}];

  // Domain opening burst resolves before queued actions. A hunter killed by it cannot still execute a locked move.
  const _dead1 = (p1.stats?.hp || 0) <= 0, _dead2 = (p2.stats?.hp || 0) <= 0;
  if (_dead1 || _dead2) {
    if (_dead1 && _dead2) {
      const _winner = p1First ? p2 : p1, _loser = p1First ? p1 : p2;
      return handlePvpVictory(sock, chatId, _winner, _loser, p1First ? id2 : id1, p1First ? id1 : id2, db, saveDatabase, turnNum, '💥 Both fighters fell to the domain burst — the faster fighter takes the duel.');
    }
    const _winner = _dead1 ? p2 : p1, _loser = _dead1 ? p1 : p2;
    return handlePvpVictory(sock, chatId, _winner, _loser, _dead1 ? id2 : id1, _dead1 ? id1 : id2, db, saveDatabase, turnNum, `💥 ${_loser.name || 'Hunter'} fell to the domain opening burst and could not act.`);
  }

  let accumulated = '';
  let battleEnded = false;
  if (_domFirst) { try { await sock.sendMessage(chatId, { text: `🌌 *${_domFirst}*'s domain stands — the caster moves first.` }); } catch (e) {} }
  else if (_upset) { try { await sock.sendMessage(chatId, { text: `⚡ *${_upset.name}* reads the opening and strikes first despite being slower (${_upset.pct}% speed gap — ${Math.round(30 * (1 - _upset.pct / 100))}% upset chance).` }); } catch (e) {} }
  let winner = null, loser = null, winnerId = null, loserId = null;

  for (let idx = 0; idx < order.length; idx++) {
    const o = order[idx];
    if (battleEnded) break;
    let segment = '';
    if (o.skipped) {
      const segHead = (UI.isPro(o.p) || UI.isPro(o.opp)) ? [UI.PRO_BAR, `⚔️ *TURN ${turnNum} — ${o.name}'s Move* 💎`, UI.PRO_BAR] : [`⚔️ *TURN ${turnNum} — ${o.name}'s Move*`, UI.FREE_BAR];
      segment = [
        ...segHead,
        o.skipMsg,
        `${FRAME}`,
        `❤️ ${name1}: ${BarSystemPVP.getHPBar(p1.stats?.hp || 0, _effMax(p1), UC.isPro(p1))}`,
        `❤️ ${name2}: ${BarSystemPVP.getHPBar(p2.stats?.hp || 0, _effMax(p2), UC.isPro(p2))}`,
        `${FRAME}`,
      ].join('\n');
      // Push #88d: tick ONLY the acting fighter (each hunter ticks once per round;
      // ticking both here made a 2-turn freeze vanish before its owner's turn).
      { const _st = UC.tickStatuses(o.p); if (_st.length) { segment += `\n${_st.join('\n')}`; } }
    } else if (o.move && o.move._support) {
      // Push #88f: support cast — no strike, no counter damage; heal/buff lines only.
      const segHead = (UI.isPro(o.p) || UI.isPro(o.opp)) ? [UI.PRO_BAR, `⚔️ *TURN ${turnNum} — ${o.name}'s Move* 💎`, UI.PRO_BAR] : [`⚔️ *TURN ${turnNum} — ${o.name}'s Move*`, UI.FREE_BAR];
      segment = [
        ...segHead,
        `${o.move.isHeal ? '💚' : '✨'} *SUPPORT — ${o.move.name}*`,
        `🙌 *${o.name}* ${o.move.isHeal ? 'heals' : 'buffs'} themself!`,
        ...(o.move._supportLines || []),
        `${FRAME}`,
        `❤️ ${name1}: ${BarSystemPVP.getHPBar(p1.stats?.hp || 0, _effMax(p1), UC.isPro(p1))}`,
        `❤️ ${name2}: ${BarSystemPVP.getHPBar(p2.stats?.hp || 0, _effMax(p2), UC.isPro(p2))}`,
        `${FRAME}`,
      ].join('\n');
      { const _st = UC.tickStatuses(o.p); if (_st.length) segment += `\n${_st.join('\n')}`; }
    } else {
      // Shared 5-message battle flow (damage + move effect applied inside).
      const _silenced = (o.p === p1 && act1 && act1._silenced) || (o.p === p2 && act2 && act2._silenced);
      const pt = await UC.playTurn(sock, chatId, {
        attacker: o.p, defender: o.opp,
        move: o.move || UC.basicStrike(), result: o.res || undefined,
        mentions: [id1, id2],
        tag: `⚔️ *TURN ${turnNum} — ${o.name}'s Move*`,
        prepend: _silenced ? `🤐 *${o.name} is SILENCED — skill fizzles, basic strike instead!*` : null,
        gapMs: 600,
      });
      o._sent = true; // the 5 messages are already live — don't resend below
      segment = pt.texts.join('\n');
      // Push #55: pet ability line + support-pet mend for the round.
      const _petMsg = [];
      try { if (o.res?.petLine) _petMsg.push(o.res.petLine); if (o.res?.petAtkLine && !o.res?._skipped && (o.res?.damage || 0) > 0) _petMsg.push(`${o.res.petAtkLine} rode on *${o.name}'s* hit`); } catch (e) {}
      try {
        const _pid = (o.p === p1 ? id1 : id2);
        const _ph = PetCombat.healPlayer(_pid, o.p);
        if (_ph.healed > 0) _petMsg.push(`💚 *${o.name}'s ${_ph.petName}* mended *${_ph.healed}* HP → ${_ph.hp}/${_effMax(o.p)}`);
      } catch (e) {}
      if (_petMsg.length) {
        segment += `\n${_petMsg.join('\n')}`;
        try { await sock.sendMessage(chatId, { text: _petMsg.join('\n'), mentions: [id1, id2] }); } catch (e) {}
      }
      const selfTick = UC.tickStatuses(o.p);
      const _ticks = [...selfTick];
      if (_ticks.length) {
        const _tickMsg = _ticks.join('\n');
        segment += `\n${_tickMsg}`;
        await sock.sendMessage(chatId, { text: _tickMsg, mentions: [id1, id2] });
      }
    }

    const target = o.opp;
    if ((target.stats?.hp || 0) <= 0) {
      const PetManager = require('../../rpg/utils/PetManager');
      const oppJid = (o.opp === p1 ? id1 : id2);
      const sac = o.res?.domainStrike ? null : PetManager.checkPetSacrifice(oppJid, target); // Domain hit is final: no pet/skill death-prevention proc
      if (sac && sac.sacrificed) {
        segment += `\n\n${sac.message}`;
        accumulated += (accumulated ? '\n\n' : '') + segment;
        if (!o._sent) await UC.slowSend(sock, chatId, { text: segment, mentions: [id1, id2] });
        else await UC.slowSend(sock, chatId, { text: sac.message, mentions: [id1, id2] });
      } else {
        winner = o.p; loser = o.opp;
        winnerId = (o.p === p1 ? id1 : id2);
        loserId = (o.opp === p1 ? id1 : id2);
        battleEnded = true;
        accumulated += (accumulated ? '\n\n' : '') + segment;
        if (!o._sent) await UC.slowSend(sock, chatId, { text: segment, mentions: [id1, id2] });
        return handlePvpVictory(sock, chatId, winner, loser, winnerId, loserId, db, saveDatabase, turnNum, accumulated);
      }
    } else {
      accumulated += (accumulated ? '\n\n' : '') + segment;
      if (!o._sent) await UC.slowSend(sock, chatId, { text: segment, mentions: [id1, id2] });
    }
  }

  if (battleEnded) return;

  if (p1.pvpBattle) {
    p1.pvpBattle.turn = turnNum + 1;
    p1.pvpBattle.pendingAction = null;
    p1.pvpBattle.turnExpiresAt = Date.now() + 20000;
  }
  if (p2.pvpBattle) {
    p2.pvpBattle.turn = turnNum + 1;
    p2.pvpBattle.pendingAction = null;
    p2.pvpBattle.turnExpiresAt = Date.now() + 20000;
  }
  // Push #88d: a hunter who is FROZEN / STUNNED / PARALYZED at the start of the
  // new round is auto-skipped right now — the opponent is not made to wait 20s
  // and the crowd-controlled hunter cannot sneak a move in.
  let _ccNote = '';
  try {
    for (const [pl, nm] of [[p1, name1], [p2, name2]]) {
      const fx = UC.canAct(pl);
      if (!fx.canAct && pl.pvpBattle) {
        pl.pvpBattle.pendingAction = { type: 'attack', arg: null, _skip: true, _cc: fx.reason };
        _ccNote += `${({ frozen: '❄️', stunned: '💫', paralyzed: '🔱' })[fx.reason] || '💫'} *${nm}* is ${String(fx.reason).toUpperCase()} — their turn ${turnNum + 1} is auto-skipped.\n`;
      }
    }
  } catch (e) {}
  saveDatabase();

  const isPro1 = UC.isPro(p1);
  const isPro2 = UC.isPro(p2);
  // Build status summary for next turn start
  function statusSummary(pl) {
    if (!pl.statusEffects || pl.statusEffects.length===0) return null;
    const lines = [];
    for (const e of pl.statusEffects) {
      const em = e.emoji || ({ bleed:'🩸', burn:'🔥', poison:'☠️', stun:'⚡', freeze:'❄️', paralyze:'🔱', weaken:'💔', curse:'💀', fear:'😱', enfeeble:'🐢', silence:'🤐', blind:'🌫️', trueslow:'🐌' }[e.type] || '✨');
      let desc = '';
      if (e.type==='bleed') desc = `🩸 -4% max HP/turn`;
      else if (e.type==='burn') desc = `🔥 -5% max HP/turn`;
      else if (e.type==='poison') desc = `☠️ -3% max HP/turn`;
      else if (e.type==='stun') desc = `💫 skip turn, -50% SPD, can't dodge`;
      else if (e.type==='freeze') desc = `❄️ skip turn + -4% max HP/turn`;
      else if (e.type==='paralyze') desc = `🔱 can't move (3 turns)`;
      else if (e.type==='weaken' || e.type==='weakness' || e.type==='weakened') desc = `💔 -75% ATK`;
      else if (e.type==='curse') desc = `💀 -15% DEF`;
      else if (e.type==='fear') desc = `😱 -50% all stats`;
      else if (e.type==='enfeeble') desc = `🐢 -30% DEF`;
      else if (e.type==='silence') desc = `🤐 skills locked`;
      else if (e.type==='blind') desc = `🌫️ -50% accuracy`;
      else if (e.type==='trueslow') desc = `🐌 -35% speed`;
      else desc = e.desc || '';
      lines.push(`${em} *${e.type}* (${e.duration}t) — ${desc}`);
    }
    return lines.join('\n');
  }
  const s1 = statusSummary(p1);
  const s2 = statusSummary(p2);
  const statusBlock = (s1||s2) ? `\n${FRAME}\n⚠️ *STATUS EFFECTS*\n${s1 ? `👤 ${name1}:\n${s1}` : ''}${s1&&s2?'\n':''}${s2 ? `👤 ${name2}:\n${s2}` : ''}\n${FRAME}` : '';
  const nextHead = FRAME === UI.PRO_BAR ? [UI.PRO_BAR, `🎮 *TURN ${turnNum + 1} — CHOOSE YOUR MOVE* 💎`, UI.PRO_BAR] : [`🎮 *TURN ${turnNum + 1} — CHOOSE YOUR MOVE*`, UI.FREE_BAR];
  const nextMsg = [
    ...nextHead,
    `❤️ ${name1}: ${BarSystemPVP.getHPBar(p1.stats?.hp || 0, _effMax(p1), isPro1)}${s1 ? `\n  ${s1.split('\n')[0]}` : ''}`,
    `❤️ ${name2}: ${BarSystemPVP.getHPBar(p2.stats?.hp || 0, _effMax(p2), isPro2)}${s2 ? `\n  ${s2.split('\n')[0]}` : ''}`,
    statusBlock,
    ``,
    ...(_ccNote ? [_ccNote.trim()] : []),
    `📌 20s to lock move:`,
    `• /attack or /attack <pattern_id>`,
    `• /skill or /<classcmd>`,
    `${FRAME}`,
  ].filter(Boolean).join('\n');

  const _ffBtns = Buttons ? Buttons.quickReplies([['🏳️ Forfeit', '/forfeit']]) : null;
  if (_ffBtns) {
    try {
      await new Promise((r) => setTimeout(r, 1200));
      await Buttons.sendButtons(sock, chatId, { text: nextMsg, mentions: [id1, id2], buttons: _ffBtns });
    } catch (e) { await UC.slowSend(sock, chatId, { text: nextMsg, mentions: [id1, id2] }); }
  } else await UC.slowSend(sock, chatId, { text: nextMsg, mentions: [id1, id2] });
  // Push #88d: both hunters crowd-controlled → nobody can lock, resolve the round now.
  if (p1.pvpBattle?.pendingAction?._cc && p2.pvpBattle?.pendingAction?._cc) {
    return resolveTurn(sock, chatId, p1, p2, db, saveDatabase);
  }
  const _roundDeadline = Date.now() + 20000;
  const _roundTimer = async () => {
    try {
      const cur1 = db.users?.[id1];
      const cur2 = db.users?.[id2];
      if (!cur1?.pvpBattle || !cur2?.pvpBattle) return;
      if (cur1.pvpBattle.turn !== turnNum + 1) return;
      if (cur1.pvpBattle.pendingAction || cur2.pvpBattle.pendingAction) return;
      // Push #92c: deaf / Bad-MAC bot → the turn clock pauses instead of skipping both hunters.
      if (!_pvpCanHear(chatId, [id1, id2]) && Date.now() < _roundDeadline + PVP_DEAF_GRACE_MS) return setTimeout(_roundTimer, 5000);
      UC.tickStatuses(cur1);
      UC.tickStatuses(cur2);
      cur1.pvpBattle.turn = turnNum + 2;
      cur2.pvpBattle.turn = turnNum + 2;
      cur1.pvpBattle.pendingAction = null;
      cur2.pvpBattle.pendingAction = null;
      saveDatabase();
      const timeoutMsg = `⏳ *Turn ${turnNum + 1} timed out* — no move locked in 20s. Both turns skipped (status -1).\n` +
                         `❤️ ${getPlayerName(cur1)}: ${BarSystemPVP.getHPBar(cur1.stats?.hp || 0, _effMax(cur1), UC.isPro(cur1))}\n` +
                         `❤️ ${getPlayerName(cur2)}: ${BarSystemPVP.getHPBar(cur2.stats?.hp || 0, _effMax(cur2), UC.isPro(cur2))}`;
      await sock.sendMessage(chatId, { text: timeoutMsg, mentions: [id1, id2] });
    } catch(e) {}
  };
  setTimeout(_roundTimer, 20000);
}

// Push #92c: can the active bot for this chat actually hear these hunters right now?
const PVP_DEAF_GRACE_MS = 5 * 60 * 1000; // pause the clock up to 5 min while deaf, then rule as usual
function _pvpCanHear(chatId, jids) {
  try { const MSM = require('../../bots/MultiSocketManager'); return typeof MSM.canAutoAct === 'function' ? MSM.canAutoAct(chatId, jids) : true; } catch (e) { return true; }
}

function calcMoveDamage(attacker, defender, act) {
  let _gAtk = 0, _gDef = 0, _gCrit = 0;
  try {
    const { getEquippedBonuses } = require('../../rpg/utils/GearSystem');
    _gAtk = (getEquippedBonuses(attacker) || {}).atk || 0;
    _gDef = (getEquippedBonuses(defender) || {}).def || 0;
    _gCrit = (getEquippedBonuses(attacker) || {}).crit || 0;
  } catch (e) {}
  const atk = (attacker.stats?.atk || 10) + (attacker.equipped?.weapon?.atk || attacker.equipped?.weapon?.bonus || 0) + _gAtk;
  const def = (defender.stats?.def || 5) + (defender.equipped?.armor?.def || 0) + _gDef;
  let dmgMult = 1.0;
  let moveLabel = 'Basic Attack';
  const patternId = parseInt(act?.patternId || act?.arg);
  if (!isNaN(patternId) && patternId >= 1 && patternId <= 750) {
    const pattern = AttackDBPVP.generateAttack(patternId);
    if (pattern && pattern.name) {
      dmgMult = pattern.dmgMult || 1.2;
      moveLabel = `Attack Pattern #${pattern.id || patternId} (${pattern.name})`;
    }
  }
  let rawDmg = Math.floor(atk * dmgMult * (0.9 + Math.random() * 0.20));
  let _cb = 0; try { const _U = require('../../rpg/utils/UnifiedCombat'); _cb = (_U.tempBuffPct(attacker, 'critChance') || 0) + (_U.tempBuffPct(attacker, 'crit') || 0); } catch (e) {} // Push #96h-k
  const critChance = ((attacker.stats?.critChance || 5) + _gCrit + _cb) / 100;
  const isCrit = Math.random() < critChance;
  if (isCrit) {
    const critMult = (attacker.stats?.critDamage || 150) / 100;
    rawDmg = Math.floor(rawDmg * critMult);
  }
  const netDmg = Math.max(5, rawDmg - Math.floor(def * 0.35));
  return { damage: netDmg, isCrit, moveLabel };
}



// Push #88f: a duel's statuses / temp buffs / pattern + skill cooldowns end WITH
// the duel — nothing carries into the next match (5-turn stuns were persisting).
function _pvpCleanup(pl) {
  if (!pl) return;
  try {
    // Push #92b: a still-running transformation ends cleanly — no recoil
    // (weaken/stun/bleed) leaks out of the arena into the next fight.
    try { const TF = require('../../rpg/utils/Transformation'); if (pl.transform) TF.end(pl, false, false); } catch (e) {}
    pl.statusEffects = [];
    pl.tempBuffs = {};
    pl.buffs = [];
    pl.attackCooldowns = {};
    if (pl.skills && pl.skills.cooldowns) pl.skills.cooldowns = {};
    if (pl.skillCooldowns) pl.skillCooldowns = {};
    if (pl.stats) { let _mx = pl.stats.maxHp || 0; try { _mx = require('../../rpg/utils/GearSystem').effectiveMaxHp(pl); } catch (e) {} if (pl.stats.hp > _mx) pl.stats.hp = _mx; }
  } catch (e) {}
}

// Push #88f: raid / dungeon / boss lock — you can't duel while in one.
// 12-02: chatId threaded — the duel-scope lookup must not mistake a duel in
// ANOTHER chat for a duel here (and vice versa).
function _busyElsewhere(pl, db, chatId) {
  try {
    const b = require('../../rpg/utils/RegenManager').checkInBattle(pl, db, chatId);
    if (!b || b.type === 'pvp') return null;
    return { gateraid: 'gate raid', dungeon_solo: 'dungeon', dungeon_party: 'party dungeon', boss: 'boss fight', instance: 'instance dungeon', labyrinth: 'labyrinth' }[b.type] || 'battle';
  } catch (e) { return null; }
}
function handlePvpVictory(sock, chatId, winner, loser, wId, lId, db, saveDatabase, turns, lastTurnText) {
  // Push #96: TEAM battle — a knock-out brings the next hunter in instead of ending the fight.
  if ((loser && loser.pvpBattle && loser.pvpBattle.teamBattleId) || (winner && winner.pvpBattle && winner.pvpBattle.teamBattleId)) {
    return require('../../rpg/utils/TeamPvp').onKnockout(sock, chatId, winner, loser, wId, lId, db, saveDatabase, lastTurnText).catch(e => console.error('[teampvp ko]', e.message));
  }
  const FRAME = pvpFrame(winner, loser);
  const winnerName = getPlayerName(winner, 'Winner');
  const loserName  = getPlayerName(loser, 'Loser');

  const wElo = winner.pvpElo || 1000;
  const lElo = loser.pvpElo || 1000;
  const change = Math.round(32 * (1 - 1 / (1 + Math.pow(10, (lElo - wElo) / 400))));
  const loss = Math.round(change * 0.8);

  winner.pvpElo = wElo + change;
  loser.pvpElo = Math.max(100, lElo - loss);

  winner.pvpWins = (winner.pvpWins || 0) + 1;
  loser.pvpLosses = (loser.pvpLosses || 0) + 1;
  winner.pvpStreak = (winner.pvpStreak || 0) + 1;
  loser.pvpStreak = 0;
  // Push #87: weekly challenges were never told about PvP → 0/5 forever.
  try {
    const WK = require('./weekly');
    WK.trackWeeklyProgress(winner, 'pvp_win', 1);
    // streak challenge = current run length (a loss resets it to 0 below)
    const wc = WK.getPlayerWeekly(winner);
    for (const c of WK.getThisWeeksChallenges()) if (c.type === 'pvp_streak' && !wc.claimed.includes(c.id)) wc.progress[c.id] = Math.min(c.target, Math.max(wc.progress[c.id] || 0, winner.pvpStreak));
    const lc = WK.getPlayerWeekly(loser);
    for (const c of WK.getThisWeeksChallenges()) if (c.type === 'pvp_streak' && !lc.claimed.includes(c.id) && (lc.progress[c.id] || 0) < c.target) lc.progress[c.id] = 0;
  } catch (e) {}

  // WINNER-TAKES economy: the ONLY thing deducted from the loser is 10-15
  // aura (plus the win/loss record and ELO ladder moving). No GP, no Nexus,
  // no Mana Stones leave the loser. The winner gains Nexus + Mana Stones on
  // top of XP/aura/pass progression.
  const _auraLoss = 10 + Math.floor(Math.random() * 6);
  loser.aura = Math.max(0, (loser.aura || 0) - _auraLoss);

  const isProWinner = !!((winner.isPro || winner.proStatus) && winner.proExpiresAt && Date.now() < winner.proExpiresAt);
  const proMultPvP = isProWinner ? 2 : 1;

  let rewardNexus = 1000 + Math.floor((loser.level || 1) * 50);
  let rewardStones = 100 + Math.floor((loser.level || 1) * 10);
  let rewardXP = 500 + Math.floor((loser.level || 1) * 30);
  let rewardBp = 100;
  let rewardPass = 50;
  // Winner aura: +[20-35], doubled for Pro (→ [40-70]).
  let rewardAura = 20 + Math.floor(Math.random() * 16);
  rewardNexus = Math.floor(rewardNexus * proMultPvP);
  rewardStones = Math.floor(rewardStones * proMultPvP);
  rewardXP = Math.floor(rewardXP * proMultPvP);
  try { rewardXP = Math.floor(rewardXP * require('../../rpg/utils/AuraSystem').AuraSystem.expMult(winner)); } catch (e) {} // Push #96f
  // PvP win: +50 GP to the WINNER (personal), +100 for Pro winners. The
  // winner's guild total is derived as the sum of members' GP inside
  // addGuildGP. The loser pays no GP (aura 10-15 stays the only deduction).
  const pvpGP = isProWinner ? 100 : 50;
  let _guildTotal = 0, _guildName = '';
  try {
    const GPS = require('../../rpg/utils/GuildPointsSystem');
    GPS.addGuildGP(db, wId, pvpGP, 'PvP win vs ' + loserName, { quest: true, sock, jid: wId, chatId });
    const _g = GPS.findPlayerGuild(wId, db);
    if (_g) { _guildTotal = _g.totalGP || 0; _guildName = _g.name || ''; }
  } catch(e){}
  // NOTE: rewardBp stays BASE (100) — addPassXPAmount applies Pro x premium (1x/2x/4x) inside.
  rewardPass = Math.floor(rewardPass * proMultPvP);
  rewardAura = Math.floor(rewardAura * proMultPvP);

  winner.gold = (winner.gold || 0) + rewardNexus;
  winner.manaCrystals = (winner.manaCrystals || 0) + rewardStones;
  // Push #95: Job XP for the duel (winner 60, loser 20) + Dungeon Delver-style XP mult; auto Job-level-up announced.
  let _jobLine = '';
  try {
    const JS = require('../../rpg/utils/JobSystem');
    const jmW = JS.mods(winner); if (jmW.xpMult) rewardXP = Math.floor(rewardXP * (1 + jmW.xpMult / 100));
    const jw = JS.gainXp(winner, JS.xpFor('pvp'), 'pvp_win'); const jl = JS.gainXp(loser, 20, 'pvp_loss');
    for (const [pl, jr] of [[winner, jw], [loser, jl]]) if (jr && jr.levelUp) { _jobLine += `\n🧭 *JOB LEVEL UP!* ${pl.name} — ${jr.name} → Job Lv.${jr.to} *${jr.title}*`; for (const _rl of JS.runeLines(jr)) _jobLine += `\n${_rl}`; }
    if (jw) _jobLine = `\n🧭 Job XP: +${jw.gained}` + _jobLine;
  } catch (e) {}
  winner.xp = (winner.xp || 0) + rewardXP;
  try {
    const { logTransaction } = require('../../rpg/utils/TransactionLog');
    logTransaction(winner, { type: 'pvp_reward', amount: rewardNexus, currency: '💠', note: `vs ${loserName}` });
    logTransaction(winner, { type: 'pvp_reward', amount: rewardStones, currency: '💎', note: `vs ${loserName}` });
  } catch (e) {}
  winner.aura = (winner.aura || 0) + rewardAura;
  // Battle Pass XP (direct amount — NOT multiplied by the source table)
  let _bpGained = 0;
  try { const BP = require('../../rpg/utils/BattlePass'); if (BP.addPassXPAmount) { _bpGained = BP.addPassXPAmount(winner, rewardBp); } else if (BP.addPassXP) { _bpGained = BP.addPassXP(winner, 'pvp_win'); } else { winner.battlePassXp = (winner.battlePassXp||0)+rewardBp; _bpGained = rewardBp; } } catch(e){ winner.battlePassXp=(winner.battlePassXp||0)+rewardBp; _bpGained = rewardBp; }
  // Astra Pass (direct amount into the pass object)
  try { const AP = require('../../rpg/utils/AstraPass'); if (AP.addPassXPAmount) AP.addPassXPAmount(winner, rewardPass); else winner.astraPassXp=(winner.astraPassXp||0)+rewardPass; } catch(e){ winner.astraPassXp=(winner.astraPassXp||0)+rewardPass; }

  // Daily quests: exactly ONE pvp win credit (+dungeon-duel bonus if fought in a dungeon GC)
  try {
    const QD = require('../../rpg/utils/QuestDispatcher');
    QD.trackAndNotify(winner, 'pvp', 1, sock, wId, chatId);
    QD.trackAndNotify(winner, 'goldEarn', rewardNexus, sock, wId, chatId);
    // Push #102f (BUG-035/045/048): PvP quests count FIGHTS, not only wins — the loser gets the same credit.
    // 'pvpFloor' (PvP inside a dungeon) was impossible (PvP only runs in PvP-typed groups) and is gone from the pool.
    try { if (loser) QD.trackAndNotify(loser, 'pvp', 1, sock, lId, chatId); } catch (e) {}
  } catch(e){}

  // Also give general exp via LevelUpManager check
  try { const LUM = require('../../rpg/utils/LevelUpManager'); LUM.checkAndApplyLevelUps(winner, saveDatabase, sock, chatId); } catch(e){}
  try {
    const _ref = require('../../rpg/utils/ReferralSystem').onLevelUp(db, winner);
    if (_ref) { saveDatabase(); try { const _pr = sock.sendMessage(chatId, { text: `🔗 *REFERRAL REWARD!*\n\n*${_ref.recruitName}* hit Lv.3!\n💠 @${_ref.referrerId.split('@')[0]} earned *10,000 Nexus*!`, mentions: [_ref.referrerId] }); if (_pr && _pr.catch) _pr.catch(() => {}); } catch (_e) {} }
  } catch (e) {}

  // Reset battle state — Push #85: start the post-combat regen lock so the
  // fight's HP loss sticks (no instant catch-up refill).
  winner.pvpBattle = null;
  loser.pvpBattle = null;
  _pvpCleanup(winner); _pvpCleanup(loser);
  try { const DS = require('../../rpg/utils/DomainSystem'); DS.endPvpArena(winner.jid || winner.id || Object.keys(db.users).find(k => db.users[k] === winner), loser.jid || loser.id || Object.keys(db.users).find(k => db.users[k] === loser)); } catch (e) {}
  try { const RM = require('../../rpg/utils/RegenManager'); RM.endCombat(winner); RM.endCombat(loser); } catch (e) {}

  saveDatabase();

  const vicHead = FRAME === UI.PRO_BAR ? [UI.PRO_BAR, `🏆 *PVP BATTLE OVER — VICTORY!* 💎`, UI.PRO_BAR] : [`🏆 *PVP BATTLE OVER — VICTORY!*`, UI.FREE_BAR];
  const victoryMsg = [
    ...vicHead,
    `👑 *${winnerName}* HAS DEFEATED *${loserName}*!`,
    `⏱️ Total Turns: ${turns}`,
    ``,
    `📊 *ELO CHANGES:*`,
    `🥇 ${winnerName}: ${wElo} → *${winner.pvpElo}* (+${change})`,
    `🥈 ${loserName}: ${lElo} → *${loser.pvpElo}* (−${loss})`,
    ``,
    `🎁 *REWARDS:*${isProWinner?' 🌟 PRO 2×':''}`,
    `💠 Nexus: +${rewardNexus.toLocaleString()}${isProWinner?' (2×)':''}`,
    `💎 Mana Stones: +${rewardStones.toLocaleString()}${isProWinner?' (2×)':''}`,
    `📉 ${loserName} aura: \u2212${_auraLoss} (only deduction)`,
    `✨ XP: +${rewardXP.toLocaleString()}${isProWinner?' (2×)':''} (general)` + _jobLine,
    `🌀 Aura: +${rewardAura.toLocaleString()}${isProWinner?' (2×)':''}`,
    `🎖️ Battle Pass XP: +${(_bpGained || rewardBp).toLocaleString()}${_bpGained > rewardBp ? ` (${_bpGained / rewardBp}×)` : ''}`,
    `🏰 Guild Points: +${pvpGP} GP (you: ${((winner.totalGP || 0)).toLocaleString()} total)${_guildName ? ` → ${_guildName}: ${_guildTotal.toLocaleString()} GP` : ''}`,
    `🌟 Astra Pass: +${rewardPass}${isProWinner?' (2×)':''}`,
    `${FRAME}`,
  ].join('\n');

  // Push #103k: the fallen duelist may REAWAKEN (global 3/year; never S; B max, A only from B).
  let _rwText = null; try { const _rw = require('../../rpg/utils/Reawakening').tryOnDeath(db, lId, loser, 'pvp'); if (_rw) { _rwText = _rw.lines.join('\n'); saveDatabase(); console.log(`[REAWAKEN] ${loserName} ${_rw.from}->${_rw.to} (pvp)`); } } catch (e) {}
  return sock.sendMessage(chatId, {
    sections: [
      { text: lastTurnText, mentions: [wId, lId] },
      { text: victoryMsg, mentions: [wId, lId] },
      ...(_rwText ? [{ text: _rwText, mentions: [lId] }] : []),
    ]
  });
}

// Test hook (no prod effect): exposes the victory resolver to harnesses.
module.exports._handlePvpVictory = handlePvpVictory;
module.exports._resolveTurn = resolveTurn; // Push #96: team battles resolve through the same engine
