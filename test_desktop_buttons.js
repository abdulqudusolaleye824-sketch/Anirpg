'use strict';
// Synthetic wire-shape tests only. Real WhatsApp rendering needs a device test.
const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
Module._load = function(request) {
  if (request === '../bots/MultiSocketManager') return { getAllSockets: () => ({}), dmRoute: () => ({ ok: true }), _recordSentId() {} };
  return originalLoad.apply(this, arguments);
};
const B = require('./utils/buttons');
let sequence = 0;
B._injectBaileys({ generateWAMessageFromContent: (_jid, content) => ({ key: { id: `native-${++sequence}` }, message: content }) });
const sent = [], relays = [];
const sock = {
  user: { id: '555@s.whatsapp.net' },
  sendMessage: async (jid, content) => { sent.push({ jid, content }); return { key: { id: `text-${sent.length}` } }; },
  relayMessage: async (jid, message, options) => { relays.push({ jid, message, options }); },
};
const dm = '111@s.whatsapp.net', group = '222@g.us';
const testButton = B.quickReplies([['Test', '/buttontest tap']]);
(async () => {
  const opts = { text: 'Synthetic DM', buttons: testButton };
  const dmResult = await B.sendButtons(sock, dm, opts);
  assert.equal(dmResult.mode, 'interactive');
  assert.equal(sent.length, 1); assert.match(sent[0].content.text, /\/buttontest tap/);
  assert(!Object.prototype.hasOwnProperty.call(opts, 'directInteractive'));
  const dmMsg = relays.at(-1);
  assert(dmMsg.message.interactiveMessage && !dmMsg.message.documentWithCaptionMessage);
  assert.equal(dmMsg.message.interactiveMessage.nativeFlowMessage.messageVersion, 1);
  assert.equal(dmMsg.options.additionalNodes.length, 1);
  assert.equal(dmMsg.options.additionalNodes[0].tag, 'biz');
  assert.equal(dmMsg.options.additionalNodes[0].content[1].tag, 'quality_control');
  assert.equal(JSON.parse(dmMsg.message.interactiveMessage.nativeFlowMessage.buttons[0].buttonParamsJson).id, '/buttontest tap');

  const beforeGroupCopies = sent.length;
  await B.sendButtons(sock, group, { text: 'Synthetic group', buttons: testButton });
  const groupMsg = relays.at(-1);
  assert(groupMsg.message.interactiveMessage && !groupMsg.message.documentWithCaptionMessage);
  assert.equal(groupMsg.message.interactiveMessage.nativeFlowMessage.messageVersion, 1);
  assert.equal(groupMsg.options.additionalNodes.length, 1);
  assert.equal(groupMsg.options.additionalNodes[0].content[1].tag, 'quality_control');
  assert.equal(sent.length, beforeGroupCopies);

  // Extended group content is wire-shape coverage only, not a device test.
  B._injectBaileys({ prepareWAMessageMedia: async () => ({ imageMessage: { url: 'synthetic-media' } }) });
  sock.waUploadToServer = async () => ({});
  const mediaResult = await B.sendButtons(sock, group, { text: 'Gate', image: Buffer.from('test'), buttons: testButton });
  assert.equal(mediaResult.mode, 'interactive-media');
  assert(relays.at(-1).message.interactiveMessage.header.imageMessage);
  assert.equal(relays.at(-1).message.interactiveMessage.nativeFlowMessage.messageVersion, 1);
  const beforeChunks = relays.length;
  const multi = B.quickReplies([['one', '/a'], ['two', '/b'], ['three', '/c'], ['four', '/d']]);
  await B.sendButtons(sock, group, { text: 'Multiple choices', buttons: multi });
  assert.equal(relays.length, beforeChunks + 2);
  assert.equal(relays[beforeChunks].message.interactiveMessage.nativeFlowMessage.buttons.length, 3);
  assert.equal(relays[beforeChunks + 1].message.interactiveMessage.nativeFlowMessage.buttons.length, 1);
  const picker = B.singleSelect('Pick', [{ title: 'Options', rows: [{ id: '/a', title: 'A' }] }]);
  await B.sendButtons(sock, group, { text: 'Choose', buttons: picker });
  assert.equal(relays.at(-1).message.interactiveMessage.nativeFlowMessage.buttons[0].name, 'single_select');

  await B.sendButtons(sock, dm, { text: 'Explicit A', buttons: testButton, viewOnceInteractive: true });
  assert(relays.at(-1).message.viewOnceMessage);
  assert.equal(relays.at(-1).options.additionalNodes.length, 2);
  await B.sendButtons(sock, dm, { text: 'Explicit B', buttons: testButton, directInteractive: true, nativeVersionOne: true, fullBiz: true });
  assert(relays.at(-1).message.interactiveMessage);
  assert.equal(relays.at(-1).options.additionalNodes.length, 2);
  await B.sendButtons(sock, group, { text: 'Explicit group test', buttons: testButton, directInteractive: true, nativeVersionOne: true, fullBiz: true });
  assert(relays.at(-1).message.interactiveMessage);
  assert.equal(relays.at(-1).options.additionalNodes.length, 1);

  const failedSock = { ...sock, relayMessage: async () => { throw new Error('synthetic relay failure'); } };
  const beforeFailure = sent.length;
  const failResult = await B.sendButtons(failedSock, dm, { text: 'Failing DM', buttons: testButton });
  assert.equal(failResult.mode, 'menu'); assert.equal(sent.length, beforeFailure + 1);
  assert.match(sent.at(-1).content.text, /\/buttontest tap/);

  const test = require('./commands/rpg/buttontest');
  const owner = '123456789@s.whatsapp.net';
  const db = { botOwners: [owner] };
  const before = relays.length;
  await test.execute(sock, { key: { remoteJid: group } }, ['platforms'], () => db, () => {}, owner);
  assert.equal(relays.length, before + 2);
  assert(relays[before].message.documentWithCaptionMessage);
  assert(relays[before + 1].message.interactiveMessage);
  const old = JSON.stringify(db);
  await test.execute(sock, { key: { remoteJid: group } }, ['tap', 'B'], () => db, () => {}, owner);
  assert.equal(JSON.stringify(db), old);
  console.log('PASS desktop DM C format, explicit DM variants, default group B format, group diagnostics, readable DM fallback and relay failure');
  console.log('NOT TESTED: WhatsApp Desktop rendering or real message delivery');
})().catch(err => { console.error(err.stack); process.exitCode = 1; }).finally(() => { Module._load = originalLoad; });
