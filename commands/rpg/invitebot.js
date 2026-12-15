'use strict';

// Join one of our linked personalities to the group where the command was run.
// The group invite code is never posted to the chat or sent to another user.
const GroupAdmin = require('../../rpg/utils/GroupAdmin');
const Perms = require('../../utils/permissions');
const PM = require('../../bots/PersonalityManager');
const MSM = require('../../bots/MultiSocketManager');

function bare(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function resolveTarget(args, msg, sockets) {
  const raw = (args || []).join(' ').trim();
  const name = raw.replace(/^@+|@+$/g, '').trim();
  const byName = name && PM.resolvePersonality(name);
  if (byName) return byName;
  const context = msg.message?.extendedTextMessage?.contextInfo;
  const mentions = context?.mentionedJid || [];
  const ids = mentions.length ? mentions : (/^@?\d+@?$/.test(raw) ? [raw] : []);
  for (const id of ids) {
    const n = bare(id);
    if (!n) continue;
    for (const [key, s] of Object.entries(sockets)) {
      if (n === bare(s?.user?.id) || n === bare(s?.user?.lid)) return key;
    }
  }
  return null;
}

module.exports = {
  name: 'invitebot',
  description: 'Invite a linked bot personality into this group (bot owner only)',
  usage: '/invitebot <bot name or @mention>',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key?.remoteJid;
    const reply = text => sock.sendMessage(chatId, { text }, { quoted: msg });
    if (!chatId || !chatId.endsWith('@g.us')) return reply('❌ Use /invitebot inside the group you want the bot to join.');

    // Only configured bot owners/co-owners may invite linked bots, even if
    // the sender is a group admin or bot moderator. The bot still needs to be
    // a group admin to read the invite code.
    if (!Perms.isBotOwner(getDatabase(), sender)) return reply('❌ Only the bot owner can invite a bot.');
    const OD = require('../../rpg/utils/OwnerDeparture');
    const gate = await GroupAdmin.requireBotAdmin(sock, chatId);
    if (!gate.ok) return reply(gate.err || '❌ I need to be a group admin to invite a bot.');
    // A command from the primary owner in this chat proves presence; another
    // bot owner must provide fresh metadata proving that the primary owner is in it.
    const ownerState = OD.isPrimaryOwner(getDatabase(), sender) ? 'present' : OD.presence(getDatabase(), chatId, gate.meta);
    if (ownerState !== 'present') return reply(ownerState === 'absent' ? '❌ The primary bot owner is not in this group.' : '❌ I could not verify that the primary bot owner is in this group. Try again.');
    if (OD.blocked(getDatabase(), chatId)) OD.clear(getDatabase(), chatId, saveDatabase);

    const sockets = MSM.getAllSockets() || {};
    const key = resolveTarget(args, msg, sockets);
    if (!key) return reply('❌ Unknown bot. Use /invitebot raven (or tag a linked bot). Use /bots to see names.');
    const name = PM.getDisplayName(key) || key;
    const target = sockets[key];
    if (!target?.user?.id || typeof target.groupAcceptInvite !== 'function' ||
        (typeof target.ws?.isOpen === 'boolean' && !target.ws.isOpen) ||
        (typeof target.ws?.readyState === 'number' && target.ws.readyState !== 1)) {
      return reply(`💤 *${name}* is offline or not linked. Bring it online and try again.`);
    }
    const participants = gate.meta?.participants || [];
    const targetIds = [bare(target.user.id), bare(target.user.lid)].filter(Boolean);
    if (participants.some(p => targetIds.includes(bare(p.id)))) return reply(`ℹ️ *${name}* is already in this group.`);

    let code;
    try { code = await sock.groupInviteCode(chatId); } catch (_) {}
    if (!code) return reply('❌ Could not get this group’s invite link. Make sure I am a group admin and try again.');
    try { await target.groupAcceptInvite(code); }
    catch (e) {
      console.warn(`[invitebot] ${key} could not join:`, e?.message || e);
      return reply(`❌ *${name}* could not join. The invite may have expired, the bot may be blocked, or group approval may be required.`);
    }
    // An invite acknowledgement is not necessarily a completed join, even
    // if it includes the group ID. Confirm actual membership via metadata.
    let joined = false;
    if (typeof target.groupMetadata === 'function') {
      try {
        const meta = await target.groupMetadata(chatId);
        joined = !!meta?.participants?.some(p => targetIds.includes(bare(p.id)));
      } catch (_) {}
    }
    if (joined) return reply(`✅ *${name}* joined this group.`);
    return reply(`📨 *${name}* submitted the group invite, but membership isn’t confirmed yet. Group-admin approval may be required.`);
  },
};
