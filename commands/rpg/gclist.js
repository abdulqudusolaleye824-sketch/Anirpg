// /gclist — List tracked non-main groups the bot joined.
// Usable in mod DM + the mods GC. Bot mods/owner only.
// Excludes --main (subscription-home) groups.

'use strict';

const Perms = require('../../utils/permissions');
const AstralGroups = (() => { try { return require('../../rpg/utils/AstralGroups'); } catch (e) { return null; } })();

module.exports = {
  name: 'gclist',
  aliases: ['gcs', 'joinedgcs', 'gchidden', 'hiddengcs'],
  description: 'List tracked non-main groups (mod DM + mods GC)',
  usage: '/gclist',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key?.remoteJid;
    const db = getDatabase();

    if (!Perms.isBotMod(db, sender)) {
      return sock.sendMessage(chatId, { text: '❌ Only bot moderators can use this command.' }, { quoted: msg });
    }

    const inGroup = !!(chatId && chatId.endsWith('@g.us'));
    if (inGroup && !(AstralGroups && AstralGroups.hosts(db, chatId, 'mods'))) {
      return sock.sendMessage(chatId, { text: '❌ Use this in my DM or the mods GC.' }, { quoted: msg });
    }

    // Exclude --main groups.
    let mainIds = new Set();
    try {
      if (AstralGroups) {
        for (const g of AstralGroups.getAll(db)) {
          if (g && g.isMain && g.groupId) mainIds.add(g.groupId);
        }
      }
    } catch (e) {}

    const joined = db.botJoinedGCs || {};
    // Push #96h-u: /gchidden lists ONLY the --silent GCs; /gclist hides them.
    const _hiddenView = /^gchidden$|^hiddengcs$/i.test(String(this && this._invokedAs || '')) || /^\/?gchidden\b|^\/?hiddengcs\b/i.test(String(msg.message?.conversation || msg.message?.extendedTextMessage?.text || '').trim());
    const list = Object.values(joined)
      .filter((e) => e && e.groupId && !mainIds.has(e.groupId) && (_hiddenView ? !!e.silent : !e.silent)) // Push #77: --silent GCs hidden
      .sort((a, b) => (a.serial || 0) - (b.serial || 0));

    // Best-effort fresh names (skip refresh for very long lists).
    const names = {};
    if (list.length <= 25 && typeof sock.groupMetadata === 'function') {
      for (const e of list) {
        try {
          const meta = await sock.groupMetadata(e.groupId);
          if (meta && meta.subject) names[e.groupId] = meta.subject;
        } catch (err) {}
      }
    }

    const lines = [_hiddenView ? `🤫 *Hidden GCs* (${list.length})` : `📋 *Tracked GCs* (${list.length})`, ``];
    if (!list.length) lines.push(_hiddenView ? 'No tracked hidden groups.' : 'No tracked non-main groups.');
    for (const e of list) {
      const when = e.joinedAt ? new Date(e.joinedAt).toLocaleDateString() : '—';
      lines.push(`*#${e.serial}* — ${names[e.groupId] || e.name || 'Unknown group'}`);
      lines.push(`└ ${e.link || 'no link'} · joined ${when}`);
    }
    // Tracked entries are not the same as actual memberships. Discover live
    // memberships without assigning or deleting serials; failures are explicit.
    if (!_hiddenView) {
      let sockets = {};
      try { sockets = require('../../bots/MultiSocketManager').getAllSockets() || {}; } catch (_) {}
      if (!Object.values(sockets).some(s => s === sock) && sock?.user?.id) sockets = { ...sockets, current: sock };
      const hidden = new Set(Object.values(joined).filter(e => e && e.silent).map(e => e.groupId));
      const tracked = new Set(list.map(e => e.groupId));
      const seen = new Map();
      const errors = [];
      let checked = 0;
      for (const [key, s] of Object.entries(sockets)) {
        if (!s?.user?.id || s.ws?.isOpen === false || (typeof s.ws?.readyState === 'number' && s.ws.readyState !== 1)) { errors.push(`${key}: offline`); continue; }
        if (typeof s.groupFetchAllParticipating !== 'function') { errors.push(`${key}: group list unavailable`); continue; }
        try {
          const groups = await s.groupFetchAllParticipating();
          if (!groups || typeof groups !== 'object' || Array.isArray(groups)) throw new Error('invalid group list');
          checked++;
          for (const [id, meta] of Object.entries(groups)) {
            if (!id.endsWith('@g.us') || hidden.has(id) || tracked.has(id)) continue;
            if (!seen.has(id)) seen.set(id, { name: meta?.subject || id, bots: [] });
            seen.get(id).bots.push(key);
          }
        } catch (err) { errors.push(`${key}: ${String(err?.message || err).slice(0, 100)}`); }
      }
      for (const key of Object.keys(db.linkedBots || {})) if (!sockets[key]) errors.push(`${key}: offline`);
      lines.push('', `*Other live memberships* (${seen.size} groups; ${checked} bot(s) checked)`);
      if (!seen.size) lines.push('None found in successfully checked bot accounts.');
      for (const [id, e] of seen) lines.push(`• ${e.name} (${e.bots.join(', ')})${mainIds.has(id) ? ' [main]' : ' [untracked]'}\n  ${id} · no /leavegc serial`);
      if (errors.length) lines.push(`⚠️ Incomplete: ${errors.join('; ')}`);
      if (!checked && !errors.length) lines.push('⚠️ No connected bot accounts available to check.');
    }
    lines.push(``, `📌 /leavegc <serial> — leave a tracked GC (mod DM)`);

    return sock.sendMessage(chatId, { text: lines.join('\n') }, { quoted: msg });
  },
};
