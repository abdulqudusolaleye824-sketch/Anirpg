'use strict';
// /recon class parsing — multi-word names, quality in the same token, aliases.
const assert = require('assert');
const path = require('path');

// owner check stub (recon is owner-only)
const permsPath = require.resolve('../../utils/permissions');
require.cache[permsPath] = { id: permsPath, filename: permsPath, loaded: true, exports: { isBotOwner: () => true } };

const recon = require('../../commands/rpg/recon');
const CS = require('./ClassSystem');

const OWNER = '2340000000001@s.whatsapp.net';
const TARGET = '2340000000002@s.whatsapp.net';

function makePlayer() {
  return {
    id: TARGET, name: 'Kage', level: 25, xp: 0, awakenRank: 'B', class: 'Warrior', classBase: 'Warrior', classQuality: 60,
    stats: { maxHp: 5000, hp: 5000, atk: 300, def: 200, magicPower: 0, speed: 100, maxEnergy: 200, energy: 200, critChance: 5, critDamage: 10, lifesteal: 0, magicResist: 0 },
    baseStats: { hp: 5000, atk: 300, def: 200, magicPower: 0, speed: 100, maxEnergy: 200, critChance: 5, critDamage: 10, lifesteal: 0, magicResist: 0 },
    statAllocations: { hp: 0, atk: 0, def: 0, magicPower: 0, speed: 0, critChance: 0, critDamage: 0, lifesteal: 0, magicResist: 0 },
    upgradePoints: 0, inventory: {}, skills: {}, statusEffects: [],
  };
}

async function run(args, opts = {}) {
  const player = makePlayer();
  const db = { users: { [TARGET]: player }, botOwners: [OWNER], botMods: [], guilds: {}, parties: {}, pendingBattles: {} };
  const sent = [];
  const sock = { sendMessage: async (chat, payload) => { sent.push(payload.text || ''); return { key: { id: 'x' } }; } };
  const msg = { key: { remoteJid: '123@g.us', participant: OWNER }, message: opts.reply ? { extendedTextMessage: { contextInfo: { participant: TARGET } } } : {}, pushName: 'Owner' };
  await recon.execute(sock, msg, args, () => db, () => {}, OWNER);
  return { player, sent, text: sent.join('\n') };
}

(async () => {
  // the exact failing report: "/recon crimson Empress|100"
  {
    const { player, text } = await run(['crimson', 'Empress|100'], { reply: true });
    assert.strictEqual(player.classBase, 'Crimson Empress', `class = ${player.classBase}\n${text}`);
    assert.strictEqual(player.classQuality, 100, `quality = ${player.classQuality}`);
  }
  // multi-word, lowercase, space-separated quality, mention target
  {
    const { player } = await run(['saiyan', 'warrior', '95'], { reply: true });
    assert.strictEqual(player.classBase, 'Saiyan Warrior');
    assert.strictEqual(player.classQuality, 100, 'Saiyan Warrior quality is fixed at 100 (class guide)');
  }
  // a class without a fixed quality keeps the pinned value
  {
    const { player } = await run(['mage', '95'], { reply: true });
    assert.strictEqual(player.classBase, 'Mage');
    assert.strictEqual(player.classQuality, 95);
  }
  // alias only
  {
    const { player } = await run(['crimson|100'], { reply: true });
    assert.strictEqual(player.classBase, 'Crimson Empress');
  }
  // no mention: "Kage Crimson Empress|100" → name + class
  {
    const { player, text } = await run(['Kage', 'Crimson', 'Empress|100']);
    assert.strictEqual(player.classBase, 'Crimson Empress', `class = ${player.classBase}\n${text}`);
    assert.strictEqual(player.classQuality, 100);
  }
  // bare quality with a mention keeps the class and only re-rolls quality? (no class pinned)
  {
    const { player, text } = await run(['100'], { reply: true });
    assert.ok(CS.resolveClassName(player.classBase), `class missing after quality-only recon\n${text}`);
    assert.strictEqual(player.classQuality, 100);
  }
  // unknown class → a clear error, no crash
  {
    const { sent } = await run(['notaclass|100'], { reply: true });
    assert.ok(/Unknown class/i.test(sent.join('\n')), `expected unknown-class error, got: ${sent.join('\n').slice(0, 200)}`);
  }
  console.log('✅ /recon parsing OK — multi-word + quality + aliases + name-only');
})().catch(e => { console.error(e); process.exit(1); });
