// ═══════════════════════════════════════════════════════════════
// /attacks — Attack Pattern Management & Universal Combat Attack
//
// /attacks                   — show equipped attack patterns
// /attack                    — execute combat attack (in battle) or show patterns
// /attack <pattern_id>       — execute pattern attack in active battle
// /attacks shop              — browse today's shop
// /attacks buy <number>      — buy from shop
// /attacks equip <number>    — equip a pattern (max 10 slots)
// ═══════════════════════════════════════════════════════════════

'use strict';

const DB   = require('../../rpg/utils/AttackPatternDB');
const Shop = require('../../rpg/utils/AttackShop');
const GKM  = require('../../rpg/dungeons/GateKeyManager');
const GR = require('../../rpg/dungeons/GateRaid'); // Push #29: cold-memory revive
const { GateManager } = require('../../rpg/dungeons/GateManager');
const Buttons = (() => { try { return require('../../utils/buttons'); } catch (e) { return null; } })();

const MAX_EQUIPPED = 10;

function initAP(player) {
  if (!player.attackPatterns) player.attackPatterns = { owned: [], equipped: [] };
  if (!Array.isArray(player.attackPatterns.owned))    player.attackPatterns.owned = [];
  if (!Array.isArray(player.attackPatterns.equipped)) player.attackPatterns.equipped = [];
  return player.attackPatterns;
}

function normaliseJid(jid) {
  return jid?.split('@')[0]?.split(':')[0]?.replace(/[^0-9]/g, '') || '';
}

function detectActiveCombat(player, chatId, db, sender) {
  const sNum = normaliseJid(sender || player.id || player.jid || player._id);

  // 1. PvP Battle — only in the duel's home GC (owner 12-02)
  if (require('../../rpg/utils/PvpScope').inPvpHere(player, chatId)) {
    return { type: 'pvp', battle: player.pvpBattle };
  }

  // Push #96h-z9: Instance dungeon (DM only) — /attack and /attack <id> route into it.
  if (player.instance && player.instance.active && !String(chatId || '').endsWith('@g.us')) return { type: 'instance' };

  // 2. Solo Dungeon
  if (player.dungeon && (player.dungeon.currentBattle || player.dungeon.inDungeon)) {
    return { type: 'dungeon', dungeon: player.dungeon };
  }

  // 3. Gate Raid in current chat
  const gc = GKM.getDungeonGC(chatId);
  if (gc?.activeKeyId) {
    const keyData = GKM.getKey(gc.activeKeyId) || db.gateKeys?.[gc.activeKeyId];
    if (keyData) {
      // Push #29: revive the persisted raid when memory is cold — post-restart
      // /attack failed here while /party attack self-healed (same call it uses).
      let gate = GateManager.getGate(keyData.gateId);
      if (!gate) {
        try {
          const revived = GR.resolveCode(gc.activeKeyId, db);
          if (revived.ok) gate = revived.gate;
        } catch (e) {}
      }
      if (gate && gate.raid && gate.raid.status === 'active') {
        const isMember = gate.raid.members?.some(m => normaliseJid(m.id) === sNum);
        if (isMember) {
          return { type: 'gateraid', gate, key: gc.activeKeyId, keyData };
        }
      }
    }
  }

  // Check all active gates
  for (const gate of Object.values(GateManager.gates || {})) {
    if (gate.raid && gate.raid.status === 'active') {
      const isMember = gate.raid.members?.some(m => normaliseJid(m.id) === sNum);
      // Push #96h-m: a raid only plays out in its own GC — from another group, /attack is NOT a raid move.
      if (isMember && String(chatId || '').endsWith('@g.us')) { const _kd = GKM.getKey(gate.raid.key); const _home = (_kd && _kd.dungeonChatId) || gate.chatId; if (_home && String(_home).endsWith('@g.us') && _home !== chatId) continue; }
      if (isMember) {
        return { type: 'gateraid', gate, key: gate.raid.key, keyData: GKM.getKey(gate.raid.key) };
      }
    }
  }

  return null;
}

module.exports = {
  name: 'attacks',
  aliases: ['attack', 'ap', 'patterns'],
  description: 'Manage attack patterns or execute attack in active combat',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key?.remoteJid;
    const db     = getDatabase();
    const player = db.users?.[sender];
    if (!player) return sock.sendMessage(chatId, { text: '❌ Register first!' }, { quoted: msg });
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    const ap  = initAP(player);
    const sub = (args[0] || '').toLowerCase();

    const managementCmds = ['shop', 'buy', 'equip', 'unequip', 'all', 'info', 'rank', 'purchase'];
    const isManagement = managementCmds.includes(sub);

    // ── Push #102: tap menu — /attack again → plain / pattern / skill (gate raids) ──
    if (sub === 'again' || sub === 'menu' || sub === 'pickpattern' || sub === 'pickskill') {
      const B = require('../../utils/buttons');
      // Push #102b: the button belongs to the hunter who just struck
      const _tapArg = args.find(a => /^--tap:\d+$/i.test(String(a || '')));
      if (_tapArg) { const _who = _tapArg.split(':')[1]; const _me = String(sender).split('@')[0].split(':')[0]; let _mine = _who === _me; try { const m = db.lidMap && db.lidMap[_me]; if (m && String(m).replace(/\D/g, '') === _who) _mine = true; } catch (e) {} if (!_mine) return sock.sendMessage(chatId, { text: `❌ That button belongs to another hunter — type */attack* yourself.` }, { quoted: msg }); }
      const GR = require('../../rpg/dungeons/GateRaid');
      const combat = detectActiveCombat(player, chatId, db, sender);
      if (!combat || combat.type !== 'gateraid' || !combat.gate) return sock.sendMessage(chatId, { text: `❌ The tap menu works inside a gate raid. Type */attack*, */attack <id>* or */cast <skill>*.` }, { quoted: msg });
      if (!pro) return sock.sendMessage(chatId, { text: `💎 Tap menus are a *PRO* perk — please type your command: */attack*, */attack <id>* or */cast <skill>*.\n${UI.upsell()}` }, { quoted: msg });
      const gate = combat.gate;
      const _ch = GR.getChooseLock(gate.id);
      if (_ch && GR.GKM.normaliseJid(_ch.holder) !== GR.GKM.normaliseJid(sender)) return sock.sendMessage(chatId, { text: `🎯 *${_ch.name}* is picking their move — hold on.` }, { quoted: msg });
      if (sub === 'again' || sub === 'menu') {
        return B.sendButtons(sock, chatId, {
          text: `⚔️ *${player.name}* — choose your move:`,
          buttons: B.quickReplies([['⚔️ Plain attack', '/attack'], ['🎯 Attack pattern', `/attack pickpattern ${_tapArg || ''}`.trim()], ['✨ Skill', `/attack pickskill ${_tapArg || ''}`.trim()]]),
        }, msg);
      }
      // pattern / skill: lock the floor for ≤60s and wait for a plain reply (or "nil").
      const PP = require('../../rpg/utils/PlainPrompt');
      const wantPattern = sub === 'pickpattern';
      GR.setChooseLock(gate.id, sender, player.name);
      const forms = [sender, msg.key?.participant, msg.participant, msg.key?.participantAlt].filter(Boolean);
      PP.expect(chatId, forms, (text, { cancelled }) => {
        GR.clearChooseLock(gate.id, sender);
        if (cancelled) return { reply: `🔓 *${player.name}* cancelled — open play again.` };
        const t = String(text).trim().replace(/^\//, '');
        if (!t) return { reply: `❌ Nothing picked — open play again.` };
        return { command: wantPattern ? `/attack ${t}` : `/cast ${t}` };
      }, GR.CHOOSE_LOCK_MS);
      setTimeout(() => { try { if (GR.clearChooseLock(gate.id, sender)) PP.cancel(chatId, forms); } catch (e) {} }, GR.CHOOSE_LOCK_MS + 500).unref?.();
      const eq = (ap.equipped || []).map((id, i) => { const a = DB.generateAttack(id); return `${i + 1}. *#${id}* ${a ? a.name : ''}`.trim(); }).slice(0, 8).join('\n');
      return sock.sendMessage(chatId, {
        text: wantPattern
          ? `🎯 *${player.name}* — reply with the *equipped attack id* you want to use (60s). Type *nil* to cancel.${eq ? `\n\n${eq}` : ''}`
          : `✨ *${player.name}* — reply with the *skill name* you want to cast (60s). Type *nil* to cancel.`,
      }, { quoted: msg });
    }

    // ── Combat Check (if not explicit management subcommand) ──
    if (!isManagement) {
      const combat = detectActiveCombat(player, chatId, db, sender);
      if (combat) {
        if (combat.type === 'pvp') {
          const PvpCmd = require('./pvp');
          return PvpCmd.execute(sock, msg, ['attack', ...args], getDatabase, saveDatabase, sender);
        }
        if (combat.type === 'instance') {
          const InstanceCmd = require('./instance');
          return InstanceCmd.execute(sock, msg, ['attack', ...args], getDatabase, saveDatabase, sender);
        }
        if (combat.type === 'dungeon') {
          const DungeonCmd = require('./dungeon');
          return DungeonCmd.execute(sock, msg, ['attack', ...args], getDatabase, saveDatabase, sender);
        }
        if (combat.type === 'gateraid') {
          const GateRaidCmd = require('./gateraid');
          return GateRaidCmd.execute(sock, msg, [combat.key, 'attack', ...args], getDatabase, saveDatabase, sender);
        }
      }
    }

    // ── /attacks (show equipped) ───────────────────────────────────────────────
    if (!sub || sub === 'equipped') {
      if (ap.equipped.length === 0) {
        return sock.sendMessage(chatId, {
          text: [
            ...(pro ? [UI.PRO_BAR, `🥋 *ATTACK PATTERNS* 💎`, UI.PRO_BAR] : [`🥋 *ATTACK PATTERNS*`, UI.FREE_BAR]),
            ``,
            `No patterns equipped.`,
            `Owned: ${ap.owned.length} | Slots: 0/${MAX_EQUIPPED}`,
            ``,
            `📌 /attacks shop — browse today's shop`,
            `📌 /attacks buy <#> — purchase a pattern`,
            FRAME,
            ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — ${ap.owned.length} owned`] : [UI.upsell()]),
          ].join('\n'),
        }, { quoted: msg });
      }

      const lines = ap.equipped.map((id, i) => {
        const atk = DB.generateAttack(id);
        if (!atk) return `  ${i+1}. #${id} *(invalid)*`;
        const re  = DB.RANK_EMOJI[atk.rank] || '⬜';
        const eff = atk.effect ? ` ${atk.effect.emoji}` : '';
        return `  ${i+1}. ${re} *#${id}* ${atk.name}${eff} Dmg×${atk.dmgMult} Atk×${atk.atkMult} Def×${atk.defMult} Spd×${atk.speedMult} Crit×${atk.critMult} ${atk.accuracy}% ${atk.cooldownSec}s`;
      });

      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `🥋 *${player.name}'s ATTACK PATTERNS* 💎`, UI.PRO_BAR] : [`🥋 *${player.name}'s ATTACK PATTERNS*`, UI.FREE_BAR]),
          `Slots: ${ap.equipped.length}/${MAX_EQUIPPED} | Owned: ${ap.owned.length}`,
          ``,
          ...lines,
          ``,
          `📌 /attack <#> — execute in active combat`,
          `📌 /attacks all — see all owned`,
          `📌 /attacks equip <#> — equip a pattern`,
          FRAME,
          ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — ${ap.equipped.length}/${MAX_EQUIPPED} slots`] : [UI.upsell()]),
        ].join('\n'),
      }, { quoted: msg });
    }

    // ── /attacks all ──────────────────────────────────────────────────────────
    if (sub === 'all') {
      if (ap.owned.length === 0) {
        return sock.sendMessage(chatId, {
          text: `🥋 You don't own any attack patterns yet.\nBrowse: */attacks shop*`,
        }, { quoted: msg });
      }

      const lines = ap.owned.map(id => {
        const atk = DB.generateAttack(id);
        if (!atk) return null;
        const isEquipped = ap.equipped.includes(id);
        return DB.formatAttack(atk, true) + (isEquipped ? ' ✅' : '');
      }).filter(Boolean);

      const pageSize = 20;
      const pages = Math.max(1, Math.ceil(lines.length / pageSize));
      const pageArgs = args.slice(1).map(x => String(x || '').toLowerCase());
      let page = 1;
      const pToken = pageArgs.find(x => /^p(?:age)?\d+$/.test(x));
      if (pToken) page = parseInt(pToken.replace(/^p(?:age)?/, ''), 10) || 1;
      else if (pageArgs[0] === 'page' || pageArgs[0] === 'p') page = parseInt(pageArgs[1], 10) || 1;
      page = Math.max(1, Math.min(pages, page));
      const chunk = lines.slice((page - 1) * pageSize, page * pageSize);
      const pageText = [
        ...(pro ? [UI.PRO_BAR, `🥋 *ALL OWNED PATTERNS (${ap.owned.length})* 💎`, UI.PRO_BAR] : [`🥋 *ALL OWNED PATTERNS (${ap.owned.length})*`, UI.FREE_BAR]),
        `✅ = equipped · Page *${page}/${pages}* · slots ${ap.equipped.length}/${MAX_EQUIPPED}`,
        ``, ...chunk, ``, FRAME,
        ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — ${ap.owned.length} owned`] : [UI.upsell()]),
      ].join('\n');
      // Pro gets native page navigation and quick equip buttons (WhatsApp caps at 3).
      // Free players receive the same complete paginated text with /attacks all page N instructions.
      if (pro && Buttons) {
        const btns = [];
        if (page > 1) btns.push([`⬅️ Page ${page - 1}`, `/attacks all page ${page - 1}`]);
        if (page < pages) btns.push([`➡️ Page ${page + 1}`, `/attacks all page ${page + 1}`]);
        if (ap.equipped.length < MAX_EQUIPPED) {
          for (const id of ap.owned.filter(id => !ap.equipped.includes(id)).slice((page - 1) * pageSize, page * pageSize)) {
            btns.push([`⚔️ Equip #${id}`, `/attacks equip ${id}`]);
            if (btns.length >= 3) break;
          }
        }
        if (btns.length) { try { return await Buttons.sendButtons(sock, chatId, { text: pageText, buttons: Buttons.quickReplies(btns.slice(0, 3)) }, msg); } catch (e) {} }
      }
      return sock.sendMessage(chatId, { text: `${pageText}\n📄 Pages: /attacks all page <1-${pages}>` }, { quoted: msg });
    }

    // ── /attacks info <number> ────────────────────────────────────────────────
    if (sub === 'info') {
      const num = parseInt(args[1]);
      if (isNaN(num) || num < 1 || num > 750) {
        return sock.sendMessage(chatId, { text: '❌ Usage: /attacks info <1–750>' }, { quoted: msg });
      }
      const atk = DB.generateAttack(num);
      if (!atk) return sock.sendMessage(chatId, { text: '❌ Invalid attack number.' }, { quoted: msg });

      const owned    = ap.owned.includes(num);
      const equipped = ap.equipped.includes(num);

      const _infoText = [
        ...(pro ? [UI.PRO_BAR] : [UI.FREE_BAR]),
        DB.formatAttack(atk),
        ``,
        owned    ? `✅ *Owned*${equipped ? ' | ⚔️ Equipped' : ''}` : `❌ Not owned`,
        FRAME,
        ...(pro ? [UI.PRO_MINI, equipped ? `💎 *PRO ARSENAL* — equipped` : owned ? `💎 *PRO ARSENAL* — owned` : `💎 *PRO ARSENAL* — not owned`] : [UI.upsell()]),
      ].join('\n');
      // Buy / Equip shortcut button (nothing to do when already equipped).
      if (pro && Buttons && !equipped) {
        try {
          const _infoBtns = owned
            ? Buttons.quickReplies([[`⚔️ Equip #${num}`, `/attacks equip ${num}`]])
            : Buttons.quickReplies([[`🛒 Buy #${num}`, `/attacks buy ${num}`]]);
          return await Buttons.sendButtons(sock, chatId, { text: _infoText, buttons: _infoBtns }, msg);
        } catch (e) { /* fall through to plain text */ }
      }
      return sock.sendMessage(chatId, { text: _infoText }, { quoted: msg });
    }

    // ── /attacks equip <number> ───────────────────────────────────────────────
    if (sub === 'equip') {
      const num = parseInt(args[1]);
      if (isNaN(num)) return sock.sendMessage(chatId, { text: '❌ Usage: /attacks equip <number>' }, { quoted: msg });

      if (!ap.owned.includes(num)) {
        return sock.sendMessage(chatId, { text: `❌ You don't own Attack #${num}.\nBuy it first: */attacks shop*` }, { quoted: msg });
      }
      if (ap.equipped.includes(num)) {
        return sock.sendMessage(chatId, { text: `⚠️ Attack #${num} is already equipped.` }, { quoted: msg });
      }
      if (ap.equipped.length >= MAX_EQUIPPED) {
        return sock.sendMessage(chatId, {
          text: `❌ All ${MAX_EQUIPPED} slots are full.\nUse */attacks unequip <#>* to free a slot.`,
        }, { quoted: msg });
      }

      ap.equipped.push(num);
      saveDatabase();

      const atk = DB.generateAttack(num);
      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `✅ *Attack #${num} Equipped* 💎`, UI.PRO_BAR] : [`✅ *Attack #${num} Equipped*`, UI.FREE_BAR]),
          `${DB.RANK_EMOJI[atk.rank]} ${atk.name}`,
          `Slot ${ap.equipped.length}/${MAX_EQUIPPED}`,
          ``,
          `Use in combat: */attack ${num}*`,
          FRAME,
          ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — ${ap.equipped.length}/${MAX_EQUIPPED} slots`] : [UI.upsell()]),
        ].join('\n'),
      }, { quoted: msg });
    }

    // ── /attacks unequip <number> ─────────────────────────────────────────────
    if (sub === 'unequip') {
      const num = parseInt(args[1]);
      if (isNaN(num)) return sock.sendMessage(chatId, { text: '❌ Usage: /attacks unequip <number>' }, { quoted: msg });

      const idx = ap.equipped.indexOf(num);
      if (idx === -1) {
        return sock.sendMessage(chatId, { text: `❌ Attack #${num} is not equipped.` }, { quoted: msg });
      }

      ap.equipped.splice(idx, 1);
      saveDatabase();

      return sock.sendMessage(chatId, {
        text: `✅ Attack #${num} unequipped. Slots: ${ap.equipped.length}/${MAX_EQUIPPED}`,
      }, { quoted: msg });
    }

    // ── /attacks rank <E|D|C|B|A|S> ──────────────────────────────────────────
    if (sub === 'rank') {
      const rankArg = (args[1] || '').toUpperCase();
      const cfg     = DB.RANK_CONFIG[rankArg];
      if (!cfg) {
        return sock.sendMessage(chatId, {
          text: `❌ Usage: /attacks rank <E|D|C|B|A|S>`,
        }, { quoted: msg });
      }

      const sample = DB.getAttacksInRange(cfg.range[0], Math.min(cfg.range[0] + 9, cfg.range[1]));
      const costInfo = (rankArg === 'S' || rankArg === 'A') ? `💠 Nexus + 💎 Mana Stones (same ladder as /store)` : `💠 Nexus (same ladder as /store)`;

      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `${DB.RANK_EMOJI[rankArg]} *${rankArg}-Rank Attack Patterns* 💎`, UI.PRO_BAR] : [`${DB.RANK_EMOJI[rankArg]} *${rankArg}-Rank Attack Patterns*`, UI.FREE_BAR]),
          `Range: #${cfg.range[0]}–#${cfg.range[1]}`,
          `Currency: ${costInfo}`,
          cfg.hasEffect ? `⚡ Has special effects` : ``,
          ``,
          `*Sample (first 10):*`,
          ...sample.map(a => DB.formatAttack(a, true)),
          ``,
          `📌 /attacks info <#> for full details`,
          `📌 /attacks shop for today's available patterns`,
          FRAME,
          ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — ${rankArg}-Rank range`] : [UI.upsell()]),
        ].filter(l => l !== '').join('\n'),
      }, { quoted: msg });
    }

    // ── /attacks shop ─────────────────────────────────────────────────────────
    if (sub === 'shop') {
      const items = Shop.getShopDisplay(db);

      // 3-line shop rows (name / stats / effect+price) + blank spacer, so long
      // mult rows stay readable on narrow screens.
      const lines = items.flatMap((atk, i) => {
        const re  = DB.RANK_EMOJI[atk.rank] || '⬜';
        const eff = atk.effect ? ` ${atk.effect.emoji} ${atk.effect.label} ${atk.effect.chance}%` : 'No effect';
        const owned = ap.owned.includes(atk.id);
        const stock = atk.inStock ? '' : ' *(Sold Out)*';
        const ownedMark = owned ? ' ✅' : '';
        const costStr = atk.cost.shopNexus > 0 && atk.cost.shopStones > 0
          ? `${atk.cost.shopNexus.toLocaleString()} 💠 + ${atk.cost.shopStones.toLocaleString()} 💎`
          : atk.cost.shopNexus > 0
          ? `${atk.cost.shopNexus.toLocaleString()} Nexus`
          : `${atk.cost.shopStones.toLocaleString()} MS`;
        return [
          `${i + 1}. ${re} *#${atk.id}* ${atk.name}${stock}${ownedMark}`,
          `   📊 Dmg×${atk.dmgMult} Atk×${atk.atkMult} Def×${atk.defMult} Spd×${atk.speedMult} Crit×${atk.critMult} │ 🎯 ${atk.accuracy}% │ ⏳ ${atk.cooldownSec}s cd`,
          `   ${eff} │ 💰 ${costStr}`,
          ``,
        ];
      });

      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `🥋 *ATTACK PATTERN SHOP* 💎`, UI.PRO_BAR] : [`🥋 *ATTACK PATTERN SHOP*`, UI.FREE_BAR]),
          `Resets daily at WAT midnight`,
          `N = Nexus | MS = Mana Stones`,
          `✅ = already owned`,
          ``,
          ...lines,
          ``,
          `📌 /attacks buy <#> — purchase`,
          `📌 /attacks info <#> — view details`,
          FRAME,
          ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — ${items.length} in stock`] : [UI.upsell()]),
        ].join('\n'),
      }, { quoted: msg });
    }

    // ── /attacks buy <number> ─────────────────────────────────────────────────
    if (sub === 'buy' || sub === 'purchase') {
      const num = parseInt(args[1]);
      if (isNaN(num) || num < 1 || num > 750) {
        return sock.sendMessage(chatId, { text: '❌ Usage: /attacks buy <1–750>' }, { quoted: msg });
      }

      const result = Shop.purchaseFromShop(num, sender, db, saveDatabase);
      if (!result.success) {
        return sock.sendMessage(chatId, { text: `❌ ${result.error}` }, { quoted: msg });
      }

      const atk = result.attack;
      const re  = DB.RANK_EMOJI[atk.rank];

      // Push #96h-w: tap-to-equip right after buying.
      try { if (Buttons) { const _buyCard = [
          ...(pro ? [UI.PRO_BAR, `🥋 *ATTACK PATTERN ACQUIRED* 💎`, UI.PRO_BAR] : [`🥋 *ATTACK PATTERN ACQUIRED*`, UI.FREE_BAR]),
          ``, `${re} *#${atk.id} — ${atk.name}*`, `Rank: ${atk.rank}-Rank | ×${atk.dmgMult} ATK`,
          atk.effect ? `${atk.effect.emoji} ${atk.effect.label} (${atk.effect.chance}% | ${atk.effect.duration}t)` : `No special effect`,
          ``, `_${atk.flavour}_`, ``, `📌 /attack ${num} — use in active combat (once equipped)`, FRAME,
          ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — #${atk.id} · ${ap.owned.length} owned`] : [UI.upsell()]),
        ].join('\n');
        return await Buttons.sendButtons(sock, chatId, { text: _buyCard, buttons: Buttons.quickReplies([[`⚔️ Equip #${num}`, `/attacks equip ${num}`], [`📋 My patterns`, `/attacks all`]]) }, msg); } } catch (e) {}
      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `🥋 *ATTACK PATTERN ACQUIRED* 💎`, UI.PRO_BAR] : [`🥋 *ATTACK PATTERN ACQUIRED*`, UI.FREE_BAR]),
          ``,
          `${re} *#${atk.id} — ${atk.name}*`,
          `Rank: ${atk.rank}-Rank | ×${atk.dmgMult} ATK`,
          atk.effect ? `${atk.effect.emoji} ${atk.effect.label} (${atk.effect.chance}% | ${atk.effect.duration}t)` : `No special effect`,
          ``,
          `_${atk.flavour}_`,
          ``,
          `📌 /attacks equip ${num} — equip it now`,
          `📌 /attack ${num} — use in active combat`,
          FRAME,
          ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — #${atk.id} · ${ap.owned.length} owned`] : [UI.upsell()]),
        ].join('\n'),
      }, { quoted: msg });
    }
    // (Push #96h-w: the ACQUIRED card above is sent with an Equip button — see _buyCard)

    // ── Push #88d: /attacks sell <#> — 10% of what you paid (a 90% loss) ──────
    if (sub === 'sell') {
      const num = parseInt(args[1]);
      if (isNaN(num) || num < 1 || num > 750) return sock.sendMessage(chatId, { text: `❌ Usage: /attacks sell <#>\n\n⚠️ The shop buys back at *${Shop.SELL_BACK_PCT}%* of what you paid — a 90% loss.` }, { quoted: msg });
      if (!ap.owned.includes(num)) return sock.sendMessage(chatId, { text: `❌ You don't own Attack #${num}. /attacks all` }, { quoted: msg });
      const confirm = (args[2] || '').toLowerCase() === 'confirm';
      const peek = DB.generateAttack(num);
      const paid = (ap.paid || {})[num] || null;
      const bN = paid ? paid.nexus : (peek?.cost?.shopNexus || 0), bS = paid ? paid.stones : (peek?.cost?.shopStones || 0);
      if (!confirm) {
        const _sellText = [
          `🥋 *SELL ATTACK #${num} — ${peek?.name || ''}?*`, FRAME,
          `You paid: 💠 ${bN.toLocaleString()} · 💎 ${bS.toLocaleString()}`,
          `Shop offers *${Shop.SELL_BACK_PCT}%*: 💠 ${Math.floor(bN / 10).toLocaleString()} · 💎 ${Math.floor(bS / 10).toLocaleString()}`,
          `⚠️ That is a *90% loss*. This cannot be undone.`,
          ``,
          `Confirm: */attacks sell ${num} confirm*`,
        ].join('\n');
        // Push #88f: confirmation BUTTONS (falls back to the typed confirm).
        if (Buttons) {
          try {
            const _btns = Buttons.quickReplies([[`✅ Sell #${num} (10%)`, `/attacks sell ${num} confirm`], [`❌ Keep it`, `/attacks info ${num}`]]);
            return await Buttons.sendButtons(sock, chatId, { text: _sellText, buttons: _btns }, msg);
          } catch (e) {}
        }
        return sock.sendMessage(chatId, { text: _sellText }, { quoted: msg });
      }
      const r = Shop.sellToShop(num, sender, db, saveDatabase);
      if (!r.success) return sock.sendMessage(chatId, { text: `❌ ${r.error}` }, { quoted: msg });
      return sock.sendMessage(chatId, { text: [
        ...(pro ? [UI.PRO_BAR, `🥋 *ATTACK SOLD* 💎`, UI.PRO_BAR] : [`🥋 *ATTACK SOLD*`, UI.FREE_BAR]),
        `${DB.RANK_EMOJI[r.attack.rank] || ''} *#${r.attack.id} — ${r.attack.name}* returned to the shop.`,
        `↩️ Refund (${r.pct}%): 💠 +${r.refundNexus.toLocaleString()} · 💎 +${r.refundStones.toLocaleString()}`,
        `💰 Balance: 💠 ${(player.gold || 0).toLocaleString()} · 💎 ${(player.manaCrystals || 0).toLocaleString()}`,
      ].join('\n') }, { quoted: msg });
    }

    // ── Fallback ──────────────────────────────────────────────────────────────
    return sock.sendMessage(chatId, {
      text: [
        ...(pro ? [UI.PRO_BAR, `🥋 *ATTACK PATTERN COMMANDS* 💎`, UI.PRO_BAR] : [`🥋 *ATTACK PATTERN COMMANDS*`, UI.FREE_BAR]),
        `/attacks              — equipped patterns`,
        `/attacks all          — all owned patterns`,
        `/attacks info <#>     — view any pattern`,
        `/attacks equip <#>    — equip (max 10)`,
        `/attacks unequip <#>  — free a slot`,
        `/attacks rank <rank>  — browse by rank`,
        `/attacks shop         — today's shop`,
        `/attacks buy <#>      — purchase`,
        `/attacks sell <#>     — sell back (10% refund)`,
        FRAME,
        ...(pro ? [UI.PRO_MINI, `💎 *PRO ARSENAL* — ${ap.equipped.length}/${MAX_EQUIPPED} equipped`] : [UI.upsell()]),
      ].join('\n'),
    }, { quoted: msg });
  },
};
