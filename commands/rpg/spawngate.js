'use strict';

const Perms = require('../../utils/permissions');
const { GATE_RANKS } = require('../../rpg/dungeons/GateManager');
const GateSpawner = require('../../handlers/gateSpawner');

module.exports = {
  name: 'spawngate',
  aliases: [],
  description: 'Owner: summon a chosen gate in this group after 10 seconds',
  usage: '/spawngate --rank S (or /spawngate --S)',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    if (!Perms.isBotOwner(db, sender)) return sock.sendMessage(chatId, { text: '❌ Only bot owners can use /spawngate.' }, { quoted: msg });
    if (!chatId.endsWith('@g.us')) return sock.sendMessage(chatId, { text: '❌ Run /spawngate in the group where the gate should appear.' }, { quoted: msg });
    let rank = null;
    if (args.length === 2 && /^--rank$/i.test(args[0])) rank = args[1];
    else if (args.length === 1) rank = args[0].replace(/^--rank=/i, '').replace(/^--/, '');
    rank = String(rank || '').trim().toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(GATE_RANKS, rank)) {
      return sock.sendMessage(chatId, { text: '❌ Usage: /spawngate --rank S (or /spawngate --S)\nAvailable ranks: E, D, C, B, A, S, SS.' }, { quoted: msg });
    }
    if (!GateSpawner.queueManual(sock, chatId, rank, getDatabase, saveDatabase)) {
      return sock.sendMessage(chatId, { text: '⏳ A manual gate is already scheduled for this group.' }, { quoted: msg });
    }
    return sock.sendMessage(chatId, { text: `🚪 A ${rank}-rank gate will appear in this group in 10 seconds. Any previous unbought gate will be replaced; purchased gates and raids are unaffected.` }, { quoted: msg });
  },
};
