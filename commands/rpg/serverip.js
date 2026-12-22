'use strict';

// Owner-only, DM-only public egress IP. Never return environment variables,
// credentials, cloud metadata, database contents, private keys, or auth files.
const https = require('https');
const net = require('net');
const Perms = require('../../utils/permissions');

function lookupPublicIp() {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      if (err) reject(err); else resolve(value);
    };
    const req = https.get({
      hostname: 'api.ipify.org', path: '/', method: 'GET', family: 4,
      timeout: 5000, headers: { 'User-Agent': 'Astra-server-ip-check' },
    }, res => {
      if (res.statusCode !== 200) { res.resume(); return finish(new Error('IP service unavailable')); }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        body += chunk;
        if (body.length > 128) { req.destroy(); finish(new Error('Invalid IP response')); }
      });
      res.on('end', () => {
        const ip = body.trim();
        if (!net.isIP(ip)) return finish(new Error('Invalid IP response'));
        finish(null, ip);
      });
      res.on('error', err => finish(err));
    });
    req.on('timeout', () => { req.destroy(); finish(new Error('IP lookup timed out')); });
    req.on('error', err => finish(err));
  });
}

module.exports = {
  name: 'serverip',
  aliases: [],
  description: 'Owner DM: show the bot server’s outbound public IP',
  usage: '/serverip',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = String(msg.key?.remoteJid || '');
    const db = getDatabase();
    if (!Perms.isBotOwner(db, sender)) return sock.sendMessage(chatId, { text: '❌ /serverip is for the bot owner only.' }, { quoted: msg });
    if (!/@(?:s\.whatsapp\.net|lid)$/.test(chatId)) return sock.sendMessage(chatId, { text: '🔒 For safety, use /serverip in a private DM with the bot.' }, { quoted: msg });
    try {
      const ip = await lookupPublicIp();
      const version = require('../../package.json').version;
      return sock.sendMessage(chatId, { text: [
        '🖥️ *SERVER CONNECTION DETAILS*',
        `🌐 Outbound public IP: *${ip}*`,
        `📦 Bot version: *${version}*`,
        'ℹ️ This is the IP the bot uses to reach the internet. A NAT gateway can make it different from the VM’s SSH address.',
        '🔒 No passwords, private keys, environment variables or database information are included.',
      ].join('\n') }, { quoted: msg });
    } catch (_) {
      return sock.sendMessage(chatId, { text: '❌ Could not determine the server’s public IP. The external IP lookup may be unavailable; please try again later.' }, { quoted: msg });
    }
  },
};
