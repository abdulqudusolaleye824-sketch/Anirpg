'use strict';

const Perms = require('../../utils/permissions');
const GateSpawner = require('../../handlers/gateSpawner');

module.exports = {
  name: 'gatetimer',
  aliases: [],
  description: 'Owner: set the global automatic gate interval',
  usage: '/gatetimer --2 (hours), or /gatetimer --default',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    if (!Perms.isBotOwner(db, sender)) return sock.sendMessage(chatId, { text: '❌ Only bot owners can use /gatetimer.' }, { quoted: msg });
    if (!args.length) {
      const h = db.system?.gateSpawnIntervalHours;
      return sock.sendMessage(chatId, { text: h ? `🚪 Global automatic gate interval: ${h} hour(s).` : '🚪 Gate timer is using the default schedule.' }, { quoted: msg });
    }
    if (args.length === 1 && /^--default$/i.test(args[0])) {
      GateSpawner.setGlobalInterval(null, getDatabase, saveDatabase);
      return sock.sendMessage(chatId, { text: '✅ Default gate schedule and daily caps restored globally. Existing unbought-gate protection remains.' }, { quoted: msg });
    }
    const match = args.length === 1 && String(args[0]).match(/^--(\d+(?:\.\d+)?)$/);
    const hours = match ? Number(match[1]) : NaN;
    if (!Number.isFinite(hours) || hours < 0.1 || hours > 168) {
      return sock.sendMessage(chatId, { text: '❌ Usage: /gatetimer --2 (hours), from 0.1 to 168 hours; /gatetimer --default restores the normal schedule.' }, { quoted: msg });
    }
    GateSpawner.setGlobalInterval(hours, getDatabase, saveDatabase);
    return sock.sendMessage(chatId, { text: `✅ Global automatic gate interval set to ${hours} hour(s), starting now in enabled groups. Daily caps are bypassed while set; unbought gates still block the next spawn.` }, { quoted: msg });
  },
};
