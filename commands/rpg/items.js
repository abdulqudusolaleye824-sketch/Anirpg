// ═══════════════════════════════════════════════════════════════
// /items — Usables subcategory view (consumables, materials, potions).
// Gear lives in /gear; the unified numbered list lives in /inv.
// /equip use [#] and /items give [#] resolve through _buildList so the
// numbers always match this display exactly.
// ═══════════════════════════════════════════════════════════════

const PET_FOOD_NAMES = new Set([
  'Gel','Water','Meat','Bone','Coal','Fish','Fire Gem','Electric Mana Stone',
  'Metal','Shadow Essence','Dragon Meat','Rare Gems','Spirit Essence',
  'Celestial Fruit','Ice Mana Stone','Phoenix Tears','Chaos Shard',
  'Ancient Stone','Void Mana Stone','Star Dust','Primordial Essence','Existence Shard'
]);

const RARITY_ORDER = { mythic:0, legendary:1, epic:2, rare:3, uncommon:4, common:5 };

function getTypeEmoji(type, item = null) {
  // Push #56: guild-shop purchases arrive as sealed boxes — show them as boxes,
  // not as a mystery 💊 consumable, so /items and /equip use read the same.
  if (item && item.isSealedPackage) return '📦';
  if (item && item.emoji) return item.emoji; // Push #76: store/spawn items carry their own glyph
  try { const IE = require('../../rpg/utils/ItemEmoji'); const t = IE.tag(item || { type }); if (t && t !== '📦') return t; } catch (e) {}
  const emojiMap = {
    'Weapon':'⚔️','Armor':'🛡️','Accessory':'💍','Potion':'🧪',
    'Material':'🧱','Consumable':'💊','Catalyst':'⚗️','Buff':'✨','PetFood':'🐾'
  };
  return emojiMap[type] || '📦';
}

// Batch-48: move up to `n` units (default 1) of a counter/card-backed entry sender→target.
// Handles the energyPotions/manaPotions legacy split on BOTH sides.
// Owner (12-02): count-aware — moves min(n, available) units; used by counted gifts.
function moveOneSynthetic(sender, target, key, entry) {
  if (String(key).startsWith('mat:')) {
    const mk = String(key).slice(4);
    if (!sender.materials) sender.materials = {};
    if ((sender.materials[mk] || 0) < 1) return { ok: false, error: `No ${entry.name} to send!` };
    if (!target.materials) target.materials = {};
    sender.materials[mk] -= 1;
    target.materials[mk] = (target.materials[mk] || 0) + 1;
    return { ok: true };
  }
  if (String(key).startsWith('card:')) {
    const ck = String(key).slice(5);
    if (!sender.cards) sender.cards = {};
    if ((sender.cards[ck] || 0) < 1) return { ok: false, error: `No ${entry.name} to send!` };
    if (!target.cards) target.cards = {};
    sender.cards[ck] -= 1;
    target.cards[ck] = (target.cards[ck] || 0) + 1;
    return { ok: true };
  }
  if (!sender.inventory) sender.inventory = {};
  if (!target.inventory) target.inventory = {};
  const sKey = key === 'energyPotions' && sender.inventory.energyPotions === undefined ? 'manaPotions' : key;
  const tKey = key === 'energyPotions' && target.inventory.energyPotions === undefined && target.inventory.manaPotions !== undefined ? 'manaPotions' : key;
  if ((sender.inventory[sKey] || 0) < 1) return { ok: false, error: `No ${entry.name} to send!` };
  sender.inventory[sKey] -= 1;
  // Lower-tier mirror: generic health potions also back the lower counter.
  if (key === 'healthPotions' && (sender.inventory.lowerHealthPotions || 0) > 0) sender.inventory.lowerHealthPotions -= 1;
  target.inventory[tKey] = (target.inventory[tKey] || 0) + 1;
  if (key === 'healthPotions') target.inventory.lowerHealthPotions = (target.inventory.lowerHealthPotions || 0) + 1;
  return { ok: true };
}
function syntheticAvailable(sender, key) {
  if (!sender || !key) return 0;
  if (String(key).startsWith('mat:')) return Math.max(0, Math.floor(Number((sender.materials || {})[String(key).slice(4)]) || 0));
  if (String(key).startsWith('card:')) return Math.max(0, Math.floor(Number((sender.cards || {})[String(key).slice(5)]) || 0));
  const sKey = key === 'energyPotions' && sender.inventory && sender.inventory.energyPotions === undefined ? 'manaPotions' : key;
  return Math.max(0, Math.floor(Number((sender.inventory || {})[sKey]) || 0));
}
function transferSynthetic(sender, target, entry, n = 1) {
  const key = entry && entry._synthetic;
  if (!key) return { ok: false, error: 'Not a transferable entry.' };
  n = Math.max(1, Math.floor(Number(n) || 1));
  const avail = syntheticAvailable(sender, key);
  if (avail < 1) return { ok: false, error: `No ${entry.name} to send!` };
  const total = Math.min(n, avail);
  let moved = 0;
  for (let i = 0; i < total; i++) {
    const r = moveOneSynthetic(sender, target, key, entry);
    if (!r || !r.ok) break;
    moved++;
  }
  return { ok: moved > 0, moved, error: moved > 0 ? undefined : `No ${entry.name} to send!` };
}

// Shared builder — /items display, /equip use, /equip gift, /items give
// and /inv cross-refs all resolve numbers through this.
function buildList(player, opts = {}) {
  // Push #50: `opts.includeGear` widens the list to gear (weapons/armour/…).
  // /items keeps the usables-only view, but /equip gift NEEDS gear in the
  // numbering — see the note there. Default off so nothing else changes.
  const includeGear = !!opts.includeGear;
  const allItems = player.inventory?.items || [];
  const inv = player.inventory || {};

  // Add old-style potions as virtual items
  const synthetic = [];
  for (let i = 0; i < (inv.healthPotions || 0); i++)  synthetic.push({ name: 'Health Potion', type: 'Potion', rarity: 'common', _synthetic: 'healthPotions' });
  for (let i = 0; i < (inv.reviveTokens || 0); i++) synthetic.push({ name: 'Revive Token', type: 'Consumable', rarity: 'uncommon', _synthetic: 'reviveTokens' });
  // Batch-48: medium/higher tiers were INVISIBLE everywhere (own counters,
  // never listed) — listed now, with counts. Cards join too so every item
  // is visible AND transferable.
  for (let i = 0; i < (inv.mediumHealthPotions || 0); i++) synthetic.push({ name: 'Medium Health Potion', type: 'Potion', rarity: 'rare', _synthetic: 'mediumHealthPotions' });
  for (let i = 0; i < (inv.higherHealthPotions || 0); i++) synthetic.push({ name: 'Higher Health Potion', type: 'Potion', rarity: 'epic', _synthetic: 'higherHealthPotions' });
  // Fix (10-30, BUG-229): Mending Stones are a counter too — list them so they can be seen AND gifted.
  for (let i = 0; i < (inv.mendingStones || 0); i++) synthetic.push({ name: 'Mending Stone', type: 'Consumable', rarity: 'uncommon', _synthetic: 'mendingStones' });
  const _cards48 = player.cards || {};
  for (let i = 0; i < (_cards48.namechange || 0); i++) synthetic.push({ name: 'Rename Card', type: 'Card', rarity: 'legendary', _synthetic: 'card:namechange' });
  for (let i = 0; i < (_cards48.seticon || 0); i++) synthetic.push({ name: 'Seticon Token', type: 'Card', rarity: 'legendary', _synthetic: 'card:seticon' });
  for (let i = 0; i < (_cards48.pro_weekly || 0); i++) synthetic.push({ name: 'Weekly Pro Card', type: 'Card', rarity: 'rare', _synthetic: 'card:pro_weekly' });
  // Crafting materials held as counters (player.materials) — listed so they
  // can be counted AND gifted; use-path refuses them (see /equip use).
  const _mats48 = player.materials || {};
  for (const _mk of Object.keys(_mats48)) {
    for (let i = 0; i < (_mats48[_mk] || 0); i++) synthetic.push({ name: _mk, type: 'Material', rarity: 'common', _synthetic: 'mat:' + _mk });
  }

  // Usables only: no gear, no pet food (unless the caller asked for gear)
  const isGearish = (i) => !!i.isGear || !!i.isWeapon || (i.type || '').toLowerCase() === 'gear';
  const equippable = allItems.filter(item =>
    (includeGear || !isGearish(item)) &&
    !item.isPetFood &&
    (item.type || '').toLowerCase() !== 'petfood' &&
    !PET_FOOD_NAMES.has(item.name)
  );

  const combined = [...equippable, ...synthetic];

  // Stack by name
  const stacked = {};
  for (const item of combined) {
    if (!stacked[item.name]) stacked[item.name] = { ...item, count: 0, _synthetic: item._synthetic };
    stacked[item.name].count += item._synthetic ? 1 : Math.max(1, Number(item.count || item.qty || item.quantity || 1) || 1); // Fix (10-30, BUG-239/225)
  }
  return Object.values(stacked).sort((a, b) => {
    const ra = RARITY_ORDER[(a.rarity||'').toLowerCase()] ?? 6;
    const rb = RARITY_ORDER[(b.rarity||'').toLowerCase()] ?? 6;
    return ra - rb || a.name.localeCompare(b.name);
  });
}

module.exports = {
  name: 'items',
  description: 'View your usable items (consumables, materials, potions)',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const player = db.users[sender];

    if (!player) {
      return sock.sendMessage(chatId, {
        text: '❌ You are not registered!'
      }, { quoted: msg });
    }
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    // ── /items giftconfirm / giftcancel (batch-22 PRO epic+ flow) ──
    if (args[0]?.toLowerCase() === 'giftconfirm' || args[0]?.toLowerCase() === 'giftcancel') {
      const _gcSub = args[0].toLowerCase();
      const GC = require('../../rpg/utils/GiftConfirm');
      const got = GC.take(sender);
      if (got.error || !got.pending) {
        return sock.sendMessage(chatId, { text: _gcSub === 'giftcancel' ? 'ℹ️ You have no pending gift to cancel.' : '❌ No pending gift (it expired or was already handled).' }, { quoted: msg });
      }
      const p = got.pending;
      if (_gcSub === 'giftcancel') {
        return sock.sendMessage(chatId, { text: `❌ Gift cancelled — *${p.itemName}* stays in your inventory.` }, { quoted: msg });
      }
      const target = db.users[p.recipientId];
      if (!target) {
        return sock.sendMessage(chatId, { text: `❌ *${p.itemName}* could not be sent (recipient no longer registered). The item stays with you.` }, { quoted: msg });
      }
      // Counter-backed gift (Rename Cards, mats, potions) — move the counters, not an item object.
      if (p.synthetic) {
        const _st = transferSynthetic(player, target, { name: p.itemName, rarity: p.rarity, _synthetic: p.synthetic }, p.count || 1);
        if (!_st.ok) return sock.sendMessage(chatId, { text: `❌ ${(_st.error || 'Gift failed.')}` }, { quoted: msg });
        saveDatabase();
        const _sm = Math.max(1, _st.moved || 1);
        return sock.sendMessage(chatId, {
          text: (pro ? `${UI.PRO_BAR}\n🎁 *ITEM SENT!* 💎\n${UI.PRO_BAR}\n\n` : `🎁 *ITEM SENT!*\n${UI.FREE_BAR}\n\n`) + `Sent *${p.itemName}* ×${_sm} to *${target.name}*!\n\nThey'll find it in their /inv.\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO GIFT* — sent ${p.itemName}` : `\n${UI.upsell()}`),
          mentions: [p.recipientId],
        }, { quoted: msg });
      }
      const _pool = player.inventory?.items || [];
      const _ix = _pool.findIndex(i => i.name === p.itemName && !i.isGear && (i.type || '').toLowerCase() !== 'gear');
      if (_ix === -1) {
        return sock.sendMessage(chatId, { text: `❌ *${p.itemName}* is no longer in your inventory — gift cancelled.` }, { quoted: msg });
      }
      const _item = require('../../rpg/utils/RewardInventory').takeN(_pool, _ix, p.count || 1);
      if (!_item) return sock.sendMessage(chatId, { text: `❌ *${p.itemName}* is no longer in your inventory — gift cancelled.` }, { quoted: msg });
      if (!target.inventory) target.inventory = {};
      if (!target.inventory.items) target.inventory.items = [];
      target.inventory.items.push({ ..._item, acquiredAt: Date.now() });
      saveDatabase();
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n🎁 *ITEM SENT!* 💎\n${UI.PRO_BAR}\n\nSent *${getTypeEmoji(_item.type)} ${_item.name}*${(_item.count || 1) > 1 ? ` ×${_item.count}` : ''} to *${target.name}*!` : `🎁 Sent *${getTypeEmoji(_item.type)} ${_item.name}*${(_item.count || 1) > 1 ? ` ×${_item.count}` : ''} to *${target.name}*!`) + `\n\nThey'll find it in their /inv (newest first).\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO GIFT* — sent ${_item.name}` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── /items give <#> @user ────────────────────────────────
    if (args[0]?.toLowerCase() === 'give') {
      const itemNum = parseInt(args[1]);
      // Owner (12-02): count is REQUIRED — no silent default. Gear always gifts ×1 silently; stackables split ×count (min with available).
      let giveCount = null;
      for (let i = 2; i < args.length; i++) { const t = String(args[i]); if (/^\d+$/.test(t.trim())) { giveCount = Math.floor(parseInt(t, 10)); break; } }
      const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0]
                     || msg.message?.extendedTextMessage?.contextInfo?.participant;

      if (!itemNum || isNaN(itemNum)) {
        return sock.sendMessage(chatId, {
          text: '❌ Usage: /items give <#> @user <count>\nUse /items to see your list. (Stackables split ×count — gear always gifts ×1, silently.)'
        }, { quoted: msg });
      }
      if (giveCount == null || giveCount < 1) {
        return sock.sendMessage(chatId, {
          text: '❌ Be explicit — how many? /items give <#> @user <count>\nExample: /items give 5 @user 3\n(Gear always gifts ×1, so any count works for it.)'
        }, { quoted: msg });
      }
      if (!mentioned) {
        return sock.sendMessage(chatId, {
          text: '❌ Tag a player! /items give <#> @user'
        }, { quoted: msg });
      }
      if (mentioned === sender) {
        return sock.sendMessage(chatId, {
          text: '❌ You cannot give items to yourself.'
        }, { quoted: msg });
      }

      const target = db.users[mentioned];
      if (!target) {
        return sock.sendMessage(chatId, {
          text: '❌ That player is not registered.'
        }, { quoted: msg });
      }

      const sorted = buildList(player);

      if (itemNum < 1 || itemNum > sorted.length) {
        return sock.sendMessage(chatId, {
          text: `❌ Invalid number! Use /items to see your list.`
        }, { quoted: msg });
      }

      const selected = sorted[itemNum - 1];
      if (require('../../rpg/utils/RuneStones').isSoulbound(selected)) return sock.sendMessage(chatId, { text: `🔒 *${selected.name}* is soulbound — it cannot be given, traded or sold.` }, { quoted: msg }); // Push #96h-z20

      // Batch-48: counter/card items transfer (sender→recipient) — count honored.
      if (selected._synthetic) {
        // Push #47: synthetic (counted) items bypassed the PRO epic+ confirm —
        // same rule, same prompt, since these can be epic/legendary too.
        if (require('../../rpg/utils/GiftConfirm').needsConfirm(pro, selected.rarity)) {
          return require('../../rpg/utils/GiftConfirm').offer(sock, chatId, msg, sender, {
            item: { name: selected.name, rarity: selected.rarity },
            recipientId: mentioned, recipientName: target.name || 'them', cmd: '/items', itemNum,
            count: giveCount, synthetic: selected._synthetic,
          });
        }
        const _t = transferSynthetic(player, target, selected, giveCount);
        if (!_t.ok) {
          return sock.sendMessage(chatId, { text: `❌ ${(_t.error || 'Transfer failed.')}` }, { quoted: msg });
        }
        saveDatabase();
        const _mv = Math.max(1, _t.moved || 1);
        return sock.sendMessage(chatId, {
          text: (pro ? `${UI.PRO_BAR}\n🎁 *ITEM SENT!* 💎\n${UI.PRO_BAR}\n\n` : `🎁 *ITEM SENT!*\n${UI.FREE_BAR}\n\n`) + `${getTypeEmoji(selected.type)} *${selected.name}* ×${_mv} → *${target.name}*!\n\nThey'll find it in their /inv.\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO GIFT* — sent ${selected.name}` : `\n${UI.upsell()}`),
          mentions: [mentioned],
        }, { quoted: msg });
      }

      // Find and remove the real item.
      // Push #47: this used to filter gear OUT (`!i.isGear && type!=='gear'`), so
      // a legendary/epic weapon or armour piece could never be sent from /items —
      // and therefore never reached the PRO epic-and-up confirmation at all
      // ("the confirmation screen doesn't work"). Gear is listed by /items, so
      // it has to be resolvable here too; the name+index match is kept, with the
      // gear filter dropped and a same-name tie-break on rarity/slot.
      const allItems = player.inventory?.items || [];
      let idx = allItems.findIndex(i => i.name === selected.name && !i.isGear && (i.type || '').toLowerCase() !== 'gear');
      if (idx === -1) {
        idx = allItems.findIndex(i => i.name === selected.name
          && String(i.rarity || '').toLowerCase() === String(selected.rarity || '').toLowerCase());
      }
      if (idx === -1) {
        return sock.sendMessage(chatId, {
          text: `❌ Item not found in inventory!\n\nTry the gear path: */equip gift ${itemNum} @user*`
        }, { quoted: msg });
      }
      // PRO epic-and-up gifts need an explicit confirmation (batch-22).
      const _giveItem = allItems[idx];
      const _giveIsGearish = (it) => it && (it.isGear || it.isWeapon || ['gear', 'weapon', 'armor', 'accessory'].includes(String(it.type || '').toLowerCase()));
      const _giveN = _giveIsGearish(_giveItem) ? 1 : giveCount; // gear stays ×1, silently
      if (require('../../rpg/utils/GiftConfirm').needsConfirm(pro, _giveItem.rarity)) {
        return require('../../rpg/utils/GiftConfirm').offer(sock, chatId, msg, sender, {
          item: _giveItem, recipientId: mentioned, recipientName: target.name || 'them', cmd: '/items', itemNum,
          count: _giveN,
        });
      }
      const item = require('../../rpg/utils/RewardInventory').takeN(allItems, idx, _giveN);

      // Add to target
      if (!target.inventory) target.inventory = {};
      if (!target.inventory.items) target.inventory.items = [];
      target.inventory.items.push({ ...item, acquiredAt: Date.now() });

      saveDatabase();

      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n🎁 *ITEM SENT!* 💎\n${UI.PRO_BAR}\n\nSent *${getTypeEmoji(item.type)} ${item.name}*${(item.count || 1) > 1 ? ` ×${item.count}` : ''} to *${target.name}*!` : `🎁 Sent *${getTypeEmoji(item.type)} ${item.name}*${(item.count || 1) > 1 ? ` ×${item.count}` : ''} to *${target.name}*!`) + `\n\nThey'll find it in their /inv (newest first).\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO GIFT* — sent ${item.name}` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── /items -tier — same list explicitly sorted by rarity ─
    const sorted = buildList(player);

    if (sorted.length === 0) {
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n🎒 *YOUR ITEMS* 💎\n${UI.PRO_BAR}\n\n📦 _No Usables yet._\n\nGear lives in /gear · everything lives in /inv.\n${UI.PRO_BAR}\n${UI.PRO_MINI}\n💎 *PRO KIT* — empty pockets` : `🎒 *YOUR ITEMS*\n${UI.FREE_BAR}\n\n📦 _No Usables yet._\n\nGear lives in /gear · everything lives in /inv.\n${UI.FREE_BAR}\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    let message = pro ? `${UI.PRO_BAR}\n🎒 *YOUR ITEMS* 💎\n${UI.PRO_BAR}\n\n` : `🎒 *YOUR ITEMS*\n${UI.FREE_BAR}\n\n`;
    message += `_Usables — gear lives in /gear_\n\n`;

    sorted.forEach((item, i) => {
      const countStr = item.count > 1 ? ` ×${item.count}` : '';
      const _sealHint = item.isSealedPackage ? ` _(sealed — /equip use ${i + 1})_` : '';
      message += `${i+1}. ${getTypeEmoji(item.type, item)} *${item.name}*${countStr}${_sealHint}\n`;
      message += `   ⭐ ${item.rarity || 'common'} | 📦 ${item.type || 'Item'}\n`;
    });

    message += `\n${FRAME}\n`;
    message += `📌 /equip use <#> — use an item\n`;
    message += `📌 /items give <#> @user <count> — gift an item (stackables split ×count; gear ×1)\n`;
    message += `📌 /inv — everything, newest first\n`;
    message += FRAME + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO KIT* — ${sorted.length} item types` : `\n${UI.upsell()}`);

    return sock.sendMessage(chatId, { text: message }, { quoted: msg });
  }
};

module.exports._buildList = buildList;
module.exports._transferSynthetic = transferSynthetic;
