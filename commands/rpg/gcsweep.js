// /gcsweep — owner DM: preview / leave groups not added via /joingc or /setgroup.
// /gcsweep            → dry-run list per bot
// /gcsweep confirm    → actually leave
// /gcsweep auto on|off → toggle automatic sweep on connect
'use strict';
const Perms = require('../../utils/permissions');
module.exports = {
  name: 'gcsweep',
  aliases: ['groupguard'],
  description: 'Owner: list/leave untracked groups (all bots)',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    if (!Perms.isBotOwner(db, sender)) return sock.sendMessage(chatId, { text: '🔒 Owner only.' }, { quoted: msg });
    const GG = require('../../rpg/utils/GroupGuard');
    const sub = String(args[0] || '').toLowerCase();
    if (sub === 'auto') {
      db.groupGuardAuto = String(args[1] || '').toLowerCase() === 'on';
      saveDatabase();
      return sock.sendMessage(chatId, { text: `🛡️ Auto-sweep on connect: *${db.groupGuardAuto ? 'ON' : 'OFF'}*` }, { quoted: msg });
    }
    let MSM = null; try { MSM = require('../../bots/MultiSocketManager'); } catch (e) {}
    const all = (MSM && MSM.getAllSockets && MSM.getAllSockets()) || {};
    if (!Object.values(all).some(s => s === sock) && sock?.user?.id) all.current = sock;
    const confirm = sub === 'confirm';
    const lines = [`🛡️ *GROUP GUARD ${confirm ? '— LEAVING' : '— PREVIEW'}*`, `Allowed: /joingc GCs, /setgroup GCs, and any community they belong to.`, ``];
    let checkedBots = 0;
    for (const [key, s] of Object.entries(all)) {
      if (!s?.user?.id || s.ws?.isOpen === false || (typeof s.ws?.readyState === 'number' && s.ws.readyState !== 1)) { lines.push(`*${key}* — ⚠️ offline; not checked`); continue; }
      checkedBots++;
      const r = await GG.sweep(s, db, key, { force: true, dryRun: !confirm });
      const list = confirm ? r.left : (r.wouldLeave || []);
      lines.push(`*${key}* — ${r.checked} groups, ${confirm ? 'left' : 'would leave'} ${list.length}${r.error ? ` (⚠️ ${r.error})` : r.disabled ? ' (⚠️ group guard disabled)' : ''}`);
      for (const g of list.slice(0, 15)) lines.push(`  • ${g.name || g.id}`);
      if (list.length > 15) lines.push(`  … and ${list.length - 15} more`);
      if (confirm && r.failed?.length) for (const f of r.failed) lines.push(`  ⚠️ Could not leave ${f.name || f.id}: ${f.error}`);
      if (!confirm && r.kept && r.kept.length) {
        lines.push(`  Kept / allowed (${r.kept.length}):`);
        for (const g of r.kept.slice(0, 15)) lines.push(`  ✓ ${g.name || g.id}`);
        if (r.kept.length > 15) lines.push(`  … and ${r.kept.length - 15} more`);
      }
    }
    for (const key of Object.keys(db.linkedBots || {})) if (!all[key]) lines.push(`*${key}* — ⚠️ offline; not checked`);
    if (!checkedBots) lines.push('⚠️ No connected bot accounts were available to check.');
    if (!confirm) lines.push(``, `Run */gcsweep confirm* to leave these. Auto on connect: ${db.groupGuardAuto ? 'ON' : 'OFF'} (/gcsweep auto on|off)`);
    return sock.sendMessage(chatId, { text: lines.join('\n') }, { quoted: msg });
  },
};
