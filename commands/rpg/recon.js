// ═══════════════════════════════════════════════════════════════
// /recon @player — OWNER-ONLY class re-roll (Push #71; owner-only since #87)
//
// Strips the target's current class (its quality-scaled stat bonuses and
// skills included) and rolls a fresh NON-EXCLUSIVE class. Built to take the
// owner-only Senku class off a player who rolled it, but works for any
// class. Level, XP, rank, gold, inventory: untouched.
//
// Usage:
//   /recon @player            — mention / reply
//   /recon 2348012345678      — bare number
//   /recon HunterName         — exact player name
//   /recon @player <Class>|<quality>   — Push #87: pin class and/or quality (1-100)
//        e.g. /recon @p Mage|95   · /recon @p Mage   · /recon @p |80
//   /recon undo @player       — restore the class exactly as it was before the last /recon
// ═══════════════════════════════════════════════════════════════

'use strict';

const Perms = require('../../utils/permissions');
const UI = require('../../rpg/utils/UI');

function bare(j) { return String(j || '').split('@')[0].split(':')[0].replace(/\D/g, ''); }

function findPlayer(db, args, ctx) {
  const mentioned = ctx?.mentionedJid?.[0];
  const replied = ctx?.participant;
  for (const cand of [mentioned, replied]) {
    if (!cand) continue;
    if (db.users?.[cand]) return { jid: cand, player: db.users[cand] };
    const b = bare(cand);
    for (const [k, u] of Object.entries(db.users || {})) if (bare(k) === b) return { jid: k, player: u };
  }
  const arg = (args[0] || '').trim();
  if (!arg) return null;
  const b = arg.replace(/\D/g, '');
  if (b.length >= 8) {
    for (const [k, u] of Object.entries(db.users || {})) if (bare(k) === b || bare(u?.id) === b) return { jid: k, player: u };
  }
  const q = args.join(' ').trim().toLowerCase();
  for (const [k, u] of Object.entries(db.users || {})) if (u?.name && String(u.name).toLowerCase() === q) return { jid: k, player: u };
  return null;
}

module.exports = {
  name: 'recon',
  aliases: ['reclass', 'rerollclass'],
  description: '🎭 [OWNER] re-roll a player\'s class — /recon @p <Class>|<q> · /recon @p monster = a unique unclaimed Monster variant (no quality needed)',
  usage: '/recon @player [<Class>|<quality>] · /recon undo @player',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const FRAME = UI.FREE_BAR;

    // Push #87: OWNER ONLY (like /bleep) — mods can no longer re-roll classes.
    if (!Perms.isBotOwner(db, sender)) {
      return sock.sendMessage(chatId, { text: `❌ *BOT OWNER ONLY.*\n${FRAME}\n/recon is an owner tool.` }, { quoted: msg });
    }

    const ctx = msg.message?.extendedTextMessage?.contextInfo;
    const CS0 = require('../../rpg/utils/ClassSystem');
    const SNAP_KEYS = ['class', 'classBase', 'classQuality', 'classSkills', 'monsterVariant', 'classBonusApplied', 'classPowerV74', 'classAssignedAt', 'classReconAt', 'stats', 'baseStats', 'skills', 'equippedSkills', 'skillLoadout', 'skillLevels', 'weapon', 'equippedWeapon', 'passives'];
    const snapshot = (pl) => { const o = {}; for (const k of SNAP_KEYS) if (pl[k] !== undefined) o[k] = JSON.parse(JSON.stringify(pl[k])); return o; };
    const restore = (pl, snap) => { for (const k of SNAP_KEYS) { if (snap[k] !== undefined) pl[k] = JSON.parse(JSON.stringify(snap[k])); else delete pl[k]; } };

    // ── /recon undo @player ────────────────────────────────────
    if ((args[0] || '').toLowerCase() === 'undo') {
      const f2 = findPlayer(db, args.slice(1), ctx);
      if (!f2) return sock.sendMessage(chatId, { text: `❌ Tag, reply to, or name the player.\nUsage: /recon undo @player` }, { quoted: msg });
      const { jid: j2, player: p2 } = f2;
      const snap = p2._reconUndo;
      if (!snap || !snap.data) return sock.sendMessage(chatId, { text: `ℹ️ No /recon to undo for *${p2.name}*.` }, { quoted: msg, mentions: [j2] });
      const nowName = p2.classBase || (typeof p2.class === 'string' ? p2.class : p2.class?.name) || '—';
      restore(p2, snap.data);
      delete p2._reconUndo;
      try { require('../../rpg/utils/SkillCatalog').syncPlayerSkills(p2); } catch (e) {}
      saveDatabase();
      const back = p2.classBase || (typeof p2.class === 'string' ? p2.class : p2.class?.name) || 'none';
      return sock.sendMessage(chatId, {
        text: [FRAME, `↩️ *RECON UNDONE*`, FRAME, `👤 Hunter: *${p2.name}*`, `🗑️ Reverted: *${nowName}*`, `✅ Restored: *${back}* (${p2.classQuality || 0}%)`, `🕒 From recon at ${new Date(snap.at).toLocaleString('en-GB', { timeZone: 'Africa/Lagos' })}`, ``, `🛡️ By: @${sender.split('@')[0]}`, FRAME].join('\n'),
        mentions: [j2, sender],
      }, { quoted: msg });
    }

    // ── Parse "<Class>|<quality>" (multi-word classes supported) ──────────────
    // Accepts every shape an owner actually types:
    //   /recon @p Crimson Empress|100        /recon @p crimson empress 100
    //   /recon @p "Crimson Empress"|100      /recon @p Saiyan|95
    //   /recon @p 100                        /recon Hunter Name Crimson Empress|100
    // The tail is read as "<class>|<quality>", "<class> <quality>" or a bare
    // quality. The class phrase is resolved through ClassSystem.resolveClassName
    // (case-insensitive, aliases) before it ever reaches reconClass.
    let pinClass = null, pinQuality = null;
    let nameArgs = args;
    {
      const hasTarget = !!(ctx?.mentionedJid?.[0] || ctx?.participant);
      const words = args.filter(a => a && !String(a).startsWith('@'));
      const specText = words.join(' ').replace(/\s+/g, ' ').trim();
      let classText = specText;
      if (specText) {
        let m;
        if ((m = specText.match(/^(.*?)\|+\s*(\d{1,3})\s*$/))) { classText = m[1]; pinQuality = Number(m[2]); }
        else if ((m = specText.match(/^(.*\S)\s+(\d{1,3})$/)) && !/^\d+$/.test(specText)) { classText = m[1]; pinQuality = Number(m[2]); }
        else if (/^\d{1,3}$/.test(specText)) { classText = ''; pinQuality = Number(specText); }
      }
      classText = String(classText || '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();

      const resolve = (t) => {
        if (!t) return null;
        try { const hit = CS0.resolveClassName ? CS0.resolveClassName(t) : null; if (hit) return hit; } catch (e) {}
        const lc = String(t).toLowerCase();
        const pool = [].concat(CS0.ALL_CLASSES || [], CS0.EXCLUSIVE_CLASSES || []);
        return pool.find(n => String(n).toLowerCase() === lc) || null;
      };

      if (classText) {
        if (hasTarget) {
          // A mention/reply already names the hunter — the whole phrase is the class.
          pinClass = resolve(classText) || classText;
        } else {
          // No mention: the longest trailing phrase that resolves to a class wins,
          // everything before it is the hunter's name ("Hunter Name Crimson Empress|100").
          const ws = classText.split(' ');
          for (let n = Math.min(4, ws.length); n >= 1 && !pinClass; n--) {
            const cand = ws.slice(ws.length - n).join(' ');
            const hit = resolve(cand);
            if (hit) { pinClass = hit; nameArgs = ws.slice(0, ws.length - n); }
          }
          if (!pinClass) nameArgs = ws; // no class in the text → treat it all as the name
        }
      }
      if (pinQuality != null && !(pinQuality >= 1 && pinQuality <= 100)) {
        return sock.sendMessage(chatId, { text: `❌ Quality must be 1-100.` }, { quoted: msg });
      }
      // Normalise an unresolved phrase so the error message shows what was typed.
      if (pinClass && !resolve(pinClass)) pinClass = String(pinClass).trim();
    }

    const found = findPlayer(db, nameArgs, ctx);
    if (!found) {
      return sock.sendMessage(chatId, { text: `❌ Tag, reply to, or name the player.\nUsage: /recon @player` }, { quoted: msg });
    }
    const { jid, player } = found;

    const CS = require('../../rpg/utils/ClassSystem');
    const oldName = player.classBase || (typeof player.class === 'string' ? player.class : player.class?.name) || null;
    // Push #96h-t: no class yet → /recon simply ASSIGNS one (same roll/pin rules). Hunters who never awakened get a class.
    const _firstClass = !oldName;

    // The owner keeps Senku — never strip an exclusive class from the person it belongs to.
    if (oldName && CS.isExclusiveClass(oldName) && CS.hardcodedClassFor(player) === oldName) {
      return sock.sendMessage(chatId, { text: `❌ *${player.name}* is the rightful holder of *${oldName}* — /recon refused.` }, { quoted: msg, mentions: [jid] });
    }

    const _skillSnap = (() => { try { return require('../../rpg/utils/SkillCatalog').snapshotSkillProgress(player); } catch (e) { return null; } })();
    const _prevUndo = player._reconUndo; // keep the last GOOD snapshot if this attempt fails
    player._reconUndo = { at: Date.now(), by: sender, data: snapshot(player) };
    // Class-only pin keeps the player's existing quality (only a random roll or an explicit |q changes it).
    const keepQ = (pinClass && pinQuality == null) ? (player.classQuality || null) : null;
    const res = CS.reconClass(player, { className: pinClass || undefined, quality: pinQuality != null ? pinQuality : (keepQ || undefined), db, jid, allowExclusive: (CS0.resolveClassName ? CS0.resolveClassName(pinClass) : pinClass) === 'Crimson Empress' });
    if (!res.success) { if (_prevUndo) player._reconUndo = _prevUndo; else delete player._reconUndo; return sock.sendMessage(chatId, { text: `❌ ${res.error}` }, { quoted: msg }); }

    // Push #103k (BUG-147, owner re-report): the energy NAME / colour / cap always follow the NEW class, whatever path reconClass took.
    try { const PMe = require('../../rpg/player/PlayerManager'); const _nn = res.className || player.classBase || (typeof player.class === 'string' ? player.class : player.class?.name); const cd = (PMe.classDefinitions || {})[_nn]; if (cd && cd.energyType) { player.energyType = cd.energyType; if (cd.energyColor) player.energyColor = cd.energyColor; } if (player.stats) player.stats.energy = Math.min(Number(player.stats.energy) || 0, Number(player.stats.maxEnergy) || 100); } catch (e) {}
    // Rebuild derived skill state so /skills and combat read the new class.
    // Push #88f: skill COUNT + LEVELS carry over (old #1 Lv5 → new #1 Lv5).
    let _carry = null;
    try { const SCr = require('../../rpg/utils/SkillCatalog'); SCr.syncPlayerSkills(player); if (_skillSnap) _carry = SCr.carrySkillProgress(player, _skillSnap); } catch (e) {}
    // Push #103a (BUG-100): the domain follows the new class — fresh effect, same level, new DM prompt for name + description.
    let _dom = null;
    try { const DS = require('../../rpg/utils/DomainSystem'); _dom = DS.reconDomain(player); } catch (e) { _dom = null; }
    saveDatabase();
    if (_dom) {
      try {
        const SerfDM = require('../../rpg/utils/SerfDM');
        const to = player.jid || jid;
        const send = async (text) => { try { const r = await SerfDM.sendSerfDM(sock, db, to, { text }); if (r && r.ok) return; } catch (e) {} try { await sock.sendMessage(to, { text }); } catch (e) {} };
        await send(_dom.awakening); if (_dom.prompt) await send(_dom.prompt);
      } catch (e) {}
    }

    const data = CS.CLASS_DATA?.[res.className] || {};
    const shown = player.monsterVariant?.name || res.className;
    return sock.sendMessage(chatId, {
      text: [
        FRAME,
        `🎭 *CLASS RECONSTITUTED*`,
        FRAME,
        `👤 Hunter: *${player.name}*`,
        _firstClass ? `🆕 First awakening — no previous class` : `🗑️ Removed: *${oldName}*${CS.isExclusiveClass(oldName) ? ' _(exclusive — not rollable)_' : ''}`,
        `✨ New class: *${data.emoji || '🎭'} ${shown}* (${(data.rarity || 'common').toUpperCase()})`,
        `⭐ Quality: *${res.quality || player.classQuality || 0}%*${pinClass || pinQuality != null ? '  _(custom)_' : ''}`,
        ...(res.variant ? [`👹 Unique Monster variant — *${res.uniqueLeft}* of 50 still unclaimed`] : []),
        ...(_dom ? [`🌌 Domain reshaped for the new class: *${_dom.domain.name}* — name/description prompt sent to their DM (owner-approved)`] : []),
        ...(_carry ? [`📚 Skills carried: *${_carry.count}* unlocked · levels preserved (${_skillSnap.levels.filter(l => l > 1).length} upgraded)`] : []),
        `↩️ Undo: */recon undo @${bare(jid)}*`,
        ``,
        `🛡️ By: @${sender.split('@')[0]}`,
        FRAME,
      ].join('\n'),
      mentions: [jid, sender],
    }, { quoted: msg });
  },
};
