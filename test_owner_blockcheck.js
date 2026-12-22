'use strict';
const assert = require('assert');
const Module = require('module');
const original = Module._load;
let raven, queries = 0;
Module._load = function(name) {
  if (name === '../../utils/permissions') return { isBotOwner: (_db, sender) => sender === 'owner@lid' };
  if (name === '../../rpg/utils/Exile') return { identities: () => ['123', '456'], bare: j => String(j).split('@')[0] };
  if (name === '../../bots/MultiSocketManager') return { getAllSockets: () => ({ raven }) };
  return original.apply(this, arguments);
};
const cmd = require('./commands/rpg/ownerblockcheck');
const replies = [];
const sock = { sendMessage: async (_jid, content) => replies.push(content.text) };
const msg = { key: { remoteJid: 'group@g.us' } };
const run = sender => cmd.execute(sock, msg, [], () => ({}), () => { throw Error('must not save'); }, sender);
(async () => {
  raven = { user: { id: 'raven' }, fetchBlocklist: async () => { queries++; return ['456@s.whatsapp.net']; } };
  await run('other@lid'); assert.equal(queries, 0); assert.equal(replies.length, 0);
  await run('owner@lid'); assert.equal(queries, 1); assert.match(replies.pop(), /appears on Raven/);
  raven.fetchBlocklist = async () => ['999@s.whatsapp.net'];
  await run('owner@lid'); assert.match(replies.pop(), /unmatched identity/);
  raven.fetchBlocklist = async () => { throw Error('disconnected'); };
  await run('owner@lid'); assert.match(replies.pop(), /Could not read/);
  raven = undefined; await run('owner@lid'); assert.match(replies.pop(), /not available/);
  console.log('PASS owner-only, Raven-targeted blocklist query, matching, uncertainty, errors, no persistence');
})().catch(e => { console.error(e.stack); process.exitCode = 1; }).finally(() => { Module._load = original; });
