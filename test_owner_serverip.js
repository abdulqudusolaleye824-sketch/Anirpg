'use strict';
const assert = require('assert');
const https = require('https');
const { EventEmitter } = require('events');
const cmd = require('./commands/rpg/serverip');
const owner = '111222333@s.whatsapp.net';
const db = { botOwners: [owner] };
const getDb = () => db;
const sent = [];
const sock = { sendMessage: async (to, body) => { sent.push({ to, body }); } };
const originalGet = https.get;
let requests = 0, fakeResponse = '203.0.113.47', fakeStatus = 200;
https.get = (options, callback) => {
  requests++;
  assert.equal(options.hostname, 'api.ipify.org');
  assert.equal(options.path, '/');
  const req = new EventEmitter(); req.destroy = () => {};
  process.nextTick(() => {
    const res = new EventEmitter();
    res.statusCode = fakeStatus;
    res.setEncoding = () => {};
    res.resume = () => {};
    callback(res);
    if (fakeStatus === 200) { res.emit('data', fakeResponse); res.emit('end'); }
  });
  return req;
};
const msg = remoteJid => ({ key: { remoteJid } });
(async () => {
  await cmd.execute(sock, msg('999@s.whatsapp.net'), [], getDb, () => {}, '999@s.whatsapp.net');
  assert.equal(requests, 0); assert.match(sent.at(-1).body.text, /owner only/);
  await cmd.execute(sock, msg('123@g.us'), [], getDb, () => {}, owner);
  assert.equal(requests, 0); assert.match(sent.at(-1).body.text, /private DM/);
  await cmd.execute(sock, msg(owner), [], getDb, () => {}, owner);
  assert.equal(requests, 1); assert.equal(sent.at(-1).to, owner);
  assert.match(sent.at(-1).body.text, /203\.0\.113\.47/); assert.match(sent.at(-1).body.text, /NAT/);
  fakeResponse = 'not-an-ip'; await cmd.execute(sock, msg(owner), [], getDb, () => {}, owner);
  assert.match(sent.at(-1).body.text, /Could not determine/); assert(!sent.at(-1).body.text.includes(fakeResponse));
  fakeStatus = 500; await cmd.execute(sock, msg(owner), [], getDb, () => {}, owner);
  assert.match(sent.at(-1).body.text, /Could not determine/);
  console.log('PASS owner-only, DM-only, no unauthorized lookup, fixed provider, IP validation and safe error output');
})().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => { https.get = originalGet; });
