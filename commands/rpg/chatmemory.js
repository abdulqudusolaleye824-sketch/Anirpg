'use strict';

module.exports = {
  name: 'chatmemory',
  aliases: ['botmemory'],
  description: 'Control your short chatbot memory and player notes',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const p = db?.users?.[sender];
    const say = text => sock.sendMessage(chatId, { text }, { quoted: msg });
    if (!p) return say('❌ Register first to manage chatbot memory.');
    const sub = String(args?.[0] || 'status').toLowerCase();
    if (!['on', 'off', 'forget', 'status'].includes(sub)) return say('Usage: /chatmemory on|off|forget|status');
    if (sub === 'on') {
      p.chatMemoryOptOut = false;
      delete p.chatMemory;
      try { require('../../bots/AIHandler').forgetPlayerHistory(chatId, sender); } catch (_) {}
      saveDatabase();
      return say('🧠 Short chatbot memory is on. I can use recent group-chat context and keep a few non-sensitive interest/preference notes. No raw conversation transcript is saved.');
    }
    if (sub === 'off' || sub === 'forget') {
      p.chatMemoryOptOut = true;
      delete p.chatMemory;
      try { require('../../bots/AIHandler').forgetPlayerHistory(chatId, sender); } catch (_) {}
      saveDatabase();
      return say(sub === 'forget' ? '🗑️ Your saved chatbot notes and this group’s recent conversation memory are cleared. Memory is now off; use /chatmemory on to re-enable.' : '⛔ Chatbot notes and recent conversation memory are off for you. Use /chatmemory on to re-enable.');
    }
    const notes = p.chatMemory?.notes || [];
    return say(`🧠 Chat memory: ${p.chatMemoryOptOut ? 'OFF' : 'ON'}\nSaved light notes: ${notes.length ? notes.join('; ') : 'none'}\nRecent 30-minute conversation context stays in memory only; raw transcripts are not saved.\nUse /chatmemory off|on|forget.`);
  },
};
