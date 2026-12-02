// /title — View, equip, and manage titles
// Uses TitleSystem v2 (rarity-tiered, color-coded)

const { TITLES, RARITIES, getRarityBadge, checkAndAwardTitles, getTitleDisplay } = require('../../rpg/utils/TitleSystem');
const _TSb = require('../../rpg/utils/TitleSystem'); // 10-26: live, rank-scaled boost text

module.exports = {
  name: 'title',
  aliases: ['titles'],
  description: '🎖️ View and equip your earned titles (each gives a stat boost)',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const player = db.users[sender];
    if (!player) return sock.sendMessage(chatId, { text: '❌ Not registered! Use /register first.' }, { quoted: msg });
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    const sub = (args[0] || '').toLowerCase();

    // Auto-award any newly earned titles
    const newTitles = checkAndAwardTitles(player);
    if (newTitles.length) saveDatabase();

    const owned = player.titles || [];
    const equipped = player.equippedTitle;

    // ── /title equip [name] ──────────────────────────────
    if (sub === 'equip' || sub === 'use' || sub === 'set') {
      if (!args[1]) {
        return sock.sendMessage(chatId, {
          text: '❌ Specify a title to equip!\n/title equip [title name]\n\nUse /title to see your titles.'
        }, { quoted: msg });
      }
      const query = args.slice(1).join(' ');
      // Match by partial name (case-insensitive)
      const match = Object.keys(TITLES).find(id =>
        owned.includes(id) &&
        (id.toLowerCase().includes(query.toLowerCase()) ||
         TITLES[id].display.toLowerCase().includes(query.toLowerCase()))
      );
      if (!match) {
        return sock.sendMessage(chatId, {
          text: `❌ Title *"${query}"* not found or not yet earned!\n\nUse /title to see your titles.`
        }, { quoted: msg });
      }
      player.equippedTitle = match;
      saveDatabase();
      const def = TITLES[match];
      const badge = getRarityBadge(match);
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n🎖️ *TITLE EQUIPPED!* 💎\n${UI.PRO_BAR}\n\n${badge.code} ${def.display}` : `🎖️ *TITLE EQUIPPED!*\n${UI.FREE_BAR}\n\n${badge.code} ${def.display}`)+`\n\n⚡ *Stat Boost:* ${_TSb.boostDesc(match, player)}\n\n💡 Your title shows in /profile, /rank, and PvP!\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO SHOWCASE* — ${def.display} equipped` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── /title unequip ───────────────────────────────────
    if (sub === 'unequip' || sub === 'remove') {
      if (!player.equippedTitle) return sock.sendMessage(chatId, { text: '❌ No title equipped.' }, { quoted: msg });
      const was = TITLES[player.equippedTitle]?.display || player.equippedTitle;
      delete player.equippedTitle;
      saveDatabase();
      return sock.sendMessage(chatId, { text: `✅ Unequipped *${was}*.` }, { quoted: msg });
    }

    // ── /title all — compact catalog summary (rank pools are paged) ───
    if (sub === 'all' || sub === 'list') {
      const counts = ['E','D','C','B','A','S'].map(r => `${r}: ${Object.values(TITLES).filter(t => t.shop?.rank === r).length}`).join(' · ');
      const txt = `${pro ? `${UI.PRO_BAR}\n🎖️ *TITLE CATALOG* 💎\n${UI.PRO_BAR}` : `🎖️ *TITLE CATALOG*\n${UI.FREE_BAR}`}\n${counts}\n\nThe shop has 50 titles per rank and rotates 5 per rank daily.\nUse */title E* (or D/C/B/A/S) to browse a rank, */titleshop* for today's stock, and */title* to see yours.\nMythic titles remain owner-granted only.\n${FRAME}`;
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── /title <rank> — browse that rank's 50-title pool ───────────
    if (/^[edcbas]$/.test(sub)) {
      const list = Object.entries(TITLES).filter(([, def]) => def.shop?.rank === sub.toUpperCase());
      let txt = `${FRAME}\n🎖️ *${sub.toUpperCase()}-RANK TITLE POOL* (${list.length})\n${FRAME}\n`;
      for (const [id, def] of list) {
        const have = owned.includes(id), eq = equipped === id;
        txt += `${eq ? '✅' : have ? '🔓' : '🔒'} ${def.display}\n   ${_TSb.boostDesc(id, player)}${def.shop?.rotatesDaily ? ' · daily shop' : ''}\n`;
      }
      txt += `${FRAME}\nUse /titleshop to see today's 5 rotating offers for each rank.`;
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── /title <rarity> — filter by rarity ──────────────
    if (sub && RARITIES[sub]) {
      const rarity = sub;
      const list = Object.entries(TITLES).filter(([_, def]) => def.rarity === rarity);
      if (!list.length) return sock.sendMessage(chatId, { text: `❌ No ${rarity} titles defined.` }, { quoted: msg });
      const badge = RARITIES[rarity];
      let txt = pro ? `${UI.PRO_BAR}\n${badge.code} *${badge.label.toUpperCase()} TITLES* ${badge.code} 💎\n${UI.PRO_BAR}\n` : `${badge.code} *${badge.label.toUpperCase()} TITLES* ${badge.code}\n${UI.FREE_BAR}\n`;
      for (const [id, def] of list) {
        const have = owned.includes(id);
        const eq   = equipped === id;
        const icon = eq ? '✅' : have ? '🔓' : '🔒';
        const shopTag = def.shop ? ' 🛒' : (def.grant === 'owner-only' ? ' 👑' : '');
        txt += `${icon}${shopTag} ${def.display}\n   _${def.desc}_\n   ⚡ ${_TSb.boostDesc(id, player)}\n`;
      }
      txt += `\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO SHOWCASE* — ${owned.length} collected` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── /title (main view — your earned titles) ─────────
    if (!owned.length) {
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n🎖️ *YOUR TITLES* 💎\n${UI.PRO_BAR}\n\n📭 No titles yet!` : `🎖️ *YOUR TITLES*\n${UI.FREE_BAR}\n\n📭 No titles yet!`)+`\n\n💡 Titles are earned through gameplay:\n• Win PvP battles\n• Clear dungeons\n• Defeat world bosses\n• Reach level milestones\n• Pull legendaries in gacha\n• Buy from /titleshop (legendary)\n• Get granted by Senku/Naruto (mythic)\n\n/title all — see all available titles\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO SHOWCASE* — earn your first title` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    let txt = pro ? `${UI.PRO_BAR}\n🎖️ *YOUR TITLES* (${owned.length}) 💎\n${UI.PRO_BAR}\n\n` : `🎖️ *YOUR TITLES* (${owned.length})\n${UI.FREE_BAR}\n\n`;
    // Sort by rarity tier
    const sorted = [...owned].sort((a, b) => {
      const ta = RARITIES[TITLES[a]?.rarity]?.tier || 0;
      const tb = RARITIES[TITLES[b]?.rarity]?.tier || 0;
      return tb - ta;
    });
    for (const id of sorted) {
      const def = TITLES[id];
      if (!def) continue;
      const isEquipped = equipped === id;
      const badge = getRarityBadge(id);
      txt += `${isEquipped ? '✅' : '🎖️'} ${badge.code} *${def.display}*${isEquipped ? ' ← EQUIPPED' : ''}\n`;
      txt += `   ${badge.label} | ⚡ ${_TSb.boostDesc(id, player)}\n\n`;
    }

    if (newTitles.length) {
      txt += `${FRAME}\n🎊 *JUST UNLOCKED!*\n`;
      for (const id of newTitles) {
        const b = getRarityBadge(id);
        txt += `🆕 ${b.code} ${TITLES[id]?.display || id}\n`;
      }
      txt += '\n';
    }

    txt += `${FRAME}\n/title equip [name] — equip a title\n/title all          — see all titles\n/title <rarity>     — filter by rarity (common→mythic)\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO SHOWCASE* — ${owned.length} titles · ${equipped ? TITLES[equipped]?.display || equipped : 'none equipped'}` : `\n${UI.upsell()}`);
    return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
  }
};
