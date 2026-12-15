// Push #96h-z25: interactive bug reports — see rpg/utils/BugTracker.js
module.exports = {
  name: 'bug',
  description: '🐞 Report a bug',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const BT = require('../../rpg/utils/BugTracker');
    const Perms = require('../../utils/permissions');
    const sub = String(args[0] || '').toLowerCase();

    // ── Owner: /bug list ─────────────────────────────────────────
    if (sub === 'list') {
      if (!Perms.isBotOwner(db, sender)) return sock.sendMessage(chatId, { text: '❌ Only bot owners can view the bug list.' }, { quoted: msg });
      return sock.sendMessage(chatId, { text: BT.listText(db) }, { quoted: msg });
    }

    // ── Owner: /bug delete <id|all> ──────────────────────────────
    if (sub === 'delete' || sub === 'del' || sub === 'remove') {
      const r = BT.remove(db, args[1], sender);
      if (r.ok) saveDatabase();
      return sock.sendMessage(chatId, { text: r.text }, { quoted: msg });
    }

    // ── Owner: /bug log|dismiss|ban <id>  (the DM buttons send these) ──
    if (['log', 'dismiss', 'ban'].includes(sub)) {
      if (!Perms.isBotOwner(db, sender)) return sock.sendMessage(chatId, { text: '❌ Only bot owners can handle bug reports.' }, { quoted: msg });
      const r = BT.decide(db, args[1], sub, sender);
      saveDatabase();
      if (r.ok) { try { await BT.notifyReporter(sock, db, r.rec); } catch (e) {} }
      return sock.sendMessage(chatId, { text: r.text }, { quoted: msg });
    }

    // ── Owner: /bug reply <id> [text]  (button arms a typed reply) — Push #102g ──
    if (sub === 'reply' || sub === 'answer') {
      if (!Perms.isBotOwner(db, sender)) return sock.sendMessage(chatId, { text: '❌ Only bot owners can reply to bug reports.' }, { quoted: msg });
      const id = args[1]; const text = args.slice(2).join(' ').trim();
      if (text) { const r = await BT.sendReply(sock, db, sender, id, text); saveDatabase(); return sock.sendMessage(chatId, { text: r.text }, { quoted: msg }); }
      const r = BT.armReply(db, sender, id); saveDatabase();
      return sock.sendMessage(chatId, { text: r.text }, { quoted: msg });
    }

    if (!args.length) {
      return sock.sendMessage(chatId, { text: '❌ Please describe the bug.\nExample:\n/bug Dungeon crashes on skill use' }, { quoted: msg });
    }

    // ── Player report ───────────────────────────────────────────
    const report = args.join(' ');
    let who = sender.split('@')[0];
    try { const u = db.users?.[sender]; if (u?.name) who = u.name; } catch (e) {}
    let groupName = chatId;
    try { if (String(chatId).endsWith('@g.us')) groupName = (await sock.groupMetadata(chatId))?.subject || chatId; } catch (e) {}

    const rec = BT.create(db, { reporter: sender, reporterName: who, chatId, groupName, text: report });
    saveDatabase();

    await sock.sendMessage(chatId, { text: `✅ Bug report *${rec.id}* sent to the developers (${BT.stamp(rec.at)}). You'll get feedback once it's reviewed. Thank you!` }, { quoted: msg });

    // Owners' DMs (phone JIDs; deduped by bare number) — card + buttons.
    const targets = []; const seen = new Set();
    for (const j of Perms.getBotOwners(db)) {
      if (/@lid$/i.test(String(j))) continue; // z26: the co-owner is listed as LID + phone → one DM per person (phone only)
      const b = String(j).split('@')[0].split(':')[0];
      if (!b || seen.has(b)) continue; seen.add(b);
      targets.push(String(j).includes('@') ? j : `${j}@s.whatsapp.net`);
    }
    const card = BT.ownerCard(rec);
    for (const t of targets) {
      let sent = false;
      try {
        const B = require('../../utils/buttons');
        if (B && B.sendButtons) { const result = await B.sendButtons(sock, t, { text: card, buttons: B.quickReplies(BT.ownerButtons(rec)), directInteractive: true, nativeVersionOne: true, fullBiz: true, omitBotNode: true }); sent = !!result && result.mode !== 'dropped'; }
      } catch (e) { sent = false; }
      if (!sent) {
        try { await sock.sendMessage(t, { text: `${card}\n\n/bug log ${rec.id}\n/bug dismiss ${rec.id}\n/bug ban ${rec.id}\n/bug reply ${rec.id}` }); } catch (e) { console.warn(`[BUG] could not DM ${t}: ${e.message}`); }
      }
    }
    console.log(`[BUG] ${rec.id} from ${sender}: ${report}`);
  }
};
