const TaxSystem = require('../../rpg/utils/TaxSystem');
const { updatePlayerNexus } = require('../../rpg/utils/NexusManager');
const { SCROLL_SHOP_ITEMS, buyScroll } = require('../../rpg/utils/CraftingSystem');
const { OWNER_JID, COOWNER_JID } = require('../../utils/constants');
const { checkInBattle } = require('../../rpg/utils/RegenManager');

function validatePurchase(player, cost, currency) {
  if (currency === 'gold') {
    if ((player.gold || 0) < cost) return { valid:false, message:`❌ *Not enough Nexus!*\nNeed: *${cost.toLocaleString()}* 💠\nHave: *${(player.gold||0).toLocaleString()}* 💠` };
  } else if (currency === 'crystals') {
    if ((player.manaCrystals || 0) < cost) return { valid:false, message:`❌ *Not enough crystals!*\nNeed: *${cost}* 💎\nHave: *${player.manaCrystals||0}* 💎` };
  }
  return { valid: true };
}

const weaponUpgrades = {
  Warrior:      [{name:'Iron Sword',bonus:15,cost:76000,level:1},{name:'Steel Greatsword',bonus:52,cost:171000,level:10},{name:'Mithril Claymore',bonus:162,cost:285000,level:20},{name:'Dragon Slayer',bonus:440,cost:475000,level:35},{name:'Legendary Excalibur',bonus:1132,cost:1900000,level:50}],
  Mage:         [{name:'Wooden Staff',bonus:12,cost:76000,level:1},{name:'Mana Stone Wand',bonus:49,cost:171000,level:10},{name:'Arcane Scepter',bonus:146,cost:285000,level:20},{name:'Staff of the Magi',bonus:412,cost:418000,level:35},{name:'Cosmic Oracle Staff',bonus:1085,cost:1805000,level:50}],
  Rogue:        [{name:'Iron Dagger',bonus:14,cost:76000,level:1},{name:'Shadow Blade',bonus:56,cost:171000,level:10},{name:'Venomous Kris',bonus:169,cost:285000,level:20},{name:"Assassin's Edge",bonus:468,cost:494000,level:35},{name:'Phantom Reaver',bonus:1180,cost:1995000,level:50}],
  Archer:       [{name:'Short Bow',bonus:13,cost:76000,level:1},{name:'Longbow',bonus:51,cost:171000,level:10},{name:'Elven Recurve',bonus:156,cost:285000,level:20},{name:'Dragon Bone Bow',bonus:429,cost:456000,level:35},{name:'Celestial Windrunner',bonus:1114,cost:1862000,level:50}],
  Knight:       [{name:'Iron Lance',bonus:16,cost:76000,level:1},{name:'Steel Halberd',bonus:54,cost:171000,level:10},{name:'Holy Partisan',bonus:166,cost:285000,level:20},{name:"Paladin's Spear",bonus:451,cost:503500,level:35},{name:'Divine Judgement',bonus:1151,cost:1938000,level:50}],
  Tank:         [{name:'Iron Shield',bonus:10,defBonus:15,cost:76000,level:1},{name:'Steel Tower Shield',bonus:35,defBonus:52,cost:171000,level:10},{name:'Fortress Bulwark',bonus:114,defBonus:162,cost:285000,level:20},{name:"Titan's Aegis",bonus:302,defBonus:440,cost:532000,level:35},{name:'Impenetrable Wall',bonus:755,defBonus:1132,cost:2090000,level:50}],
  Assassin:     [{name:'Poison Needle',bonus:15,cost:76000,level:1},{name:'Twin Daggers',bonus:58,cost:171000,level:10},{name:'Night Whisper',bonus:176,cost:285000,level:20},{name:"Death's Kiss",bonus:484,cost:513000,level:35},{name:'Soul Reaper',bonus:1208,cost:2052000,level:50}],
  Paladin:      [{name:'Holy Mace',bonus:17,cost:76000,level:1},{name:'Blessed Hammer',bonus:56,cost:171000,level:10},{name:'Radiant Morningstar',bonus:169,cost:285000,level:20},{name:'Light Bringer',bonus:456,cost:522500,level:35},{name:"Heaven's Wrath",bonus:1161,cost:1976000,level:50}],
  Berserker:    [{name:'Heavy Axe',bonus:18,cost:76000,level:1},{name:'War Cleaver',bonus:61,cost:171000,level:10},{name:'Blood Reaver',bonus:182,cost:285000,level:20},{name:'Fury of the North',bonus:495,cost:541500,level:35},{name:'Ragnarok Destroyer',bonus:1227,cost:2128000,level:50}],
  Necromancer:  [{name:'Bone Wand',bonus:13,cost:76000,level:1},{name:'Skull Staff',bonus:47,cost:171000,level:10},{name:"Death's Embrace",bonus:150,cost:285000,level:20},{name:"Lich King's Scepter",bonus:418,cost:437000,level:35},{name:'Apocalypse Reaper',bonus:1095,cost:1824000,level:50}],
  Devourer:     [{name:'Fang Blade',bonus:16,cost:76000,level:1},{name:'Void Ripper',bonus:60,cost:171000,level:10},{name:'Soul Eater',bonus:179,cost:285000,level:20},{name:'Abyssal Maw',bonus:490,cost:547200,level:35},{name:'Eternal Hunger',bonus:1217,cost:2109000,level:50}],
  DragonKnight: [{name:'Scaled Blade',bonus:17,cost:76000,level:1},{name:'Dragonfire Lance',bonus:58,cost:171000,level:10},{name:'Wyrmclaw Halberd',bonus:172,cost:285000,level:20},{name:"Dragon Lord's Glaive",bonus:473,cost:528200,level:35},{name:'Legendary Dragonbane',bonus:1189,cost:2014000,level:50}],
  'Dragon Knight':[{name:'Scaled Blade',bonus:17,cost:76000,level:1},{name:'Dragonfire Lance',bonus:58,cost:171000,level:10},{name:'Wyrmclaw Halberd',bonus:172,cost:285000,level:20},{name:"Dragon Lord's Glaive",bonus:473,cost:528200,level:35},{name:'Legendary Dragonbane',bonus:1189,cost:2014000,level:50}],
  Senku:        [{name:'Kingdom of Science Staff',bonus:20,cost:95000,level:1},{name:'Nitro Formula Flask',bonus:66,cost:190000,level:10},{name:'Revive Stone Cannon',bonus:188,cost:342000,level:20},{name:'Science Blaster Mk2',bonus:495,cost:570000,level:35},{name:'Perseus Reactor',bonus:1274,cost:2280000,level:50}],
};

const CONSUMABLES = [
  {id:1,name:'Lower Health Potion',emoji:'🩹',desc:'Restores 10% HP',cost:1520,key:'lowerHealthPotions'},
  {id:2,name:'Medium Health Potion',emoji:'🧪',desc:'Restores 25% HP',cost:9500,key:'mediumHealthPotions'},
  {id:3,name:'Higher Health Potion',emoji:'🍷',desc:'Restores 50% HP',cost:13300,key:'higherHealthPotions'},
  {id:5,name:'Revive Token',emoji:'🎫',desc:'Auto-revive once in dungeon',cost:190000,key:'reviveTokens'},
  {id:6,name:'Luck Potion',emoji:'🍀',desc:'+25% catch rate & casino odds',cost:3800,key:'luckPotion'},
  // Push #87: XP Booster (#7) and Nexus Multiplier (#8) SCRAPPED — no more 2x EXP / 2x Nexus potions.
  {id:9,name:'Shield Scroll',emoji:'🛡️',desc:'Absorbs one hit in next fight',cost:7600,key:'shieldScroll'},
  {id:10,name:'Elixir of Might',emoji:'💪',desc:'+5 ATK for next 5 battles',cost:22800,key:'mightElixir'},
];

const CRYSTAL_ITEMS = [
  {id:1,name:'Power Ring',emoji:'💍',desc:'+3 ATK permanently',cost:950,stat:'atk',amount:3},
  {id:2,name:'Guardian Amulet',emoji:'📿',desc:'+3 DEF permanently',cost:950,stat:'def',amount:3},
  {id:3,name:'Vitality Orb',emoji:'❤️',desc:'+20 Max HP permanently',cost:1140,stat:'hp',amount:20},
  {id:4,name:'Energy Core',emoji:'⚡',desc:'+10 Max Energy permanently',cost:1140,stat:'en',amount:10},
  {id:5,name:'Swift Boots',emoji:'👟',desc:'+5 SPD permanently',cost:1330,stat:'spd',amount:5},
  {id:6,name:'Crit Gem',emoji:'💎',desc:'+2% Crit permanently',cost:1520,stat:'crit',amount:2},
  {id:7,name:'Summon Ticket',emoji:'🎟️',desc:'1 summon pull',cost:228,stat:'ticket',amount:1,hidden:true}, // Push #103i: prices ×1.9, weapon bonuses on the rank ladder · Push #88p: gacha parked — not sold
  {id:8,name:'Mana Stone x50',emoji:'🔮',desc:'Buy 50 Mana Stones with Nexus',cost:0,stat:'mcx50',amount:50,goldCost:76000},
];

const BUNDLES = [
  {id:1,name:'Starter Pack',emoji:'🎁',desc:'5 HP Pots + 1 Revive Token',cost:199500},
  {id:2,name:'Dungeon Kit',emoji:'⚔️',desc:'10 HP Pots + 5 Revive Tokens + 2 Luck Potions',cost:950000},
  {id:3,name:'PvP Bundle',emoji:'🏆',desc:'Elixir of Might + Shield Scroll + 2 Luck Potions',cost:38000},
  {id:4,name:'Mana Stone Bundle',emoji:'💎',desc:'250 Mana Stones',cost:285000},
  {id:5,name:'Mega Pack',emoji:'👑',desc:'20 HP Pots + 10 Revives + 5 Luck Potions + 500 Mana Stones',cost:1900000},
];

// Push #103k-e (owner): every store price +15% (weapons, consumables, crystal items, bundles).
const _PX = 1.15; const _px = (n) => Math.round((Number(n) || 0) * _PX);
for (const arr of Object.values(weaponUpgrades)) for (const w of arr) w.cost = _px(w.cost);
for (const it of [...CONSUMABLES, ...CRYSTAL_ITEMS, ...BUNDLES]) if (it && it.cost != null) it.cost = _px(it.cost);

module.exports = {
  name: 'shop',
  description: '🏪 Hunter Shop',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const player = db.users[sender];
    if (!player) return sock.sendMessage(chatId, { text: '❌ Register first! /register' }, { quoted: msg });
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    if (checkInBattle(player, db, chatId)) {
      return sock.sendMessage(chatId, { text: '❌ You cannot access the shop while in battle!' }, { quoted: msg });
    }

    if (!player.inventory) player.inventory = {lowerHealthPotions:0,mediumHealthPotions:0,higherHealthPotions:0,healthPotions:0,energyPotions:0,manaPotions:0,reviveTokens:0,items:[]};
    if (!player.inventory.items) player.inventory.items = [];

    const action = args[0]?.toLowerCase();
    const gold = (player.gold||0).toLocaleString();
    const crystals = (player.manaCrystals||0).toLocaleString();

    if (!action) {
      const affordP = CONSUMABLES.filter(i => (player.gold||0) >= i.cost).length;
      const affordB = BUNDLES.filter(b => (player.gold||0) >= b.cost).length;
      const text = UI.card(player, {
        icon: '🏪', title: 'HUNTER SHOP',
        lines: [
          `💠 Nexus: *${gold}* 💠`,
          `💎 Mana Stones: *${crystals}*`,
          ``,
          `📂 *CATEGORIES*`,
          `🧪 /shop potions — Consumables (Nexus)`,
          `🏪 /store — Weapons & gear (daily Armory)`,
          `🥋 /shop attacks — Attack Patterns (Nexus/MS)`,
          `🎁 /shop bundles — Value packs (Nexus)`,
          `📜 /shop scrolls — Recipe scrolls (Mana Stones)`,
          `📦 /shop inventory — Your items`,
          ``,
          `💡 *HOW TO BUY*`,
          `/shop buy potions [#] [amount] · /shop buy bundles [#]`,
          `/shop weapon [#] · /shop buy scroll [sc1-sc6]`,
        ],
        proLines: [`💎 *PRO LEDGER*`, `  🧪 ${affordP}/${CONSUMABLES.length} potions · 🎁 ${affordB}/${BUNDLES.length} bundles in reach`],
        tip: '/shop potions to stock up',
      });
      return sock.sendMessage(chatId, { text }, { quoted: msg });
    }
    // ── Attack Patterns via /shop attacks (alias to /attacks) ───────────────
    if (action === 'attacks' || action === 'attack' || action === 'ap') {
      try {
        const attacksCmd = require('./attacks');
        // Forward remaining args to attacks command
        // /shop attacks -> attacks args = ['shop']
        // /shop attacks buy 5 -> ['buy','5']
        // /shop attacks shop -> ['shop']
        const remaining = args.slice(1);
        const forwarded = remaining.length === 0 ? ['shop'] : remaining;
        return attacksCmd.execute(sock, msg, forwarded, getDatabase, saveDatabase, sender);
      } catch (e) {
        console.error('shop attacks delegate failed:', e.message);
        return sock.sendMessage(chatId, { text: `❌ Attack shop error: ${e.message}` }, { quoted: msg });
      }
    }

    if (action==='potions'||action==='potion') {
      let txt = pro
        ? `${UI.PRO_BAR}\n🧪 *CONSUMABLES SHOP* 💎\n${UI.PRO_BAR}\n💠 Nexus: *${gold}*\n${UI.PRO_BAR}\n`
        : `🧪 *CONSUMABLES SHOP*\n${UI.FREE_BAR}\n💠 Nexus: *${gold}*\n${UI.FREE_BAR}\n`;
      CONSUMABLES.forEach(item=>{
        const n=item.key==='energyPotions'?`${player.energyType||'Energy'} Potion`:item.name;
        const mark = pro ? ((player.gold||0) >= item.cost ? '✅ ' : '❌ ') : '';
        txt+=`${mark}*${item.id}.* ${item.emoji} *${n}* — ${item.cost.toLocaleString()} 💠\n   ${item.desc}\n\n`;
      });
      txt+=`${FRAME}\n/shop buy potions [#] [amount]`;
      if (!pro) txt+=`\n${UI.upsell()}`;
      return sock.sendMessage(chatId,{text:txt},{quoted:msg});
    }

    if (action==='bundles'||action==='bundle') {
      let txt = pro
        ? `${UI.PRO_BAR}\n🎁 *BUNDLE DEALS* 💎\n${UI.PRO_BAR}\n💠 Nexus: *${gold}*\n${UI.PRO_BAR}\n`
        : `🎁 *BUNDLE DEALS*\n${UI.FREE_BAR}\n💠 Nexus: *${gold}*\n${UI.FREE_BAR}\n`;
      BUNDLES.forEach(b=>{const mark=pro?((player.gold||0)>=b.cost?'✅ ':'❌ '):'';txt+=`${mark}*${b.id}.* ${b.emoji} *${b.name}* — ${b.cost.toLocaleString()} 💠\n   ${b.desc}\n\n`;});
      txt+=`${FRAME}\n/shop buy bundles [#]`;
      if (!pro) txt+=`\n${UI.upsell()}`;
      return sock.sendMessage(chatId,{text:txt},{quoted:msg});
    }

    if (action==='scrolls'||action==='scroll') {
      const stones = _stoneBalance(player);
      const lines = [...(pro ? [UI.PRO_BAR,`📜 *RECIPE SCROLLS* 💎`,UI.PRO_BAR] : [`📜 *RECIPE SCROLLS*`,UI.FREE_BAR]),`💎 Your Mana Stones: *${stones.toLocaleString()}*`,``,`⚠️ Contents unknown until purchased.`,`📖 Read scrolls in DMs to reveal recipe + key.`,``];
      for (const s of SCROLL_SHOP_ITEMS) {
        const can = stones >= s.cost ? '✅' : '❌';
        lines.push(`${can} ${s.emoji} *${s.name}* [${s.id}]`);
        lines.push(`   ${s.desc}`);
        lines.push(`   💎 ${s.cost.toLocaleString()} Mana Stones`);
        lines.push('');
      }
      lines.push(FRAME);
      lines.push(`/shop buy scroll sc1 — buy Common`);
      lines.push(`/shop buy scroll sc6 — buy Mythic`);
      lines.push(FRAME);
      if (!pro) lines.push(UI.upsell());
      return sock.sendMessage(chatId, { text: lines.join('\n') }, { quoted: msg });
    }

    if (action==='inventory'||action==='inv') {
      const hp=player.inventory.healthPotions||0;
      const ep=player.inventory.energyPotions||player.inventory.manaPotions||0;
      const rv=player.inventory.reviveTokens||0;
      const lp=(player.inventory.items||[]).filter(i=>i.isLuckPotion).length;
      const xpb=(player.inventory.items||[]).filter(i=>i.isXpBooster).length;
      const gm=(player.inventory.items||[]).filter(i=>i.isNexusMult).length;
      const ss=(player.inventory.items||[]).filter(i=>i.isShieldScroll).length;
      const me=(player.inventory.items||[]).filter(i=>i.isMightElixir).length;
      return sock.sendMessage(chatId,{text:
`${FRAME}
🎒 *YOUR INVENTORY*
${FRAME}
🩹 HP Potions: *${hp}*
🎫 Revive Tokens: *${rv}*
🍀 Luck Potions: *${lp}*
🛡️ Shield Scrolls: *${ss}*
💪 Might Elixirs: *${me}*
${FRAME}
💠 Nexus: *${gold}*  💎 Mana Stones: *${crystals}*
${FRAME}`
      },{quoted:msg});
    }

    if (action === 'stats') {
      const OWNER_NUM   = OWNER_JID.split('@')[0];
      const COOWNER_NUM = COOWNER_JID.split('@')[0];
      const senderNum   = sender.split('@')[0].split(':')[0];
      if (senderNum !== OWNER_NUM && senderNum !== COOWNER_NUM) {
        return sock.sendMessage(chatId, { text: '❌ Owner only command.' }, { quoted: msg });
      }
      const users   = Object.values(db.users || {});
      const total   = users.length;
      const withNexus = users.filter(u => (u.gold||0) > 0).length;
      const totalNexus = users.reduce((s,u) => s+(u.gold||0), 0);
      const totalCrys = users.reduce((s,u) => s+(u.manaCrystals||0), 0);
      const withPro   = users.filter(u => u.proStatus && u.proExpiresAt > Date.now()).length;
      const richest   = [...users].sort((a,b)=>(b.gold||0)-(a.gold||0))[0];

      let shopTxt = '';
      try {
        const { getShopStats } = require('../../rpg/utils/AttackShop');
        const stats = getShopStats(db);
        const { RANK_EMOJI } = require('../../rpg/utils/AttackPatternDB');
        shopTxt = '\n⚔️ *ATTACK SHOP*\n';
        shopTxt += '📅 Day: ' + stats.dayKey + '\n';
        (stats.items||[]).forEach((item,i) => {
          const re = RANK_EMOJI[item.rank]||'⬜';
          shopTxt += (i+1)+'. '+re+' #'+item.id+' '+item.name+' ['+item.rank+'] — '+(item.soldOut?'SOLD OUT':(item.unitsLeft+' left'))+'\n';
        });
      } catch(e) { shopTxt = '\n⚔️ Attack shop: N/A\n'; }

      const txt = [
        FRAME,
        '📊 *SHOP ADMIN STATS*',
        FRAME,
        '👥 Total Players: *' + total + '*',
        '💠 Players with Nexus: *' + withNexus + '*',
        '🏦 Total Nexus in economy: *' + totalNexus.toLocaleString() + '*',
        '💎 Total Mana Stones: *' + totalCrys.toLocaleString() + '*',
        '👑 Pro subscribers: *' + withPro + '*',
        richest ? '🥇 Richest: *' + (richest.name||'?') + '* — ' + (richest.gold||0).toLocaleString() + ' Nexus' : '',
        shopTxt,
        FRAME,
      ].filter(Boolean).join('\n');

      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    if (action==='weapons' || action==='weapon') {
      // Push #76: weapons and gear are sold ONLY in the Armory.
      return sock.sendMessage(chatId,{text:`🏪 Weapons & gear moved to *THE ARMORY* — daily rotating stock with real stats, on-hit effects and lore.\n\n👉 */store*`},{quoted:msg});
    }
    if (false) {
      const cn=typeof player.class==='string'?player.class:(player.class?.name || 'Awaiting');
      const cw=weaponUpgrades[cn]||[];
      if(!cw.length) return sock.sendMessage(chatId,{text:`❌ No weapons for *${cn}*!`},{quoted:msg});
      let txt = pro
        ? `${UI.PRO_BAR}\n⚔️ *WEAPONS — ${cn.toUpperCase()}* 💎\n${UI.PRO_BAR}\nEquipped: *${player.weapon?.name||'None'}*\n💠 Nexus: *${gold}*\n${UI.PRO_BAR}\n`
        : `⚔️ *WEAPONS — ${cn.toUpperCase()}*\n${UI.FREE_BAR}\nEquipped: *${player.weapon?.name||'None'}*\n💠 Nexus: *${gold}*\n${UI.FREE_BAR}\n`;
      cw.forEach((w,i)=>{
        const locked=player.level<w.level;
        const owned=player.weapon?.name===w.name;
        const icon=owned?'📍':locked?'🔒':'✅';
        txt+=`${icon} *${i+1}.* ${w.name}\n   ⚔️ +${w.bonus} ATK${w.defBonus?` | 🛡️ +${w.defBonus} DEF`:''} | 💠 ${w.cost.toLocaleString()} 💠 | Lv.${w.level}\n\n`;
      });
      if (pro) {
        const nextW = cw.find(w => player.weapon?.name !== w.name && player.level >= w.level);
        if (nextW) txt += `${UI.PRO_MINI}\n💎 *PRO ARMORY* — next: *${nextW.name}* (+${nextW.bonus} ATK) @ ${nextW.cost.toLocaleString()} 💠\n\n`;
      }
      txt+=`${FRAME}\n/shop weapon [#] to buy`;
      if (!pro) txt+=`\n${UI.upsell()}`;
      return sock.sendMessage(chatId,{text:txt},{quoted:msg});
    }

    if (action==='weapon') {
      const num=parseInt(args[1]);
      if(!num) return sock.sendMessage(chatId,{text:'❌ /shop weapons to see list'},{quoted:msg});
      const cn=typeof player.class==='string'?player.class:(player.class?.name || 'Awaiting');
      const cw=weaponUpgrades[cn]||[];
      const w=cw[num-1];
      if(!w) return sock.sendMessage(chatId,{text:`❌ Choose 1-${cw.length}`},{quoted:msg});
      if(player.level<w.level) return sock.sendMessage(chatId,{text:`❌ Need Level *${w.level}*! You are ${player.level}`},{quoted:msg});
      if(player.weapon?.name===w.name) return sock.sendMessage(chatId,{text:'❌ Already equipped!'},{quoted:msg});
      const val=validatePurchase(player,w.cost,'gold');
      if(!val.valid) return sock.sendMessage(chatId,{text:val.message},{quoted:msg});
      const tax=TaxSystem.applyTax(db,w.cost,'gold',saveDatabase);
      updatePlayerNexus(player,-w.cost,saveDatabase);
      try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: w.cost, currency: '💠', note: `${w.name}` }); } catch (e) {};
      player.weapon={name:w.name,bonus:w.bonus,attack:w.bonus,defense:w.defBonus||0};
      if(w.defBonus){player.stats.def=(player.stats.def||5)+w.defBonus;}
      saveDatabase();
      return sock.sendMessage(chatId,{text:`${FRAME}\n⚔️ *WEAPON EQUIPPED!*\n${FRAME}\n✨ *${w.name}*\n⚔️ +${w.bonus} ATK${w.defBonus?`\n🛡️ +${w.defBonus} DEF`:''}\n💠 Spent: ${w.cost.toLocaleString()} 💠 (+${tax} 💠 tax)\n💠 Nexus left: ${(player.gold||0).toLocaleString()}\n${FRAME}`},{quoted:msg});
    }

    // Push #56: one resolver for the Mana Stone wallet. Every other system
    // (guild shop, gates, crafting, attack patterns) reads and debits
    // `manaCrystals`; the scroll path preferred a legacy `manaStones` field for
    // BOTH the check and the debit, so a stale `manaStones: 0` made a scroll
    // free (or blocked a rich player), and the "Have:" number disagreed with
    // /balance. Legacy-only accounts keep working; everyone else is now read
    // from the wallet they actually see.
    function _stoneField(p) {
      return (p && p.manaStones !== undefined && p.manaCrystals === undefined) ? 'manaStones' : 'manaCrystals';
    }
    function _stoneBalance(p) {
      return Math.max(0, Number(p?.[_stoneField(p)]) || 0);
    }

    if (action==='buy') {
      const cat=args[1]?.toLowerCase();
      const num=parseInt(args[2]);
      const amount=Math.max(1,parseInt(args[3])||1);

      // ── Scroll purchase ────────────────────────────────────
      if (cat==='scroll' || cat==='scrolls') {
        const scrollId = args[2]?.toLowerCase();
        const scrollItem = SCROLL_SHOP_ITEMS.find(s => s.id === scrollId);
        if (!scrollItem) {
          const list = SCROLL_SHOP_ITEMS.map(s => `${s.emoji} *${s.id}* — ${s.name} (${s.cost.toLocaleString()} MS)`).join('\n');
          return sock.sendMessage(chatId, { text: `📜 *RECIPE SCROLLS*\n${FRAME}\n${list}\n${FRAME}\nUsage: /shop buy scroll sc1` }, { quoted: msg });
        }
        // Push #56: the scroll is minted BEFORE the money moves. buyScroll()
        // returns null for any rarity its recipe pools do not carry (the pools
        // are keyed 'Common'/'Rare'/… while other callers pass lowercase), and
        // the old order pushed that null into inventory.scrolls — the player
        // paid Mana Stones for an entry that then blew up /scroll read.
        const newScroll = buyScroll(scrollItem.rarity) || buyScroll(String(scrollItem.rarity || '').charAt(0).toUpperCase() + String(scrollItem.rarity || '').slice(1)) || buyScroll('Common');
        if (!newScroll) {
          return sock.sendMessage(chatId, { text: `❌ *${scrollItem.name}* could not be sealed by the guild scribe just now — recipe pools are being re-forged.\n\n💎 No Mana Stones were taken.` }, { quoted: msg });
        }
        const manaStones = _stoneBalance(player);
        if (manaStones < scrollItem.cost) {
          return sock.sendMessage(chatId, { text: `❌ Not enough Mana Stones!\nNeed: *${scrollItem.cost.toLocaleString()}* 💎\nHave: *${manaStones.toLocaleString()}* 💎\n\n💡 /balance shows your live wallet.` }, { quoted: msg });
        }
        const _sf = _stoneField(player);
        player[_sf] = manaStones - scrollItem.cost;
        if (_sf === 'manaCrystals' && player.manaStones !== undefined) player.manaStones = player.manaCrystals;
        if (player.inventory && player.inventory.manaStones !== undefined) player.inventory.manaStones = player[_sf];
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: scrollItem.cost, currency: '💎', note: `${scrollItem.name}` }); } catch (e) {};
        if (!player.inventory) player.inventory = {};
        if (!player.inventory.scrolls) player.inventory.scrolls = [];
        player.inventory.scrolls.push(newScroll);
        try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(player, 'shop', 1, sock, sender, chatId); } catch(e){}
        saveDatabase();
        return sock.sendMessage(chatId, {
          text: `✅ Purchased *${scrollItem.name}*!\n\n📖 Read it in DMs: */scroll read*\n🔑 Contains a hidden recipe + craft key.`
        }, { quoted: msg });
      }

      if(!cat||!num) return sock.sendMessage(chatId,{text:'❌ Usage: /shop buy [potions/crystals/bundles/scroll] [#] [amount]'},{quoted:msg});

      if(cat==='potions'||cat==='potion') {
        const item=CONSUMABLES.find(c=>c.id===num);
        if(!item) return sock.sendMessage(chatId,{text:'❌ /shop potions to see list'},{quoted:msg});
        const cost=item.cost*amount;
        const val=validatePurchase(player,cost,'gold');
        if(!val.valid) return sock.sendMessage(chatId,{text:val.message},{quoted:msg});
        const tax=TaxSystem.applyTax(db,cost,'gold',saveDatabase);
        updatePlayerNexus(player,-cost,null);
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: cost, currency: '💠', note: `${amount}x ${item.name}` }); } catch (e) {};
        if(item.key==='lowerHealthPotions' || item.key==='healthPotions') {
          require('../../rpg/utils/PotionTiers').add(player, 'lower', amount);
        } else if(item.key==='mediumHealthPotions') {
          require('../../rpg/utils/PotionTiers').add(player, 'medium', amount);
        } else if(item.key==='higherHealthPotions') {
          require('../../rpg/utils/PotionTiers').add(player, 'higher', amount);
        } else if(item.key==='energyPotions'){if(player.inventory.energyPotions!==undefined)player.inventory.energyPotions=(player.inventory.energyPotions||0)+amount;else player.inventory.manaPotions=(player.inventory.manaPotions||0)+amount;}
        else if(item.key==='reviveTokens') player.inventory.reviveTokens=(player.inventory.reviveTokens||0)+amount;
        else if(item.key==='luckPotion'){for(let i=0;i<amount;i++)player.inventory.items.push({name:'Luck Potion',type:'Consumable',rarity:'uncommon',isLuckPotion:true});}
        else if(item.key==='xpBooster'){for(let i=0;i<amount;i++)player.inventory.items.push({name:'XP Booster',type:'Consumable',isXpBooster:true,charges:3});}
        else if(item.key==='goldMult'){for(let i=0;i<amount;i++)player.inventory.items.push({name:'Nexus Multiplier',type:'Consumable',isNexusMult:true,charges:3});}
        else if(item.key==='shieldScroll'){for(let i=0;i<amount;i++)player.inventory.items.push({name:'Shield Scroll',type:'Consumable',isShieldScroll:true});}
        else if(item.key==='mightElixir'){for(let i=0;i<amount;i++)player.inventory.items.push({name:'Elixir of Might',type:'Consumable',isMightElixir:true,charges:5,atkBonus:5});}
        try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(player, 'shop', 1, sock, sender, chatId); } catch(e){}
        saveDatabase();
        const n=item.key==='energyPotions'?`${player.energyType||'Energy'} Potion`:item.name;
        return sock.sendMessage(chatId,{text:`✅ *${amount}× ${item.emoji} ${n} purchased!*\n💠 Spent: ${cost.toLocaleString()} 💠 (+${tax} 💠 tax)\n💠 Nexus left: ${(player.gold||0).toLocaleString()}`},{quoted:msg});
      }

      if(cat==='crystals'||cat==='crystal') {
        const item=CRYSTAL_ITEMS.find(c=>c.id===num);
        if(!item) return sock.sendMessage(chatId,{text:'❌ /shop crystals to see list'},{quoted:msg});
        if(item.goldCost){
          const val=validatePurchase(player,item.goldCost,'gold');
          if(!val.valid) return sock.sendMessage(chatId,{text:val.message},{quoted:msg});
          updatePlayerNexus(player,-item.goldCost,null);
          try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: item.goldCost, currency: '💠', note: `${item.name}` }); } catch (e) {};
          player.manaCrystals=(player.manaCrystals||0)+item.amount;
          try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_swap', amount: item.amount, currency: '💎', note: `${item.name}` }); } catch (e) {};
          try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(player, 'shop', 1, sock, sender, chatId); } catch(e){}
          saveDatabase();
          return sock.sendMessage(chatId,{text:`✅ *+${item.amount} Mana Stones!*\n💎 Total: ${player.manaCrystals}`},{quoted:msg});
        }
        if(item.stat==='ticket'){
          return sock.sendMessage(chatId,{text:'🎟️ Summon Tickets are not on sale right now — the gacha is being reworked. Your existing tickets are kept safe.'},{quoted:msg});
          const val=validatePurchase(player,item.cost,'crystals');
          if(!val.valid) return sock.sendMessage(chatId,{text:val.message},{quoted:msg});
          player.manaCrystals-=item.cost;
          try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: item.cost, currency: '💎', note: `summon ticket` }); } catch (e) {};
          player.summonTickets=(player.summonTickets||0)+1;
          try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(player, 'shop', 1, sock, sender, chatId); } catch(e){}
          saveDatabase();
          return sock.sendMessage(chatId,{text:`✅ *1 Summon Ticket!*\n🎟️ Tickets: ${player.summonTickets}\n💎 Mana Stones left: ${player.manaCrystals}`},{quoted:msg});
        }
        const val=validatePurchase(player,item.cost,'crystals');
        if(!val.valid) return sock.sendMessage(chatId,{text:val.message},{quoted:msg});
        player.manaCrystals-=item.cost;
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: item.cost, currency: '💎', note: `${item.name}` }); } catch (e) {};
        if(!player.baseStats) { try { require('../../rpg/utils/StatAllocationSystem').applyAllocationsToStats(player); } catch(e) {} }
        const _shopBase = { atk:'atk', def:'def', hp:'hp', en:'maxEnergy', spd:'speed', crit:'critChance' }[item.stat];
        if (_shopBase) {
          player.baseStats = player.baseStats || {};
          player.baseStats[_shopBase] = (Number(player.baseStats[_shopBase]) || 0) + Number(item.amount || 0);
          try { require('../../rpg/utils/StatAllocationSystem').applyAllocationsToStats(player); } catch(e) { player.stats[_shopBase] = (player.stats[_shopBase] || 0) + Number(item.amount || 0); }
          if (item.stat === 'hp') player.stats.hp = Math.min(require('../../rpg/utils/GearSystem').effectiveMaxHp(player), (Number(player.stats.hp) || 0) + Number(item.amount || 0));
        }
        if(!player.artifacts?.inventory){player.artifacts={inventory:[],equipped:{weapon:null,armor:null,ring:null,tome:null},enhanced:{}};}
        player.artifacts.inventory.push(item.name);
        try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(player, 'shop', 1, sock, sender, chatId); } catch(e){}
        saveDatabase();
        return sock.sendMessage(chatId,{text:`${FRAME}\n${item.emoji} *${item.name} APPLIED!*\n${FRAME}\n${item.desc}\n💎 Mana Stones left: ${player.manaCrystals}\n${FRAME}`},{quoted:msg});
      }

      if(cat==='bundles'||cat==='bundle') {
        const bundle=BUNDLES.find(b=>b.id===num);
        if(!bundle) return sock.sendMessage(chatId,{text:'❌ /shop bundles to see list'},{quoted:msg});
        const val=validatePurchase(player,bundle.cost,'gold');
        if(!val.valid) return sock.sendMessage(chatId,{text:val.message},{quoted:msg});
        const tax=TaxSystem.applyTax(db,bundle.cost,'gold',saveDatabase);
        updatePlayerNexus(player,-bundle.cost,null);
        try { require('../../rpg/utils/TransactionLog').logTransaction(player, { type: 'shop_buy', amount: bundle.cost, currency: '💠', note: `${bundle.name || `bundle`}` }); } catch (e) {};
        let received='';
        if(bundle.id===1){require('../../rpg/utils/PotionTiers').add(player,'lower',5);player.inventory.reviveTokens=(player.inventory.reviveTokens||0)+1;received='🩹 5 HP Potions\n🎫 1 Revive Token';}
        else if(bundle.id===2){require('../../rpg/utils/PotionTiers').add(player,'lower',10);player.inventory.reviveTokens=(player.inventory.reviveTokens||0)+5;for(let i=0;i<2;i++)player.inventory.items.push({name:'Luck Potion',type:'Consumable',isLuckPotion:true});received='🩹 10 HP Potions\n🎫 5 Revive Tokens\n🍀 2 Luck Potions';}
        else if(bundle.id===3){player.inventory.items.push({name:'Elixir of Might',type:'Consumable',isMightElixir:true,charges:5,atkBonus:5});player.inventory.items.push({name:'Shield Scroll',type:'Consumable',isShieldScroll:true});player.inventory.items.push({name:'Luck Potion',type:'Consumable',isLuckPotion:true});player.inventory.items.push({name:'Luck Potion',type:'Consumable',isLuckPotion:true});received='💪 Elixir of Might\n🛡️ Shield Scroll\n🍀 2 Luck Potions';}
        else if(bundle.id===4){player.manaCrystals=(player.manaCrystals||0)+250;received='💎 250 Mana Stones';}
        else if(bundle.id===5){require('../../rpg/utils/PotionTiers').add(player,'lower',20);player.inventory.reviveTokens=(player.inventory.reviveTokens||0)+10;for(let i=0;i<5;i++)player.inventory.items.push({name:'Luck Potion',type:'Consumable',isLuckPotion:true});player.manaCrystals=(player.manaCrystals||0)+500;received='🩹 20 HP Potions\n🎫 10 Revive Tokens\n🍀 5 Luck Potions\n💎 500 Mana Stones';}
        try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(player, 'shop', 1, sock, sender, chatId); } catch(e){}
        saveDatabase();
        return sock.sendMessage(chatId,{text:`${FRAME}\n${bundle.emoji} *${bundle.name} PURCHASED!*\n${FRAME}\n📦 *You received:*\n${received}\n${FRAME}\n💠 Spent: ${bundle.cost.toLocaleString()} 💠 (+${tax} 💠 tax)\n💠 Nexus left: ${(player.gold||0).toLocaleString()}\n${FRAME}`},{quoted:msg});
      }

      return sock.sendMessage(chatId,{text:'❌ Unknown category! Use: potions, crystals, bundles'},{quoted:msg});
    }

    return sock.sendMessage(chatId,{text:'❌ Unknown command!\n/shop — see all categories'},{quoted:msg});
  }
};
