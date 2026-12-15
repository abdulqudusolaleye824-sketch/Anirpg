// ═══════════════════════════════════════════════════════════════
// /battlepass (/bp alias) — Seasonal Battle Pass (40 Tiers, 30 Days)
// Cost: 3,000 PC (₦6,000) for Premium BP. — 30 Day Season
// 4 levels grant Currency alone (Free: L1, L2, L3 | Prem: L7)
// All other 36 levels grant Currency + Items / PC Refunds!
// 20 levels are locked to Premium.
// Push #103d: all 20 premium levels return 150 PC each (3,000 PC — the full price — by Tier 40) plus big Nexus/Stone boosts.
// ═══════════════════════════════════════════════════════════════

'use strict';

const { renderBattlePassImage } = require('../../rpg/utils/PassRenderer');
const TextMenu = (()=>{ try { return require('../../utils/textMenu'); } catch(e){ return null; } })();
const Buttons = (()=>{ try { return require('../../utils/buttons'); } catch(e){ return null; } })();

const TOTAL_TIERS = 40;
const BP_COST_PC = 3000; // Push #102f: ₦6,000

function isProPlayer(player) {
  if (!player) return false;
  return !!((player.isPro || player.proStatus) && player.proExpiresAt && player.proExpiresAt > Date.now());
}

// PC reward tiers = the premium tiers
const PC_REWARD_TIERS = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40]; // Push #103d: every premium tier returns PC
const PREM_PC = 150, PREM_GOLD_BONUS = 90000, PREM_STONE_BONUS = 14000; // Push #103d: 20 premium tiers → 3,000 PC · +1.8M 💠 · +280k 💎
// The 20 tiers that are locked to Premium BP:
const LOCKED_TIERS = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40];

// Complete item map for Battle Pass (Levels 1, 2, 3 give currency alone, Level 7 gives currency alone)
const BP_ITEMS = {
  // 1, 2, 3 currency alone
  4:  { name: 'Shadow Essence', type: 'material', rarity: 'uncommon', desc: '🔮 Concentrated shadow energy' },
  5:  { name: 'Steel Ingot', type: 'material', rarity: 'uncommon', desc: '🧱 Refined steel bar' },
  6:  { name: 'Dark Silk', type: 'material', rarity: 'uncommon', desc: '🧵 Woven shadow thread' },
  // 7 currency alone
  8:  { name: 'Obsidian', type: 'material', rarity: 'rare', desc: '⬛ Volcanic glass rock' },
  9:  { name: 'Dragon Scale', type: 'material', rarity: 'rare', desc: '🐉 Toughened dragon scale for gear crafting' },
  10: { name: 'Phoenix Feather', type: 'material', rarity: 'rare', desc: '🔥 Glowing feather infused with flame' },
  11: { name: 'Wyvern Fang', type: 'material', rarity: 'rare', desc: '🦷 Sharp wyvern tooth' },
  12: { name: 'Mana Stone Horn', type: 'material', rarity: 'rare', desc: '🔮 Crystallized horn shard' },
  13: { name: 'Prismatic Shard', type: 'material', rarity: 'rare', desc: '💎 Refracting mana crystal' },
  14: { name: 'Volcanic Dust', type: 'material', rarity: 'rare', desc: '🌋 Scorched ash powder' },
  15: { name: 'Celestial Ring', type: 'ring', rarity: 'epic', hp: 300, def: 25, desc: '💍 Glowing ring blessed by starlight' }, // Free Epic 1
  16: { name: 'Titan Alloy', type: 'material', rarity: 'epic', desc: '🧱 Indestructible alloy used by ancient blacksmiths' },
  17: { name: 'Void Shard', type: 'material', rarity: 'epic', desc: '🕳️ Crystallized void energy' },
  18: { name: 'Celestial Dust', type: 'material', rarity: 'epic', desc: '✨ Stardust from high-level gate realms' },
  19: { name: 'Mythic Core', type: 'material', rarity: 'epic', desc: '💎 High-grade energy core' },
  20: { name: 'Shadow Fang Blade', type: 'weapon', rarity: 'epic', atk: 115, crit: 10, desc: '🗡️ Dark blade coated in shadow venom' }, // Premium Epic
  21: { name: 'Astral Core', type: 'material', rarity: 'epic', desc: '🌟 Core of astral power' },
  22: { name: 'Tempest Core', type: 'material', rarity: 'epic', desc: '🌪️ Swirling storm core' },
  23: { name: 'Demonic Alloy', type: 'material', rarity: 'epic', desc: '😈 Forged in demon flame' },
  24: { name: 'Sovereign Steel', type: 'material', rarity: 'epic', desc: '⚔️ Heavy monarch grade steel' },
  25: { name: 'Ethereal Cloth', type: 'material', rarity: 'epic', desc: '👻 Phantom woven fabric' },
  26: { name: 'Doom Metal', type: 'material', rarity: 'epic', desc: '☠️ Heavy dark metal' },
  27: { name: 'Dragon Bone', type: 'material', rarity: 'epic', desc: '🦴 Ancient dragon frame' },
  28: { name: 'Infernal Alloy', type: 'material', rarity: 'epic', desc: '🔥 Hellfire forged metal' },
  29: { name: 'Abyss Metal', type: 'material', rarity: 'epic', desc: '🕳️ Metal from the void realm' },
  30: { name: 'Titan Guard', type: 'armor', rarity: 'epic', def: 110, hp: 350, desc: '🛡️ Heavy shield crafted from titan ore' }, // Free Epic 2
  31: { name: 'Cosmic Dust', type: 'material', rarity: 'epic', desc: '🌌 Stardust from cosmic gates' },
  32: { name: 'Ancient Alloy', type: 'material', rarity: 'epic', desc: '🗿 Ancient civilization metal' },
  33: { name: 'Eternal Metal', type: 'material', rarity: 'epic', desc: '♾️ Undying elemental metal' },
  34: { name: 'Void Alloy', type: 'material', rarity: 'epic', desc: '🕳️ Alloy infused with void energy' },
  35: { name: 'Void Core Pendant', type: 'ring', rarity: 'epic', atk: 60, energy: 50, desc: '🔮 A pendant throbbing with void energy' }, // Premium Epic
  36: { name: 'Chaos Steel', type: 'material', rarity: 'epic', desc: '💥 Chaotic forged steel' },
  37: { name: 'Primordial Alloy', type: 'material', rarity: 'epic', desc: '🌌 First forged metal' },
  38: { name: 'Shadow Sovereign Steel', type: 'material', rarity: 'epic', desc: '👑 Monarch grade shadow steel' },
  39: { name: 'God-Forged Iron', type: 'material', rarity: 'epic', desc: '⚡ Divine anvil iron' },
  40: { name: "Dragon Emperor's Crown", type: 'ring', rarity: 'legendary', atk: 140, hp: 500, desc: '👑 Crown of the Dragon Emperor' }, // Premium Legendary
};

function getBPTierRewards(t) {
  // Push #103d: the PREMIUM (locked) tiers pay the 3,000 PC pass back and then some —
  //   every locked tier: +150 PC · +90,000 💠 · +14,000 💎 on top of the base (20 tiers → 3,000 PC · ~3.03M 💠 · ~296k 💎 over the track)
  const prem = LOCKED_TIERS.includes(t);
  const goldAmt = prem ? Math.round((t * 1500 + PREM_GOLD_BONUS) * 1.5) : t * 1500; // Push #103i (owner): premium tiers +50%
  const stoneAmt = prem ? Math.round((t * 20 + PREM_STONE_BONUS) * 1.5) : t * 20;
  const item = BP_ITEMS[t] || null;
  const hasPC = prem;
  const pc = prem ? PREM_PC : 0;

  let str = `+${goldAmt.toLocaleString()} 💠 Nexus | +${stoneAmt.toLocaleString()} 💎 Stones`;
  if (hasPC) str += ` | 💼 *+${pc} PC Return!*`;
  if (item) str += ` | 🎁 *${item.name}*`;

  // Push #84: premium (locked) tiers 1–15 grant Upgrade Points
  const up = (LOCKED_TIERS.includes(t) && t <= 15) ? 4 : 0; // Push #103f: doubled
  if (up) str += ` | ✨ *+${up} UP*`;
  return { str, item, pc, up, gold: goldAmt, stones: stoneAmt };
}
function giveUP(player, amt) {
  if (!amt) return 0;
  try { const SAS = require('../../rpg/utils/StatAllocationSystem'); if (SAS.initializeStatAllocations) SAS.initializeStatAllocations(player); } catch (e) {}
  player.upgradePoints = (player.upgradePoints || 0) + amt;
  return amt;
}

const RI = require('../../rpg/utils/RewardInventory');

// All BP rewards commit to inventory.items (normalized gear shape) so
// /gear, /equip, /inv and crafting can all see them. Legacy buckets
// from old claims are migrated in at claim time (see below).
function addItemToInventory(player, item) {
  return RI.grantItem(player, item, 'battlepass');
}

module.exports = {
  name: 'battlepass',
  aliases: ['bp'],
  description: '🎖️ Seasonal Battle Pass (40 Tiers, 30 Days) — 3,000 PC (₦6,000) to unlock Premium',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const player = db.users[sender];
    if (!player) return sock.sendMessage(chatId, { text: '❌ Register first! Use /register' }, { quoted: msg });
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    // Push #102g: global 30-day seasons — getPassState rolls into the current one (fresh pass each season).
    const _BPS = require('../../rpg/utils/BattlePass');
    const bp = _BPS.getPassState(player);
    const _season = _BPS.seasonInfo();
    const sub = (args[0] || '').toLowerCase();

    // ── INFO SUBCOMMAND ──────────────────────────────────────────
    if (sub === 'info' || sub === 'help' || sub === 'xp') {
      const isPro = isProPlayer(player);
      const isPrem = bp.premium;
      let expRate = '1x';
      if (isPro && isPrem) expRate = '4x (PRO 2x × BP Premium 2x)';
      else if (isPro || isPrem) expRate = '2x Boost Active';

      const claimedN = (bp.claimed || []).filter(t => t <= bp.level).length;
      const unlockedN = Math.min(bp.level, TOTAL_TIERS);
      const infoText = UI.card(player, {
        icon: '🎖️', title: 'BATTLE PASS — XP & SYSTEM INFO',
        lines: [
          `⚔️ *HOW TO EARN BATTLE PASS XP:*`,
          `Earn Battle Pass XP strictly from *BATTLE ACTIVITIES*:`,
          `• ⚔️ PvP Wins & Duels: 100–500 BP XP`,
          `• 🏰 Gate Raids & Dungeons: 200–800 BP XP`,
          `• 🐉 World Boss Battles & Kills: 500–2,000 BP XP`,
          ``,
          `🔥 *EXP BOOSTS & MULTIPLIERS:*`,
          `• 🆓 *Standard User:* 1x BP EXP`,
          `• 👑 *BP Premium:* **2x BP EXP** boost on all battle activities!`,
          `• 🌟 *PRO Player + BP Premium:* **4x BP EXP** (Pro 2x × BP Premium 2x = 4x)!`,
          `• ⚡ *Your Current Rate:* **${expRate}**`,
          ``,
          `💰 *PREMIUM REFUND TRACK:*`,
          `• Unlock Premium for **3,000 PC** (₦6,000) (/bp buy)`,
          `• Every premium tier returns **150 PC** (spendable, not transferable; full 3,000 PC back by Tier 40!) + **90,000 💠** and **14,000 💎** extra per tier.`,
        ],
        proLines: [`💎 *PRO TRACK*`, `  ⚡ Rate: **${expRate}** · ✅ ${claimedN}/${unlockedN} claimed`],
        tip: '/bp to view your tiers',
      });
      return sock.sendMessage(chatId, { text: infoText }, { quoted: msg });
    }

    // ── BUY PREMIUM BP ──────────────────────────────────────────
    if (sub === 'buy' || sub === 'premium' || sub === 'unlock') {
      if (bp.premium) {
        return sock.sendMessage(chatId, { text: '✅ You already have *Premium Battle Pass* unlocked!' }, { quoted: msg });
      }
      if ((player.procoin || 0) < BP_COST_PC) {
        return sock.sendMessage(chatId, {
          text: `${FRAME}\n🎖️ *PREMIUM BATTLE PASS UNLOCK*\n${FRAME}\n\n💰 Cost: *${BP_COST_PC.toLocaleString()} PC*\n💼 Your Balance: *${(player.procoin || 0).toLocaleString()} PC*\n\n✨ *PREMIUM PERKS:*` +
            `\n• Unlocks all 20 Premium-Locked Tiers\n• **2x BP EXP Boost** on all Battle XP!\n• Combine with PRO for **4x BP EXP**!\n• Every premium tier returns 150 PC (full 3,000 PC back by Tier 40!) + 90,000 💠 and 14,000 💎 extra per tier (~3M 💠 / ~300k 💎 over the track)\n\n💡 Use /prostore to get PC, or buy with /bp buy when ready!`
        }, { quoted: msg });
      }

      const bpSources = require('../../rpg/utils/ProcoinWallet').spend(player, BP_COST_PC);
      try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'prostore_buy', amount: BP_COST_PC, currency: 'PC', note: `Battle Pass Premium (/bp buy)` }); } catch (e) {};
      bp.premium = true;
      bp.premiumSince = Date.now();
      bp.premiumPurchase = { at: bp.premiumSince, method: '/bp buy', cost: BP_COST_PC, sources: bpSources };
      saveDatabase();
      return sock.sendMessage(chatId, {
        text: `${FRAME}\n🌟 *PREMIUM BATTLE PASS ACTIVATED!*\n${FRAME}\n\n✅ Premium Track Unlocked for ${BP_COST_PC} PC!\nAll 20 locked levels can now be claimed!\n\n🔥 **2x BP EXP Boost Activated!**\n💡 Every premium tier returns 150 PC + 90,000 💠 + 14,000 💎 — the pass pays itself back by Tier 40!\n${FRAME}`
      }, { quoted: msg });
    }

    // ── CLAIM REWARDS ───────────────────────────────────────────
    if (sub === 'claim') {
      // Rescue pre-fix legacy-bucket items (idempotent); persist even
      // when there is nothing new to claim.
      if (RI.migrateLegacy(player) > 0) saveDatabase();
      const targetLvl = parseInt(args[1]);

      if (isNaN(targetLvl)) {
        let totalClaimed = 0;
        const gained = [];
        let _logN = 0, _logC = 0, _logP = 0;

        for (let t = 1; t <= Math.min(TOTAL_TIERS, bp.level); t++) {
          if (bp.claimed.includes(t)) continue;
          const isLocked = LOCKED_TIERS.includes(t);
          if (isLocked && !bp.premium) continue; // Skip locked tiers for free users

          bp.claimed.push(t);
          totalClaimed++;

          const r = getBPTierRewards(t);
          player.gold = (player.gold || 0) + r.gold;
          player.nexus = player.gold;
          player.manaCrystals = (player.manaCrystals || 0) + r.stones;
          player.manaStones = player.manaCrystals;
          if (r.pc > 0) require('../../rpg/utils/ProcoinWallet').credit(player, r.pc, { source: 'battlepass_return', transferable: false, season: bp.seasonId });
          _logN += r.gold || 0; _logC += r.stones || 0; _logP += r.pc || 0;
          if (r.item) addItemToInventory(player, r.item);

          let str = `Tier ${t}: +${r.gold.toLocaleString()} 💠 | +${r.stones.toLocaleString()} 💎`;
          if (r.pc > 0) str += ` | 💼 +${r.pc} PC Return!`;
          if (r.up) str += ` | ✨ +${giveUP(player, r.up)} UP`;
          if (r.item) str += ` | 🎁 *${r.item.name}*`;
          gained.push(str);
        }

        if (totalClaimed === 0) {
          const hasLockedUnclaimed = LOCKED_TIERS.some(t => t <= bp.level && !bp.claimed.includes(t));
          if (hasLockedUnclaimed && !bp.premium) {
            return sock.sendMessage(chatId, { text: '🔒 Unclaimed levels are Premium-Locked! Use /bp buy to unlock Premium for 3,000 PC (₦6,000).' }, { quoted: msg });
          }
          return sock.sendMessage(chatId, { text: '❌ No unclaimed Battle Pass rewards available.' }, { quoted: msg });
        }

        if (_logN > 0) {
          try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'bp_claim', amount: _logN, currency: '💠', note: `tiers` }); } catch (e) {};
        }
        if (_logC > 0) {
          try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'bp_claim', amount: _logC, currency: '💎', note: `tiers` }); } catch (e) {};
        }
        if (_logP > 0) {
          try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'bp_claim', amount: _logP, currency: 'PC', note: `PC refund` }); } catch (e) {};
        }
        saveDatabase();
        return sock.sendMessage(chatId, {
          text: `${FRAME}\n🎁 *BATTLE PASS REWARDS CLAIMED!*\n${FRAME}\n\nClaimed *${totalClaimed}* Tier(s)!\n\n${gained.join('\n')}\n${FRAME}`
        }, { quoted: msg });
      }

      if (targetLvl < 1 || targetLvl > TOTAL_TIERS || targetLvl > bp.level) {
        return sock.sendMessage(chatId, { text: `❌ Tier ${targetLvl} invalid or not reached yet! Current Level: ${bp.level}` }, { quoted: msg });
      }

      if (bp.claimed.includes(targetLvl)) {
        return sock.sendMessage(chatId, { text: `❌ Tier ${targetLvl} reward already claimed!` }, { quoted: msg });
      }

      const isLocked = LOCKED_TIERS.includes(targetLvl);
      if (isLocked && !bp.premium) {
        return sock.sendMessage(chatId, { text: `🔒 Tier ${targetLvl} is locked to Premium Battle Pass! Use /bp buy to unlock for 3,000 PC (₦6,000).` }, { quoted: msg });
      }

      bp.claimed.push(targetLvl);
      const gained = [];
      const r = getBPTierRewards(targetLvl);

      player.gold = (player.gold || 0) + r.gold;
      player.nexus = player.gold;
      player.manaCrystals = (player.manaCrystals || 0) + r.stones;
      player.manaStones = player.manaCrystals;
      if (r.pc > 0) require('../../rpg/utils/ProcoinWallet').credit(player, r.pc, { source: 'battlepass_return', transferable: false, season: bp.seasonId });
      if ((r.gold || 0) > 0) {
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'bp_claim', amount: r.gold, currency: '💠', note: `tier ${targetLvl}` }); } catch (e) {};
      }
      if ((r.stones || 0) > 0) {
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'bp_claim', amount: r.stones, currency: '💎', note: `tier ${targetLvl}` }); } catch (e) {};
      }
      if ((r.pc || 0) > 0) {
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'bp_claim', amount: r.pc, currency: 'PC', note: `tier ${targetLvl} refund` }); } catch (e) {};
      }
      if (r.item) addItemToInventory(player, r.item);

      let str = `Tier ${targetLvl}: +${r.gold.toLocaleString()} 💠 Nexus | +${r.stones.toLocaleString()} 💎 Mana Stones`;
      if (r.up) str += ` | ✨ +${giveUP(player, r.up)} UP`;
      if (r.pc > 0) str += ` | 💼 +${r.pc} PC Return!`;
      if (r.item) str += ` | 🎁 *${r.item.name}*`;
      gained.push(str);

      saveDatabase();
      return sock.sendMessage(chatId, { text: `✅ *Tier ${targetLvl} Claimed!*\n\n${gained.join('\n')}` }, { quoted: msg });
    }

    // Determine Page (1–4)
    let page = 1;
    const pageArg = parseInt(sub === 'page' ? args[1] : sub);
    if (!isNaN(pageArg) && pageArg >= 1 && pageArg <= 4) {
      page = pageArg;
    } else {
      page = Math.min(4, Math.max(1, Math.ceil(bp.level / 10)));
    }

    // Default BP view — RENDERS IMAGE AND SENDS AS ONE MESSAGE
    const bpData = {
      level: bp.level || 1,
      xp: bp.xp || 0,
      premium: bp.premium,
      claimed: bp.claimed || [],
      bpItems: BP_ITEMS,
      lockedTiers: LOCKED_TIERS,
      pcTiers: PC_REWARD_TIERS,
    };

    const imageBuffer = await renderBattlePassImage(player, bpData, page);

    const xpReq = (() => { try { return _BPS.xpForLevel(bp.level || 1); } catch (e) { return 500; } })(); // Push #102g: real tier cost, not a flat 500
    const xpPct = Math.min(100, Math.floor(((bp.xp || 0) / xpReq) * 100));
    const xpBar = '█'.repeat(Math.floor(xpPct / 5)) + '░'.repeat(20 - Math.floor(xpPct / 5));

    const isPro = isProPlayer(player);
    let boostTag = '';
    if (isPro && bp.premium) boostTag = ' 🔥 4x EXP Boost';
    else if (isPro || bp.premium) boostTag = ' 🔥 2x EXP Boost';

    // Build text tier list for this page — POKEMON-STYLE SPACING (10 per page)
    const startTier = (page - 1) * 10 + 1;
    const endTier = Math.min(TOTAL_TIERS, startTier + 9);
    const tierLines = [];
    for (let tTier = startTier; tTier <= endTier; tTier++) {
      const r = getBPTierRewards(tTier);
      const isUnlocked = tTier <= bp.level;
      const isLocked = LOCKED_TIERS.includes(tTier);
      const isClaimed = (bp.claimed || []).includes(tTier);
      let statusText = '🔒 Locked';
      if(tTier === bp.level){ statusText='🟣 Current'; }
      else if(tTier < bp.level){
        if(isLocked && !bp.premium){ statusText='🔒 Premium Locked'; }
        else if(isClaimed){ statusText='✅ Claimed'; }
        else { statusText='🟢 Unlocked'; }
      } else if(isUnlocked){
        if(isLocked && !bp.premium){ statusText='🔒 Premium Locked'; }
        else if(isClaimed){ statusText='✅ Claimed'; }
        else { statusText='🟢 Unlocked'; }
      }
      const pcTxt = r.pc ? ` + ${r.pc} PC` : '';
      const itemTxt = r.item ? ` + ${r.item.name}` : '';
      const premiumTag = isLocked ? ' (Premium)' : '';
      tierLines.push(`Level ${tTier}: ${statusText}`);
      tierLines.push(`  Rewards: ${r.gold.toLocaleString()} 💠 | ${r.stones.toLocaleString()} 💎${pcTxt}${itemTxt}${premiumTag}`);
      tierLines.push(``);
    }
    const navHintBP = page > 1 && page < 4 ? `◀️ /bp ${page-1}  •  ▶️ /bp ${page+1}` : page === 1 ? `▶️ Next: /bp 2` : `◀️ Prev: /bp 3`;
    const seasonProgBP = _season.progress;
    const claimedBP = (bp.claimed || []).filter(t => t <= bp.level).length;

    const seasonRemainingBP = `${_season.remaining} (${_season.name})`;
    const captionLines = [
      ...(pro ? [UI.PRO_BAR, `🎫 *BATTLE PASS VISUALIZATION* 💎`, UI.PRO_BAR] : [`🎫 *BATTLE PASS VISUALIZATION*`, UI.FREE_BAR]),
      ``,
      `📊 Level: ${bp.level}/${TOTAL_TIERS}`,
      `⭐ XP: ${UI.bar(bp.xp||0, xpReq, 10, pro)} ${bp.xp||0}/${xpReq}`,
      `💎 Premium: ${bp.premium ? 'YES ✅' : 'NO ❌'}`,
      `⏰ Season Ends: ${seasonRemainingBP}`,
      ...(pro ? [`📊 Season: ${UI.bar(seasonProgBP, 1, 8, true)}`, `💎 *PRO TRACK* — ${claimedBP}/${Math.min(bp.level, TOTAL_TIERS)} claimed`] : []),
      ``,
      `Legend:`,
      `🟣 Current | ✅ Claimed | 🔒 Locked`,
      `💛 Gold = Premium rewards`,
      ``,
      `💡 Use /bp claim to collect rewards!`,
      ``,
      `📋 *ALL REWARDS (Page ${page}/4):*`,
      ``,
      ...tierLines,
      FRAME,
      `📌 *COMMANDS:*`,
      `• /bp claim — Claim all available rewards`,
      `• /bp claim [num] — Claim specific tier`,
      `• /bp buy — Unlock Premium (3,000 PC · ₦6,000)`,
      `• /bp [page] — View Page 1–4 (10 tiers per page)`,
      ...(pro ? [FRAME] : [FRAME, UI.upsell()]),
    ];

    // ── Numbered menu (Prev / Next / Claim) — reply with the number ──
    const bpOptions = [];
    if (page > 1) bpOptions.push({ label: `⬅️ Prev (page ${page - 1})`, command: `/bp ${page - 1}` });
    if (page < 4) bpOptions.push({ label: `Next (page ${page + 1}) ➡️`, command: `/bp ${page + 1}` });
    bpOptions.push({ label: `🎁 Claim rewards`, command: `/bp claim` });
    // Native buttons first (numbered-menu fallback happens inside), then the
    // menu directly, then plain — delivery is guaranteed at every layer.
    if (Buttons?.sendButtons) {
      try {
        await Buttons.sendButtons(sock, chatId, {
          text: captionLines.join('\n'),
          footer: `Page ${page}/4 • Tier ${bp.level}/${TOTAL_TIERS}`,
          image: imageBuffer || null, mimetype: 'image/png',
          buttons: Buttons.quickReplies(bpOptions.map(o => [o.label, o.command])),
        }, msg);
        return;
      } catch (e) { console.error('bp buttons send failed:', e.message); }
    }
    if (TextMenu?.sendMenu) {
      try {
        await TextMenu.sendMenu(sock, chatId, {
          body: captionLines.join('\n'),
          options: bpOptions,
          footer: `Page ${page}/4 • Tier ${bp.level}/${TOTAL_TIERS}`,
          image: imageBuffer || null, mimetype: 'image/png',
        }, msg);
        return;
      } catch (e) { console.error('bp menu send failed:', e.message); }
    }
    if (imageBuffer) {
      return sock.sendMessage(chatId, {
        image: imageBuffer,
        caption: captionLines.join('\n'),
        mimetype: 'image/png',
      }, { quoted: msg });
    }
    return sock.sendMessage(chatId, { text: captionLines.join('\n') }, { quoted: msg });
  }
};
