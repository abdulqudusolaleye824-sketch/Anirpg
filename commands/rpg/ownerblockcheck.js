'use strict';
// Read only: check the caller's known identities on Raven's current connection.
// Do not disclose the blocklist or change session / block state.
const Perms = require('../../utils/permissions');
const Exile = require('../../rpg/utils/Exile');
const MSM = require('../../bots/MultiSocketManager');

module.exports = {
  name: 'ownerblockcheck',
  description: 'Owner-only: check your known identities on Raven’s blocklist',
  ownerOnly: true,
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chat = msg?.key?.remoteJid;
    if (!chat || !Perms.isBotOwner(getDatabase(), sender)) return;
    const send = text => sock.sendMessage(chat, { text }, { quoted: msg });
    const raven = MSM.getAllSockets?.()?.raven;
    if (!raven?.user?.id || typeof raven.fetchBlocklist !== 'function') {
      return send('⚠️ Raven is not available for a blocklist check. Nothing was changed.');
    }
    const ids = Exile.identities(getDatabase(), sender);
    if (!ids.length) return send('⚠️ Could not identify your account for this check. Nothing was changed.');
    let timer;
    try {
      const list = await Promise.race([
        raven.fetchBlocklist(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 10000); }),
      ]);
      if (!Array.isArray(list)) throw new Error('invalid response');
      const matched = list.some(jid => jid && ids.includes(Exile.bare(jid)));
      return send(matched
        ? '🚫 One of your known identities appears on Raven’s WhatsApp blocklist. Nothing was changed.'
        : '✅ None of your known identities appeared on Raven’s WhatsApp blocklist. An unmatched identity may still be missing, so this does not rule out other causes. Nothing was changed.');
    } catch (_) {
      return send('⚠️ Could not read Raven’s WhatsApp blocklist. Nothing was changed.');
    } finally { if (timer) clearTimeout(timer); }
  },
};
