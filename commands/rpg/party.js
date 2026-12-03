// ═══════════════════════════════════════════════════════════════
// PARTY COMMAND — Unified Gate Party Creation & Management Flow
// Flow: /party create --<key> -> /party join/ready -> /party raid
//
// Commands:
//   /party create --<KEY>      — open a gate party with a gate key
//   /party                     — view active party status & ready states
//   /party ready               — mark yourself ready for the raid
//   /party raid (or start)     — leader launches raid once everyone is ready
//   /party join <KEY>          — join an active party
//   /party leave               — leave current party
//   /party kick @user          — leader kicks a member from party
// ═══════════════════════════════════════════════════════════════

'use strict';

const GR = require('../../rpg/dungeons/GateRaid');
const AstralGroups = require('../../rpg/utils/AstralGroups');
const GKM = require('../../rpg/dungeons/GateKeyManager');
const { GATE_RANKS } = require('../../rpg/dungeons/GateManager');
const TextMenu = (()=>{ try { return require('../../utils/textMenu'); } catch(e){ return null; } })();
const Buttons = (()=>{ try { return require('../../utils/buttons'); } catch(e){ return null; } })();

// z27: DOUBLE DUNGEON decision = the CURRENT party leader only (not the key owner, not members). JID-form safe.
function _isPartyLeader(raid, sender, db) {
  const lead = raid && raid.leader; if (!lead || !sender) return false;
  const b = (j) => String(j || '').split('@')[0].split(':')[0];
  if (b(lead) === b(sender)) return true;
  try { const PK = require('../../rpg/utils/PlayerKey'); if (PK && PK.same && db) return !!PK.same(db, lead, sender); } catch (e) {}
  return false;
}
function _leaderName(raid, db) { try { const m = (raid.members || []).find(x => x.id === raid.leader); const n = (m && m.name) || (db.users[raid.leader] || {}).name; return n ? ` (👑 ${n})` : ''; } catch (e) { return ''; } }
function normaliseJid(jid) {
  return GKM.normaliseJid(jid);
}


// Push #71: gate strength line for every party/gate screen.
function strengthLine(gate) {
  try {
    const GM = require('../../rpg/dungeons/GateManager');
    const pct = gate?.strengthPct;
    if (!pct) return null;
    return `💪 Strength: *${GM.strengthText(gate.rank, pct, gate)}*`;
  } catch (e) { return null; }
}

module.exports = {
  name: 'party',
  aliases: ['praid', 'raidparty'],
  description: '👥 Gate party manager — create, join, ready & launch raid',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key?.remoteJid;
    const db     = getDatabase();
    const player = db.users?.[sender];

    if (!player) {
      return sock.sendMessage(chatId, { text: '❌ You are not registered! Use /register' }, { quoted: msg });
    }
    // Batch-47: parties RAID ONLY in dungeon GCs (registered via /setgroup
    // dungeon or /setdungeon). This closes the hole where ANY chat
    // (support included) auto-became a raid ground on /party create.
    if (chatId && chatId.endsWith('@g.us')
        && !GKM.isDungeonGC(chatId)
        && !AstralGroups.hosts(db, chatId, 'dungeon')) {
      return sock.sendMessage(chatId, {
        text: '❌ *Parties raid in dungeon GCs only!*\n\nRun this in your dungeon group.\nOwner setup: */setgroup dungeon --main* (or /setdungeon).',
      }, { quoted: msg });
    }
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    // Push #102b: `--tap[:number]` marks a BUTTON tap. Buttons are a Pro perk and, when a number is
    // attached, usable only by that hunter (Party create after a key pick, Ready after a join…).
    const _tapArg = args.find(a => /^--tap(:\d+)?$/i.test(String(a || '')));
    if (_tapArg) {
      args = args.filter(a => a !== _tapArg);
      const _who = (String(_tapArg).split(':')[1] || '').replace(/\D/g, '');
      const _me = String(sender).split('@')[0].split(':')[0];
      let _mine = !_who || _who === _me;
      try { if (!_mine && db.lidMap) { const m = db.lidMap[_me]; if (m && String(m).replace(/\D/g, '') === _who) _mine = true; } } catch (e) {}
      if (!_mine) return sock.sendMessage(chatId, { text: `❌ That button belongs to another hunter — type the command yourself.` }, { quoted: msg });
      if (!pro) return sock.sendMessage(chatId, { text: `💎 Tap buttons are a *PRO* perk — please type your command: */party ${String(args[0] || '').toLowerCase()}*.\n${UI.upsell()}` }, { quoted: msg });
    }
    const _tapOf = (jid) => `--tap:${String(jid || '').split('@')[0].split(':')[0]}`;

    const action = (args[0] || 'status').toLowerCase();
    // Gate-key parse: scan ALL args for an 8-char token, stripping every
    // dash variant WhatsApp autocorrect produces (hyphen, en/em-dash) plus
    // any formatting. `/party create --KEY`, `--KEY`, `-KEY` all resolve.
    const _stripKey = (v) => String(v || '').toUpperCase().replace(/^[-\s\u2013\u2014\u2015\u2212]+/, '').replace(/[^A-Z0-9]/g, '');
    let rawKey = '';
    for (const _a of args) { const _t = _stripKey(_a); if (_t.length === 8) { rawKey = _t; break; } }
    const _bare0 = _stripKey(args[0]);

    // ── Find active gate in current chat ──────────────────────────
    const gc = GKM.getDungeonGC(chatId);
    try { GR.releaseStaleGC(chatId, db); } catch (e) {} // Push #96h-z20
    let activeKey = gc?.activeKeyId || null;

    if (!activeKey && rawKey && rawKey.length === 8) {
      activeKey = rawKey;
    }

    // ═══════════════════════════════════════════════════════════════
    // /party create --<KEY>
    // ═══════════════════════════════════════════════════════════════
    if (action === 'create' || action === 'open' || _bare0.length === 8) {
      const key = rawKey || _bare0;
      if (!key || key.length !== 8) {
        return sock.sendMessage(chatId, {
          text: '❌ Usage: /party create --<gate key>\nExample: /party create --2K7SN2N8'
        }, { quoted: msg });
      }

      // One party per dungeon GC: refuse while a DIFFERENT key is live here.
      // (Stale keys whose raid is gone/finished are freed automatically.)
      if (activeKey && activeKey !== key) {
        let _stale = true;
        try {
          const { GateManager: _GM } = require('../../rpg/dungeons/GateManager');
          const _kd = GKM.getKey(activeKey) || db.gateKeys?.[activeKey];
          const _g = _kd ? _GM.getGate(_kd.gateId) : null;
          if (_g?.raid && ['recruiting', 'active'].includes(_g.raid.status)) _stale = false;
        } catch(e){}
        if (!_stale) {
          return sock.sendMessage(chatId, {
            text: `❌ A party is already active in this chat! [\`${activeKey}\`]\nFinish or leave it first — one party per dungeon chat.`
          }, { quoted: msg });
        }
      }

      const resolved = GR.resolveCode(key, db);
      if (!resolved.ok) return sock.sendMessage(chatId, { text: resolved.error }, { quoted: msg });
      const { gate, keyData } = resolved;
      // Push #30: keys are single-use — a consumed key can never open another party.
      if (keyData.consumed) {
        return sock.sendMessage(chatId, {
          text: '🔥 *This key is already consumed!*\n\nSingle-use: each key opens exactly one party. Buy a fresh gate for another run.',
        }, { quoted: msg });
      }
      // Burn happens below: solo burns inside GR.enter(); party scenarios burn
      // right after their raid object is committed (see K6 stamps).

      const playerGuild = player.guild || null;
      const affData     = GKM.getAffiliateData(sender, db);
      const isAffiliate = !!affData;

      // Batch-47: the chat is a verified dungeon GC (gated above). Mirror
      // Astral-registered chats into the raid registry so activeKey has
      // one home; unregistered chats never reach here (no more raids on
      // support GCs).
      if (!GKM.isDungeonGC(chatId)) {
        GKM.setDungeonGC(chatId, sender);
        try { GKM.saveGCsToDb(db); } catch (e) {}
      }
      const activeGc = GKM.getDungeonGC(chatId);

      // ── SCENARIO A: Solo Hunter (No Guild & Not an Affiliate) ─────
      if (!playerGuild && !isAffiliate) {
        const enterRes = GR.enter(sender, player.name, key, keyData, gate, db);
        activeGc.activeKeyId = key;
        try { GKM.saveGCsToDb(db); } catch (e) {}
        keyData.dungeonChatId = chatId;
        keyData.raidStarted = true;

        try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();

        if (enterRes && enterRes.ssNote) { try { setTimeout(() => sock.sendMessage(chatId, { text: enterRes.ssNote }).catch(() => {}), 1200); } catch (e) {} }
        const rd = (gate && gate.ssWarped && GATE_RANKS['SS']) ? GATE_RANKS['SS'] : (GATE_RANKS[keyData.gateRank] || GATE_RANKS['E']); // 12-02: SS tear-open updates the card
        return sock.sendMessage(chatId, {
          text: [
            ...(pro ? [UI.PRO_BAR, `${rd.emoji} *SOLO GATE RAID LAUNCHED!* 💎`, UI.PRO_BAR] : [`${rd.emoji} *SOLO GATE RAID LAUNCHED!*`, UI.FREE_BAR]),
            `🆔 Key: \`${key}\` (${rd.label})`,
            strengthLine(gate),
            `👤 Hunter: *${player.name}* (Solo)`,
            `🗺️ Floor: 1/${gate.totalFloors}`,
            `${FRAME}`,
            `💡 Since you are not in a guild or an affiliate, party setup is skipped and you enter solo!`,
            `${FRAME}`,
            `⚔️ *COMBAT (auto-routed):*`,
            `/attack — attack the monster`,
            `/skill <name> — use a class skill`,
            ...(pro ? [FRAME, UI.PRO_MINI, `💎 *PRO DELVE* — ${rd.label} gate · ${gate.totalFloors} floors`] : [FRAME, UI.upsell()]),
          ].filter(Boolean).join('\n'),
        }, { quoted: msg });
      }

      // ── SCENARIO B: Affiliate User ───────────────────────────────
      if (isAffiliate) {
        keyData.isAffiliate = true;
        keyData.guildName   = affData.guildName;
        keyData.dungeonChatId = chatId;
        activeGc.activeKeyId  = key;
        try { GKM.saveGCsToDb(db); } catch (e) {}

        const raid = GR.raidOf(gate, key, keyData);
        raid.mode      = 'party';
        raid.partyType = 'affiliate';
        raid.guildName = affData.guildName;
        raid.leader    = sender;
        raid.status    = 'recruiting';
        raid.members   = [];
        GR.ensureMember(gate, sender, db);
      keyData.consumed = true; // Push #30 K6: single-use burn
      try { if (db.gateKeys?.[key]) db.gateKeys[key].consumed = true; } catch (e) {}

        try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();

        const rd = GATE_RANKS[keyData.gateRank] || GATE_RANKS['E'];
        const affText = [
            ...(pro ? [UI.PRO_BAR, `👥 *AFFILIATE PARTY CREATED!* 💎`, UI.PRO_BAR] : [`👥 *AFFILIATE PARTY CREATED!*`, UI.FREE_BAR]),
            `🆔 Gate: *${rd.label}* [\`${key}\`]`,
          strengthLine(gate),
            strengthLine(gate),
            `👑 Leader: *${player.name}* (Granted Affiliate)`,
            `🏰 Guild: *${affData.guildName}*`,
            ``,
            `📌 *PARTY ACCESS RULE:*`,
            `• Hunters WITHOUT guilds (solo) can join — tap Join below!`,
            `• Hunters in guilds CANNOT join affiliate-led parties.`,
            `${FRAME}`,
            `📌 Run */party ready* when ready. Leader uses */party raid* to launch!`,
            ...(pro ? [FRAME, UI.PRO_MINI, `💎 *PRO MUSTER* — recruiting up to ${GR.MAX_PARTY} hunters`] : [FRAME, UI.upsell()]),
          ].filter(Boolean).join('\n');
        try {
          if (Buttons?.sendButtons) {
            await Buttons.sendButtons(sock, chatId, {
              text: affText,
              footer: `Affiliate Party • ${key}`,
              buttons: Buttons.quickReplies([[`✅ Join Party`, `/party join`], [`✅ Ready`, `/party ready`], [`📊 Party Status`, `/party`]]),
            }, msg);
            return;
          }
          if (TextMenu?.sendMenu) {
            await TextMenu.sendMenu(sock, chatId, {
              body: affText,
              options: [
                { label: `✅ Join Party`, command: `/party join` },
                { label: `✅ Ready`, command: `/party ready` },
                { label: `📊 Party Status`, command: `/party status` },
              ],
              footer: `Affiliate Party • ${key}`,
            }, msg);
            return;
          }
        } catch(e){ console.error('Party menu error:', e.message); }
        return sock.sendMessage(chatId, { text: affText }, { quoted: msg });
      }

      // ── SCENARIO C: Guild Member User ─────────────────────────────
      keyData.isAffiliate = false;
      keyData.guildName   = playerGuild;
      keyData.dungeonChatId = chatId;
      activeGc.activeKeyId  = key;
        try { GKM.saveGCsToDb(db); } catch (e) {}

      const raid = GR.raidOf(gate, key, keyData);
      raid.mode      = 'party';
      raid.partyType = 'guild';
      raid.guildName = playerGuild;
      raid.leader    = sender;
      raid.status    = 'recruiting';
      raid.members   = [];
      GR.ensureMember(gate, sender, db);
      keyData.consumed = true; // Push #30 K6: single-use burn
      try { if (db.gateKeys?.[key]) db.gateKeys[key].consumed = true; } catch (e) {}

      try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();

      const rd = GATE_RANKS[keyData.gateRank] || GATE_RANKS['E'];
      const guildText = [
          ...(pro ? [UI.PRO_BAR, `👥 *GUILD PARTY CREATED!* 💎`, UI.PRO_BAR] : [`👥 *GUILD PARTY CREATED!*`, UI.FREE_BAR]),
          `🆔 Gate: *${rd.label}* [\`${key}\`]`,
          `👑 Leader: *${player.name}*`,
          `🏰 Guild: *${playerGuild}*`,
          ``,
          `📌 *PARTY ACCESS RULE:*`,
          `• Members of *${playerGuild}* or assigned affiliates — tap Join below!`,
          `${FRAME}`,
          `📌 Run */party ready* when ready. Leader uses */party raid* to launch!`,
          ...(pro ? [FRAME, UI.PRO_MINI, `💎 *PRO MUSTER* — recruiting up to ${GR.MAX_PARTY} hunters`] : [FRAME, UI.upsell()]),
        ].join('\n');
      try {
        if (Buttons?.sendButtons) {
          await Buttons.sendButtons(sock, chatId, {
            text: guildText,
            footer: `Guild Party • ${key} • ${playerGuild}`,
            buttons: Buttons.quickReplies([[`✅ Join Party`, `/party join`], [`✅ Ready`, `/party ready`], [`📊 Party Status`, `/party`]]),
          }, msg);
          return;
        }
        if (TextMenu?.sendMenu) {
          await TextMenu.sendMenu(sock, chatId, {
            body: guildText,
            options: [
              { label: `✅ Join Party`, command: `/party join` },
                { label: `✅ Ready`, command: `/party ready` },
              { label: `📊 Party Status`, command: `/party status` },
            ],
            footer: `Guild Party • ${key} • ${playerGuild}`,
          }, msg);
          return;
        }
      } catch(e){ console.error('Party menu error:', e.message); }
      return sock.sendMessage(chatId, { text: guildText }, { quoted: msg });
    }

    // ═══════════════════════════════════════════════════════════════
    // /party (status)
    // ═══════════════════════════════════════════════════════════════
    if (action === 'status' || action === 'info' || action === 'list') {
      if (!activeKey) {
        return sock.sendMessage(chatId, {
          text: [
            ...(pro ? [UI.PRO_BAR, `👥 *GATE PARTY MANAGER* 💎`, UI.PRO_BAR] : [`👥 *GATE PARTY MANAGER*`, UI.FREE_BAR]),
            `📌 *COMMANDS:*`,
            `/party create --<KEY>   — create a party with a gate key`,
            `/party join             — join this chat's raid (no key!)`,
            `/party ready            — toggle ready state`,
            `/party raid             — launch raid (leader only)`,
            `/party advance          — next floor (in raid)`,
            `/party boss             — fight the boss (final floor)`,
            `/party status           — floor + party status`,
            `/party heal|revive      — use heal / revive (in raid)`,
            `/party leave            — leave current party`,
            `/party kick @user       — kick member (leader only)`,
            `/affiliate hire 60|40   — hire affiliate for party`,
            `/affiliate grant 60|40  — grant guild affiliate status`,
            ...(pro ? [FRAME] : [FRAME, UI.upsell()]),
          ].join('\n'),
        }, { quoted: msg });
      }

      const keyData = GKM.getKey(activeKey) || db.gateKeys?.[activeKey];
      if (!keyData) return sock.sendMessage(chatId, { text: '❌ Gate party not found.' }, { quoted: msg });

      const resolved = GR.resolveCode(activeKey, db);
      if (!resolved.ok) return sock.sendMessage(chatId, { text: resolved.error }, { quoted: msg });
      const { gate } = resolved;

      const raid = GR.raidOf(gate, activeKey, keyData);
      const rd   = GATE_RANKS[keyData.gateRank] || GATE_RANKS['E'];
      const owner = db.users?.[keyData.ownedBy];

      const membersList = (raid.members || []).map((m, i) => {
        const p = db.users?.[m.id];
        const isLeader = m.id === raid.leader || (normaliseJid(m.id) && normaliseJid(m.id) === normaliseJid(raid.leader)); // Push #102f (BUG-050): lid/phone-tolerant
        const readyIcon = m.ready ? '✅ Ready' : '⏳ Not Ready';
        return `  ${i+1}. ${isLeader ? '👑' : '⚔️'} *${m.name}* (Lv.${p?.level || 1}) — ${readyIcon}`;
      });

      const totalReady = (raid.members || []).filter(m => m.ready).length;
      const totalMembers = (raid.members || []).length;
      const allReady = totalMembers > 0 && totalReady === totalMembers;

      // Push #29: live in-raid tracking — floor, monsters, hunters alive.
      if (raid.status === 'active') {
        const _liveHp = (m) => {
          const u = db.users?.[m.id];
          if (u?.stats) return { hp: u.stats.hp ?? m.hp, max: (() => { try { return require('../../rpg/utils/GearSystem').effectiveMaxHp(u); } catch (e) { return u.stats.maxHp ?? m.maxHp; } })() };
          const n = GKM.normaliseJid(m.id);
          const hit = n ? Object.values(db.users || {}).find(x => GKM.normaliseJid(x.id || x.jid || '') === n) : null;
          if (hit?.stats) return { hp: hit.stats.hp ?? m.hp, max: (() => { try { return require('../../rpg/utils/GearSystem').effectiveMaxHp(hit); } catch (e) { return hit.stats.maxHp ?? m.maxHp; } })() };
          return { hp: m.hp, max: m.maxHp };
        };
        const floor = gate.currentFloor || 1;
        const left = (gate.monsters || []).filter(mm => mm.floor === floor && !mm.defeated);
        const totalFloor = (gate.monsters || []).filter(mm => mm.floor === floor).length;
        const aliveCount = (raid.members || []).filter(m => {
          const L = _liveHp(m);
          return typeof L.hp !== 'number' || L.hp > 0;
        }).length;
        const aliveLines = (raid.members || []).map((m, i) => {
          const L = _liveHp(m);
          const down = typeof L.hp === 'number' && L.hp <= 0;
          const crown = normaliseJid(m.id) === normaliseJid(raid.leader) ? '👑' : '⚔️';
          return `  ${i + 1}. ${crown} *${m.name}* — ${down ? '💀 DOWN' : `❤️ ${L.hp}/${L.max}`}`;
        });
        const treas = gate.accumulatedTreasure || { nexus: 0, crystals: 0 };
        const bossReady = floor >= gate.totalFloors && left.length === 0 && gate.boss && !gate.boss.defeated;
        return sock.sendMessage(chatId, {
          text: [
            ...(pro ? [UI.PRO_BAR, `${rd.emoji} *RAID IN PROGRESS* 💎`, UI.PRO_BAR] : [`${rd.emoji} *RAID IN PROGRESS*`, UI.FREE_BAR]),
            `🆔 Gate: *${gate.hiddenRank ? '❓ Double Dungeon (rank hidden)' : rd.label}*${gate.redGate ? ' 🟥 RED' : ''} [\`${activeKey}\`]`,
          strengthLine(gate),
            strengthLine(gate),
            `🗺️ Floor: *${floor}/${gate.totalFloors}*`,
            `👾 Monsters: *${totalFloor - left.length}/${totalFloor}* cleared`,
            `❤️ Hunters alive: *${aliveCount}/${totalMembers}*`,
            // Push #102f (BUG-050): who leads right now (and whether command was passed on)
            (() => { const L = (raid.members || []).find(m => m.id === raid.leader || (normaliseJid(m.id) && normaliseJid(m.id) === normaliseJid(raid.leader))); const nm = L?.name || db.users?.[raid.leader]?.name || String(raid.leader || '?').split('@')[0]; return `👑 Leader: *${nm}*${raid.leaderSucceededAt ? ` _(took command ${Math.max(1, Math.round((Date.now() - raid.leaderSucceededAt) / 60000))} min ago — the first leader fell)_` : ''}`; })(),
            ...(treas.nexus > 0 || treas.crystals > 0 ? [`💰 Loot banked: *${treas.nexus.toLocaleString()}* 💠 + *${treas.crystals.toLocaleString()}* 💎`] : []),
            ...(bossReady ? [``, `🏆 *BOSS READY:* ${gate.boss.name} — ❤️ ${gate.boss.hp}/${gate.boss.maxHp}`, `⚔️ /party boss — engage!`] : []),
            ``,
            `👥 *HUNTERS (${totalMembers}):*`,
            ...(aliveLines.length ? aliveLines : ['  _(party wiped)_']),
            ``,
            `${FRAME}`,
            `⚔️ /attack · 🔮 /skill <name> · 🩹 /party heal`,
            ...(pro ? [FRAME, UI.PRO_MINI, `💎 *PRO RAID* — floor ${floor}/${gate.totalFloors} · ${aliveCount} alive`] : [FRAME, UI.upsell()]),
          ].filter(Boolean).join('\n'),
        }, { quoted: msg });
      }

      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `${rd.emoji} *GATE RAID PARTY STATUS* 💎`, UI.PRO_BAR] : [`${rd.emoji} *GATE RAID PARTY STATUS*`, UI.FREE_BAR]),
          `🆔 Gate: *${gate.hiddenRank ? '❓ Double Dungeon (rank hidden)' : rd.label}*${gate.redGate ? ' 🟥 RED' : ''} [\`${activeKey}\`]`,
          `👑 Leader: *${owner?.name || keyData.ownedBy.split('@')[0]}*`,
          `🏰 Type: *${raid.partyType === 'affiliate' ? 'Affiliate Party' : 'Guild Party'}* (${keyData.guildName || 'Guild'})`,
          `📊 Status: *${raid.status.toUpperCase()}*`,
          ``,
          `👥 *HUNTERS IN PARTY (${totalMembers}/${GR.MAX_PARTY}):*`,
          ...(membersList.length ? membersList : ['  _(No members in party yet)_']),
          ``,
          `${FRAME}`,
          allReady && totalMembers >= 1
            ? `🎉 *ALL MEMBERS READY!* Leader can run */party raid*`
            : `⏰ *Ready Count:* ${totalReady}/${totalMembers} ready. Members run */party ready*`,
          ...(pro ? [FRAME, UI.PRO_MINI, `💎 *PRO MUSTER* — ready ${UI.bar(totalReady, totalMembers, 8, true)} ${totalReady}/${totalMembers}`] : [FRAME, UI.upsell()]),
        ].join('\n'),
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════════════════════════════
    // /party join <KEY>
    // ═══════════════════════════════════════════════════════════════
    if (action === 'join') {
      // Batch-47: no key needed — one raid per dungeon GC, so plain
      // /party join targets this chat's active raid.
      const code = rawKey || activeKey || (args[1] || '').toUpperCase().replace(/^--/, '').trim();
      if (!code) {
        return sock.sendMessage(chatId, { text: '❌ Usage: /party join\nNo active raid in this chat — start one: /party create --<KEY>' }, { quoted: msg });
      }

      const resolved = GR.resolveCode(code, db);
      if (!resolved.ok) return sock.sendMessage(chatId, { text: resolved.error }, { quoted: msg });
      const { gate, keyData } = resolved;

      const raid = gate.raid;
      if (!raid) return sock.sendMessage(chatId, { text: '❌ No active party for this key.' }, { quoted: msg });

      const joinerGuild = player.guild || null;

      // Access Check: Affiliate-led Party vs Guild Party
      if (raid.partyType === 'affiliate') {
        if (joinerGuild) {
          return sock.sendMessage(chatId, {
            text: '❌ *Access Denied!* Hunters in guilds cannot join affiliate-led parties. Only solo hunters without guilds can join.'
          }, { quoted: msg });
        }
      } else if (raid.partyType === 'guild') {
        const isSameGuild = joinerGuild && joinerGuild === raid.guildName;
        const isAssignedAff = GKM.getAffiliateData(sender, db)?.guildName === raid.guildName;
        const isHired = keyData.contracts && keyData.contracts[sender];

        if (!isSameGuild && !isAssignedAff && !isHired) {
          return sock.sendMessage(chatId, {
            text: `❌ *Access Denied!* Only members or assigned affiliates of *${raid.guildName}* can join this party.`
          }, { quoted: msg });
        }
      }

      const res = GR.join(sender, player.name, gate, db);
      if (!res.ok) return sock.sendMessage(chatId, { text: `❌ ${res.error}` }, { quoted: msg });

      try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();

      // Batch-47: ready button rides the join message.
      const _joinTxt = `✅ *${player.name}* joined the party!\n👥 Members: ${res.raid.members.length}/${GR.MAX_PARTY}\n\n📌 Tap Ready when set — leader launches with */party raid*.${(() => { try { const l = require('../../rpg/utils/SSRank').joinLine(player, 'party'); return l ? `\n\n${l}` : ''; } catch (e) { return ''; } })()}`; // 10-26: SS entrance
      try {
        if (Buttons?.sendButtons && pro) { // Push #102b: the Ready button is a Pro perk and belongs to the joiner
          await Buttons.sendButtons(sock, chatId, {
            text: _joinTxt,
            footer: `Party • ${res.raid.members.length}/${GR.MAX_PARTY}`,
            mentions: [sender],
            buttons: Buttons.quickReplies([[`✅ Ready`, `/party ready ${_tapOf(sender)}`], [`📊 Party Status`, `/party ${_tapOf(sender)}`]]),
          }, msg);
          return;
        }
      } catch (e) {}
      return sock.sendMessage(chatId, {
        text: _joinTxt,
        mentions: [sender],
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════════════════════════════
    // /party ready
    // ═══════════════════════════════════════════════════════════════
    if (action === 'ready') {
      if (!activeKey) return sock.sendMessage(chatId, { text: '❌ No active party in this chat.' }, { quoted: msg });

      const resolved = GR.resolveCode(activeKey, db);
      if (!resolved.ok) return sock.sendMessage(chatId, { text: resolved.error }, { quoted: msg });
      const { gate } = resolved;

      const res = GR.ready(sender, gate);
      if (!res.ok) return sock.sendMessage(chatId, { text: `❌ ${res.error}` }, { quoted: msg });

      try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();

      const raid = gate.raid;
      const totalReady = raid.members.filter(m => m.ready).length;
      const totalMembers = raid.members.length;

      let responseText = `✅ *${player.name}* is now **READY**! (${totalReady}/${totalMembers} ready)`;
      if (res.allReadied) {
        responseText += `\n\n🎉 *ALL MEMBERS ARE READY!* Leader can run */party raid* to launch!`;
        // Push #102b: a Pro leader gets the launch button (theirs alone).
        try {
          const _leaderJid = raid.leader; let _leader = db.users?.[_leaderJid]; if (!_leader) { try { const _n = normaliseJid(_leaderJid); _leader = Object.values(db.users || {}).find(u => u && u.jid && normaliseJid(u.jid) === _n) || null; } catch (e) {} }
          if (_leader && UI.isPro(_leader) && Buttons?.sendButtons) {
            await sock.sendMessage(chatId, { text: responseText, mentions: [sender] }, { quoted: msg });
            await Buttons.sendButtons(sock, chatId, { text: `🚀 *${_leader.name}* — everyone is ready. Launch?`, mentions: [_leaderJid], buttons: Buttons.quickReplies([[`🚀 Party raid`, `/party raid ${_tapOf(_leaderJid)}`]]) });
            return;
          }
        } catch (e) {}
      }

      return sock.sendMessage(chatId, {
        text: responseText,
        mentions: [sender]
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════════════════════════════
    // /party raid (or start)
    // ═══════════════════════════════════════════════════════════════
    if (action === 'raid' || action === 'start') {
      if (!activeKey) return sock.sendMessage(chatId, { text: '❌ No active party in this chat.' }, { quoted: msg });

      const keyData = GKM.getKey(activeKey) || db.gateKeys?.[activeKey];
      if (!keyData) return sock.sendMessage(chatId, { text: '❌ Gate party not found.' }, { quoted: msg });

      const resolved = GR.resolveCode(activeKey, db);
      if (!resolved.ok) return sock.sendMessage(chatId, { text: resolved.error }, { quoted: msg });
      const { gate } = resolved;

      const raid = gate.raid;
      if (!raid) return sock.sendMessage(chatId, { text: '❌ No raid in progress.' }, { quoted: msg });
      if (raid.leader !== sender && normaliseJid(keyData.ownedBy) !== normaliseJid(sender)) {
        return sock.sendMessage(chatId, { text: '❌ Only the party leader can launch the raid!' }, { quoted: msg });
      }

      const notReady = raid.members.filter(m => !m.ready);
      if (notReady.length > 0) {
        const names = notReady.map(m => m.name).join(', ');
        return sock.sendMessage(chatId, {
          text: `❌ *Cannot start raid!* The following members are not ready:\n⚠️ ${names}\n\nAll members must run */party ready* before launching!`
        }, { quoted: msg });
      }

      { // 10-30 (owner): fewer than 3 raiders → the System asks once; the next /party start goes ahead (leader only).
        try { if (gate.raid && gate.raid.leader === sender && gate.raid.status === 'recruiting') { const _uw = GR.understaffGate(gate.raid); if (_uw) { try { GR.saveGateState(db, gate); } catch (e) {} saveDatabase(); return sock.sendMessage(chatId, { text: _uw }, { quoted: msg }); } } } catch (e) {}
      }
      const res = GR.start(sender, keyData, gate, db);
      if (!res.ok) return sock.sendMessage(chatId, { text: `❌ ${res.error}` }, { quoted: msg });

      try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();
      // Push #96d: Red Gate evolution / beast leak are announced right after the launch card.
      if (res.notes && res.notes.length) setTimeout(() => sock.sendMessage(chatId, { text: res.notes.join('\n\n') }).catch(() => {}), 1200);

      const rd = (gate && gate.ssWarped && GATE_RANKS['SS']) ? GATE_RANKS['SS'] : (GATE_RANKS[keyData.gateRank] || GATE_RANKS['E']); // 12-02: SS tear-open updates the card
      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `${rd.emoji} *DUNGEON RAID LAUNCHED!* 💎`, UI.PRO_BAR] : [`${rd.emoji} *DUNGEON RAID LAUNCHED!*`, UI.FREE_BAR]),
          `📍 Gate: *${rd.label}* [\`${activeKey}\`]`,
          strengthLine(gate),
          `🗺️ Entering Floor 1/${gate.totalFloors}`,
          ``,
          `👥 *RAID TEAM (${raid.members.length}):*`,
          ...raid.members.map(m => `  ${m.id === raid.leader ? '👑' : '⚔️'} ${m.name}`),
          ``,
          `⚔️ *COMBAT (auto-routed):*`,
          `/attack — attack the monster`,
          `/skill <name> — use a class skill`,
          `/party status — floor status`,
          `/party advance — next floor · /party boss — final floor`,
          ...(pro ? [FRAME, UI.PRO_MINI, `💎 *PRO BREACH* — floor 1/${gate.totalFloors} · ${raid.members.length} hunters`] : [FRAME, UI.upsell()]),
        ].filter(Boolean).join('\n'),
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════════════════════════════
    // /party leave
    // ═══════════════════════════════════════════════════════════════
    if (action === 'leave') {
      if (!activeKey) return sock.sendMessage(chatId, { text: '❌ No active party in this chat.' }, { quoted: msg });

      const resolved = GR.resolveCode(activeKey, db);
      if (!resolved.ok) return sock.sendMessage(chatId, { text: resolved.error }, { quoted: msg });
      const { gate, keyData } = resolved;

      const raid = gate.raid;
      if (!raid) return sock.sendMessage(chatId, { text: '❌ No active party.' }, { quoted: msg });
      // Push #96d: a DOUBLE DUNGEON is waiting → the leader's "leave" closes the gate for everyone.
      if (GR.doublePending(gate)) {
        if (!_isPartyLeader(raid, sender, db)) return sock.sendMessage(chatId, { text: `⛔ *Hard block.* Only the current party leader${_leaderName(raid, db)} decides whether the party proceeds into the Double Dungeon or leaves.` }, { quoted: msg });
        gate.doublePending = false; gate.doubleRoll = false;
        try { GR.clearGate(gate, activeKey, keyData, db, saveDatabase, { sock }); } catch (e) {}
        saveDatabase();
        return sock.sendMessage(chatId, { text: `🚪 *${player.name}* leads the party out. The second gate seals shut behind you — *GATE ${gate.id} CLEARED*.`, mentions: raid.members.map(m => m.id) }, { quoted: msg });
      }
      { const sr = GR.sealedReason(gate); if (sr) return sock.sendMessage(chatId, { text: sr }, { quoted: msg }); }
      // Push #96h-z20: you can only leave a party you are in.
      { const _nj = normaliseJid(sender); const _in = (raid.members || []).some(m => m.id === sender || normaliseJid(m.id) === _nj) || (gate.raiders || []).some(r => r === sender || normaliseJid(r) === _nj);
        if (!_in) return sock.sendMessage(chatId, { text: `❌ You are not in this party, *${player.name}*.` }, { quoted: msg }); }

      raid.members = (raid.members || []).filter(m => m.id !== sender && normaliseJid(m.id) !== normaliseJid(sender));
      gate.raiders = (gate.raiders || []).filter(r => r !== sender && normaliseJid(r) !== normaliseJid(sender));

      try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();

      return sock.sendMessage(chatId, {
        text: `✅ *${player.name}* left the party.\nRemaining members: ${raid.members.length}`
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════════════════════════════
    // /party kick @user
    // ═══════════════════════════════════════════════════════════════
    if (action === 'kick') {
      if (!activeKey) return sock.sendMessage(chatId, { text: '❌ No active party.' }, { quoted: msg });

      const targetJid = require('../../utils/target').resolve(msg, []);
      if (!targetJid) return sock.sendMessage(chatId, { text: '❌ Usage: /party kick @user' }, { quoted: msg });

      const resolved = GR.resolveCode(activeKey, db);
      if (!resolved.ok) return sock.sendMessage(chatId, { text: resolved.error }, { quoted: msg });
      const { gate, keyData } = resolved;

      const raid = gate.raid;
      if (!raid) return sock.sendMessage(chatId, { text: '❌ No active party.' }, { quoted: msg });

      if (raid.leader !== sender && normaliseJid(keyData.ownedBy) !== normaliseJid(sender)) {
        return sock.sendMessage(chatId, { text: '❌ Only the party leader can kick members!' }, { quoted: msg });
      }
      { const sr = GR.sealedReason(gate); if (sr) return sock.sendMessage(chatId, { text: sr }, { quoted: msg }); } // Push #96d

      raid.members = (raid.members || []).filter(m => m.id !== targetJid);
      gate.raiders = (gate.raiders || []).filter(r => r !== targetJid);

      try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();

      const targetPlayer = db.users?.[targetJid];
      return sock.sendMessage(chatId, {
        text: `🪓 *${targetPlayer?.name || targetJid.split('@')[0]}* was kicked from the party by leader.`
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════════════════════════════
    // Batch-47: /party absorbs every /gateraid function — advance, boss,
    // heal, revive, attack, skill all run keyless against this chat's raid.
    // ═══════════════════════════════════════════════════════════════
    // ═════════════════════════════════════════════════════════════
    // Push #96d: /party proceed — leader enters the DOUBLE DUNGEON
    // ═════════════════════════════════════════════════════════════
    if (action === 'proceed' || action === 'continue') {
      if (!activeKey) return sock.sendMessage(chatId, { text: '❌ No active raid in this chat.' }, { quoted: msg });
      const resolved = GR.resolveCode(activeKey, db);
      if (!resolved.ok) return sock.sendMessage(chatId, { text: resolved.error }, { quoted: msg });
      const { gate, keyData } = resolved;
      if (!GR.doublePending(gate)) return sock.sendMessage(chatId, { text: '❌ No second gate is waiting here.' }, { quoted: msg });
      if (!_isPartyLeader(gate.raid, sender, db)) return sock.sendMessage(chatId, { text: `⛔ *Hard block.* Only the current party leader${_leaderName(gate.raid, db)} decides whether the party proceeds into the Double Dungeon or leaves.` }, { quoted: msg });
      const ev = GR.evolveDouble(gate, db);
      if (!ev.ok) return sock.sendMessage(chatId, { text: `❌ ${ev.error}` }, { quoted: msg });
      try { GR.saveGateState(db, gate); } catch (e) {}
      saveDatabase();
      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `🌀 *DOUBLE DUNGEON — ENTERED* 💎`, UI.PRO_BAR] : [`🌀 *DOUBLE DUNGEON — ENTERED*`, UI.FREE_BAR]),
          `❓ Rank: *HIDDEN* (B, A or S) · ${ev.floors} floors`,
          strengthLine(gate),
          `🔒 Sealed — nobody can join, leave or flee.`,
          `👥 Survivors: ${gate.raid.members.map(m => `${m.id === gate.raid.leader ? '👑' : '⚔️'} ${m.name}`).join(', ')}`,
          ``,
          `/attack · /skill <name> · /party advance · /party boss`,
          `🎁 Clear it and every survivor chooses a Blessed or Cursed box.`,
        ].filter(Boolean).join('\n'),
        mentions: gate.raid.members.map(m => m.id),
      }, { quoted: msg });
    }

    if (['advance', 'boss', 'heal', 'revive', 'attack', 'skill'].includes(action)) {
      if (!activeKey) {
        return sock.sendMessage(chatId, { text: '❌ No active raid in this chat. Start one: /party create --<KEY>' }, { quoted: msg });
      }
      const GateRaidCmd = require('./gateraid');
      return GateRaidCmd.execute(sock, msg, [activeKey, action, ...args.slice(1)], getDatabase, saveDatabase, sender);
    }

    return sock.sendMessage(chatId, {
      text: '❌ Usage: /party [create|join|ready|raid|advance|boss|proceed|status|heal|revive|leave|kick]'
    }, { quoted: msg });
  }
};
