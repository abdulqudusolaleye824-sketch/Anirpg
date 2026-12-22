// buttontest — owner-only interactive-button diagnostic.
// Sends one native button message (tap-back + URL + copy) and reports which
// delivery mode fired. Tapping ✅ sends `/buttontest tap`, which lands here
// and proves the full round trip: render → tap → route → execute.
'use strict';

const Perms = require('../../utils/permissions');
const Buttons = (() => { try { return require('../../utils/buttons'); } catch (e) { return null; } })();

module.exports = {
  name: 'buttontest',
  description: '🔘 Owner-only button-system diagnostic',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();

    if (!Perms.isBotOwner(db, sender)) {
      return sock.sendMessage(chatId, { text: '❌ Owner only.' }, { quoted: msg });
    }

    if (String(args[0] || '').toLowerCase() === 'platforms') {
      const group = String(chatId).endsWith('@g.us');
      await sock.sendMessage(chatId, { text: group
        ? '🧪 *Group button test*\nTwo harmless variants follow. Tell us which actual buttons appear and whether tapping them gives a confirmation.'
        : '🧪 *DM button test*\nThree harmless variants follow. Note which button appears and whether tapping it gives a confirmation. The numbered text copies are fallbacks, not proof that a button rendered.' }, { quoted: msg });
      const variants = group ? [
        ['A', { directInteractive: false, nativeVersionOne: false, fullBiz: false }],
        ['B', { directInteractive: true, nativeVersionOne: true, fullBiz: true }],
      ] : [
        ['A', { viewOnceInteractive: true }],
        ['B', { directInteractive: true, nativeVersionOne: true, fullBiz: true }],
        ['C', { directInteractive: true, nativeVersionOne: true, fullBiz: true, omitBotNode: true }],
      ];
      for (const [id, opts] of variants) {
        try { await Buttons.sendButtons(sock, chatId, { text: `🧪 *Button test ${id}* — tap the test button if shown.`, buttons: Buttons.quickReplies([['Test ' + id, `/buttontest tap ${id}`]]), ...opts }, msg); }
        catch (e) { await sock.sendMessage(chatId, { text: `⚠️ Test ${id} could not be sent: ${String(e?.message || e).slice(0, 100)}` }, { quoted: msg }); }
      }
      return;
    }

    // Tap-back landing: the ✅ button below sends exactly this.
    if ((args[0] || '').toLowerCase() === 'tap') {
      return sock.sendMessage(chatId, {
        text: `✅ *TEST ACTION RECEIVED*${['A','B','C'].includes(String(args[1] || '').toUpperCase()) ? ' — test ' + String(args[1]).toUpperCase() : ''}. Tell us whether you tapped a native button or used the numbered/text fallback. No reports were changed.`,
      }, { quoted: msg });
    }

    if (!Buttons || typeof Buttons.sendButtons !== 'function') {
      return sock.sendMessage(chatId, { text: '❌ Button module failed to load.' }, { quoted: msg });
    }

    const res = await Buttons.sendButtons(sock, chatId, {
      text: '🔘 *BUTTON TEST*\n\nIf you see tappable buttons below, the system works.\nTap ✅ to confirm the round trip.',
      footer: 'Astra diagnostics',
      buttons: [
        ...Buttons.quickReplies([[`✅ Tap me`, `/buttontest tap`]]),
        ...Buttons.urlButtons([[`🔗 WhatsApp`, `https://whatsapp.com`]]),
        ...Buttons.copyButtons([[`📋 Copy code`, `ASTRA-OK`]]),
      ],
    }, msg);

    const plural = res.chunks === 1 ? '' : 's';
    return sock.sendMessage(chatId, {
      text: `📊 Send mode: *${res.mode}* (${res.chunks} interactive chunk${plural}).` +
        (res.mode === 'interactive'
          ? ''
          : '\n⚠️ Native send unavailable here — numbered/text fallback delivered.'),
    }, { quoted: msg });
  },
};
