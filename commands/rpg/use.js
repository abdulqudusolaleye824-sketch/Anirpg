// ═══════════════════════════════════════════════════════════════
// /use — Use consumable items (potions, revives, Guild Victory Cards)
//
// Usage:
//   /use              — show inventory
//   /use lower        — use Lower Health Potion (10% HP)
//   /use medium       — use Medium Health Potion (25% HP)
//   /use higher       — use Higher Health Potion (50% HP)
//   /use heal         — use highest available Health Potion
//   /use energy       — use an Energy Potion
//   /use senzu        — Senzu Bean: +75% max HP & Ki instantly (once per battle, 10-min cooldown)
//   /use revive       — use a Revive Token
//   /use GVC --gold   — use Gold Guild Victory Card
// ═══════════════════════════════════════════════════════════════

'use strict';
// Push #85: HP ceiling incl. gear/title
const _effMax = (p) => { try { return require('../../rpg/utils/GearSystem').effectiveMaxHp(p); } catch (e) { return (p && p.stats && p.stats.maxHp) || 100; } };

const { checkInBattle } = require('../../rpg/utils/RegenManager');

module.exports = {
  name: 'use',
  description: 'Use consumable items (potions, revives, Guild Victory Cards)',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const player = db.users[sender];

    if (!player) {
      await sock.sendMessage(chatId, { text: '❌ You are not registered! Use /register' }, { quoted: msg });
      return;
    }
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    if (!player.inventory) {
      player.inventory = { lowerHealthPotions: 0, mediumHealthPotions: 0, higherHealthPotions: 0, healthPotions: 0, energyPotions: 0, reviveTokens: 0, cards: {} };
    }
    if (!player.inventory.cards) player.inventory.cards = {};

    const fullText = (args.join(' ') || '').toLowerCase();
    const action   = args[0]?.toLowerCase();

    // ═══════════════════════════════════════
    // 🥝 USE SENZU BEAN — owner (12-02): +75% max HP AND +75% max Ki, INSTANTLY.
    // Once per battle (per fight) and once per 10 minutes per hunter.
    // ═══════════════════════════════════════
    if (action === 'senzu' || action === 'senzubean' || action === 'senzu-bean') {
      const inv = player.inventory;
      const beanItems = (inv.items || []).filter(i => i && /senzu/i.test(String(i.name || '')));
      const beans = (inv.senzuBeans || 0) + beanItems.reduce((n, i) => n + Math.max(1, Number(i.count || i.qty || i.quantity || 1)), 0);
      if (beans <= 0) {
        return sock.sendMessage(chatId, { text: '❌ You have no Senzu Beans!\n\n🥝 Senzu Beans restore 75% of max HP and 75% of max Ki, instantly — once per battle, at most once every 10 minutes.\nSaiyans receive them in /daily.' }, { quoted: msg });
      }
      const _now = Date.now();
      const _coolLeft = Math.max(0, 10 * 60 * 1000 - (Number(player.senzuUsedAt) || 0));
      if (Number(player.senzuUsedAt) && _coolLeft > 0) {
        const _min = Math.ceil(_coolLeft / 60000);
        return sock.sendMessage(chatId, { text: `❌ Senzu Beans need time to settle — you can eat another in *${_min} min*.` }, { quoted: msg });
      }
      const _inBattle = (() => { try { return !!checkInBattle(player, db, chatId); } catch (e) { return false; } })();
      if (_inBattle && player.senzuUsedFight) {
        return sock.sendMessage(chatId, { text: '❌ You already ate your Senzu Bean THIS battle — once per battle.' }, { quoted: msg });
      }
      if ((inv.senzuBeans || 0) > 0) { inv.senzuBeans--; }
      else if (beanItems.length) {
        const bi = beanItems[0]; const qty = Math.max(1, Number(bi.count || bi.qty || bi.quantity || 1));
        if (qty > 1) { bi.count = qty - 1; } else { const idx = (inv.items || []).indexOf(bi); if (idx >= 0) inv.items.splice(idx, 1); }
      }
      const _mxE = Number(player.stats?.maxEnergy) || 100;
      const _mxH = _effMax(player);
      const _beforeE = Number(player.stats?.energy) || 0;
      const _beforeH = Number(player.stats?.hp) || 0;
      player.stats.energy = Math.min(_mxE, _beforeE + Math.max(1, Math.ceil(_mxE * 0.75)));
      player.stats.hp = Math.min(_mxH, _beforeH + Math.max(1, Math.ceil(_mxH * 0.75)));
      player.senzuUsedAt = _now;
      if (_inBattle) player.senzuUsedFight = true;
      saveDatabase();
      return sock.sendMessage(chatId, { text: `${FRAME}\n🥝 *SENZU BEAN!*\n${FRAME}\n❤️ +${player.stats.hp - _beforeH} HP → ${player.stats.hp}/${_mxH}\n${player.energyColor || '🟡'} +${player.stats.energy - _beforeE} ${player.energyType || 'Ki'} → ${player.stats.energy}/${_mxE}\nThe bean hums — wounds close, Ki floods back.${_inBattle ? '\n*Once per battle.*' : ''}\n(You can eat another in 10 minutes.)` }, { quoted: msg });
    }

    // ═══════════════════════════════════════
    // 🛠️ USE MENDING STONE
    // ═══════════════════════════════════════
    if (action === 'mending' || fullText.includes('mending')) {
      const items = player.inventory?.items || [];
      const mendingIdx = items.findIndex(i => i.name && i.name.toLowerCase().includes('mending'));
      const hasDirectCount = (player.inventory?.mendingStones || 0) > 0;

      if (mendingIdx === -1 && !hasDirectCount) {
        return sock.sendMessage(chatId, {
          text: '❌ You do not have a Mending Stone!\n\nMending Stones restore gear durability to 100% and can be found in Daily System Item Drops or Gate Raids.'
        }, { quoted: msg });
      }

      if (mendingIdx !== -1) {
        player.inventory.items.splice(mendingIdx, 1);
      } else if (hasDirectCount) {
        player.inventory.mendingStones--;
      }

      // Push #76: ONE call restores everything — weapon in hand, all equipped
      // gear, and every store item in the bag — to 100% immediately.
      let repairedCount = 0;
      try { repairedCount = require('../../rpg/utils/ArmoryStore').mendAll(player); } catch (e) {}
      for (const gearMap of [player.equipped, player.gear]) {
        for (const g of Object.values(gearMap || {})) { if (g && g.maxDurability && g.durability < g.maxDurability) { g.durability = g.maxDurability; repairedCount++; } }
      }

      saveDatabase();

      return sock.sendMessage(chatId, {
        text: [
          `${FRAME}`,
          `✨ *MENDING STONE USED!* ✨`,
          `${FRAME}`,
          `👤 Hunter: *${player.name}*`,
          ``,
          `🛠️ *Gear Restored:* Repaired durability to 100% on ${repairedCount > 0 ? repairedCount + ' gear items' : 'all gear'}!`,
          `${FRAME}`,
        ].join('\n'),
      }, { quoted: msg });
    }
    if (action === 'gvc' || action === 'gvc_gold' || action === 'gvc_silver' || action === 'gvc_bronze' ||
        fullText.includes('gold') || fullText.includes('silver') || fullText.includes('bronze')) {

      let cardType = null;
      if (fullText.includes('gold'))   cardType = 'gvc_gold';
      if (fullText.includes('silver')) cardType = 'gvc_silver';
      if (fullText.includes('bronze')) cardType = 'gvc_bronze';

      if (!cardType) {
        return sock.sendMessage(chatId, {
          text: '❌ Specify card type!\nUsage: /use GVC --gold | /use GVC --silver | /use GVC --bronze'
        }, { quoted: msg });
      }

      const count = player.inventory.cards[cardType] || 0;
      if (count <= 0) {
        const label = cardType === 'gvc_gold' ? 'Gold' : cardType === 'gvc_silver' ? 'Silver' : 'Bronze';
        return sock.sendMessage(chatId, {
          text: `❌ You do not have a ${label} Guild Victory Card!\nEarn GVC cards by participating in the Weekly Guild War contest.`
        }, { quoted: msg });
      }

      player.inventory.cards[cardType]--;

      // Push #90: rewards from the single source of truth (×10 Nexus/Mana + GP boost)
      const GWR = require('../../rpg/utils/GuildWarRewards');
      const card = GWR.GVC[cardType];
      const nexusReward = card.nexus;
      const manaReward  = card.manaStones;
      const label       = card.label;
      const emoji       = card.emoji;

      player.gold = (player.gold || 0) + nexusReward;
      player.manaCrystals = (player.manaCrystals || 0) + manaReward;
      if (player.inventory) player.inventory.gold = player.gold;
      const boost = GWR.applyGpBoost(player, card.gpMult);
      // EXP buff (3 uses) that the inventory always advertised — now actually granted.
      try { if (!player.activeBuffs) player.activeBuffs = {}; player.activeBuffs[card.buff] = { usesLeft: 3, activated: Date.now() }; } catch (e) {}

      saveDatabase();

      return sock.sendMessage(chatId, {
        text: [
          ...(pro ? [UI.PRO_BAR, `${emoji} *${label} USED!* 💎`, UI.PRO_BAR] : [`${emoji} *${label} USED!*`, UI.FREE_BAR]),
          `👤 Hunter: *${player.name}*`,
          ``,
          `✨ *REWARDS RECEIVED:*`,
          `💠 Nexus: *+${nexusReward.toLocaleString()}*`,
          `💎 Mana Stones: *+${manaReward.toLocaleString()}*`,
          `⚡ GP Boost: *×${card.gpMult}* for 3 days (all GP you earn)${boost && boost.mult > card.gpMult ? ` — your stronger ×${boost.mult} boost stays active` : ''}`,
          `✨ ${card.short} EXP Buff: ×${card.gpMult} EXP for 3 fights`,
          FRAME,
          `💳 Cards Remaining: *${player.inventory.cards[cardType]}*`,
          ...(pro ? [FRAME] : [FRAME, UI.upsell()]),
        ].join('\n'),
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════
    // 📋 USE MENU
    // ═══════════════════════════════════════
    if (!action) {
      const lowerCount  = player.inventory.lowerHealthPotions || 0;
      const mediumCount = player.inventory.mediumHealthPotions || 0;
      const higherCount = player.inventory.higherHealthPotions || 0;
      const legacyCount = player.inventory.healthPotions || 0;

      const goldCards   = player.inventory.cards?.gvc_gold || 0;
      const silverCards = player.inventory.cards?.gvc_silver || 0;
      const bronzeCards = player.inventory.cards?.gvc_bronze || 0;

      const currentBattle = checkInBattle(player, db, chatId);
      let battleStatus = '\n✅ Available anytime\n';
      if (currentBattle) {
        if (currentBattle.type === 'pvp') battleStatus = '\n⚠️ *IN PVP BATTLE* - Health potions deal damage to opponent!\n';
        else if (currentBattle.type === 'gateraid') battleStatus = '\n⚔️ *IN GATE RAID* - Max 5 HP potions & 1 revive total per party!\n';
        else battleStatus = '\n⚔️ *IN BATTLE* - Potions active!\n';
      }

      const menuHead = pro ? `${UI.PRO_BAR}\n💊 USE ITEMS MENU 💊 💎\n${UI.PRO_BAR}\n` : `💊 USE ITEMS MENU 💊\n${UI.FREE_BAR}\n`;
      let menu = menuHead + `📊 YOUR HEALTH POTIONS:
🩹 Lower HP Potion (10%): ${lowerCount + legacyCount}
🧪 Medium HP Potion (25%): ${mediumCount}
🍷 Higher HP Potion (50%): ${higherCount}

${player.energyColor || '💙'} ${player.energyType || 'Mana'}: ${player.stats.energy || 0}/${player.stats.maxEnergy || 0} — refills out of battle (potions scrapped)

🎫 Revive Tokens: ${player.inventory.reviveTokens || 0}
   Revives you on death

🥇 Gold Guild Victory Cards: ${goldCards}
🥈 Silver Guild Victory Cards: ${silverCards}
🥉 Bronze Guild Victory Cards: ${bronzeCards}
${battleStatus}${FRAME}
💡 COMMANDS
${FRAME}
/use lower         - Use Lower HP Potion (10% HP)
/use medium        - Use Medium HP Potion (25% HP)
/use higher        - Use Higher HP Potion (50% HP)
/use heal          - Use highest available HP Potion
/use senzu         - Use a Senzu Bean (+75% HP & Ki · once per battle · 10-min cooldown)
/use energy        - Show energy regen status (potions scrapped)
/use revive        - Use Revive Token
/use GVC --gold    - Gold Victory Card (150k Nexus + 30k MS + 2× GP 3d)
/use GVC --silver  - Silver Victory Card (100k Nexus + 20k MS + 1.5× GP 3d)
/use GVC --bronze  - Bronze Victory Card (50k Nexus + 20k MS + 1.25× GP 3d)
${FRAME}`;
      const _healPct = (lowerCount + legacyCount) * 10 + mediumCount * 25 + higherCount * 50;
      if (pro) menu += `\n${UI.PRO_MINI}\n💎 *PRO FIELD KIT* — ~${_healPct}% HP + ${player.inventory.reviveTokens || 0} revives stocked`;
      if (!pro) menu += `\n${UI.upsell()}`;

      await sock.sendMessage(chatId, { text: menu }, { quoted: msg });
      return;
    }

    // ═══════════════════════════════════════
    // 🩹 USE HEALTH POTION (Lower / Medium / Higher / General)
    // ═══════════════════════════════════════
    if (['heal', 'health', 'hp', 'lower', 'lowerhp', 'medium', 'mediumhp', 'higher', 'higherhp'].includes(action)) {
      let chosenTier = null; // 'lower' | 'medium' | 'higher'
      if (action.startsWith('lower')) chosenTier = 'lower';
      else if (action.startsWith('medium')) chosenTier = 'medium';
      else if (action.startsWith('higher')) chosenTier = 'higher';
      else {
        // Auto-select highest available
        if ((player.inventory.higherHealthPotions || 0) > 0) chosenTier = 'higher';
        else if ((player.inventory.mediumHealthPotions || 0) > 0) chosenTier = 'medium';
        else if ((player.inventory.lowerHealthPotions || 0) > 0 || (player.inventory.healthPotions || 0) > 0) chosenTier = 'lower';
      }

      if (!chosenTier) {
        return sock.sendMessage(chatId, { text: '❌ You have no Health Potions!\nBuy them in /shop\n\nPrice: 800 💠 Nexus each' }, { quoted: msg });
      }

      // Verify availability
      if (chosenTier === 'lower' && (player.inventory.lowerHealthPotions || 0) <= 0 && (player.inventory.healthPotions || 0) <= 0) {
        return sock.sendMessage(chatId, { text: '❌ You have no Lower Health Potions!' }, { quoted: msg });
      }
      if (chosenTier === 'medium' && (player.inventory.mediumHealthPotions || 0) <= 0) {
        return sock.sendMessage(chatId, { text: '❌ You have no Medium Health Potions!' }, { quoted: msg });
      }
      if (chosenTier === 'higher' && (player.inventory.higherHealthPotions || 0) <= 0) {
        return sock.sendMessage(chatId, { text: '❌ You have no Higher Health Potions!' }, { quoted: msg });
      }

      const pct = chosenTier === 'lower' ? 0.10 : chosenTier === 'medium' ? 0.25 : 0.50;
      const tierName = chosenTier === 'lower' ? 'Lower Health Potion' : chosenTier === 'medium' ? 'Medium Health Potion' : 'Higher Health Potion';
      const tierEmoji = chosenTier === 'lower' ? '🩹' : chosenTier === 'medium' ? '🧪' : '🍷';

      const inBattleInfo = checkInBattle(player, db, chatId);

      // ── GATE RAID POTION CHECK (PARTY CAP: MAX 5) ─────────────
      if (inBattleInfo?.type === 'gateraid') {
        const gate = inBattleInfo.battle;
        if ((gate.potionsUsed || 0) >= 5) {
          return sock.sendMessage(chatId, {
            text: `❌ *Gate Raid Potion Limit Reached!*\n\nCollective party cap: *5/5 Health Potions used* in this raid.`
          }, { quoted: msg });
        }
        gate.potionsUsed = (gate.potionsUsed || 0) + 1;
      }

      // ── PVP CORRUPTED POTIONS: DEALS DAMAGE INSTEAD OF HEALING ─
      if (inBattleInfo?.type === 'pvp') {
        // Deduct potion
        if (chosenTier === 'lower') {
          require('../../rpg/utils/PotionTiers').consume(player, 'lower', 1);
        } else if (chosenTier === 'medium') {
          player.inventory.mediumHealthPotions--;
        } else if (chosenTier === 'higher') {
          player.inventory.higherHealthPotions--;
        }
        try { require('../../rpg/utils/QuestDispatcher').trackBattleHeal(player, db, sock, sender, chatId); } catch (e) {} // Push #97 (BUG-011)

        // Find PvP target
        const pvpState = (require('../../rpg/utils/PvpScope').inPvpHere(player, chatId) ? player.pvpBattle : null) || Object.values(db.pendingChallenges || {}).find(c => c.active && (c.challenger === sender || c.target === sender));
        const opponentId = pvpState ? (pvpState.challenger === sender ? pvpState.target : pvpState.challenger) : null;
        const opponent = opponentId ? db.users[opponentId] : null;

        const targetHp = opponent ? opponent.stats.maxHp : player.stats.maxHp;
        const damage = Math.floor(targetHp * pct);

        if (opponent) {
          opponent.stats.hp = Math.max(0, (opponent.stats.hp || targetHp) - damage);
        }

        saveDatabase();

        return sock.sendMessage(chatId, {
          text: [
            `${FRAME}`,
            `🩸 *PVP CORRUPTED POTION!*`,
            `${FRAME}`,
            `${tierEmoji} *${player.name}* used a ${tierName}!`,
            ``,
            `☠️ In PvP battles, health potions corrupt and deal damage!`,
            `💥 Dealt *${damage} damage* (${Math.floor(pct * 100)}% Max HP) to *${opponent ? opponent.name : 'Opponent'}*!`,
            opponent ? `❤️ Opponent HP: *${opponent.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(opponent);}catch(e){return opponent.stats.maxHp;}})()}*` : ``,
            `${FRAME}`,
          ].filter(Boolean).join('\n'),
        }, { quoted: msg });
      }

      // ── Push #96h-z3: on JEJU ISLAND (Events GC, joined) a potion heals your EVENT HP pool ──
      try {
        const ES = require('../../rpg/utils/EventSystem');
        if (ES.isEventGC(db, chatId) && player.eventStats && db.event && player.eventStats.id === db.event.id && player.eventStats.joined) {
          const es = ES.eventStats(db, player); const st = player.eventStats; if (st.hp == null) st.hp = es.maxHp;
          if (st.hp <= 0) return sock.sendMessage(chatId, { text: `💀 You are down on the island — potions cannot revive you. Wait for your respawn.`, mentions: [sender] }, { quoted: msg });
          if (st.hp >= es.maxHp) return sock.sendMessage(chatId, { text: `❌ Your island HP is already full!\n\n❤️ Event HP: ${st.hp}/${es.maxHp}`, mentions: [sender] }, { quoted: msg });
          let _pp = 1; try { _pp = 1 + require('../../rpg/utils/JobSystem').mod(player, 'potionPower') / 100; } catch (e) {}
          const before = st.hp; st.hp = Math.min(es.maxHp, st.hp + Math.floor(es.maxHp * pct * _pp));
          if (chosenTier === 'lower') require('../../rpg/utils/PotionTiers').consume(player, 'lower', 1); else if (chosenTier === 'medium') player.inventory.mediumHealthPotions--; else if (chosenTier === 'higher') player.inventory.higherHealthPotions--;
          try { require('../../rpg/utils/QuestDispatcher').trackBattleHeal(player, db, sock, sender, chatId); } catch (e) {} // Push #97 (BUG-011)
          saveDatabase();
          return sock.sendMessage(chatId, { text: [`${FRAME}`, `💚 *${tierName.toUpperCase()} USED — JEJU ISLAND* 💚`, `${FRAME}`, `${tierEmoji} *${player.name}* drinks on the island.`, ``, `✨ Event HP restored: *+${st.hp - before}* (+${Math.floor(pct * 100)}%)`, `❤️ Event HP: *${st.hp}/${es.maxHp}* (real HP untouched)`, `${FRAME}`].join('\n'), mentions: [sender] }, { quoted: msg });
        }
      } catch (e) { if (e && /down on the island|already full/.test(String(e.message))) throw e; }
      // ── STANDARD HEAL OUTSIDE PVP ─────────────────────────────
      if (player.stats.hp >= _effMax(player)) { // Push #94b: gear-boosted max, same number the message shows
        return sock.sendMessage(chatId, {
          text: `❌ Your HP is already full!\n\n❤️ HP: ${player.stats.hp}/${_effMax(player)}`
        }, { quoted: msg });
      }

      let _pp = 1; try { _pp = 1 + require('../../rpg/utils/JobSystem').mod(player, 'potionPower') / 100; } catch (e) {} // Push #95: Alchemist
      const healAmount = Math.floor(_effMax(player) * pct * _pp); // Push #94b: % of the real (gear-boosted) max
      const oldHp = player.stats.hp;
      player.stats.hp = Math.min(_effMax(player), player.stats.hp + healAmount);
      const actualHeal = player.stats.hp - oldHp;

      // Deduct item
      if (chosenTier === 'lower') {
        require('../../rpg/utils/PotionTiers').consume(player, 'lower', 1);
      } else if (chosenTier === 'medium') {
        player.inventory.mediumHealthPotions--;
      } else if (chosenTier === 'higher') {
        player.inventory.higherHealthPotions--;
      }

      saveDatabase();
      try { require('../../rpg/utils/QuestDispatcher').trackBattleHeal(player, db, sock, sender, chatId); } catch (e) {} // Push #97 (BUG-011)

      return sock.sendMessage(chatId, {
        text: [
          `${FRAME}`,
          `💚 *${tierName.toUpperCase()} USED* 💚`,
          `${FRAME}`,
          `${tierEmoji} *${player.name}* used ${tierName}!`,
          ``,
          `✨ Restored: *+${actualHeal} HP* (+${Math.floor(pct * 100)}%)`,
          `❤️ HP: *${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}*`,
          inBattleInfo ? `\n⚔️ Used in ${inBattleInfo.type}!` : ``,
          `${FRAME}`,
        ].join('\n'),
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════
    // 💙 USE ENERGY POTION
    // ═══════════════════════════════════════
    if ((action === 'energy' || action === 'mana' || action === 'stamina' || action === 'chi' || action === 'rage' || action === 'hunger' || action === 'focus')) {
      // Energy potions scrapped — rank-based refill outside battle only.
      const RM = require('../../rpg/utils/RegenManager');
      const rank = player.awakenRank || 'E';
      return sock.sendMessage(chatId, {
        text: [
          `${player.energyColor || '💙'} *${(player.energyType || 'ENERGY').toUpperCase()} — NO POTIONS*`,
          `${UI?.FREE_BAR || '━━━━━━━━━━━━━━━━━━━━━━━━━━━'}`,
          `Potions no longer restore ${(player.energyType || 'energy')}. It refills naturally, out of battle only.`,
          ``,
          `⏱️ Your rate (${rank}-Rank): *+${RM.getEnergyRegenRate(rank)}/sec*`,
          `📊 Now: ${(player.stats.energy || 0)}/${player.stats.maxEnergy || 0}`,
          `🛑 Paused while you are in a gate, dungeon, boss or PvP fight.`,
          ``,
          `💡 Skills are the only sink. Spend ${(player.energyType || 'energy')} on damage turns, let it come back between them.`,
        ].filter(Boolean).join('\n')
        }, { quoted: msg });
    }
    // ── RETIRED: the old potion path. Unreachable — the block above answers
    //    every energy-type action. Left in place only so the git history of
    //    /use stays readable; delete with the next inventory cleanup.
    if (action === 'energy' || action === 'mana' || action === 'stamina' ||
        action === 'focus' || action === 'rage' || action === 'faith' ||
        action === 'blood' || action === 'dragon' || action === 'force') {

      const energyPotions = player.inventory.energyPotions || player.inventory.manaPotions || 0;

      if (energyPotions <= 0) {
        await sock.sendMessage(chatId, {
          text: `❌ You have no ${player.energyType || 'Mana'} Potions!\n\nBuy them at /shop`
        }, { quoted: msg });
        return;
      }

      if (player.stats.energy >= player.stats.maxEnergy) {
        await sock.sendMessage(chatId, {
          text: `❌ Your ${player.energyType || 'Mana'} is already full!\n\n${player.energyColor || '💙'} ${player.energyType || 'Mana'}: ${player.stats.energy}/${player.stats.maxEnergy}`
        }, { quoted: msg });
        return;
      }

      const restoreAmount = Math.floor(player.stats.maxEnergy * 0.5);
      const oldEnergy = player.stats.energy;
      player.stats.energy = Math.min(player.stats.maxEnergy, player.stats.energy + restoreAmount);
      const actualRestore = player.stats.energy - oldEnergy;

      if (player.inventory.energyPotions) player.inventory.energyPotions--;
      else                                 player.inventory.manaPotions--;

      saveDatabase();

      return sock.sendMessage(chatId, {
        text: [
          `${FRAME}`,
          `${player.energyColor || '💙'} *${(player.energyType || 'Mana').toUpperCase()} POTION USED* ${player.energyColor || '💙'}`,
          `${FRAME}`,
          `💙 *${player.name}* used ${player.energyType || 'Mana'} Potion!`,
          ``,
          `✨ Restored: *+${actualRestore} ${player.energyType || 'Mana'}*`,
          `${player.energyColor || '💙'} ${player.energyType || 'Mana'}: *${player.stats.energy}/${player.stats.maxEnergy}*`,
          `${FRAME}`,
        ].join('\n'),
      }, { quoted: msg });
    }

    // ═══════════════════════════════════════
    // 🎫 USE REVIVE TOKEN
    // ═══════════════════════════════════════
    if (action === 'revive' || action === 'revive-token') {
      if ((player.inventory.reviveTokens || 0) <= 0) {
        await sock.sendMessage(chatId, {
          text: '❌ You have no Revive Tokens!\nBuy them at /shop'
        }, { quoted: msg });
        return;
      }

      const inBattleInfo = checkInBattle(player, db, chatId);

      // ── GATE RAID REVIVE CHECK (PARTY CAP: MAX 1 PER RAID) ──────
      if (inBattleInfo?.type === 'gateraid') {
        const gate = inBattleInfo.battle;
        if ((gate.revivesUsed || 0) >= 1) {
          return sock.sendMessage(chatId, {
            text: `❌ *Gate Raid Revive Limit Reached!*\n\nOnly 1 Revive Token can be used collectively per party in a Gate Raid.`
          }, { quoted: msg });
        }
        gate.revivesUsed = 1;
        // Re-add player to raiders if removed
        if (gate.raid && !gate.raid.members.some(m => m.id === sender)) {
          gate.raid.members.push({ id: sender, name: player.name, hp: Math.floor(player.stats.maxHp * 0.5), energy: player.stats.energy, ready: true });
        }
      }

      const restoreHp = Math.floor(player.stats.maxHp * 0.5);
      player.stats.hp = Math.min(_effMax(player), restoreHp);
      player.inventory.reviveTokens--;
      saveDatabase();

      await sock.sendMessage(chatId, {
        text: `${FRAME}
🎫 REVIVE TOKEN USED 🎫
${FRAME}
💫 *${player.name}* used a Revive Token!

✨ Restored: *${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()} HP*
🎫 Tokens Left: ${player.inventory.reviveTokens}
${FRAME}`
      }, { quoted: msg });
      return;
    }

    await sock.sendMessage(chatId, {
      text: '❌ Invalid option!\nUse: /use lower | /use medium | /use higher | /use heal | /use energy | /use revive'
    }, { quoted: msg });
  }
};
