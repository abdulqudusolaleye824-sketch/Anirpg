// ═══════════════════════════════════════════════════════════════
// /titleshop — Buy legendary + mythic titles
// Mythic titles are owner-grant only (use /set --title @user <id>)
// ═══════════════════════════════════════════════════════════════

const { TITLES, RARITIES, getShopPrice, getRarityBadge, getDailyTitleStock, canBuyTitleRank } = require('../../rpg/utils/TitleSystem');
const _TSb = require('../../rpg/utils/TitleSystem'); // 10-26: live, rank-scaled boost text
const Perms = require('../../utils/permissions');

function resolveDailyTitle(query) {
  const list = getDailyTitleStock();
  const q = String(query || '').trim().toLowerCase();
  if (!q) return { list, id: null };
  if (/^#?\d+$/.test(q)) return { list, id: list[parseInt(q.replace('#', ''), 10) - 1]?.id || null };
  const matches = list.filter(({ id }) => {
    const t = TITLES[id];
    const shown = String(t?.display || '').replace(/^\p{Emoji_Presentation}+\s*/u, '').toLowerCase();
    return id.toLowerCase() === q || shown === q || shown.includes(q) || id.toLowerCase().includes(q);
  });
  return { list, id: matches.length === 1 ? matches[0].id : null, ambiguous: matches.length > 1 };
}

module.exports = {
  name: 'titleshop',
  aliases: ['tshop', 'titles'],
  description: '🛍️ Buy legendary & mythic titles',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const player = db.users[sender];
    if (!player) return sock.sendMessage(chatId, { text: '❌ Register first! /register' }, { quoted: msg });
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    const sub = (args[0] || '').toLowerCase();

    // ── /titleshop buy <id> ─────────────────────────────
    if (sub === 'buy') {
      const query = args.slice(1).join(' ');
      if (!query) return sock.sendMessage(chatId, { text: '❌ Usage: `/titleshop buy <number or full title name>`\nUse `/titleshop` to see today’s numbered stock.' }, { quoted: msg });
      const resolved = resolveDailyTitle(query);
      const titleId = resolved.id;
      if (!titleId) return sock.sendMessage(chatId, { text: resolved.ambiguous ? '❌ That title name is ambiguous. Buy it by its daily number (for example `/titleshop buy 3`).' : '❌ That title is not in today’s rotation. Use `/titleshop` to see today’s numbered stock.' }, { quoted: msg });
      const def = TITLES[titleId];
      if (!def) return sock.sendMessage(chatId, { text: `❌ Title \`${titleId}\` not found.` }, { quoted: msg });
      if (!def.shop) {
        if (def.grant === 'owner-only') {
          return sock.sendMessage(chatId, {
            text: '🚫 *Mythic titles cannot be bought.*\nThey are granted by Senku or Naruto only.\n\nUse `/set --title @user <titleId>` (owner-only) to request one.'
          }, { quoted: msg });
        }
        return sock.sendMessage(chatId, {
          text: `❌ *${def.display}* is auto-earned by gameplay, not bought.`
        }, { quoted: msg });
      }
      if (!Array.isArray(player.titles)) player.titles = [];
      if (player.titles.includes(titleId)) {
        return sock.sendMessage(chatId, { text: `⚠️ You already own *${def.display}*.` }, { quoted: msg });
      }
      if (def.shop.rank && !canBuyTitleRank(player.awakenRank, def.shop.rank)) return sock.sendMessage(chatId, { text: `❌ A ${def.shop.rank}-rank title requires at least ${def.shop.rank}-rank awakening.` }, { quoted: msg });
      const price = getShopPrice(titleId);
      if (!price) return sock.sendMessage(chatId, { text: '❌ This title is not currently purchasable.' }, { quoted: msg });
      if ((player.gold || 0) < price.gold) {
        return sock.sendMessage(chatId, {
          text: `❌ Not enough Nexus!\nNeed: ${price.gold.toLocaleString()} 💠\nHave: ${(player.gold||0).toLocaleString()} 💠`
        }, { quoted: msg });
      }
      if ((player.manaCrystals || 0) < (price.crystals || 0)) {
        return sock.sendMessage(chatId, {
          text: `❌ Not enough Mana Stones!\nNeed: ${price.crystals} 💎\nHave: ${player.manaCrystals || 0} 💎`
        }, { quoted: msg });
      }
      // Charge and grant
      player.gold         -= price.gold;
      player.manaCrystals -= (price.crystals || 0);
      if (price.gold > 0) {
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: price.gold, currency: '💠', note: `title ${titleId}` }); } catch (e) {}; }
      if ((price.crystals || 0) > 0) {
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: (price.crystals || 0), currency: '💎', note: `title ${titleId}` }); } catch (e) {}; }
      player.titles.push(titleId);
      saveDatabase();
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n🛍️ *TITLE PURCHASED!* 💎\n${UI.PRO_BAR}\n\n${def.display}` : `🛍️ *TITLE PURCHASED!*\n${UI.FREE_BAR}\n\n${def.display}`)+`\n\n⚡ *Stat Boost:* ${_TSb.boostDesc(titleId, player)}\n\n💠 Spent: ${price.gold.toLocaleString()} Nexus + ${price.crystals.toLocaleString()} Mana Stones\n\nUse \`/title equip ${titleId}\` to equip.\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO COLLECTOR* — ${player.titles.length} titles owned` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── /titleshop preview <id> ─────────────────────────
    if (sub === 'preview' || sub === 'view') {
      const query = args.slice(1).join(' ').trim();
      if (!query) return sock.sendMessage(chatId, { text: '❌ Usage: `/titleshop preview <number or full title name>`' }, { quoted: msg });
      const daily = resolveDailyTitle(query);
      const q = query.toLowerCase();
      const titleId = daily.id || Object.keys(TITLES).find(id => id.toLowerCase() === q || TITLES[id].display.toLowerCase().includes(q));
      if (!titleId) return sock.sendMessage(chatId, { text: '❌ Title not found; use today’s number or the exact title name.' }, { quoted: msg });
      const def = TITLES[titleId];
      if (!def) return sock.sendMessage(chatId, { text: `❌ Title \`${titleId}\` not found.` }, { quoted: msg });
      const owned = (player.titles || []).includes(titleId);
      const eq    = player.equippedTitle === titleId;
      const price = def.shop ? getShopPrice(titleId) : null;
      const rarity = getRarityBadge(titleId);
      let txt = (pro ? `${UI.PRO_BAR}\n${rarity.code} *${def.display}* ${eq ? '← EQUIPPED' : ''} 💎\n${UI.PRO_BAR}\n\n` : `${rarity.code} *${def.display}* ${eq ? '← EQUIPPED' : ''}\n${UI.FREE_BAR}\n\n`);
      txt += `📜 ${def.desc}\n\n`;
      txt += `${rarity.code} Rarity: *${rarity.label}*\n`;
      txt += `⚡ Stat Boost: ${_TSb.boostDesc(titleId, player)}\n`;
      if (owned) txt += `✅ Status: OWNED\n`;
      else if (price) txt += `💠 Price: ${price.gold.toLocaleString()} 💠 + ${price.crystals} 💎\n`;
      else if (def.grant === 'owner-only') txt += `👑 Status: Owner-grant only\n`;
      else txt += `🎮 Status: Auto-earned by gameplay\n`;
      txt += `\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO COLLECTOR* — ${eq ? 'EQUIPPED' : owned ? 'OWNED' : price ? 'in shop now' : 'earn it'}` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── Default: today's deterministic WAT rotation ───────────────
    const stock = getDailyTitleStock();
    const rankOrder = ['E', 'D', 'C', 'B', 'A', 'S'];
    let txt = (pro ? `${UI.PRO_BAR}\n🛍️ *DAILY TITLE SHOP* 💎\n${UI.PRO_BAR}` : `🛍️ *DAILY TITLE SHOP*\n${UI.FREE_BAR}`) + `\n💠 Nexus: ${(player.gold||0).toLocaleString()} · 💎 Mana Stones: ${Number(player.manaCrystals||0).toLocaleString()}\n`;
    txt += `🔄 Rotates at WAT midnight · 5 titles per rank · 50-title pool per rank\n`;
    let no = 0;
    for (const rank of rankOrder) {
      txt += `\n${FRAME}\n${rank} *RANK TITLES*\n`;
      for (const row of stock.filter(x => x.rank === rank)) {
        no++;
        const t = TITLES[row.id]; const price = getShopPrice(row.id);
        const owned = (player.titles || []).includes(row.id); const eq = player.equippedTitle === row.id;
        const allowed = canBuyTitleRank(player.awakenRank, rank);
        txt += `${owned ? '✅' : allowed ? '🛒' : '🔒'} *#${no} ${t.display}*${eq ? ' · EQUIPPED' : ''}\n`;
        txt += `   ${price.gold.toLocaleString()} Nexus + ${price.crystals.toLocaleString()} Mana Stones${allowed ? '' : ` · requires ${rank}-rank`}\n`;
        txt += `   ⚡ ${_TSb.boostDesc(row.id, player)}\n`;
      }
    }
    const ownerOnly = Object.entries(TITLES).filter(([, t]) => t.grant === 'owner-only');
    txt += `\n${FRAME}\n🌈 *MYTHIC — OWNER-GRANTED ONLY*\n`;
    for (const [id, t] of ownerOnly) txt += `👑 ${t.display} · ${_TSb.boostDesc(id, player)}\n`;
    txt += `\n💡 Buy by number: */titleshop buy 3*\n💡 Or use the full title name: */titleshop buy <title name>*\n💡 Preview: */titleshop preview <title name>*\n💡 Equip: */title equip <title name>*\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO COLLECTOR* — ${(player.titles||[]).length}/${Object.keys(TITLES).length} titles` : `\n${UI.upsell()}`);
    return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
  }
};
