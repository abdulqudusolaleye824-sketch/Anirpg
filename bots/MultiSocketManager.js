/**
 * ╔══════════════════════════════════════════════════════╗
 * ║         AniRPG — MultiSocketManager                  ║
 * ║  One Baileys socket per linked bot number.          ║
 * ║  Every bot handles RPG commands AND has a          ║
 * ║  personality. No "primary" or "secondary" — all     ║
 * ║  bots are equal.                                   ║
 * ╚══════════════════════════════════════════════════════╝
 */

'use strict';

const BotLane = require('../rpg/utils/BotLane'); // Push #97: per-bot lanes (isolation, /kill, /reset)
const path = require('path');
const fs   = require('fs');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion, // Push #105: live WA Web version — WhatsApp rejects the bundled / GitHub-pinned one with 405 (since 2026-11-30)
  Browsers,
  makeCacheableSignalKeyStore,
} = require('@whiskeysockets/baileys');
const pino    = require('pino');
// Push #99: every Signal key lives in SQLite (db/SqliteAuth) — no more 38k-file
// auth folders, no half-written session files (Bad MAC), no 0-byte creds.json.
const SqliteAuth = require('../db/SqliteAuth');
async function _authState(personalityKey, botAuthDir, authDir) {
  if (SqliteAuth.isAvailable()) {
    try {
      const legacyDir = path.join(authDir, '..', 'auth-legacy');
      return await SqliteAuth.useSqliteAuthState(personalityKey, botAuthDir, { legacyDir });
    } catch (e) { console.error(`⚠️ SqliteAuth [${personalityKey}] failed (${e.message}) — falling back to the multi-file store`); }
  }
  const r = await useMultiFileAuthState(botAuthDir);
  return { ...r, source: 'multi-file' };
}
function _authWipe(personalityKey, why) {
  // A deliberate wipe (fresh pairing / logout / slot release) must also drop the creds backups —
  // otherwise the next boot resurrects the dead registered login and the pairing never starts (BUG-026).
  try { if (SqliteAuth.isAvailable()) { SqliteAuth.wipe(personalityKey, { wipeBackups: true }); console.log(`🗄️ SqliteAuth [${personalityKey}] keys + creds backups cleared (${why})`); } } catch (e) {}
}

const PersonalityManager = require('./PersonalityManager');
const AIHandler          = require('./AIHandler');
const SerfManager        = require('../rpg/utils/SerfManager');
const Perms              = require('../utils/permissions');
const QRCode             = require('qrcode');

// ── Push #55: config.json was read from disk and JSON.parsed for EVERY
// inbound message on EVERY bot — 5 sockets meant 5 synchronous fs reads in the
// hot path, which stalls the event loop (and therefore reply latency) under
// group load. Memoised with an mtime check so config edits still apply
// within a second.
let _cfgCache = null, _cfgMtime = 0, _cfgAt = 0;
function readConfigCached() {
  const file = path.join(__dirname, '..', 'config.json');
  const now = Date.now();
  try {
    if (!_cfgCache || now - _cfgAt > 1000) {
      const mt = fs.statSync(file).mtimeMs;
      if (!_cfgCache || mt !== _cfgMtime) {
        _cfgCache = JSON.parse(fs.readFileSync(file, 'utf-8'));
        _cfgMtime = mt;
      }
      _cfgAt = now;
    }
  } catch (e) {
    if (!_cfgCache) _cfgCache = { prefix: '/', ownerId: 'admin' };
  }
  return _cfgCache;
}
const QRTerminal = (()=>{ try { return require('qrcode-terminal'); } catch(e){ return null; } })();
// NOTE: native interactive buttons are back (utils/buttons) — relayed with the
// stanza nodes WhatsApp requires (biz/interactive + the DM bot node), so they
// render; numbered text menus (utils/textMenu) remain as automatic fallback.
// Tap-backs arrive as their button id (= a /command) and flow through the
// normal pipeline below — no separate dispatch needed.

const botSockets = {};
const pairingSessions = {};
// Push #64 — /link <bot> (owner DM). Throttle: one deliberate pairing start per
// personality per 30s, so a double-tap can't burn QR refs back-to-back.
const _linkKickAt = {};
const REPLY_MAX_AGE_MS = 10 * 60 * 1000; // Push #102e: a reply to a message older than this is never sent
const MAX_MSG_AGE_MS = Number(process.env.MAX_MSG_AGE_MS || 2 * 60 * 1000); // Push #96h-z18: 5 → 2 min (reconnect replays were answering old commands)

// ── Push #75: OUTBOUND PACING ────────────────────────────────────────────────
// WhatsApp rate-limits a number that bursts; a rate-limited send used to be
// retried then DROPPED, which is the "bot is silent to commands while spawns
// still arrive" symptom (and the empty bubbles). Sends are now serialised per
// chat with a minimum gap, plus a global per-socket cap, so a burst becomes a
// queue instead of a limit hit.
const SEND_GAP_PER_CHAT_MS = Number(process.env.SEND_GAP_PER_CHAT_MS || 650);
const SEND_GLOBAL_PER_SEC  = Math.min(2, Number(process.env.SEND_GLOBAL_PER_SEC || 2)); // Push #101: HARD CAP — 2 messages per second per bot (anti-ban)
const SEND_TIMEOUT_MS      = Number(process.env.SEND_TIMEOUT_MS || 20_000); // Push #92c
const _chatSendChain = new Map();   // `${key}|${jid}` -> Promise chain tail
const _chatLastSend  = new Map();   // `${key}|${jid}` -> ts
const _sockSendStamps = {};         // key -> [ts...] last second
async function _pace(key, jid) {
  const ck = `${key}|${jid}`;
  const prev = _chatSendChain.get(ck) || Promise.resolve();
  let release;
  const mine = new Promise(r => { release = r; });
  _chatSendChain.set(ck, prev.then(() => mine));
  await prev;
  try {
    const gap = SEND_GAP_PER_CHAT_MS - (Date.now() - (_chatLastSend.get(ck) || 0));
    if (gap > 0) await new Promise(r => setTimeout(r, gap));
    for (;;) {
      const now = Date.now();
      const arr = (_sockSendStamps[key] = (_sockSendStamps[key] || []).filter(t => now - t < 1000));
      if (arr.length < SEND_GLOBAL_PER_SEC) { arr.push(now); break; }
      await new Promise(r => setTimeout(r, 1000 - (now - arr[0]) + 5));
    }
    _chatLastSend.set(ck, Date.now());
  } finally {
    setTimeout(() => { release(); if (_chatSendChain.get(ck) === mine) _chatSendChain.delete(ck); }, 0);
  }
}

// ── Push #75: INBOUND SPAM LIMITER ───────────────────────────────────────────
// One user hammering commands (or several in a GC) is what pushes the number
// into the rate limit in the first place. Per sender: 1 command / 1.2s and the
// SAME command not more than once / 4s. Per group: 10 commands / 5s. Excess is
// ignored quietly (one notice per sender per 30s).
const _spamSender = new Map(); // sender -> { last, lastText, lastSame, warnedAt }
const _spamChat   = new Map(); // chatId -> [ts...]
const _inboundTrace = {}; // Push #80: per-socket inbound trace
const _spamSeen = new Map(); // msgId -> result (all sockets see the same GC message once each)
function _spamCheck(chatId, sender, text, isGroup, msgId) {
  const now = Date.now();
  if (msgId && _spamSeen.has(msgId)) return _spamSeen.get(msgId);
  const res = _spamCheckInner(chatId, sender, text, isGroup, now);
  if (msgId) { _spamSeen.set(msgId, res); if (_spamSeen.size > 4000) { const k = _spamSeen.keys().next().value; _spamSeen.delete(k); } }
  return res;
}
function _spamCheckInner(chatId, sender, text, isGroup, now) {
  const st = _spamSender.get(sender) || { last: 0, lastText: '', lastSame: 0, warnedAt: 0, strikes: 0, mutedUntil: 0 };
  const t = String(text || '').trim().toLowerCase();
  let block = false;
  // Push #78: escalating penalty. A spammer who keeps hammering gets muted for
  // 15s after 5 blocked commands, 60s after 12 — blocked messages COUNT, so
  // "one free command every 1.2s forever" is no longer possible.
  if (st.mutedUntil > now) { block = true; }
  const rapid = now - st.last < 1200;
  if (rapid) block = true;
  // Push #79: same command again within 2s only (4s was blocking normal
  // repeat use like /inv → /inv 3s later, and every block became a strike).
  if (t && t === st.lastText && now - st.lastSame < 2000) block = true;
  if (isGroup) {
    const arr = (_spamChat.get(chatId) || []).filter(x => now - x < 5000);
    if (arr.length >= 10) block = true; else arr.push(now);
    _spamChat.set(chatId, arr);
  }
  if (!block) { st.last = now; if (t !== st.lastText) { st.lastText = t; } st.lastSame = now; if (now - st.lastBlockAt > 30000) st.strikes = 0; }
  else if (rapid) {
    // Only true rapid-fire counts as a strike (never a same-command repeat).
    st.strikes = (st.strikes || 0) + 1; st.lastBlockAt = now;
    if (st.strikes >= 8) st.mutedUntil = now + 15000;
  }
  const warn = block && (now - st.warnedAt > 30000);
  if (warn) st.warnedAt = now;
  _spamSender.set(sender, st);
  if (_spamSender.size > 5000) { for (const [k, v] of _spamSender) { if (now - v.last > 600000) _spamSender.delete(k); } }
  return { block, warn };
}
let _staleDropped = 0;
// Push #74: /link from a DM — password gate + QR delivered INTO the DM.
// _linkPending[senderJid] = { targetKey, sockKey, at } while we wait for the password.
// _qrSubscribers[targetKey] = [{ sockKey, jid, seq, until }] receive each new QR as an image.
const _linkPending = {};
const _qrSubscribers = {};
const LINK_PASSWORD = String(process.env.LINK_PASSWORD || process.env.BOT_LINK_PASSWORD || 'astra2026');
const LINK_SUB_MS = 5 * 60 * 1000;
function subscribeQr(targetKey, sockKey, jid) {
  const list = _qrSubscribers[targetKey] || (_qrSubscribers[targetKey] = []);
  const ex = list.find(x => x.jid === jid);
  if (ex) { ex.sockKey = sockKey; ex.until = Date.now() + LINK_SUB_MS; return; }
  list.push({ sockKey, jid, seq: 0, until: Date.now() + LINK_SUB_MS });
}
async function _pushQrToSubscribers(targetKey, qr, seq) {
  const list = _qrSubscribers[targetKey];
  if (!list || !list.length) return;
  let png = null;
  try { png = await QRCode.toBuffer(qr, { width: 480, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }); } catch (e) { return; }
  const name = PersonalityManager.getDisplayName(targetKey);
  for (const sub of list.slice()) {
    if (Date.now() > sub.until) { list.splice(list.indexOf(sub), 1); continue; }
    if (sub.seq === seq) continue;
    sub.seq = seq;
    const sk = (botSockets[sub.sockKey]?.user?.id ? botSockets[sub.sockKey] : null) || botSockets[getFirstUsableSocketKey()];
    if (!sk) continue;
    try {
      await sk.sendMessage(sub.jid, { image: png, caption:
        `🔗 *${name} — PAIRING QR #${seq}*\n\nWhatsApp → Linked devices → Link a device → scan THIS.\n⏱ Valid ~${Math.round(QR_VALID_MS / 1000)}s — a fresh one arrives automatically; ALWAYS scan the newest.\n🛑 /stoplink to stop.` }, { asSelf: true });
    } catch (e) {}
  }
}
// Push #74b: /stoplink — stop QR spam. Unsubscribes the caller's DM from every
// target and, if nobody is still watching a pairing socket, ends that
// pairing socket so the terminal stops printing QRs too.
function stopLink(jid) {
  const stopped = [];
  for (const targetKey of Object.keys(_qrSubscribers)) {
    const list = _qrSubscribers[targetKey];
    const before = list.length;
    _qrSubscribers[targetKey] = list.filter(x => x.jid !== jid);
    if (_qrSubscribers[targetKey].length !== before) stopped.push(targetKey);
    if (_qrSubscribers[targetKey].length === 0) {
      delete _qrSubscribers[targetKey];
      const s = botSockets[targetKey];
      const ps = pairingSessions[targetKey];
      if (s && !s.user?.id && ps && ['starting', 'awaiting_qr', 'code_ready'].includes(ps.status)) {
        try { s.ev?.removeAllListeners?.(); } catch (e) {}
        try { s.end(undefined); } catch (e) {}
        delete botSockets[targetKey];
        pairingSessions[targetKey] = { ...ps, status: 'stopped', qr: null, qrDataUrl: null };
        _linkKickAt[targetKey] = 0;
      }
    }
  }
  for (const k of Object.keys(_linkPending)) if (k === jid) delete _linkPending[k];
  return stopped;
}
function _notifyLinkSubscribers(targetKey, text) {
  const list = _qrSubscribers[targetKey];
  if (!list) return;
  for (const sub of list) {
    const sk = botSockets[sub.sockKey] || botSockets[getFirstUsableSocketKey()];
    if (sk) { try { sk.sendMessage(sub.jid, { text }).catch(() => {}); } catch (e) {} }
  }
  delete _qrSubscribers[targetKey];
}

// Push #57 — a Baileys QR is a short-lived *pairing ref*, not a picture. Once
// its ref expires on WhatsApp's servers the phone answers any scan with
// "Couldn't log in. Check your phone's internet connection and scan the QR code
// again." — identical on every device, because the code, not the phone, is
// dead. AstraLink used to hand out `the last QR it ever saw` forever, so a page
// left open for a minute guaranteed that dialog. Codes now carry an issue time
// and a sequence number, and a dead one is refused rather than displayed.
// Push #62: this must match Baileys' REAL QR lifetime. With no qrTimeout, Baileys
// lets the FIRST pairing QR live 60s but every QR after that only 20s — presenting
// a 20s code as valid for 60s is what sends users to scan a dead ref, which is
// exactly WhatsApp's "Couldn't log in… scan the QR code again". Default 20s, clamped.
const QR_VALID_MS = Math.min(60000, Math.max(15000, Number(process.env.ASTRALINK_QR_TTL_MS) || 20000));
let _qrSeq = 0;
const _qrKickAt = {};   // personality -> last time we restarted a pairing for a dead code

// A real pairing ref looks like: 2@<field>,<field>,... — the field count
// varies by protocol version (3 parts pre-2026, 5 parts observed 2026-09-18).
// Sep 2026 change: WhatsApp hands the ref inside a URL —
// https://wa.me/settings/linked_devices#2@... — ref in the #fragment.
// Validate prefix/charset only; ALWAYS render the ORIGINAL full payload so
// the phone scanner sees exactly what WhatsApp's servers issued.
function isPlausibleQr(qr) {
  if (typeof qr !== 'string') return false;
  let ref = qr;
  if (qr.startsWith('https://wa.me/')) {
    const hash = qr.indexOf('#');
    if (hash === -1) return false;
    ref = qr.slice(hash + 1);
  }
  return /^2@[A-Za-z0-9+/=,]+$/.test(ref) && ref.length > 40;
}


// ── Push #63: WhatsApp version lookup that CANNOT stall pairing ────────────
// connectBot used to do `await fetchLatestBaileysVersion()` with no timeout,
// no cache and no fallback. Baileys implements that as a bare fetch to
// raw.githubusercontent.com — when GitHub stalls from this box, connectBot
// hung FOREVER before the socket was even created: session stuck at
// "starting", page stuck on "opening a pairing session…", no QR, no 403,
// no error — and every retry re-hit the same hang. Pairing could silently
// never even try. Now: 6h cache, hard 8s timeout, then the version bundled
// with the installed Baileys build. Pairing always proceeds.
let _waVersion = null, _waVersionAt = 0;
const WA_VERSION_TTL_MS = 6 * 3600000;
function _bundledWaVersion() {
  // The Baileys build ships the exact WA version it was tested against in
  // lib/Defaults/index.js (`const version = [2, 3000, ...]`). Prefer it over
  // any hard-coded guess.
  try {
    const f = require.resolve('@whiskeysockets/baileys/lib/Defaults/index.js');
    const m = fs.readFileSync(f, 'utf8').match(/const version = \[(\d+),\s*(\d+),\s*(\d+)\]/);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  } catch (e) {}
  return [2, 3000, 1023601545];
}
function _waVersionTestReset() { _waVersion = null; _waVersionAt = 0; }
async function getWaVersion() {
  if (_waVersion && Date.now() - _waVersionAt < WA_VERSION_TTL_MS) return _waVersion;
  try {
    // 2026-11-30/12-01: WhatsApp retired the WA Web version that Baileys announces
    // by default (its bundled build version and the baileys-version.json it fetches
    // from GitHub master are both stale and are rejected AFTER the noise handshake).
    // Result for every linked bot: connection closed 503 -> 405 at registration AND
    // at plain login, so existing sessions died too and NO QR was ever offered.
    // Fix (WhiskeySockets/Baileys#2679, #2731): ask the server itself which WA Web
    // version is current via fetchLatestWaWebVersion() and announce that.
    const fetcher = typeof fetchLatestWaWebVersion === 'function' ? fetchLatestWaWebVersion : fetchLatestBaileysVersion;
    const { version } = await Promise.race([
      fetcher(),
      new Promise((_, rej) => {
        const t = setTimeout(() => rej(new Error('WA version fetch timed out (8s)')), 8000);
        if (t.unref) t.unref();
      }),
    ]);
    _waVersion = version; _waVersionAt = Date.now();
    return version;
  } catch (e) {
    if (_waVersion) {
      console.warn(`⚠️ AstraLink: ${e.message} — using cached WA version ${_waVersion.join('.')}`);
      return _waVersion;
    }
    const v = _bundledWaVersion();
    console.warn(`⚠️ AstraLink: ${e.message} — no cache, using the version bundled with this Baileys build: ${v.join('.')}`);
    return v;
  }
}

// IDs of messages OUR OWN sockets sent (all personalities, this process).
// WhatsApp echoes sibling-bot messages back to us with fromMe=false, so this
// registry is the bulletproof sibling-recognition layer: no JID matching,
// no LID/PN ambiguity — if we sent it, we ignore it.
const _sentIds = new Map(); // id -> timestamp
// Push #88j: AFK durations always shown as h/m/s.
function _fmtHMS(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (h > 0 ? `${h}h ` : '') + `${m}m ${s}s`;
}
const { inspectOutgoing, logSend: _logSend, getSendLog } = require('../utils/outgoingGuard'); // Push #88

// Push #88h: SENT-MESSAGE STORE — the permanent fix for the blank-bubble storms.
// When a phone can't decrypt one of our messages (the long-running Baileys
// "Bad MAC" issue) it sends a retry receipt and Baileys asks getMessage() for
// the original proto to re-encrypt and resend. getMessage used to return
// `{ conversation: '' }` — so EVERY retry receipt shipped an EMPTY message,
// i.e. one blank bubble per retry per device (dozens in a busy group). Now we
// keep the real proto of everything we sent (last 3000 / 2h) and hand that
// back; if we no longer have it we return undefined and Baileys skips the
// resend instead of inventing a blank one.
const _sentProtos = new Map(); // id -> { t, message }
const _SENT_PROTO_MAX = 3000, _SENT_PROTO_TTL = 10 * 60 * 1000; // Push #102e2: 2 h → 10 min (never re-ship old messages)
function _rememberSentProto(id, message) {
  if (!id || !message || typeof message !== 'object') return;
  try {
    _sentProtos.set(String(id), { t: Date.now(), message });
    if (_sentProtos.size > _SENT_PROTO_MAX) {
      const cutoff = Date.now() - _SENT_PROTO_TTL;
      for (const [k, v] of _sentProtos) { if (v.t < cutoff || _sentProtos.size > _SENT_PROTO_MAX) _sentProtos.delete(k); else break; }
    }
  } catch (e) {}
}
function _getSentProto(key) {
  try {
    const id = key && key.id ? String(key.id) : null;
    const hit = id && _sentProtos.get(id);
    // Push #102e2: a retry receipt for a message we sent more than REPLY_MAX_AGE_MS (10 min) ago is NOT honoured.
    // 10-13: Winry re-shipped a guild gate key from hours earlier (recipient's phone finally asked for it after a
    // Bad MAC spell) — to players that is "the bot answered a command from hours ago".
    if (hit && hit.message && Date.now() - (hit.t || 0) > REPLY_MAX_AGE_MS) { _sentProtos.delete(id); console.log(`↩️ retry-receipt for a ${Math.round((Date.now() - hit.t) / 60000)} min old message ${id} — too old, NOT resending`); return undefined; }
    if (hit && hit.message) { console.log(`↩️ retry-receipt → resending ${id} (${Math.round((Date.now() - hit.t) / 1000)}s old) to ${key.remoteJid || '?'}`); return hit.message; }
    if (id) console.warn(`↩️ retry-receipt for unknown message ${id} (${key.remoteJid || '?'}) — NOT resending (no blank bubble)`);
  } catch (e) {}
  return undefined;
}
async function _getMessageForRetry(key) { return _getSentProto(key); }
// Persist the store across /restart + redeploys (retry receipts for messages
// sent by the PREVIOUS process were the classic post-restart blank storm).
const _SENT_PROTO_FILE = require('path').join(process.env.DATA_DIR || require('path').join(__dirname, '..'), 'auth', 'sent-protos.json');
function _saveSentProtos() {
  try {
    const cutoff = Date.now() - _SENT_PROTO_TTL; const out = {};
    for (const [k, v] of _sentProtos) if (v.t >= cutoff) out[k] = v;
    require('fs').mkdirSync(require('path').dirname(_SENT_PROTO_FILE), { recursive: true });
    require('fs').writeFileSync(_SENT_PROTO_FILE + '.tmp', JSON.stringify(out)); require('fs').renameSync(_SENT_PROTO_FILE + '.tmp', _SENT_PROTO_FILE);
  } catch (e) {}
}
(function _loadSentProtos() {
  try {
    const raw = JSON.parse(require('fs').readFileSync(_SENT_PROTO_FILE, 'utf8')); const cutoff = Date.now() - _SENT_PROTO_TTL; let n = 0;
    for (const [k, v] of Object.entries(raw || {})) if (v && v.message && v.t >= cutoff) { _sentProtos.set(k, v); n++; }
    if (n) console.log(`↩️ sent-message store: restored ${n} protos for retry receipts`);
  } catch (e) {}
})();
setInterval(_saveSentProtos, 30 * 1000).unref();
process.once('SIGTERM', _saveSentProtos); process.once('SIGINT', _saveSentProtos); process.once('beforeExit', _saveSentProtos);

function _recordSentId(id) {
  if (!id) return;
  try {
    _sentIds.set(String(id), Date.now());
    if (_sentIds.size > 3000) {
      const cutoff = Date.now() - 10 * 60 * 1000;
      for (const [k, t] of _sentIds) {
        if (t < cutoff) _sentIds.delete(k);
        if (_sentIds.size <= 2000) break;
      }
    }
  } catch (e) {}
}
function _wasSentByUs(id) {
  if (!id) return false;
  try {
    const t = _sentIds.get(String(id));
    if (!t) return false;
    if (Date.now() - t > 10 * 60 * 1000) { _sentIds.delete(String(id)); return false; }
    return true;
  } catch (e) { return false; }
}
const reconnectAttempts = {};
const _bootParams = {};   // personalityKey -> { authDir, getDatabase, saveDatabase, options }
const _connecting = new Set(); // keys with a connect already in flight
const _loggedOut = new Set();  // keys WhatsApp logged out (need manual relink — never auto-reconnect)
const _startInflight = new Set(); // keys mid-startAstraLink (single-flight guard)
// Push #55: every socket gets a generation number for its personality. A
// superseded socket's `close` event used to fall into the shared handler and
// `delete botSockets[personalityKey]` — i.e. the zombie unregistered the LIVE
// socket, leaving a connected-but-unroutable bot (silent groups, /switch
// dead, reconnect churn). Superseded sockets now ignore their own events.
const _socketGen = Object.create(null);

// ═══════════════════════════════════════════════════════════════
// Push #55 — is a bot ACTUALLY usable, or just "connected"?
//
// This is what made whole groups go silent. Routing decisions (which bot
// answers a group, who owns /switch) trusted `socket.user.id`, which Baileys
// keeps populated after the account is blocked, rate-limited, or the websocket
// has quietly died. So one zombie bot owned every group in the process and
// nobody answered — and /switch, the escape hatch, was also owned by that
// zombie (only the mentioned bot handles it), so the group could not even
// recover itself.
//
// Usability now means: a live socket, an open websocket, and sends that
// actually land. Failures are counted per bot and a bot with a run of failed
// sends is skipped until it proves itself again.
// ═══════════════════════════════════════════════════════════════
const _sendHealth = Object.create(null); // key -> { fail, lastFailAt, lastOkAt, lastErr }
const SEND_FAIL_THRESHOLD = Number(process.env.BOT_SEND_FAIL_THRESHOLD || 3);
const SEND_COOLDOWN_MS    = Number(process.env.BOT_SEND_COOLDOWN_MS || 90 * 1000);
const STALL_SCAN_MS       = Number(process.env.BOT_STALL_SCAN_MS || 45 * 1000);
const STALL_KILL_MS       = Number(process.env.BOT_STALL_KILL_MS || 4 * 60 * 1000);

function markSendResult(key, ok, err) {
  if (!key) return;
  const h = _sendHealth[key] || (_sendHealth[key] = { fail: 0, lastFailAt: 0, lastOkAt: 0, lastErr: null });
  if (ok) { h.fail = 0; h.lastOkAt = Date.now(); h.lastErr = null; return; }
  const m = String(err?.message || err || '');
  // Push #74: rate-overlimit / timeouts are TRANSIENT — they must never mark a
  // healthy bot "unusable" (that is what handed groups to the wrong bot).
  if (/rate|overlimit|timed? ?out|429/i.test(m)) return;
  h.fail = (h.fail || 0) + 1;
  h.lastFailAt = Date.now();
  h.lastErr = m.slice(0, 160);
}

function _wsReady(key) {
  const s = botSockets[key];
  if (!s) return false;
  try {
    const rs = s.ws?.readyState;
    if (rs != null) return rs === 1; // WebSocket.OPEN
    const st = s.connectionState?.connection;
    if (st) return st === 'open';
    return true; // no introspection available — trust user.id as before
  } catch (e) { return true; }
}

function isBotUsable(key) {
  if (BotLane.isKilled(key)) return false; // Push #97: /kill parks the bot
  const s = botSockets[key];
  if (!s || !s.user?.id) return false;
  if (_loggedOut.has(key)) return false;
  if (!_wsReady(key)) return false;
  const h = _sendHealth[key];
  if (h && h.fail >= SEND_FAIL_THRESHOLD && (Date.now() - (h.lastFailAt || 0)) < SEND_COOLDOWN_MS) return false;
  return true;
}

/**
 * How long to wait before retrying a closed socket — and when to admit a retry
 * cannot help. (Push #59, written from production: three bot numbers were
 * reconnecting every 30 seconds for hours against `403 forbidden`, which is
 * WhatsApp saying the ACCOUNT is blocked. No QR code, no re-pair and no number of
 * retries fixes that, and the hammering only digs the block deeper.)
 */
const RECONNECT_MAX_MS = Math.min(6 * 3600000, Number(process.env.BOT_RECONNECT_MAX_MS || 300000) || 300000);
function reconnectPolicy({ code, attempt, restartRequired }) {
  const n = Math.max(1, Number(attempt) || 1);
  const label = (ms) => (ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60000)} min`);
  // Push #74: the 403 "account blocked" back-off system is SCRAPPED. A 403 is
  // now a normal close: same short backoff as any other code, re-pairs normally.
  if (restartRequired) return { blocked: false, backoffMs: 1200, backoffLabel: label(1200) };
  const backoffMs = Math.min(RECONNECT_MAX_MS, n * 2000 + 1000);
  return { blocked: false, backoffMs, backoffLabel: label(backoffMs) };
}

function botHealthReport() {
  return Object.keys(botSockets).sort().map(k => ({
    key: k,
    online: !!botSockets[k]?.user?.id,
    usable: isBotUsable(k),
    wsOpen: _wsReady(k),
    lastInboundAgoSec: _lastInboundAt[k] ? Math.round((Date.now() - _lastInboundAt[k]) / 1000) : null,
    deafRecycles: _deafRecycles[k] || 0,
    sendFails: _sendHealth[k]?.fail || 0,
    lastErr: _sendHealth[k]?.lastErr || null,
    lastOkAt: _sendHealth[k]?.lastOkAt || 0,
  }));
}

// A half-dead socket is worse than a dead one: it holds the groups and answers
// nothing. If a bot has had no successful send and no inbound traffic for
// STALL_KILL_MS while its websocket looks open, end() it so Baileys reconnects.
let _stallSweeper = null;
function startStallSweeper(ctx) {
  if (_stallSweeper) return;
  _stallSweeper = setInterval(() => {
    try {
      for (const key of Object.keys(botSockets)) {
        const s = botSockets[key];
        if (!s || !s.user?.id || _loggedOut.has(key)) continue;
        const h = _sendHealth[key] || {};
        const lastOk = Math.max(h.lastOkAt || 0, key === '_lastRecv' ? 0 : 0);
        const idle = Date.now() - (lastOk || (h.firstSeenAt || 0));
        // Push #102e: a bot that simply had NOTHING to send for 4 min is idle, not stalled. On 10-13 this rule
        // recycled every quiet bot every ~4 min (void ×40 in 3 h) → fresh Signal sessions each time → Bad MAC storms
        // → the deaf detector recycled them again → "silent bots" + mid-conversation failovers. A socket is stalled
        // only when a send has FAILED since the last success AND nothing has been heard for the same window.
        const _failedSince = (h.lastFailAt || 0) > lastOk;
        const _heardIdle = Date.now() - (_lastInboundAt[key] || 0);
        if (lastOk && idle > STALL_KILL_MS && _failedSince && _heardIdle > STALL_KILL_MS && _wsReady(key)) {
          console.log(`🩺 AstraLink [${key}] sends failing for ${Math.round((Date.now() - h.lastFailAt) / 1000)}s and nothing heard for ${Math.round(_heardIdle / 1000)}s — forcing a reconnect of the stalled socket`);
          try { s.ev?.removeAllListeners?.(); } catch (e) {}
          try { s.end(new Error('stalled')); } catch (e) {}
          try { delete botSockets[key]; } catch (e) {}
          _scheduleReconnect(key, 2500, 'stalled socket recycled');
          _sendHealth[key] = { fail: 0, lastFailAt: 0, lastOkAt: 0, lastErr: null };
        } else if (!lastOk && !h.firstSeenAt) {
          (_sendHealth[key] = h).firstSeenAt = Date.now();
        }
      }
    } catch (e) { console.error('stall sweeper error:', e.message); }
  }, STALL_SCAN_MS);
  try { _stallSweeper.unref?.(); } catch (e) {}
}

// ═══════════════════════════════════════════════════════════════
// Push #86 — DEAF-SOCKET DETECTOR (replaces the Push #85 storm watchdog)
// Three distinct silent-bot modes were observed live on 09-21:
//   A) received:0 forever  — every inbound fails "Bad MAC"; sends still work.
//   B) received:659, handled:0 — inbound arrives but 20–35 min LATE and the
//      stale guard drops it all (socket alive, replay queue never catches up).
//   C) socket "open" but the server stopped delivering (no inbound at all,
//      no decrypt errors either).
// One rule covers all three: a connected bot that has produced NO fresh
// (< MAX_MSG_AGE_MS old) inbound for DEAF_AFTER_MS, while some OTHER bot has,
// is deaf. Recycle ONLY that socket (creds kept — never a re-scan). Signal
// sessions are NOT bulk-purged: Baileys rebuilds a bad per-contact session
// itself via retry receipts once retryRequestDelayMs stops starving it.
// After 3 recycles in a row with no recovery, purge session files as a last
// resort (still no re-scan).
// ═══════════════════════════════════════════════════════════════
const DEAF_AFTER_MS = Number(process.env.BOT_DEAF_AFTER_MS || 3 * 60 * 1000); // Push #88t: 4 → 3 min
const DEAF_SCAN_MS = 30 * 1000;
let _badMacHits = [];
const _lastInboundAt = {};      // key -> ts of last FRESH inbound (decrypted, not stale)
const _lastOpenAt = {};         // key -> ts the current socket opened
const _lastStaleAt = {};        // key -> ts of last stale-dropped inbound (lagging socket)
const _gmCache = new Map(); const GM_CACHE_MS = 5 * 60000; // Push #96h-z12: group metadata cache (bot|jid → {meta, at})
async function _metaCached(personalityKey, jid) {
  const k = `${personalityKey}|${jid}`; const c = _gmCache.get(k); const now = Date.now();
  if (c && now - c.at < GM_CACHE_MS) return c.meta;
  const s0 = botSockets[personalityKey]; if (!s0 || typeof s0.groupMetadata !== 'function') return c ? c.meta : undefined;
  try { const meta = await s0.groupMetadata(jid); _gmCache.set(k, { meta, at: now }); return meta; } catch (e) { return c ? c.meta : undefined; }
}
const _pBare = (v) => String(v || '').split(':')[0].split('@')[0];
const _notAdminSaidAt = new Map(); // Push #96h-z19: "make me admin" nag, once per 5 min per group
function _rowOf(meta, jid) { const b = _pBare(jid); if (!b) return null; return ((meta && meta.participants) || []).find((p) => _pBare(p.id) === b || _pBare(p.phoneNumber) === b || _pBare(p.lid) === b || _pBare(p.jid) === b) || null; }
// Push #96h-z18: is `jid` an admin of the group (null = unknown/no metadata)?
async function _isGroupAdmin(personalityKey, chatId, jid) { const meta = await _metaCached(personalityKey, chatId); if (!meta) return null; const r = _rowOf(meta, jid); return !!(r && (r.admin === 'admin' || r.admin === 'superadmin')); }
const _handledInbound = new Map(); // Push #96h-z20: chat|id → personalityKey that handled it (cross-socket)
const _seenInbound = new Map(); const SEEN_INBOUND_TTL_MS = 10 * 60000; // Push #96h-z10: per-process inbound dedupe (chat|id → ts)
// Push #96h-z18: the dedupe set survives restarts — a message handled before a restart is never handled again after it.
const _SEEN_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..'), 'auth', 'seen-inbound.json');
try { const raw = JSON.parse(fs.readFileSync(_SEEN_FILE, 'utf8')); const now = Date.now(); for (const [k, t] of Object.entries(raw || {})) if (now - t < SEEN_INBOUND_TTL_MS) _seenInbound.set(k, t); } catch (e) {}
let _seenDirty = false;
function _persistSeen() { if (!_seenDirty) return; _seenDirty = false; try { const now = Date.now(); const o = {}; for (const [k, t] of _seenInbound) if (now - t < SEEN_INBOUND_TTL_MS) o[k] = t; fs.mkdirSync(path.dirname(_SEEN_FILE), { recursive: true }); fs.writeFileSync(_SEEN_FILE, JSON.stringify(o)); } catch (e) {} }
setInterval(_persistSeen, 15000).unref?.();
process.once('SIGTERM', _persistSeen); process.once('SIGINT', _persistSeen);
const _deafRecycles = {};       // key -> consecutive recycles without recovery
const _deafHealAt = {};         // key -> ts of last recycle
const _dmTalkAt = new Map(); // Push #101b: `${botKey}|${dmJid}` -> ts the hunter last wrote to THIS bot in DM
function noteFreshInbound(key, msg) {
  _lastInboundAt[key] = Date.now(); _deafRecycles[key] = 0; _wakeTriedAt[key] = 0;
  try { const rj = String(msg?.key?.remoteJid || ''); if (rj && !rj.endsWith('@g.us') && !msg?.key?.fromMe) { _dmTalkAt.set(`${key}|${rj}`, Date.now()); if (_dmTalkAt.size > 5000) _dmTalkAt.clear(); } } catch (e) {}
  // Push #88t: per-message cross-check bookkeeping (see _crossCheckDeaf).
  try {
    const chat = msg?.key?.remoteJid; const id = msg?.key?.id;
    if (!chat || !id || !chat.endsWith('@g.us')) return;
    if (!_groupHeardAt[key]) _groupHeardAt[key] = {};
    _groupHeardAt[key][chat] = Date.now();
    _chatInboundAt[chat] = Date.now();
    const mk = chat + '|' + id;
    let e = _msgSeen.get(mk);
    if (!e) { e = { chat, firstAt: Date.now(), from: String(msg.key.participant || '').split('@')[0].split(':')[0], seen: new Set() }; _msgSeen.set(mk, e); }
    e.seen.add(key);
  } catch (e) {}
}
// Push #88t — FAST DEAF CROSS-CHECK. Every bot in a group receives every
// message of that group. If bot A decrypted message M in group G and bot B
// (which heard G within the last 30 min and is connected for >60 s) has NOT
// seen M after CROSS_MISS_MS, B is deaf → recycle B right away instead of
// waiting DEAF_AFTER_MS of total silence. Bounded by one recycle per scan.
const CROSS_MISS_MS = Number(process.env.BOT_CROSS_MISS_MS || 45 * 1000);
const CROSS_MEMBER_MS = 30 * 60 * 1000;
const _groupHeardAt = {};   // key -> { chatId -> ts }
const _msgSeen = new Map(); // 'chat|id' -> { chat, firstAt, from, seen:Set<key> }
const _crossRecycles = {};  // key -> [ts] of fast recycles
const _chatInboundAt = {};  // chatId -> ts any bot last decrypted a message there
// Push #88u: "is the bot that speaks for this chat actually HEARING right now?"
// Timed game actions (idle strikes etc.) must never fire from a deaf socket —
// players were being hit by a bot that could not see their /attack.
// Push #92c: per-sender / per-chat decrypt-failure memory (CIPHERTEXT stubs).
const _senderDecryptFailAt = {};  // number -> ts of last message we could NOT decrypt from them
const _chatDecryptFailAt = {};    // chat -> ts of last undecryptable message in it
const DECRYPT_FAIL_WINDOW_MS = 2 * 60 * 1000;
function _num(j) { return String(j || '').split('@')[0].split(':')[0]; }
function noteDecryptFailure(chatId, senderJid) {
  const now = Date.now();
  if (chatId) _chatDecryptFailAt[chatId] = now;
  const n = _num(senderJid); if (n) _senderDecryptFailAt[n] = now;
}
function noteDecryptSuccess(senderJid) { const n = _num(senderJid); if (n) delete _senderDecryptFailAt[n]; }
// false when we recently failed to decrypt a message from this hunter.
function senderHealthy(jid, windowMs = DECRYPT_FAIL_WINDOW_MS) {
  try { const n = _num(jid); return !n || Date.now() - (_senderDecryptFailAt[n] || 0) > windowMs; } catch (e) { return true; }
}
// false when this chat had an undecryptable message recently (someone in it is unheard).
function chatDecryptOk(chatId, windowMs = DECRYPT_FAIL_WINDOW_MS) {
  try { return Date.now() - (_chatDecryptFailAt[chatId] || 0) > windowMs; } catch (e) { return true; }
}
// Everyone listed must be hearable in this chat (chat alive + no recent decrypt failure for them).
function canAutoAct(chatId, jids = []) {
  if (!chatHealthy(chatId)) return false;
  if (!chatDecryptOk(chatId)) return false;
  for (const j of (jids || [])) if (j && !senderHealthy(j)) return false;
  return true;
}
function chatHealthy(chatId, windowMs = 90 * 1000) {
  try {
    const now = Date.now();
    // 10-30 (owner): a /stop-ped group is PAUSED — no idle strikes, no auto-turns, no timers fire there until /start or /switch.
    try { if (require('./PersonalityManager').isStopped(chatId)) return false; } catch (e) {}
    if (_badMacHits.filter(t => now - t < 60 * 1000).length >= 20) return false; // decrypt storm in progress
    // Push #96h-z12: judge the bot that SERVES this chat, not the fleet. Live on 10-04 a hearing peer kept
    // _chatInboundAt fresh while the serving bot was deaf → "the gate attacks us but ignores our commands".
    const sk = getActiveSocket(chatId); if (!sk) return false;
    const key = Object.keys(botSockets).find(k => botSockets[k] === sk);
    if (!key) return false;
    if (now - (_lastOpenAt[key] || 0) < 60 * 1000) return false;                 // just (re)connected — let it settle
    if (now - ((_groupHeardAt[key] || {})[chatId] || 0) < windowMs) return true; // THIS bot heard THIS chat recently
    const othersHeard = now - (_chatInboundAt[chatId] || 0) < windowMs;
    if (othersHeard) return false;                                               // peers hear the chat, this bot does not → deaf here
    return now - (_lastInboundAt[key] || 0) < 60 * 1000;                          // quiet chat: this bot heard *something* in the last minute
  } catch (e) { return false; }
}
function _crossCheckDeaf(live, now) {
  const missing = {}; // key -> count
  for (const [mk, e] of _msgSeen) {
    const age = now - e.firstAt;
    if (age > 4 * 60 * 1000) { _msgSeen.delete(mk); continue; }
    if (age < CROSS_MISS_MS) continue;
    for (const k of live) {
      if (e.seen.has(k)) continue;
      const me = String(botSockets[k]?.user?.id || '').split(':')[0].split('@')[0];
      if (me && e.from && me === e.from) continue;               // its own message
      if (now - (_groupHeardAt[k]?.[e.chat] || 0) > CROSS_MEMBER_MS) continue; // not (known to be) in that group
      if (now - (_lastOpenAt[k] || 0) < 60 * 1000) continue;       // just (re)connected
      if (e.firstAt < (_lastOpenAt[k] || 0)) continue;             // message predates this socket
      if (now - (_lastInboundAt[k] || 0) < CROSS_MISS_MS) continue;   // Push #102e: it hears fine — a missed message is a decrypt hiccup, not deafness
      if ((_crossRecycles[k] || []).filter(t => now - t < 30 * 60 * 1000).length >= 2) continue; // max 2 fast recycles / 30 min (then the slow rule owns it)
      missing[k] = (missing[k] || 0) + 1;
    }
  }
  const worst = Object.entries(missing).sort((a, b) => b[1] - a[1])[0];
  if (!worst || worst[1] < 3) return false; // Push #102e: need ≥3 missed (was 2) — need ≥2 missed messages (avoid one-off decrypt hiccups)
  const ok = recycleDeafSocket(worst[0], `missed ${worst[1]} group message(s) that another bot decrypted (>${Math.round(CROSS_MISS_MS / 1000)}s)`, 90 * 1000);
  if (ok) { (_crossRecycles[worst[0]] = _crossRecycles[worst[0]] || []).push(now); }
  return ok;
}
// Push #96h-z15: TARGETED SESSION RESET. Live on 10-04: 189 of 246 decrypt failures in 10 min came from ONE
// sender (a @lid address). A pairwise Signal session that is out of sync never heals by itself — every message
// from that peer fails, the retry-receipt dance repeats, CPU drowns, the bot looks deaf. Baileys issue #2234
// suggests exactly this: after N consecutive failures for the same address, drop OUR copy of that session so
// the peer's next message arrives as a fresh pre-key bundle and a new session is built. Per-address, throttled.
const _badBySender = {}; const _senderResetAt = {};
const BAD_SENDER_N = Number(process.env.BOT_BAD_SENDER_N || 12);
function _noteBadSender(args, now) {
  const txt = args.map(a => (a && a.stack) ? a.stack : String(a)).join(' ');
  const m = txt.match(/async (\d+(?:_\d+)?\.\d+) \[as awaitable\]/) || txt.match(/\b(\d{8,}(?:_\d+)?\.\d+)\b/);
  if (!m) return;
  const addr = m[1];
  const arr = (_badBySender[addr] = (_badBySender[addr] || []).filter(t => now - t < 60 * 1000)); arr.push(now);
  if (arr.length < BAD_SENDER_N) return;
  if (now - (_senderResetAt[addr] || 0) < 10 * 60 * 1000) return;
  _senderResetAt[addr] = now; _badBySender[addr] = [];
  let n = 0;
  for (const [k, s] of Object.entries(botSockets)) {
    try { const keys = s && s.authState && s.authState.keys; if (keys && typeof keys.set === 'function') { Promise.resolve(keys.set({ session: { [addr]: null } })).catch(() => {}); n++; } } catch (e) {}
  }
  console.warn(`🔐 AstraLink: ${arr.length} decrypt failures/min from ${addr} — dropped that Signal session on ${n} socket(s) so it rebuilds from the peer's next pre-key bundle`);
}
(function _hookLibsignalNoise() {
  try {
    const origErr = console.error.bind(console);
    console.error = (...args) => {
      try {
        const first = String(args[0] || '') + ' ' + String(args[1] || '');
        if (/Bad MAC|Failed to decrypt message with any known session|No matching sessions found|No session record/i.test(first)) {
          const now = Date.now();
          _badMacHits.push(now);
          try { _noteBadSender(args, now); } catch (e) {}
          if (_badMacHits.length > 500) _badMacHits = _badMacHits.slice(-300);
          if (_badMacHits.length % 100 !== 1) return;
          return origErr(`🔐 libsignal decrypt failures ×${_badMacHits.length} (Bad MAC) — per-contact sessions rebuilding via retry receipts`);
        }
      } catch (e) {}
      return origErr(...args);
    };
    const origLog = console.log.bind(console);
    console.log = (...args) => {
      try {
        const first = String(args[0] || '');
        if (/^(Closing session|Removing old closed session|Session error|SessionEntry)/.test(first)) return;
      } catch (e) {}
      return origLog(...args);
    };
    const origWarn = console.warn.bind(console);
    console.warn = (...args) => {
      try {
        const first = String(args[0] || '');
        if (/^(Closing open session in favor of incoming prekey bundle|Decrypted message with closed session)/.test(first)) return;
      } catch (e) {}
      return origWarn(...args);
    };
  } catch (e) {}
})();
function _purgeSignalSessions(authDir, key) {
  const dir = path.join(authDir, key);
  let n = 0;
  try { if (SqliteAuth.isAvailable()) n += SqliteAuth.purgeSessions(key); } catch (e) {}
  try {
    for (const f of fs.readdirSync(dir)) {
      if (/^(session|sender-key|sender-key-memory)-.*\.json$/.test(f)) { try { fs.rmSync(path.join(dir, f), { force: true }); n++; } catch (e) {} }
    }
  } catch (e) {}
  return n;
}
const _wakeTriedAt = {};
async function _wakeDeaf(key, why) {
  const s = botSockets[key]; if (!s?.user?.id) return;
  console.warn(`👂 AstraLink [${key}] looks deaf (${why}) — trying to wake it before recycling`);
  try { const up = s.uploadPreKeys || s.uploadPreKeysToServerIfRequired; if (typeof up === 'function') await Promise.resolve(up.call(s)).catch(() => {}); } catch (e) {}
  try { await s.sendPresenceUpdate('available'); } catch (e) {}
  const me = String(s.user.id).split(':')[0] + '@s.whatsapp.net';
  try { await s.sendMessage(me, { text: `🔄 wake ${new Date().toISOString().slice(11, 16)}Z` }); } catch (e) {}
  // a hearing peer pokes the deaf bot in DM — fresh session from the peer's side
  const peer = Object.keys(botSockets).find(k => k !== key && botSockets[k]?.user?.id && !_loggedOut.has(k) && Date.now() - (_lastInboundAt[k] || 0) < DEAF_AFTER_MS);
  if (peer) { try { await botSockets[peer].sendMessage(me, { text: `👂 ping ${new Date().toISOString().slice(11, 16)}Z` }); } catch (e) {} }
}
function recycleDeafSocket(key, why, minGapMs) {
  const bp = _bootParams[key];
  if (!bp) return false;
  const now = Date.now();
  if (now - (_deafHealAt[key] || 0) < (minGapMs || DEAF_AFTER_MS)) return false;
  // Push #96h-z12: WAKE BEFORE RECYCLE. Field finding (Baileys #1769): a stuck inbound stream wakes on
  // outbound traffic, and a peer DM forces WhatsApp to deliver a fresh-session message to us. Recycling
  // alone kept 3 bots deaf for 5+ h on 10-04. So: first detection → self nudge + pre-key refresh + a DM
  // from a hearing peer; only if still deaf 90 s later do we recycle the socket.
  const wakeAge = now - (_wakeTriedAt[key] || 0);
  if (wakeAge > 10 * 60 * 1000) { _wakeTriedAt[key] = now; _wakeDeaf(key, why).catch(() => {}); return false; }
  if (wakeAge < 90 * 1000) return false;
  _deafHealAt[key] = now;
  _deafRecycles[key] = (_deafRecycles[key] || 0) + 1;
  const n = _deafRecycles[key];
  const s = botSockets[key];
  console.warn(`🩹 AstraLink [${key}] deaf socket #${n} (${why}) — recycling connection (creds kept, no re-scan)`);
  try { s?.ev?.removeAllListeners?.(); } catch (e) {}
  try { s?.end?.(new Error('deaf-socket recycle')); } catch (e) {}
  try { delete botSockets[key]; } catch (e) {}
  if (n >= 3) {
    const purged = _purgeSignalSessions(bp.authDir, key);
    console.warn(`🧹 AstraLink [${key}] still deaf after ${n - 1} recycles — purged ${purged} Signal session file(s) as last resort (creds intact)`);
    _deafRecycles[key] = 0;
  }
  try { backupAuthToDisk(key, bp.authDir, { force: true }); } catch (e) {}
  _scheduleReconnect(key, 1500, 'deaf socket recycled');
  return true;
}
// Back-compat name used by index.js / restart.js exports.
function healBadMac(key, why) { return recycleDeafSocket(key, why || 'manual'); }
// Push #88q — LONELY-DEAF rule. The comparison rule above needs ANOTHER bot
// that hears. Live on 09-26 four numbers sat 403-blocked for 12 h, leaving one
// or two sockets with nobody to compare against → a deaf survivor stayed deaf
// for hours ("bots go silent then randomly answer"). Field finding (Baileys
// #1769 thread): ANY outbound traffic wakes a stuck inbound stream. So, with no
// peer to compare: after LONELY_NUDGE_MS of silence send a tiny outbound nudge
// (presence + a note to the bot's own chat); if still nothing LONELY_DEAF_MS
// later, recycle the socket (creds kept). Bounded: one nudge per silence window.
const LONELY_NUDGE_MS = Number(process.env.BOT_LONELY_NUDGE_MS || 12 * 60 * 1000);
const LONELY_DEAF_MS = Number(process.env.BOT_LONELY_DEAF_MS || 25 * 60 * 1000);
const _lonelyNudgedAt = {};
async function _nudgeSocket(k, sinceMs) {
  const s = botSockets[k]; if (!s?.user?.id) return false;
  const me = String(s.user.id).split(':')[0] + '@s.whatsapp.net';
  console.warn(`👂 AstraLink [${k}] no fresh inbound for ${Math.round(sinceMs / 60000)} min and no peer to compare — sending a wake nudge`);
  try { const up = s.uploadPreKeys || s.uploadPreKeysToServerIfRequired; if (typeof up === 'function') await Promise.resolve(up.call(s)).catch(() => {}); } catch (e) {} // Push #96h-z12: fresh pre-keys so peers can re-key to us
  try { await s.sendPresenceUpdate('available'); } catch (e) {}
  try { await s.sendMessage(me, { text: `🔄 keepalive ${new Date().toISOString().slice(11, 16)}Z` }); } catch (e) { return false; }
  return true;
}
setInterval(() => {
  try {
    const now = Date.now();
    _badMacHits = _badMacHits.filter(t => now - t < 60 * 1000);
    const live = Object.keys(botSockets).filter(k => botSockets[k]?.user?.id && !_loggedOut.has(k));
    if (live.length >= 2 && _crossCheckDeaf(live, now)) return; // Push #88t: fast path
    // Push #88u: Bad-MAC STORM (≥40 decrypt failures/min) — the socket that has
    // heard nothing fresh for 60 s+ is the one drowning; recycle it (2 min gap).
    if (_badMacHits.length >= 40) {
      const cand = live.filter(k => now - (_lastInboundAt[k] || 0) > 60 * 1000 && now - (_lastOpenAt[k] || 0) > 90 * 1000)
        .sort((a, b) => (_lastInboundAt[a] || 0) - (_lastInboundAt[b] || 0))[0];
      if (cand && recycleDeafSocket(cand, `Bad MAC storm (${_badMacHits.length} decrypt failures/min) and no fresh inbound for ${Math.round((now - (_lastInboundAt[cand] || 0)) / 1000)}s`, 2 * 60 * 1000)) return;
    }
    const anyoneHearing = live.some(k => now - (_lastInboundAt[k] || 0) < DEAF_AFTER_MS);
    if (live.length < 2 || !anyoneHearing) {
      // Nobody to compare against (or whole fleet quiet): lonely-deaf rule.
      for (const k of live) {
        const since = Math.max(_lastInboundAt[k] || 0, _lastOpenAt[k] || 0);
        const quiet = now - since;
        if (quiet < LONELY_NUDGE_MS) { _lonelyNudgedAt[k] = 0; continue; }
        if (!_lonelyNudgedAt[k]) { _lonelyNudgedAt[k] = now; _nudgeSocket(k, quiet).catch(() => {}); continue; }
        if (quiet >= LONELY_DEAF_MS && now - _lonelyNudgedAt[k] >= LONELY_DEAF_MS - LONELY_NUDGE_MS) {
          _lonelyNudgedAt[k] = 0;
          recycleDeafSocket(k, `no fresh inbound for ${Math.round(quiet / 60000)} min, nudge did not wake it (no peer to compare)`);
          break;
        }
      }
      return;
    }
    for (const k of live) {
      const since = Math.max(_lastInboundAt[k] || 0, _lastOpenAt[k] || 0);
      if (now - since < DEAF_AFTER_MS) continue;
      const mins = Math.round((now - since) / 60000);
      const lagging = now - (_lastStaleAt[k] || 0) < DEAF_AFTER_MS;
      recycleDeafSocket(k, `${lagging ? 'only stale/late inbound' : 'no fresh inbound'} for ${mins} min while others hear (${_badMacHits.length} decrypt failures/min)`);
      break; // one per scan — never recycle the whole fleet at once
    }
  } catch (e) { console.error('deaf-socket detector error:', e.message); }
}, DEAF_SCAN_MS).unref?.();

// Push #74: /restart hooks — drop everything queued before the restart and
// reset per-group takeover state so groups answer through their own bot.
let _ignoreBeforeTs = Date.now(); // Push #96h-z18: nothing sent before THIS boot is ever handled (deploy/restart replay)
function markRestart() {
  _ignoreBeforeTs = Date.now();
  try { for (const k of Object.keys(_deafRecycles)) _deafRecycles[k] = 0; for (const k of Object.keys(_deafHealAt)) _deafHealAt[k] = 0; } catch (e) {}
  try { _takeoverAt.clear(); } catch (e) {}
  for (const k of Object.keys(_sendHealth)) delete _sendHealth[k];
  return _ignoreBeforeTs;
}
function clearSendHealth(key) {
  if (key) { delete _sendHealth[key]; return; }
  for (const k of Object.keys(_sendHealth)) delete _sendHealth[k];
}

// ═══════════════════════════════════════════════════════════════
// Push #50 — stop a *losing* process from destroying a good session
//
// The old close handler treated every 401 as a real logout and then (a) deleted
// auth/<key>/ and (b) deleted db.authBackups[key] — i.e. it destroyed the live
// session AND the only recovery copy. On a redeploy (Oracle: old container still
// connected while the new one starts) WhatsApp hands the 401 to whichever socket
// it is evicting, so the *stale* process could wipe the session the *healthy*
// process was still using. Next restart → "not linked", re-scan QR. Repeated
// restarts, "last active hours/days ago", and bots that stop responding all fit
// this: two processes fighting over one session.
//
// Fixes:
//   • a per-key lock file with a 90s heartbeat — only the lock HOLDER may take
//     destructive action on that session;
//   • a single 401 is no longer fatal: it needs creds to actually say
//     "not registered", or two consecutive 401s on fresh connections;
//   • the session is never *deleted* — it is quarantined (timestamped copy in
//     auth-quarantine/ + the db/disk backup kept), so a wrong call is reversible.
// ═══════════════════════════════════════════════════════════════
const _authLocks = new Map();          // key -> { pid, at }
const _logout401s = {};                // key -> consecutive unverified 401 count
// Push #99: 403 circuit-breaker. WhatsApp answering `403 forbidden` means the
// account is refused (banned, or the device was removed on the phone). Live on
// 10-11 six numbers hammered it every 30 s for hours. After FORBIDDEN_MAX
// consecutive 403s the bot stops, is marked "needs re-link" and the owners get
// ONE DM naming it. /link <bot> (startAstraLink) clears the mark.
const FORBIDDEN_MAX = Math.max(2, Number(process.env.BOT_403_MAX || 6) || 6);
const _forbidden403 = {};              // key -> consecutive 403 closes
const _relinkReason = {};              // key -> why it is parked ('403' | 'logged out')
const _relinkNotifiedAt = {};          // key -> ts of the owner DM (once per parking)
function relinkStatus() { const out = {}; for (const k of _loggedOut) out[k] = _relinkReason[k] || 'logged out'; return out; }
async function sendBootStatusReport(getDatabase) {
  try {
    const db = typeof getDatabase === 'function' ? getDatabase() : null;
    const owners = db ? Perms.getBotOwners(db) : [];
    const routeKey = getFirstUsableSocketKey(); const route = routeKey ? botSockets[routeKey] : null;
    if (!route || !owners.length) return false;
    const health = Object.fromEntries((botHealthReport() || []).map(x => [x.key, x]));
    const pairing = listPairingSessions() || {};
    const linked = db?.linkedBots || {};
    const keys = [...new Set([...Object.keys(linked), ...Object.keys(botSockets), ...Object.keys(pairing), ...Object.keys(relinkStatus())])].sort();
    const lines = ['🔄 *BOT REBOOT STATUS*', `Checked ${new Date().toLocaleString('en-GB', { timeZone: 'Africa/Lagos' })} WAT`, ''];
    for (const key of keys) {
      const name = PersonalityManager.getDisplayName(key) || key;
      const p = pairing[key]; const h = health[key]; const reason = _relinkReason[key];
      let state;
      if (reason === '403' || (_forbidden403[key] || 0) >= FORBIDDEN_MAX) state = `🚫 WhatsApp refused connection (${_forbidden403[key] || FORBIDDEN_MAX}× HTTP 403). Possible ban or removed linked device; WhatsApp does not let us distinguish automatically. Use /link ${key} after checking the phone.`;
      else if (_loggedOut.has(key)) state = `🔌 logged out / needs relinking. Use /link ${key}.`;
      else if (h?.online && h?.usable) state = '🟢 online and usable';
      else if (p && /awaiting|starting|connecting/.test(p.status || '')) state = `📲 pairing/connecting (${p.status})`;
      else if (linked[key] || botSockets[key]) state = '🟡 reconnecting or not yet verified';
      else state = '⚪ not linked / no saved session';
      lines.push(`• *${name}* — ${state}`);
    }
    if (!keys.length) lines.push('No linked bot sessions were found.');
    let sent = 0; const seen = new Set();
    for (const owner of owners) {
      const target = String(owner || ''); if (!target || /@lid$/i.test(target)) continue;
      const bare = target.split('@')[0].split(':')[0]; if (!bare || seen.has(bare)) continue; seen.add(bare);
      try { await route.sendMessage(target.includes('@') ? target : `${target}@s.whatsapp.net`, { text: lines.join('\n') }); sent++; } catch (e) { console.warn('[boot report] owner DM failed:', e.message); }
    }
    return sent > 0;
  } catch (e) { console.error('[boot report] failed:', e.message); return false; }
}
async function _notifyOwnersNeedsRelink(key, displayName, reason, getDatabase) {
  if (_relinkNotifiedAt[key] && Date.now() - _relinkNotifiedAt[key] < 6 * 3600000) return;
  _relinkNotifiedAt[key] = Date.now();
  try {
    const db = typeof getDatabase === 'function' ? getDatabase() : null;
    const owners = db ? Perms.getBotOwners(db) : [];
    const via = getFirstUsableSocketKey(); const sk = via ? botSockets[via] : null;
    if (!sk) return;
    const seen = new Set();
    for (const o of owners) {
      const to = String(o || ''); if (!to || /@lid$/i.test(to)) continue;
      const b = to.split('@')[0].split(':')[0]; if (!b || seen.has(b)) continue; seen.add(b);
      const target = to.includes('@') ? to : `${to}@s.whatsapp.net`;
      try { await sk.sendMessage(target, { text: `🚫 *${displayName} needs re-linking*\n\n${reason}\nI have stopped retrying so the number is not hammered.\n\n• Check that phone → Linked devices. If ✦ 𝐀𝐬𝐭𝐫𝐚™ is gone or the number is banned, use /link ${key} (new number if banned).\n• /bots shows every bot's state.` }); } catch (e) {}
    }
  } catch (e) {}
}

/** Is a recoverable session copy still on hand (disk backup or db backup)? */
function _restoreAuthAvailable(authDir, key) {
  try {
    const f = path.join(_authBackupDir(authDir), key + '.json');
    if (fs.existsSync(f)) {
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (raw && raw.files && Object.keys(raw.files).length) return true;
    }
  } catch (e) {}
  return false;
}
const AUTH_LOCK_STALE_MS = 90_000;
const PRESENCE_INTERVAL_MS = 45_000;      // "I'm online" beat, per bot
const _presenceTimers = {};               // key -> interval

function _authLockFile(authDir, key) {
  return path.join(authDir, key, '.astra-owner.lock');
}

function _authLockAcquire(authDir, key) {
  const f = _authLockFile(authDir, key);
  const now = Date.now();
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (fs.existsSync(f)) {
      const st = fs.statSync(f);
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {}
      const fresh = (now - st.mtimeMs) < AUTH_LOCK_STALE_MS;
      const mine = holder && holder.pid === process.pid;
      if (fresh && !mine) {
        // Another live process owns this session. We keep running (so AstraLink
        // still works) but we must not touch its credentials/backups.
        _authLocks.set(key, { pid: holder?.pid ?? 'other', at: now, owned: false });
        return false;
      }
    }
    fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: now }));
    _authLocks.set(key, { pid: process.pid, at: now, owned: true });
    return true;
  } catch (e) {
    // Locking is best-effort; a filesystem hiccup must not block a connect.
    _authLocks.set(key, { pid: process.pid, at: now, owned: true });
    return true;
  }
}

function _authLockTouch(authDir, key) {
  const st = _authLocks.get(key);
  if (!st || st.owned === false) return;
  try { fs.writeFileSync(_authLockFile(authDir, key), JSON.stringify({ pid: process.pid, at: Date.now() })); st.at = Date.now(); } catch (e) {}
}

function _authLockOwned(key) {
  const st = _authLocks.get(key);
  return !st || st.owned !== false;   // unknown → treat as ours (legacy path)
}

function _authQuarantine(authDir, key, reason) {
  // Preserve instead of delete: copy the session into auth-quarantine/, then
  // clear the live dir so Baileys can pair again if the logout is genuine.
  try {
    const botAuthDir = path.join(authDir, key);
    if (!fs.existsSync(botAuthDir)) return null;
    const qdir = path.join(authDir, '..', 'auth-quarantine');
    fs.mkdirSync(qdir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const files = {};
    (function walk(dir, base) {
      let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name), rel = path.join(base, e.name);
        if (e.isDirectory()) walk(full, rel);
        else { try { files[rel] = fs.readFileSync(full).toString('base64'); } catch (e2) {} }
      }
    })(botAuthDir, '.');
    if (!Object.keys(files).length) return null;
    const out = path.join(qdir, `${key}-${stamp}.json`);
    fs.writeFileSync(out, JSON.stringify({ key, reason, at: Date.now(), files }));
    return out;
  } catch (e) {
    console.error(`⚠️ AstraLink [${key}] quarantine failed:`, e.message);
    return null;
  }
}
let hostBotKey = null;

// Single guarded reconnect path used by BOTH the close handler and the
// heartbeat monitor. Guards: logged-out keys, already-online keys, and
// in-flight connects (double-connecting one session causes 401 flaps).
function _scheduleReconnect(personalityKey, backoffMs, reason) {
  setTimeout(() => {
    try {
      if (_loggedOut.has(personalityKey)) return;
      if (botSockets[personalityKey]?.user?.id) return;
      if (_connecting.has(personalityKey)) return;
      const bp = _bootParams[personalityKey];
      if (!bp) return;
      _connecting.add(personalityKey);
      console.log(`📡 AstraLink [${personalityKey}] auto-reconnecting (${reason || 'dead socket'})…`);
      connectBot(personalityKey, bp.authDir, bp.getDatabase, bp.saveDatabase, bp.options)
        .catch(e => console.error(`❌ AstraLink [${personalityKey}] reconnect failed:`, e.message))
        .finally(() => _connecting.delete(personalityKey));
    } catch (e) {}
  }, Math.max(0, backoffMs || 2000));
}

function _credsRegistered(authDir, personalityKey) {
  try { if (SqliteAuth.isAvailable() && SqliteAuth.credsRegistered(personalityKey, require('path').join(authDir, personalityKey))) return true; } catch (_) {}
  try {
    const creds = JSON.parse(require('fs').readFileSync(require('path').join(authDir, personalityKey, 'creds.json'), 'utf8'));
    return !!(creds.registered || creds.me);
  } catch (_) { return false; }
}

function getFirstOnlineSocketKey() {
  // Push #55: prefer a bot whose sends actually land. A zombie that still
  // reports user.id must never be the default responder for every group.
  const online = Object.keys(botSockets).filter(k => !!botSockets[k]?.user?.id && !BotLane.isKilled(k)).sort();
  const usable = online.filter(isBotUsable);
  return usable[0] || online[0] || null;
}

function getFirstUsableSocketKey() {
  const usable = Object.keys(botSockets).filter(k => isBotUsable(k)).sort();
  return usable[0] || getFirstOnlineSocketKey();
}

/**
 * Which bot owns this chat right now. Falls over to another live bot when the
 * configured active bot is logged out, half-dead or failing to send — and
 * persists the takeover so all five sockets agree immediately instead of every
 * bot waiting for a bot that will never answer.
 */
const _takeoverAt = new Map(); // chatId -> when we last re-assigned it (no per-message writes)
const TAKEOVER_COOLDOWN_MS = 60 * 1000;

function resolveResponderKey(chatId, isGroup) {
  const raw = isGroup ? PersonalityManager.getActiveBot(chatId) : null;
  if (raw && isBotUsable(raw)) return raw;

  // Prefer a bot that is actually IN this group — a live bot that is not a
  // member cannot reply here, so promoting it would just move the silence.
  let present = [];
  try { present = (PersonalityManager.getPresentBots(chatId) || []).filter(isBotUsable); } catch (e) {}
  const alt = present.sort()[0] || getFirstUsableSocketKey();

  // Push #74: a stand-in answers TEMPORARILY only. The group's chosen bot is
  // never overwritten — the moment it is usable again it takes back over.
  // (Persisting the takeover is what left Mikasa "stuck" in other bots' GCs.)
  if (raw && present.length && !present.includes(raw) && (Date.now() - (_takeoverAt.get(chatId) || 0)) > TAKEOVER_COOLDOWN_MS) {
    _takeoverAt.set(chatId, Date.now());
    console.log(`🔀 [${chatId.split('@')[0]}] active bot ${raw} is not answering → answering via *${alt}* (temporary, not persisted)`);
  }
  if (!raw) return alt;              // group never picked a bot → first usable answers
  return present.length ? alt : null; // stand-in only if a usable bot is actually IN the group
  return alt;
}

function getHostSocket() {
  if (hostBotKey && botSockets[hostBotKey]?.user?.id) {
    return botSockets[hostBotKey];
  }
  const keys = Object.keys(botSockets).filter(k => !!botSockets[k]?.user?.id);
  if (keys.length > 0) {
    hostBotKey = keys[0];
    return botSockets[keys[0]];
  }
  hostBotKey = null;
  return null;
}

function getHostKey() {
  getHostSocket();
  return hostBotKey;
}

// ── DM routing (batch-33) ───────────────────────────────────────────
// Every bot answers its own DMs: a WhatsApp session only receives the
// messages sent to its own number, so the receiving socket always
// handles DM commands (previously only the first-connected "host" bot
// did — every other bot's DMs fell silent).
function shouldHandleDMCommand() {
  return true;
}
// Group chat still needs explicit address (mention/quote/name); a DM is
// inherently addressed to the receiving bot.
function isChatAddressed({ isGroup, isMentioned, isQuoted, nameInText }) {
  if (!isGroup) return true;
  return !!(isMentioned || isQuoted || nameInText);
}

// ── Batch-46: conversation window + /chatbot mute ────────────────────
// Bots used to reply ONLY when tagged every message, so follow-ups
// ("why?", "yes") met silence — conversations couldn't flow. Now, after
// the bot replies to someone, their follow-ups within 3 minutes are
// answered without tagging. Each bot reply extends the window.
const CHAT_WINDOW_MS = 30 * 60 * 1000;
const _chatWindows = new Map(); // chatId -> Map(sender -> lastBotReplyTs)
function _inChatWindow(chatId, sender) {
  try {
    const ts = _chatWindows.get(chatId)?.get(sender) || 0;
    return Date.now() - ts < CHAT_WINDOW_MS;
  } catch (_) { return false; }
}
function _touchChatWindow(chatId, sender) {
  try {
    if (!_chatWindows.get(chatId)) _chatWindows.set(chatId, new Map());
    _chatWindows.get(chatId).set(sender, Date.now());
  } catch (_) {}
}
// /chatbot off mutes chatter in a group (slash commands still work).
function isChatbotMuted(db, chatId) {
  // AI conversation is group-only; direct messages are never auto-answered.
  // Groups remain opt-in and chat only after an admin runs /chatbot on.
  try {
    if (!chatId || !String(chatId).endsWith('@g.us')) return true;
    return !(db && db.groupSettings && db.groupSettings[chatId]
      && db.groupSettings[chatId].chatbot === true);
  } catch (_) { return true; }
}
// ── Batch-37: LID-aware address checks ──────────────────────────────
// In LID-mode groups, mentions/quotes arrive as the bot's @lid while
// sock.user.id is the PN — full-JID compare never matched, so bots
// ignored tags AND replies. Compare bare numbers against BOTH ids.
function sameBareUser(a, b) {
  if (!a || !b) return false;
  const ba = String(a).split(':')[0].split('@')[0];
  const bb = String(b).split(':')[0].split('@')[0];
  return !!ba && ba === bb;
}
function isBotMentioned(mentionedJids, botJid, botLid) {
  return (mentionedJids || []).some((j) => sameBareUser(j, botJid) || sameBareUser(j, botLid));
}
function isBotQuoted(quotedParticipant, botJid, botLid) {
  if (!quotedParticipant) return false;
  return sameBareUser(quotedParticipant, botJid) || sameBareUser(quotedParticipant, botLid);
}

// ── Background WebSocket Heartbeat & Auto-Healing Monitor ──────
// NOTE: this used to just DELETE dead sockets and log "auto-healing" while
// reconnecting nothing — every silently-dropped socket stayed dead until a
// process restart, which is the "ALL commands ignored, bot looks up" outage.
// Now a reaped socket is genuinely resurrected via _scheduleReconnect.
setInterval(() => {
  for (const [key, sock] of Object.entries(botSockets)) {
    if (!sock || !sock.ws) continue;
    const isClosed = sock.ws.readyState === 2 || sock.ws.readyState === 3; // CLOSING or CLOSED
    if (isClosed) {
      console.warn(`⚠️ AstraLink [${key}] detected silent dead WebSocket. Reaping + resurrecting…`);
      try { sock.end?.(undefined); } catch (e) {}
      delete botSockets[key];
      if (_loggedOut.has(key)) continue; // needs manual relink, not a loop
      const bp = _bootParams[key];
      if (!bp) continue; // never booted through connectBot — nothing to restore
      if (!_credsRegistered(bp.authDir, key)) continue; // pairing flow owns it
      const attempt = (reconnectAttempts[key] || 0) + 1;
      reconnectAttempts[key] = attempt;
      _scheduleReconnect(key, Math.min(30000, attempt * 2000 + 1000), 'heartbeat reap');
    }
  }
}, 25000);

function getPairingSession(personalityKey) {
  return pairingSessions[personalityKey] || null;
}

function listPairingSessions() {
  return { ...pairingSessions };
}

function formatPairingCode(code) {
  if (!code) return null;
  const raw = String(code).replace(/[^A-Za-z0-9]/g, '');
  if (raw.length === 8) return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  return String(code);
}

async function _firstLinkSetup(key, displayName, sock, jid, getDatabase, saveDatabase) {
  const db = typeof getDatabase === 'function' ? getDatabase() : null;
  if (!db || !sock || !jid) return;
  // z24: marker lives in its own table — db.linkedBots[key] is REBUILT by persistLinkedBot on every
  // reconnect, which wiped the marker and made bots re-send the contact card each time they reconnected.
  if (!db.botSetup) db.botSetup = {};
  const rec = db.botSetup[key] || (db.botSetup[key] = {});
  const bareJid = String(jid).split(':')[0].split('@')[0];
  const SETUP_VER = 'v3'; // v3 retries the owner DM if WhatsApp rejected it on the first link.
  if (rec.setupDoneFor === bareJid && rec.setupVer === SETUP_VER && rec.ownerNoticeFor === bareJid) return;
  rec.setupAttemptAt = Date.now();
  try { if (saveDatabase) saveDatabase(); } catch (e) {}
  await new Promise(r => setTimeout(r, 4000)); // let the socket settle
  const done = [];
  try { await sock.updateProfileName(displayName); done.push('name'); try { if (sock.user) sock.user.name = displayName; } catch (e) {} } catch (e) { console.warn(`[${key}] profile name:`, e.message); }
  try { await sock.updateProfilePicturePrivacy('all'); done.push('pfp-all'); } catch (e) { console.warn(`[${key}] pfp privacy:`, e.message); }
  try { await sock.updateReadReceiptsPrivacy('none'); done.push('read-receipts-off'); } catch (e) { console.warn(`[${key}] read receipts:`, e.message); }
  try { await sock.updateLastSeenPrivacy('all'); } catch (e) {}
  // Owner + co-owner: remember them as trusted contacts on this bot and DM a confirmation + contact card.
  const owners = []; try { owners.push(...Perms.getBotOwners(db)); } catch (e) {}
  const pn = `${bareJid.replace(/[^0-9]/g, '')}`;
  const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${displayName} ✦ 𝐀𝐬𝐭𝐫𝐚™\nORG:✦ 𝐀𝐬𝐭𝐫𝐚™;\nTEL;type=CELL;type=VOICE;waid=${pn}:+${pn}\nEND:VCARD`;
  if (!db.botContacts) db.botContacts = {}; db.botContacts[key] = { owners: owners.slice(), savedAt: Date.now() };
  const seen = new Set(); let notified = 0;
  for (const o of owners) {
    const to = String(o || ''); if (/@lid$/i.test(to)) continue; // phone JIDs only — LID duplicates the same person
    const b = to.split('@')[0].split(':')[0]; if (!b || seen.has(b)) continue; seen.add(b);
    const target = to.includes('@') ? to : `${to}@s.whatsapp.net`;
    try {
      await sock.sendMessage(target, { text: `🔗 *${displayName} is linked and online.*\n📱 Number: +${pn}\n⚙️ Setup: ${done.length ? done.join(' · ') : 'profile tweaks pending'}\n\nA contact card follows; save it to your address book so you can identify this bot.` });
      notified++;
      try { await sock.sendMessage(target, { contacts: { displayName: `${displayName} ✦ 𝐀𝐬𝐭𝐫𝐚™`, contacts: [{ vcard }] } }); } catch (e) { console.warn(`[${key}] contact card delivery failed:`, e.message); }
    } catch (e) { console.warn(`[${key}] owner link DM failed:`, e.message); }
  }
  if (notified > 0) {
    rec.setupDoneFor = bareJid; rec.setupVer = SETUP_VER; rec.setupAt = Date.now(); rec.ownerNoticeFor = bareJid; rec.ownerNoticeAt = Date.now();
    try { if (saveDatabase) saveDatabase(); } catch (e) {}
  }
  console.log(`🪪 [${key}] first-link setup: ${done.join(', ') || 'profile tweaks pending'}; owner DM delivered to ${notified}/${seen.size}`);
}
function persistLinkedBot(getDatabase, saveDatabase, personalityKey, sock, phoneNumber) {
  try {
    const db = getDatabase?.();
    if (!db) return;
    if (!db.linkedBots) db.linkedBots = {};
    const jid = sock?.user?.id || null;
    db.linkedBots[personalityKey] = {
      jid,
      phone: phoneNumber || null,
      linkedAt: Date.now(),
    };
    if (jid) {
      try { PersonalityManager.registerLinkedNumber(jid, personalityKey); } catch (e) {}
      const bare = jid.split(':')[0];
      if (bare && bare !== jid) {
        try { PersonalityManager.registerLinkedNumber(bare, personalityKey); } catch (e) {}
      }
    }
    saveDatabase?.();
  } catch (e) {
    console.error('persistLinkedBot error:', e.message);
  }
}

// ── PERSISTENT AUTH BACKUP (disk-based; Push #23) ─────────────────────
// History: backups used to be base64-embedded into database.authBackups
// (Mongo mirror). Baileys auth folders accumulate thousands of pre-key /
// session files, so the game DB ballooned past MongoDB's 16MB single-doc
// limit and EVERY save failed — the exact wipe vector. /data is a
// persistent volume now, so backups live on DISK next to the auth dir and
// never touch the game database.
const _authBackupAt = {}; // personalityKey -> last disk-backup timestamp
const AUTH_BACKUP_MIN_MS = 60 * 1000; // creds.update is hot — 1 backup/min max
function _authBackupDir(authDir) {
  return path.join(authDir, '..', 'auth-backups');
}
function _authBackupFile(authDir, personalityKey) {
  return path.join(_authBackupDir(authDir), personalityKey + '.json');
}
function backupAuthToDisk(personalityKey, authDir, opts = {}) {
  try {
    const now = Date.now();
    if (!opts.force && _authBackupAt[personalityKey] && (now - _authBackupAt[personalityKey]) < AUTH_BACKUP_MIN_MS) return;
    const botAuthDir = path.join(authDir, personalityKey);
    if (!fs.existsSync(botAuthDir)) return;
    const files = {};
    (function walk(dir, base) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        const rel = path.join(base, e.name);
        if (e.isDirectory()) walk(full, rel);
        else {
          try { files[rel] = fs.readFileSync(full).toString('base64'); } catch {}
        }
      }
    })(botAuthDir, '.');
    if (Object.keys(files).length === 0) return;
    fs.mkdirSync(_authBackupDir(authDir), { recursive: true });
    fs.writeFileSync(_authBackupFile(authDir, personalityKey), JSON.stringify({ files, updatedAt: now }));
    _authBackupAt[personalityKey] = now;
  } catch (e) {
    console.error('backupAuth error:', e.message);
  }
}
// Backwards-compatible alias (old 4-arg signature still accepted).
function backupAuthToDB(personalityKey, authDir) {
  return backupAuthToDisk(personalityKey, authDir);
}

function _restoreAuthFiles(botAuthDir, files) {
  let n = 0;
  fs.mkdirSync(botAuthDir, { recursive: true });
  for (const [rel, b64] of Object.entries(files || {})) {
    const full = path.join(botAuthDir, rel);
    try {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, Buffer.from(b64, 'base64'));
      n++;
    } catch {}
  }
  return n;
}
function restoreAuth(personalityKey, authDir, getDatabase) {
  try {
    const botAuthDir = path.join(authDir, personalityKey);
    // Push #99: a 0-byte / corrupt creds.json (crash mid-write) is MISSING, not present.
    if (SqliteAuth._readCredsFile(path.join(botAuthDir, 'creds.json'))) return false;
    try { if (SqliteAuth.isAvailable() && SqliteAuth.loadCreds(personalityKey)) return false; } catch (e) {}
    // 1) Disk backup (current scheme).
    try {
      const f = _authBackupFile(authDir, personalityKey);
      if (fs.existsSync(f)) {
        const b = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (b?.files && Object.keys(b.files).length > 0) {
          const n = _restoreAuthFiles(botAuthDir, b.files);
          console.log(`♻️  Restored auth for [${personalityKey}] from disk backup (${n} files)`);
          return true;
        }
      }
    } catch {}
    // 2) Legacy DB backup (one-time migration path for upgraders).
    try {
      const db = getDatabase?.();
      const backup = db?.authBackups?.[personalityKey];
      if (backup?.files && Object.keys(backup.files).length > 0) {
        const n = _restoreAuthFiles(botAuthDir, backup.files);
        console.log(`♻️  Restored auth for [${personalityKey}] from legacy DB backup (${n} files)`);
        return true;
      }
    } catch {}
    return false;
  } catch (e) {
    console.error('restoreAuth error:', e.message);
    return false;
  }
}
// Backwards-compatible alias.
const restoreAuthFromDB = restoreAuth;

async function startAstraLink(personalityKey, authDir, getDatabase, saveDatabase, options = {}) {
  const method = options.pairingMode === 'qr' ? 'qr' : 'code';
  const phoneNumber = (options.pairingPhone || '').replace(/[^0-9]/g, '');

  if (!PersonalityManager.getAllPersonalities().includes(personalityKey)) {
    return { success: false, error: `Unknown personality: ${personalityKey}` };
  }
  if (method === 'code' && (phoneNumber.length < 7 || phoneNumber.length > 15)) {
    return { success: false, error: 'Enter a valid WhatsApp number with country code' };
  }
  if (botSockets[personalityKey]?.user?.id && !options.pairingPhone && !options.forceRelink) {
    return { success: false, error: `${PersonalityManager.getDisplayName(personalityKey)} is already online.` };
  }

  // Push #55 — two bugs that made AstraLink QR codes "not work":
  //  (a) Every /api/qr poll that found no QR yet called startAstraLink again
  //      with forceRelink, which ENDED the socket that was mid-pairing and
  //      deleted its keys. The QR on screen belonged to a dead socket, so the
  //      scan never completed. A pairing already in flight is now reused.
  //  (b) end() left the old socket's listeners attached, so its close handler
  //      scheduled ANOTHER connectBot for the same personality. Two sockets on
  //      one number → WhatsApp kills the loser with 401 → the bot "unlinks
  //      itself", and the reconnect churn stalls every reply (this is the
  //      slowness). A superseded socket must ignore its own close event.
  const _ps = pairingSessions[personalityKey];
  const _inflight = _ps && ['starting', 'awaiting_qr', 'code_ready', 'connecting'].includes(_ps.status)
    && (Date.now() - (_ps.startedAt || 0)) < 5 * 60 * 1000;
  if (_inflight && !options.abandonSession) {
    return {
      success: true, reused: true, personality: personalityKey,
      method: _ps.method || method, hasQr: !!_ps.qr, hasCode: !!_ps.code, status: _ps.status,
    };
  }
  if (_startInflight.has(personalityKey)) {
    return { success: true, reused: true, personality: personalityKey, status: 'starting' };
  }
  _startInflight.add(personalityKey);
  try { setTimeout(() => _startInflight.delete(personalityKey), 10000).unref(); } catch (e) { _startInflight.delete(personalityKey); }
  // Push #74c: a fresh pairing CLEARS the logged-out flag. It was left set from
  // the unlink, so when the phone accepted the scan and WhatsApp sent 515
  // (restart required) the reconnect was refused ("never auto-reconnect a
  // logged-out key") — the phone waited, gave up, "Couldn't log in".
  _loggedOut.delete(personalityKey);
  _logout401s[personalityKey] = 0;
  _forbidden403[personalityKey] = 0; delete _relinkReason[personalityKey];
  reconnectAttempts[personalityKey] = 0;

  const botAuthDir = path.join(authDir, personalityKey);
  try {
    if (botSockets[personalityKey]) {
      // Push #55: drop the listeners FIRST so the dying socket cannot delete
      // or reconnect the replacement we are about to create.
      try { botSockets[personalityKey].ev?.removeAllListeners?.(); } catch (_) {}
      try { botSockets[personalityKey].end(undefined); } catch (_) {}
      delete botSockets[personalityKey];
    }
    // Push #57: release the outgoing session's device slot BEFORE its keys are
    // destroyed, otherwise the number accumulates orphaned linked devices (max 4)
    // and every future QR fails with "Couldn't log in".
    // Push #62: run it SEQUENTIALLY, capped, before the new pairing socket is
    // created. The old fire-and-forget version connected the old session in
    // PARALLEL with the new pairing — two live sessions for one number, and
    // WhatsApp kills the loser with 401. When the loser was the pairing socket,
    // the code being scanned died mid-scan ("Couldn't log in… scan again").
    // A number that is 403-blocked cannot complete a logout either, so skip
    // the wait for it and go straight to the (reported) blocked retry.
    try { await _releaseOldSlotBeforePairing(authDir, personalityKey); } catch (e) {}
    // Clear old un-registered session state so pre-keys match fresh pairing code
    if (fs.existsSync(botAuthDir)) fs.rmSync(botAuthDir, { recursive: true, force: true });
    _authWipe(personalityKey, 'fresh pairing');
    // Also clear persisted backups (disk + legacy DB) so fresh pairing starts clean
    try {
      const db = getDatabase?.();
      if (db?.authBackups?.[personalityKey]) {
        delete db.authBackups[personalityKey];
        saveDatabase?.();
      }
      const bf = _authBackupFile(authDir, personalityKey);
      if (fs.existsSync(bf)) fs.rmSync(bf, { force: true });
      delete _authBackupAt[personalityKey];
      console.log(`🧹 Cleared persisted backup for [${personalityKey}] (fresh AstraLink)`);
    } catch {}
  } catch (_) {}

  pairingSessions[personalityKey] = {
    status: 'starting',
    method,
    phoneNumber: phoneNumber || null,
    code: null,
    qr: null,
    qrDataUrl: null,
    error: null,
    jid: null,
    startedAt: Date.now(),
  };

  connectBot(personalityKey, authDir, getDatabase, saveDatabase, {
    ...options,
    pairingMode: method,
    pairingPhone: phoneNumber || null,
  }).catch((err) => {
    pairingSessions[personalityKey] = {
      ...(pairingSessions[personalityKey] || {}),
      status: 'error',
      error: err.message,
    };
  });

  return { success: true, method, personality: personalityKey };
}

function getSocket(personalityKey) {
  return botSockets[personalityKey] || null;
}

function getPendingSocket(personalityKey) {
  return botSockets[personalityKey] || null;
}

/**
 * The QR the AstraLink page should show, with its remaining life.
 * `valid` is the part that matters: a code that exists but has expired, or that
 * belongs to a socket which is no longer alive, must NOT be rendered as if it
 * were scannable — that is precisely what produces WhatsApp's "Couldn't log in"
 * dialog on every device at once.
 */
function getLatestQr(personalityKey) {
  const session = pairingSessions[personalityKey];
  const sock = botSockets[personalityKey];
  const connected = !!sock?.user?.id;
  if (!session) {
    return { qr: null, dataUri: null, seq: 0, ageMs: null, expiresIn: 0, valid: false, status: 'idle', connected, waiting: false, ttlMs: QR_VALID_MS };
  }
  const ageMs = session.qrAt ? Date.now() - session.qrAt : null;
  const expiresIn = ageMs === null ? 0 : Math.max(0, QR_VALID_MS - ageMs);
  const waiting = !connected && !!sock;
  return {
    qr: session.qr || null,
    dataUri: session.qrDataUrl || null,
    seq: session.qrSeq || 0,
    ageMs,
    expiresIn,
    valid: !!session.qr && isPlausibleQr(session.qr) && expiresIn > 0 && waiting,
    expired: !!session.qr && expiresIn <= 0,
    status: session.status || (connected ? 'connected' : 'idle'),
    connected,
    waiting,
    socketAlive: !!sock,
    error: session.error || null,
    blocked: session.blocked || null,
    ttlMs: QR_VALID_MS,
  };
}

/**
 * Push #57: free a WhatsApp device slot.
 *
 * WhatsApp allows a number only four linked devices. AstraLink's relink deleted
 * the local keys without telling WhatsApp, so every "Link" click left an orphan
 * session holding a slot; once they pile up, *no* QR can complete on *any*
 * phone and the error is the "Couldn't log in" dialog. Best-effort logout with
 * the saved creds, which is the only thing that releases them.
 */
async function revokeSessionDir(authDir, key, opts = {}) {
  const timeoutMs = Math.max(6000, Number(opts.timeoutMs) || 25000);
  const dir = path.join(authDir || '', String(key || ''));
  let registered = false;
  try {
    const creds = JSON.parse(fs.readFileSync(path.join(dir, 'creds.json'), 'utf8'));
    registered = !!(creds.registered || creds.me);
  } catch (e) {
    return { ok: false, reason: 'no registered session on disk — nothing to release' };
  }
  if (!registered) return { ok: false, reason: 'the saved session was never registered — it holds no device slot' };

  let sock = null;
  try {
    const logger = pino({ level: 'silent' });
    const { state } = await _authState(personalityKey, dir, authDir);
    const ver = { version: await getWaVersion() };
    sock = makeWASocket({
      logger,
      version: ver.version,
      browser: Browsers.macOS('Chrome'),
      auth: makeCacheableSignalKeyStore(state.creds, state.keys),
      printQRInTerminal: false,
    });
    let opened = false;
    sock.ev.on('connection.update', (u) => { if (u.connection === 'open') opened = true; });
    const waitUntil = Date.now() + Math.min(12000, timeoutMs);
    while (Date.now() < waitUntil && !opened) await new Promise(r => setTimeout(r, 250));
    if (!opened) {
      return { ok: false, reason: 'WhatsApp would not accept the saved session — unlink by hand: WhatsApp → Settings → Linked devices → log out everything' };
    }
    await Promise.race([
      sock.logout(),
      new Promise((_, rej) => { const t = setTimeout(() => rej(new Error('logout timed out')), timeoutMs); t.unref?.(); }),
    ]);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
    _authWipe(personalityKey, 'old slot released');
    return { ok: true, reason: 'logged the old session out on WhatsApp and cleared its local keys' };
  } catch (e) {
    return { ok: false, reason: `could not log the old session out: ${e.message}` };
  } finally {
    try { sock?.end?.(); } catch (e) {}
  }
}

async function _releaseOldSlotBeforePairing(authDir, personalityKey) {
  // Push #62: sequential, capped replacement of the old fire-and-forget
  // _revokeSnapshotAsync. Snapshot the creds, logout on the copy, and wait at
  // most CAP_MS — pairing must proceed whether the release succeeds or not.
  const CAP_MS = 12000;
  try {
    const dir = path.join(authDir, personalityKey);
    if (!fs.existsSync(path.join(dir, 'creds.json'))) return false;
    let registered = false;
    try {
      const c = JSON.parse(fs.readFileSync(path.join(dir, 'creds.json'), 'utf8'));
      registered = !!(c.registered || c.me?.id);
    } catch (e) {}
    if (!registered) return false;
    const snapRoot = path.join(authDir, '.revoke');
    const snap = path.join(snapRoot, `${personalityKey}-${Date.now()}`);
    fs.mkdirSync(snapRoot, { recursive: true });
    fs.cpSync(dir, snap, { recursive: true });
    const work = revokeSessionDir(snapRoot, path.basename(snap), { timeoutMs: CAP_MS })
      .then((r) => console.log(r.ok ? `🔌 AstraLink [${personalityKey}] released the old device slot (${r.reason})` : `ℹ️  AstraLink [${personalityKey}] old device slot not released: ${r.reason}`))
      .catch((e) => console.error(`AstraLink [${personalityKey}] slot release error:`, e.message));
    const cap = new Promise((res) => { const t = setTimeout(res, CAP_MS); if (t.unref) t.unref(); });
    await Promise.race([work, cap]);
    try { fs.rmSync(snap, { recursive: true, force: true }); } catch (e) {}
    return true;
  } catch (e) {
    console.error(`⚠️ AstraLink [${personalityKey}] could not stage the old session for logout:`, e.message);
    return false;
  }
}

function cleanJid(jid) {
  if (!jid || typeof jid !== 'string') return jid;
  const parts = jid.split('@');
  if (parts.length < 2) return jid;
  const bareUser = parts[0].split(':')[0];
  return `${bareUser}@${parts[1]}`;
}

function unwrapMessage(msg) {
  if (!msg || !msg.message) return null;
  let m = msg.message;
  while (m) {
    if (m.ephemeralMessage?.message) { m = m.ephemeralMessage.message; continue; }
    if (m.viewOnceMessage?.message) { m = m.viewOnceMessage.message; continue; }
    if (m.viewOnceMessageV2?.message) { m = m.viewOnceMessageV2.message; continue; }
    if (m.viewOnceMessageV2Extension?.message) { m = m.viewOnceMessageV2Extension.message; continue; }
    if (m.documentWithCaptionMessage?.message) { m = m.documentWithCaptionMessage.message; continue; }
    if (m.editedMessage?.message?.protocolMessage?.editedMessage) { m = m.editedMessage.message.protocolMessage.editedMessage; continue; }
    break;
  }
  return m;
}

function getAllSockets() {
  return { ...botSockets };
}

function _bootstrapDispatcher(personalityKey, chatId) {
  const active = PersonalityManager.getActiveBot(chatId);
  if (active && botSockets[active]?.user?.id) {
    return active === personalityKey;
  }

  const sockets = getAllSockets();
  const keys = Object.keys(sockets).filter(k => !!sockets[k]?.user?.id).sort();
  if (keys.length === 0) return false;

  // Deterministic SINGLE handler: first-online ONLY. (The old self-pick —
  // keys.includes(personalityKey) ? personalityKey : keys[0] — returned true
  // on EVERY socket, so every bot ran /switch, /bots, join notices, ...).
  if (keys[0] !== personalityKey) return false;
  try {
    PersonalityManager.activateBot(chatId, keys[0]);
  } catch (e) {}
  return true;
}

// Every known bot identity (PN id + LID + linked numbers), as bare numbers.
// Incoming senders arrive in EITHER form, so the sibling-bot guard must know both.
function _botBares() {
  const set = new Set();
  const add = (jid) => { if (jid) set.add(String(jid).split(':')[0].split('@')[0]); };
  for (const key of Object.keys(botSockets)) {
    const u = botSockets[key]?.user || {};
    add(u.id);
    add(u.lid);
  }
  try {
    for (const j of Object.keys(PersonalityManager.linkedNumbers || {})) add(j);
  } catch (e) {}
  return set;
}
function _isOwnBotNumber(bareNumber) {
  if (!bareNumber) return false;
  return _botBares().has(String(bareNumber).split(':')[0].split('@')[0]);
}

function getAnySocket() {
  const keys = Object.keys(botSockets).filter(k => !BotLane.isKilled(k)); // Push #97
  if (keys.length === 0) return null;
  return botSockets[keys[0]];
}

// Push #82: the full boot options (rpgCommandHandler, config, …) as index.js
// passes them. Bots started later via /link or the heartbeat used to get ONLY
// { pairingMode, forceRelink } → `options.rpgCommandHandler` was undefined →
// every command was silently skipped while AI chat still answered. That was
// the "mikasa/seraph chat but ignore /commands" bug.
let _bootOptionsFactory = null;
function setBootOptionsFactory(fn) { _bootOptionsFactory = typeof fn === 'function' ? fn : null; }
async function connectBot(personalityKey, authDir, getDatabase, saveDatabase, options = {}) {
  if (!(options && options.rpgCommandHandler) && _bootOptionsFactory) {
    try { options = { ...(_bootOptionsFactory(personalityKey) || {}), ...(options || {}) }; } catch (e) { console.error('bootOptionsFactory error:', e.message); }
  }
  // Remember how this key boots so the heartbeat can resurrect it.
  // Pairing intent is stripped: resurrection must never re-trigger pairing.
  try {
    const { pairingMode, pairingPhone, ...rest } = options || {};
    _bootParams[personalityKey] = { authDir, getDatabase, saveDatabase, options: rest };
  } catch (e) {}
  const botAuthDir = path.join(authDir, personalityKey);
  // Restore from backup if the volume/persistent FS lost auth files.
  // Push #50: take (or refuse) ownership of this session before touching it.
  const _weOwnAuth = _authLockAcquire(authDir, personalityKey);
  if (!_weOwnAuth) {
    console.warn(`⚠️ AstraLink [${personalityKey}] another live process already owns ${path.join(authDir, personalityKey)} — connecting in read-mostly mode: it will NOT clear or rewrite that session/backup. Finish the old process (deploy overlap) to take over cleanly.`);
  }
  try { restoreAuth(personalityKey, authDir, getDatabase); } catch {}
  fs.mkdirSync(botAuthDir, { recursive: true });

  const { state, saveCreds, source: _authSource } = await _authState(personalityKey, botAuthDir, authDir);
  if (_authSource && _authSource !== 'sqlite') console.log(`🗄️ AstraLink [${personalityKey}] auth loaded from ${_authSource}`);
  // Push #101 (anti-ban): an UNREGISTERED bot never opens a socket on its own. Before this, a logged-out bot
  // (Mikasa today) booted, asked WhatsApp for a fresh pairing ref every 20 s, timed out (408), reconnected and
  // did it again — hundreds of registration attempts per hour from one datacenter IP, around the clock.
  // Pairing happens ONLY while an owner is in /link (pairingMode set, or a live pairing session for this key).
  try {
    const _reg = !!(state && state.creds && (state.creds.registered || state.creds.me));
    const _ps = pairingSessions[personalityKey];
    const _pairingWanted = !!(options.pairingMode) || !!(_ps && ['starting', 'awaiting_qr', 'awaiting_code'].includes(_ps.status) && Date.now() - (_ps.startedAt || 0) < 15 * 60 * 1000);
    if (!_reg && !_pairingWanted) {
      const _k = `__unregNotice_${personalityKey}`; const now = Date.now();
      if (!global[_k] || now - global[_k] > 60 * 60 * 1000) { global[_k] = now; console.log(`📴 AstraLink [${personalityKey}] is NOT linked — parked (no pairing attempts). An owner can link it with /link ${personalityKey}`); }
      return null;
    }
  } catch (e) {}
  // Push #63: version lookup that cannot hang pairing (cached / 8s timeout /
  // bundled-version fallback) — see getWaVersion() above.
  const version = await getWaVersion();

  const displayName = PersonalityManager.getDisplayName(personalityKey);

  const pairingMode  = options.pairingMode || null;
  const pairingPhone = (options.pairingPhone || '').replace(/[^0-9]/g, '') || null;

  const keyStore = typeof makeCacheableSignalKeyStore === 'function'
    ? makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
    : state.keys;

  startStallSweeper();
  _socketGen[personalityKey] = (_socketGen[personalityKey] || 0) + 1;
  const _myGen = _socketGen[personalityKey];
  const sock = makeWASocket({
    version,
    // Push #62: rotate the pairing QR exactly at the TTL we present to the page.
    // Without this the first code lives 60s, the rest 20s, and the countdown
    // advertised dead codes as scannable.
    qrTimeout: QR_VALID_MS,
    logger: pino({ level: 'silent' }),
    auth: {
      creds: state.creds,
      keys: keyStore,
    },
    browser: Browsers.ubuntu('Chrome'), // Standard official signature required for WhatsApp pairing code verification
    syncFullHistory: false,
    markOnlineOnConnect: false,        // Avoid presence stanzas during pairing
    generateHighQualityLinkPreview: false,
    keepAliveIntervalMs: 15_000,      // 15s WebSocket keep-alive ping for stability
    connectTimeoutMs: 60_000,         // 60s handshake timeout
    defaultQueryTimeoutMs: 60_000,    // 60s query timeout for stanzas
    // Push #86: retryRequestDelayMs is awaited INSIDE Baileys' retry mutex, so
    // 3000ms meant one failed decrypt blocked all other retry receipts for 3s.
    // In a busy group under a Bad-MAC storm the queue never drained and the
    // automatic Signal-session recreation (which needs retry #2+) never ran →
    // hinata/mikasa stayed deaf with received:0 while sends still worked.
    retryRequestDelayMs: 250,         // Baileys default
    maxMsgRetryCount: 5,              // Retry stanzas up to 5 times
    enableAutoSessionRecreation: true, // rebuild the per-contact session on retry #2 (explicit)
    enableRecentMessageCache: true,    // required for the retry manager above
    getMessage: _getMessageForRetry, // Push #88h: real store — never resend an empty proto
    // Push #96h-z12: GROUP METADATA CACHE for sends. Without it Baileys fetches the full participant
    // list from WhatsApp on EVERY group message (sender-key distribution) — slow sends, "send timed
    // out after 20s", rate-overlimit. 5-min TTL, invalidated on participant changes.
    cachedGroupMetadata: async (jid) => _metaCached(personalityKey, jid),
    // Identity patch — plain text/media sends need no wrapping; interactive
    // sends are built + MD-patched explicitly inside utils/buttons.
    patchMessageBeforeSending: (msg) => msg,
  });
  try { const ST = require('../rpg/utils/SlowTask'); const _on = sock.ev.on.bind(sock.ev); sock.ev.on = (ev, fn) => _on(ev, ST.wrap(`${personalityKey} ev:${ev}`, fn)); } catch (e) {} // Push #96h-z13: time every Baileys event handler
  // Push #96h-z16: BOTS IGNORE EACH OTHER AT THE SIGNAL LAYER. Six bots in the same groups each decrypted every
  // other bot's announcements (gate strikes, raids, notices) — five useless decrypts per bot message, and when a
  // bot↔bot pairwise session desynced it was a permanent Bad-MAC storm (10-04: 189/246 failures from one peer).
  // Group stanzas whose participant is one of our own numbers/LIDs are ACKed and dropped BEFORE decryption.
  // DMs between bots still flow (the deaf-wake ping relies on them).
  try {
    const ws = sock.ws; const evName = 'CB:message';
    const orig = ws && typeof ws.listeners === 'function' ? ws.listeners(evName) : [];
    if (orig.length) {
      ws.removeAllListeners(evName);
      let dropped = 0, lastLog = 0;
      ws.on(evName, (node) => {
        try {
          const a = (node && node.attrs) || {};
          const from = String(a.from || '');
          if (from.endsWith('@g.us')) {
            const p = String(a.participant || a.participant_pn || a.participant_lid || '');
            const bare = p.split(':')[0].split('@')[0];
            const alt = String(a.participant_pn || a.participant_lid || '').split(':')[0].split('@')[0];
            if ((bare && _isOwnBotNumber(bare)) || (alt && _isOwnBotNumber(alt))) {
              dropped++;
              try { const ack = { tag: 'ack', attrs: { id: a.id, to: from, class: 'message' } }; if (a.participant) ack.attrs.participant = a.participant; if (a.recipient) ack.attrs.recipient = a.recipient; if (a.type) ack.attrs.type = a.type; const me = sock.authState?.creds?.me?.id; if (me) ack.attrs.from = me; Promise.resolve(sock.sendNode(ack)).catch(() => {}); } catch (e) {}
              const now = Date.now(); if (now - lastLog > 10 * 60 * 1000) { lastLog = now; console.log(`🤐 [${personalityKey}] ignoring sibling-bot group traffic at the Signal layer (${dropped} so far)`); }
              return;
            }
          }
        } catch (e) {}
        for (const fn of orig) { try { fn(node); } catch (e) {} }
      });
    } else console.warn(`⚠️ [${personalityKey}] no ${evName} listener to wrap — sibling filter inactive`);
  } catch (e) { console.warn(`⚠️ [${personalityKey}] sibling filter failed: ${e.message}`); }

  // ── Send wrapper: empty-guard + own-send registry ────────────────
  // Any text/caption payload that is empty (and carries no media or other
  // functional keys like delete/react/poll) is dropped + logged instead of
  // being sent as a blank message. Every successful send is ALSO recorded
  // so sibling sockets never process our own messages as user chat.
  try {
    const _rawSend = sock.sendMessage.bind(sock);
    sock.sendMessage = async (jid, content = {}, options = {}) => {
      if (BotLane.isKilled(personalityKey)) return null; // Push #97: a killed bot never speaks
      try {
        const c = content || {};
        const keys = Object.keys(c);
        const _bufLen = (v) => {
          if (!v) return -1;
          if (typeof Buffer !== 'undefined' && Buffer.isBuffer(v)) return v.length;
          if (typeof Uint8Array !== 'undefined' && v instanceof Uint8Array) return v.length;
          return -1;
        };
        const _mediaVals = [c.image, c.video, c.audio, c.document, c.sticker, c.ptv];
        const hasMedia = _mediaVals.some((v) => !!v && _bufLen(v) !== 0);
        const hasEmptyMedia = _mediaVals.some((v) => !!v && _bufLen(v) === 0);
        // Envelope-only keys: content carrying ONLY these + blank text can
        // only render as an empty bubble. NOTE 'edit' is deliberately here —
        // an edit with empty text blanks the target message instead of being
        // caught. True functional keys (delete/react/poll/...) still pass.
        const functional = keys.some((k) => !['text', 'caption', 'conversation', 'mentions', 'footer', 'mimetype', 'edit', 'viewOnce', 'contextInfo', 'forwardingScore', 'isForwarded', 'ephemeralExpiration', 'disappearingMessagesInChat'].includes(k));
        // Hollow rich payloads (empty vcard / poll / location) also render blank.
        let hollow = false;
        if (c.contacts) {
          const _cl = (c.contacts && c.contacts.contacts) || [];
          hollow = !_cl.length || _cl.every((x) => !String((x && x.vcard) || '').trim());
        } else if (c.poll) {
          hollow = !String(c.poll.name || '').trim() || !((c.poll.values || []).filter((v) => String(v).trim()).length);
        } else if (c.location) {
          hollow = c.location.degreesLatitude == null || c.location.degreesLongitude == null;
        }
        // Zero-width/format chars are invisible — strip before the blank check.
        const _vis = (s) => String(s ?? '').replace(/[\u200b-\u200f\u2060-\u206f\ufeff\u061c]/g, '').trim();
        // Push #87: a text-only message must contain at least ONE letter or digit
        // (any script). Punctuation/emoji/frame-only bubbles are blocked too.
        const _hasLetter = (s) => /[\p{L}\p{N}]/u.test(_vis(s));
        if (hasEmptyMedia || hollow || (!hasMedia && !functional && !_hasLetter(c.text ?? c.caption ?? c.conversation ?? ''))) {
          console.error(`🚫 [${personalityKey}] blocked EMPTY send to ${jid} (empty text/caption, no media)`);
          return null;
        }
      } catch (e) {}
      // Push #74: a NON-ACTIVE bot must never post in a group that has its
      // own bot. Redirect to the group's bot (or a usable bot that is present)
      // — the message still lands, just from the right personality.
      try {
        if (String(jid || '').endsWith('@g.us') && !(options && options.asSelf) && !(content && (content.delete || content.react))) {
          let act = PersonalityManager.getActiveBot(jid);
          // Push #96h-t: the mapped bot stopped hearing this group while we still do → it left; hand the group over.
          try { const mine = PersonalityManager.lastSeenIn(jid, personalityKey), theirs = PersonalityManager.lastSeenIn(jid, act); if (act && act !== personalityKey && mine && theirs && (mine - theirs) > PersonalityManager.STALE_PRESENCE_MS) { PersonalityManager.markAbsent(jid, act); act = PersonalityManager.handoff(jid, act, isBotUsable); } } catch (e) {}
          if (act && act !== personalityKey && isBotUsable(act) && botSockets[act]) {
            return await botSockets[act].sendMessage(jid, content, options);
          }
          if (!act) {
            let present = [];
            try { present = (PersonalityManager.getPresentBots(jid) || []); } catch (e) {}
            if (present.length && !present.includes(personalityKey)) {
              const alt = present.filter(isBotUsable).sort()[0];
              if (alt && botSockets[alt]) return await botSockets[alt].sendMessage(jid, content, options);
            }
          }
        }
      } catch (e) {}
      // Push #96h: SERF IRON WALL at the socket level. A DM to a registered
      // hunter who has a serf may ONLY leave through that serf's socket —
      // whatever code path produced it (box buttons, domain prompts, wages…).
      // Replies to a DM the hunter started (options.quoted) stay with the bot
      // they are talking to; owners/mods are exempt as in safeSendDM.
      try {
        const _j = String(jid || '');
        // Push #101b: a `quoted` reply only bypasses the wall when the quoted message really came from THIS DM chat
        // (the hunter is talking to this bot). Group commands that DM their result with { quoted: groupMsg } used to slip through.
        const _qFromHere = !!(options && options.quoted && String(options.quoted.key?.remoteJid || '') === _j);
        const _isDm = (_j.endsWith('@s.whatsapp.net') || _j.endsWith('@lid')) && !(options && options.asSelf) && !_qFromHere && !(content && (content.delete || content.react));
        if (_isDm) {
          const _db = typeof getDatabase === 'function' ? getDatabase() : null;
          const _r = dmRoute(_j, personalityKey, _db);
          if (!_r.ok) {
            if (_r.reason === 'serf-offline') { console.error(`🧱 [${personalityKey}] DM to ${_j} dropped — serf ${_r.key} offline (iron wall)`); return null; }
            console.error(`🧱 [${personalityKey}] DM to ${_j} dropped — hunter has no serf (iron wall; /setserf)`); return null;
          }
          if (_r.key && _r.key !== personalityKey && _r.sock) return await _r.sock.sendMessage(jid, content, { ...(options || {}), asSelf: true });
        }
      } catch (e) {}
      if (options && options.asSelf) { options = { ...options }; delete options.asSelf; }
      // Push #102e: NEVER answer a message that is more than 10 minutes old (replies to long-deleted commands).
      try {
        const q = options && options.quoted;
        if (q && q.messageTimestamp != null && !q.key?.fromMe) {
          const r = q.messageTimestamp; const n = (r && typeof r === 'object') ? (typeof r.toNumber === 'function' ? r.toNumber() : Number(r.low || 0)) : Number(r) || 0;
          const ts = n > 1e12 ? n : n * 1000;
          if (ts > 1.7e12 && Date.now() - ts > REPLY_MAX_AGE_MS) { console.log(`🕰️ [${personalityKey}] reply dropped — the message it answers is ${Math.round((Date.now() - ts) / 60000)} min old`); return null; }
        }
      } catch (e) {}
      // Push #96h-c: MULTI-MESSAGE blocks. Any text carrying the invisible break
      // (U+2063 — Domain Expansion name / description / effect) is sent as
      // separate messages, in order, wherever in the bot it was produced.
      try {
        if (content && typeof content.text === 'string' && content.text.includes('\u2063')) {
          const _parts = content.text.split('\u2063').map(t => t.replace(/^\n+|\n+$/g, '')).filter(Boolean);
          if (_parts.length > 1) {
            let _last = null;
            for (let i = 0; i < _parts.length; i++) _last = await sock.sendMessage(jid, { ...content, text: _parts[i] }, i === 0 ? { ...(options || {}), asSelf: true } : { asSelf: true });
            return _last;
          }
          content = { ...content, text: _parts[0] || content.text.replace(/\u2063/g, '') };
        }
      } catch (e) {}
      let _res;
      // Push #74: WhatsApp rate-overlimit is handled HERE, once, for every
      // send in the bot: back off and retry (1.5s → 3s → 6s → 12s); if it still
      // will not go, resolve SILENTLY — nothing about it ever reaches a chat.
      const _isRate = (e) => /rate-overlimit|overlimit|429/i.test(String(e && e.message || e || ''));
      const _delays = [2000, 4000, 8000, 16000, 30000];
      // Push #88g: a socket that JUST opened must settle before its first group
      // send — sender-key distribution right at open is what produced empty
      // bubbles after /restart. Wait (never drop) until 4s past `open`.
      try {
        if (String(jid || '').endsWith('@g.us')) {
          const _openAt = sock._openAt || 0;
          const _since = Date.now() - _openAt;
          if (_openAt && _since < 4000) await new Promise(r => setTimeout(r, 4000 - _since));
        }
      } catch (e) {}
      for (let _i = 0; ; _i++) {
        try {
          try { await _pace(personalityKey, jid); } catch (e) {}
          // Push #92c: a send on a dying socket used to hang for Baileys' full
          // 60 s query timeout — and the player's whole command queue behind it.
          // Text/functional sends now give up after SEND_TIMEOUT_MS (media 60 s).
          {
            const c = content || {};
            const isMedia = !!(c.image || c.video || c.audio || c.document || c.sticker || c.ptv);
            const lim = isMedia ? 60_000 : SEND_TIMEOUT_MS;
            let _tm; const _p = _rawSend(jid, content, options);
            _res = await Promise.race([_p, new Promise((_, rej) => { _tm = setTimeout(() => rej(new Error(`send timed out after ${lim / 1000}s`)), lim); })]).finally(() => clearTimeout(_tm));
            _p.catch(() => {});
          }
          try { markSendResult(personalityKey, true); } catch (e) {}
          break;
        } catch (e) {
          if (_isRate(e)) {
            if (_i < _delays.length) { await new Promise(r => setTimeout(r, _delays[_i])); continue; }
            console.warn(`⏳ [${personalityKey}] rate-overlimit persisted → dropped one send to ${jid} silently`);
            return { key: { remoteJid: jid, id: null, fromMe: true }, rateDropped: true };
          }
          // A failing send is the only reliable proof a "connected" bot is mute.
          try { markSendResult(personalityKey, false, e); } catch (__) {}
          throw e;
        }
      }
      try { _recordSentId(_res?.key?.id); } catch (e) {}
      try { if (_res?.key?.id && _res.message) _rememberSentProto(_res.key.id, _res.message); } catch (e) {}
      // Push #88: post-send proto audit — if what Baileys actually built has
      // no renderable content, say so loudly in the log (the pre-send guard
      // above should make this impossible; this proves it).
      try {
        const c = content || {};
        const kind = c.text != null ? 'text' : c.image ? 'image' : c.sticker ? 'sticker' : c.audio ? 'audio' : c.video ? 'video' : c.document ? 'document' : c.react ? 'react' : c.delete ? 'delete' : c.edit ? 'edit' : c.poll ? 'poll' : Object.keys(c)[0] || '?';
        let status = _res && _res.rateDropped ? 'dropped' : 'ok';
        if (_res && _res.message) { const v = inspectOutgoing(_res.message); if (v && !v.ok) { status = `SENT-BLANK:${v.reason}`; console.error(`⚠️ [${personalityKey}] sent a message with NO renderable content to ${jid} kind=${kind} keys=${v.keys}`); } }
        _logSend(personalityKey, jid, kind, status, c.text ?? c.caption ?? '');
      } catch (e) {}
      return _res;
    };
  } catch (e) {}

  // ── Push #88: WIRE-LEVEL empty guard + send log ────────────────────
  // Every send (sendMessage, interactive relays, edits, whatever path) ends
  // in sock.relayMessage with the final proto. Inspect THAT: unwrap the
  // containers, find the renderable payload, and refuse anything that would
  // paint a bubble with no letter/digit in it — or a bubble of a type no
  // phone can render. Every accepted send is logged to a ring buffer
  // (/api/sends) so a blank bubble can always be traced to its origin.
  try {
    const _rawRelay = sock.relayMessage.bind(sock);
    sock.relayMessage = async (jid, message, options = {}) => {
      let verdict = null;
      try { verdict = inspectOutgoing(message); } catch (e) { verdict = null; }
      if (verdict && !verdict.ok) {
        console.error(`🚫 [${personalityKey}] blocked ${verdict.reason} send to ${jid} (${verdict.kind}) keys=${verdict.keys}`);
        _logSend(personalityKey, jid, verdict.kind, `BLOCKED:${verdict.reason}`, verdict.preview);
        return { key: { remoteJid: jid, id: null, fromMe: true }, blocked: true, reason: verdict.reason };
      }
      const r = await _rawRelay(jid, message, options);
      try { const _id = (options && options.messageId) || (typeof r === 'string' ? r : r?.key?.id || r?.id); if (_id) { _rememberSentProto(_id, message); _recordSentId(_id); } } catch (e) {}
      try { _logSend(personalityKey, jid, (verdict && verdict.kind) || '?', 'ok', (verdict && verdict.preview) || ''); } catch (e) {}
      return r;
    };
  } catch (e) {}

  let pairingCodeRequested = false;

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      // Push #57: stamp the code so the page can refuse to show a dead one, and
      // keep the pairing socket alive. Push #62: Baileys now rotates a fresh ref
      // every QR_VALID_MS (default 20s, via the qrTimeout option), which is what
      // keeps the picture scannable — and matches the page's countdown.
      if (!isPlausibleQr(qr)) {
        console.error(`⚠️ AstraLink [${displayName}] received a malformed QR (len ${String(qr).length}) — ignoring it instead of rendering an unscannable box`);
      } else {
      pairingSessions[personalityKey] = {
        ...(pairingSessions[personalityKey] || {}),
        status: pairingMode === 'code' ? 'awaiting_code' : 'awaiting_qr',
        method: pairingMode || 'qr',
        qr,
        qrAt: Date.now(),
        qrSeq: ++_qrSeq,
        startedAt: pairingSessions[personalityKey]?.startedAt || Date.now(),
      };

      try {
        // Pure black on pure white: a tinted background (it used to be #7CFFD0)
        // costs contrast, and low-contrast QRs are a classic cause of a phone
        // "reading" the code and then rejecting it.
        pairingSessions[personalityKey].qrDataUrl = await QRCode.toDataURL(qr, {
          width: 420,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: { dark: '#000000', light: '#ffffff' },
        });
      } catch (e) {
        console.error('QR encode error:', e.message);
      }

      // Push #64: the AstraLink web page is RETIRED — pairing QRs print in the
      // CONSOLE now (pm2 logs / Oracle terminal). The code rotates every
      // QR_VALID_MS, so make it unmistakable which one to scan.
      try {
        const termQr = await QRCode.toString(qr, { type: 'terminal', small: true, margin: 2 });
        console.log(`\n🔗 AstraLink [${displayName}] — PAIRING QR (screenshot this, then scan it with the bot's phone):\n   ⏱ a fresh one prints every ${Math.round(QR_VALID_MS / 1000)}s — ALWAYS scan the NEWEST one:\n${termQr}\n`);
      } catch (e) { console.error('Terminal QR render error:', e.message); }
      try { _pushQrToSubscribers(personalityKey, qr, pairingSessions[personalityKey].qrSeq).catch(() => {}); } catch (e) {}
      }

      if (pairingMode === 'code' && pairingPhone && !pairingCodeRequested && !sock.authState.creds.registered) {
        pairingCodeRequested = true;
        try {
          // Allow 3s for WebSocket key exchange to complete before issuing pairing code request
          await new Promise(r => setTimeout(r, 3000));
          console.log(`\n🛰️  AstraLink [${displayName}] requesting pairing code for +${pairingPhone}…`);
          const code = await sock.requestPairingCode(pairingPhone);
          const formatted = formatPairingCode(code);
          console.log(`✅ AstraLink [${displayName}] Pairing Code Generated: ${formatted}`);
          pairingSessions[personalityKey] = {
            ...pairingSessions[personalityKey],
            status: 'code_ready',
            method: 'code',
            phoneNumber: pairingPhone,
            code: formatted,
            error: null,
          };
        } catch (err) {
          pairingCodeRequested = false;
          console.error(`❌ AstraLink [${displayName}] Pairing code error:`, err.message);
          pairingSessions[personalityKey] = {
            ...(pairingSessions[personalityKey] || {}),
            status: 'error',
            error: err.message || 'Failed to issue pairing code',
          };
        }
      }
    }

    if (connection === 'close') {
      // Push #55: this event may belong to a socket we already replaced
      // (startAstraLink / a relink / /restart). Reacting to it used to delete
      // the CURRENT socket and schedule a second connect for the same number.
      if (_socketGen[personalityKey] !== _myGen) {
        console.log(`🧟 AstraLink [${displayName}] ignored a close event from a superseded socket (gen ${_myGen} vs live ${_socketGen[personalityKey]})`);
        try { sock.ev.removeAllListeners(); } catch (e) {}
        return;
      }
      const code = lastDisconnect?.error?.output?.statusCode;
      const isLoggedOut = code === DisconnectReason.loggedOut || code === 401;
      const restartRequired = code === DisconnectReason.restartRequired || code === 515;
      if (botSockets[personalityKey] === sock) delete botSockets[personalityKey];

      let credsRegistered = _credsRegistered(authDir, personalityKey);

      if (!isLoggedOut && code === 403) {
        _forbidden403[personalityKey] = (_forbidden403[personalityKey] || 0) + 1;
        if (_forbidden403[personalityKey] >= FORBIDDEN_MAX && !(pairingSessions[personalityKey] || {}).status?.match(/awaiting_qr|starting/)) {
          console.error(`🚫 AstraLink [${displayName}] refused by WhatsApp ${_forbidden403[personalityKey]}× in a row (403) — parked until /link ${personalityKey}`);
          _loggedOut.add(personalityKey); _relinkReason[personalityKey] = '403';
          reconnectAttempts[personalityKey] = 0; delete botSockets[personalityKey];
          if (hostBotKey === personalityKey) hostBotKey = null;
          _notifyOwnersNeedsRelink(personalityKey, displayName, `WhatsApp refused this number ${_forbidden403[personalityKey]} times in a row (code 403 = forbidden).`, getDatabase);
          return;
        }
      } else if (!isLoggedOut) { _forbidden403[personalityKey] = 0; }
      if (!isLoggedOut) {
        const attempt = (reconnectAttempts[personalityKey] || 0) + 1;
        reconnectAttempts[personalityKey] = attempt;
        const policy = reconnectPolicy({ code, attempt, restartRequired });
        const backoffMs = policy.backoffMs;

        if ((pairingSessions[personalityKey] || {}).status === 'blocked') {
          delete pairingSessions[personalityKey].blocked;
          pairingSessions[personalityKey].status = 'connecting';
        }
        console.log(`📡 AstraLink [${displayName}] connection closed (code ${code || 'unknown'}). Reconnecting in ${policy.backoffLabel} (attempt #${attempt})…`);
        // Push #74b: people watching the QR in a DM must know the scanned code
        // just died (this is WhatsApp's "connection error" moment) and that a
        // fresh one follows — otherwise they keep scanning a dead image.
        try {
          const ps = pairingSessions[personalityKey];
          if (ps && ['awaiting_qr', 'starting'].includes(ps.status) && _qrSubscribers[personalityKey]?.length) {
            const why = restartRequired ? 'scan accepted — finishing the handshake' : `pairing socket dropped (code ${code || 'unknown'})`;
            for (const sub of _qrSubscribers[personalityKey]) {
              const sk = botSockets[sub.sockKey]?.user?.id ? botSockets[sub.sockKey] : botSockets[getFirstUsableSocketKey()];
              if (sk) sk.sendMessage(sub.jid, { text: restartRequired ? `⏳ ${displayName}: ${why}…` : `⚠️ ${displayName}: ${why}. Ignore the last QR — a new one arrives in a moment (or /stoplink).` }, { asSelf: true }).catch(() => {});
            }
          }
        } catch (e) {}

        const nextOpts = (credsRegistered || fs.existsSync(path.join(botAuthDir, 'creds.json')))
          ? { ...options, pairingMode: null, pairingPhone: null }
          : options;

        if (restartRequired) { _loggedOut.delete(personalityKey); _logout401s[personalityKey] = 0; }
        _scheduleReconnect(personalityKey, backoffMs, `close code ${code || 'unknown'}`);
      } else {
        // Push #50: a 401 alone is NOT proof of a real unlink. It is also what
        // WhatsApp sends to the *losing* socket when two processes hold the same
        // session (a redeploy overlap), and acting on it used to delete both the
        // session and its backup. So: need creds to actually say "not
        // registered", or a repeated 401 on a fresh connect — and only the lock
        // holder may touch credentials at all.
        _logout401s[personalityKey] = (_logout401s[personalityKey] || 0) + 1;
        const seen = _logout401s[personalityKey];
        const credsSayRegistered = credsRegistered;
        const weOwn = _authLockOwned(personalityKey);
        const proven = !credsSayRegistered && !_restoreAuthAvailable(authDir, personalityKey);
        const giveUp = weOwn && (proven || seen >= 2);

        if (!giveUp) {
          console.log(`🩹 AstraLink [${displayName}] got code ${code} (401/loggedOut) but creds still say registered (401 #${seen})${weOwn ? '' : ' and another process owns this session'} — NOT clearing the session. Reconnecting with the existing creds instead of forcing a re-pair.`);
          try {
            const db = getDatabase?.();
            if (db && !db.linkedBots?.[personalityKey] && credsSayRegistered) { /* keep the link record */ }
          } catch (e) {}
          _scheduleReconnect(personalityKey, Math.min(15000, seen * 3000 + 2000), `401 #${seen} (unverified logout)`);
          return;
        }

        console.log(`❌ AstraLink [${displayName}] logged out (code ${code}, creds not registered). Session quarantined for recovery — relink from AstraLink when ready.`);
        _loggedOut.add(personalityKey);
        reconnectAttempts[personalityKey] = 0;
        _logout401s[personalityKey] = 0;
        delete botSockets[personalityKey];
        if (hostBotKey === personalityKey) {
          hostBotKey = null;
        }

        // Preserve first, clear second — and the backups are kept, not deleted.
        const q = _authQuarantine(authDir, personalityKey, `close code ${code}`);
        if (q) console.log(`🗄️ AstraLink [${displayName}] session archived: ${q}`);
        try {
          if (fs.existsSync(botAuthDir)) {
            fs.rmSync(botAuthDir, { recursive: true, force: true });
            console.log(`🧹 Cleared logged-out session directory for [${displayName}] (${botAuthDir})`);
          }
          _authWipe(personalityKey, 'logged out');
        } catch (e) {
          console.error(`⚠️ Could not purge auth dir for [${displayName}]:`, e.message);
        }

        try {
          const db = getDatabase?.();
          if (db) {
            if (db.linkedBots?.[personalityKey]) delete db.linkedBots[personalityKey];
            // Push #50: db.authBackups[key] is DELIBERATELY KEPT. Deleting it was
            // what made an accidental/contested 401 unrecoverable.
            if (db.botActive) {
              for (const [cid, pKey] of Object.entries(db.botActive)) {
                if (pKey === personalityKey) delete db.botActive[cid];
              }
            }
            saveDatabase?.();
          }
        } catch (_) {}
      }
    } else if (connection === 'open') {
      sock._openAt = Date.now(); // Push #88g: settle-window anchor for the first group sends
      try { _notifyLinkSubscribers(personalityKey, `✅ *${displayName}* is linked and online!`); } catch (e) {}
      // Retry confirmed primary-owner departures after each reconnect and at
      // intervals. Persistent markers also block main-group auto-join.
      const _ownerDepartureRetry = setInterval(() => {
        if (botSockets[personalityKey] !== sock) { clearInterval(_ownerDepartureRetry); return; }
        try { require('../rpg/utils/OwnerDeparture').reconcile(sock, getDatabase(), personalityKey, saveDatabase)
          .then(r => { if (r.error || r.failed?.length) console.warn(`[OwnerDeparture] ${personalityKey} retry incomplete`, r.error || r.failed); })
          .catch(e => console.warn(`[OwnerDeparture] ${personalityKey}:`, e.message)); } catch (e) {}
      }, 60000);
      if (_ownerDepartureRetry.unref) _ownerDepartureRetry.unref();
      setTimeout(() => { try { if (botSockets[personalityKey] === sock) require('../rpg/utils/OwnerDeparture').reconcile(sock, getDatabase(), personalityKey, saveDatabase).catch(() => {}); } catch (e) {} }, 12000);
      // Every bot independently scans its actual memberships at startup and
      // hourly, including groups whose departure events were missed offline.
      const _ownerPresenceScan = setInterval(() => {
        if (botSockets[personalityKey] !== sock) { clearInterval(_ownerPresenceScan); return; }
        try { require('../rpg/utils/OwnerDeparture').scan(sock, getDatabase(), personalityKey, saveDatabase)
          .then(r => { if (r.error) console.warn(`[OwnerPresence] ${personalityKey}:`, r.error); })
          .catch(e => console.warn(`[OwnerPresence] ${personalityKey}:`, e.message)); } catch (e) {}
      }, 60 * 60 * 1000);
      if (_ownerPresenceScan.unref) _ownerPresenceScan.unref();
      setTimeout(() => { try { if (botSockets[personalityKey] === sock) require('../rpg/utils/OwnerDeparture').scan(sock, getDatabase(), personalityKey, saveDatabase).catch(() => {}); } catch (e) {} }, 25000);
      // Push #77/#79: auto-sweep of untracked groups is OPT-IN (db.groupGuardAuto).
      // Owner runs /gcsweep to preview + leave strays.
      setTimeout(() => {
        try {
          if (botSockets[personalityKey] !== sock) return;
          if (!getDatabase().groupGuardAuto) return;
          require('../rpg/utils/GroupGuard').sweep(sock, getDatabase(), personalityKey)
            .then((r) => { if (r && r.left && r.left.length) console.log(`[GroupGuard] ${personalityKey} left ${r.left.length} untracked group(s)`); })
            .catch(() => {});
        } catch (e) {}
      }, 20000);
      // Push #96h-z9: a freshly connected bot joins every --main group it is not in yet (45 s after open, so the session settles).
      setTimeout(() => {
        try {
          if (botSockets[personalityKey] !== sock) return;
          require('../rpg/utils/MainJoin').joinOneToMains(getDatabase(), sock, personalityKey, saveDatabase)
            .then((r) => { const j = (r || []).filter((x) => x.status === 'joined'); if (j.length) console.log(`[MainJoin] ${personalityKey} auto-joined ${j.length} main group(s): ${j.map((x) => x.group).join(', ')}`); try { const AN = require('../rpg/utils/AdminNotices'); for (const x of (r || [])) if (x.groupId) AN.promoteAllBots(getAllSockets(), x.groupId).catch(() => {}); } catch (e) {} })
            .catch(() => {});
        } catch (e) {}
      }, 45000);
      // Push #96h-z12: make sure WhatsApp holds fresh pre-keys for this device. When the disk was full the
      // pre-key uploads failed silently → peers could not build sessions → every inbound = Bad MAC / No session
      // (the "bot sends but never hears" state). Re-upload on every clean connect (cheap, idempotent).
      setTimeout(() => { try { if (botSockets[personalityKey] !== sock) return; const up = sock.uploadPreKeys || sock.uploadPreKeysToServerIfRequired; if (typeof up === 'function') Promise.resolve(up.call(sock)).then(() => console.log(`🔑 [${personalityKey}] pre-keys refreshed`)).catch(() => {}); } catch (e) {} }, 8000);
      reconnectAttempts[personalityKey] = 0; // Reset reconnect count on successful connection!
      _loggedOut.delete(personalityKey);
      _logout401s[personalityKey] = 0;        // a clean connect clears the 401 streak
      _forbidden403[personalityKey] = 0; delete _relinkReason[personalityKey]; delete _relinkNotifiedAt[personalityKey];
      _authLockTouch(authDir, personalityKey);
      // Push #50: presence keepalive. Without an explicit "available" the number
      // drifts to "last active a few hours ago" in every client's contact view,
      // which is the visible half of the "bot went dead" report. Cheap, and it
      // also refreshes the auth lock so a healthy bot is never mistaken for idle.
      try {
        if (sock && typeof sock.sendPresenceAvailable === 'function') {
          sock.sendPresenceAvailable().catch(() => {});
          if (!_presenceTimers[personalityKey]) {
            const t = setInterval(() => {
              try {
                if (botSockets[personalityKey] !== sock) { clearInterval(t); delete _presenceTimers[personalityKey]; return; }
                sock.sendPresenceAvailable().catch(() => {});
                _authLockTouch(authDir, personalityKey);
              } catch (e) { clearInterval(t); delete _presenceTimers[personalityKey]; }
            }, PRESENCE_INTERVAL_MS);
            if (t.unref) t.unref();
            _presenceTimers[personalityKey] = t;
          }
        }
      } catch (e) {}
      botSockets[personalityKey] = sock;
      const jid = sock.user?.id || null;

      if (!hostBotKey || !botSockets[hostBotKey] || !botSockets[hostBotKey]?.user?.id) {
        hostBotKey = personalityKey;
        console.log(`🌟 AstraLink Host assigned to live bot: [${displayName}]`);
      }

      pairingSessions[personalityKey] = {
        ...(pairingSessions[personalityKey] || {}),
        status: 'connected',
        jid,
        error: null,
        code: pairingSessions[personalityKey]?.code || null,
      };
      persistLinkedBot(getDatabase, saveDatabase, personalityKey, sock, pairingPhone);
      _lastOpenAt[personalityKey] = Date.now(); // Push #86: deaf detector grace period starts now
      try { backupAuthToDisk(personalityKey, authDir, { force: true }); } catch {}
      console.log(`✅ AstraLink [${displayName}] connection VERIFIED & ACTIVE! (JID: ${jid})`);
      setTimeout(() => { try { flushSerfOutbox(personalityKey, typeof getDatabase === 'function' ? getDatabase() : null); } catch (e) {} }, 8000);
      // Push #96h-z22: FIRST-LINK SETUP — a freshly linked number dresses itself: WhatsApp profile name = bot
      // name, profile photo visible to everyone, read receipts off; then the owner + co-owner get a link
      // confirmation DM with the bot's contact card. Runs once per linked jid (re-runs only after a re-link).
      try { _firstLinkSetup(personalityKey, displayName, sock, jid, getDatabase, saveDatabase).catch(() => {}); } catch (e) {}

      // Deliver pending restart completion notice if present in DB
      try {
        const db = getDatabase?.();
        if (db && db.pendingRestartNotice) {
          const { chatId, text } = db.pendingRestartNotice;
          delete db.pendingRestartNotice;
          if (saveDatabase) saveDatabase();
          setTimeout(() => {
            if (text && String(text).trim()) sock.sendMessage(chatId, { text }).catch(() => {}); // Push #28
          }, 1200);
        }
      } catch (e) {}
    }
  });

  sock.ev.on('creds.update', async (...args) => {
    try { await saveCreds(...args); } catch {}
    try { backupAuthToDisk(personalityKey, authDir); } catch {}
  });

  // Push #96h-z18: ONE place for "bot landed in a group" — fired by group-participants.update (someone added us)
  // AND groups.upsert (we were added/joined via link). Guard → thanks (EVERY time, deduped 60s) → sibling promotion.
  const _thanksAt = new Map();
  async function _onAddedHere(chatId, author) {
    try {
      const GG = require('../rpg/utils/GroupGuard'); const db = getDatabase();
      const OD = require('../rpg/utils/OwnerDeparture');
      // Fresh membership prevents bots staying after an add to an ownerless
      // group. If metadata is incomplete, do not infer absence or greet yet.
      let membership = author && OD.isPrimaryOwner(db, author) ? 'present' : 'unknown';
      if (membership !== 'present') {
        try { membership = OD.presence(db, chatId, await sock.groupMetadata(chatId)); } catch (e) {}
      }
      if (membership === 'present') OD.clear(db, chatId, saveDatabase);
      else if (membership === 'absent') OD.mark(db, chatId, saveDatabase);
      if (membership !== 'present') {
        setTimeout(() => OD.scan(sock, getDatabase(), personalityKey, saveDatabase).catch(() => {}), 30000);
        if (membership === 'absent') setTimeout(() => OD.reconcile(sock, getDatabase(), personalityKey, saveDatabase).catch(() => {}), 3000);
        return;
      }
      let allowed = GG.isAllowed(db, chatId, personalityKey);
      if (!allowed && author && Perms.isBotOwner(db, author)) {
        try { GG.trackJoin(db, chatId, personalityKey, author, sock); if (typeof saveDatabase === 'function') saveDatabase(); allowed = true; } catch (e) {}
      }
      if (!allowed) { setTimeout(() => GG.leaveIfUntracked(sock, getDatabase(), chatId, 'added', personalityKey).catch(() => {}), 3000); return; }
      const last = _thanksAt.get(chatId) || 0; if (Date.now() - last < 60000) return; _thanksAt.set(chatId, Date.now());
      setTimeout(() => { try { sock.sendMessage(chatId, { text: `👋 *Thanks for adding me to this group!*\n\nI'm ${PersonalityManager.getDisplayName ? PersonalityManager.getDisplayName(personalityKey) : 'Astra'} — type */start ${personalityKey}* to activate me here, then */help* to see what I can do.` }, { asSelf: true }).catch(() => {}); } catch (e) {} }, 2500);
      setTimeout(() => { try { require('../rpg/utils/AdminNotices').promoteAllBots(getAllSockets(), chatId).catch(() => {}); } catch (e) {} }, 6000 + Math.floor(Math.random() * 3000));
    } catch (e) {}
  }
  sock.ev.on('groups.upsert', async (groups) => {
    for (const g of groups || []) {
      const chatId = g && g.id; if (!chatId || !String(chatId).endsWith('@g.us')) continue;
      try { _gmCache.delete(`${personalityKey}|${chatId}`); } catch (e) {}
      // author of the add is not in the upsert payload — fall back to the group owner / last known adder
      await _onAddedHere(chatId, g.author || null);
    }
  });
  sock.ev.on('group-participants.update', async ({ id: chatId, participants, action, author }) => {
    try { _gmCache.delete(`${personalityKey}|${chatId}`); } catch (e) {} // Push #96h-z12
    // Push #96h-z10: admin promotions / demotions are announced by ONE bot (the dispatcher), member tagged.
    if (action === 'promote' || action === 'demote') {
      try {
        if (!_bootstrapDispatcher(personalityKey, chatId)) return;
        const bares = _botBares(); const humans = (participants || []).filter((p) => { const b = String(typeof p === 'string' ? p : (p && (p.id || p.jid)) || '').split(':')[0].split('@')[0]; return b && !bares.has(b); });
        if (!humans.length) return; // bots being (auto-)promoted stay silent
        const AN = require('../rpg/utils/AdminNotices'); const built = AN.build(action, humans, getDatabase());
        if (built) await sock.sendMessage(chatId, { text: built.text, mentions: built.mentions });
      } catch (e) {}
      return;
    }
    if (action !== 'add' && action !== 'remove') return;
    // Every socket may receive this event: persist once, then ask each online
    // socket to reconcile. Do not depend on the active-bot dispatcher.
    try {
      const db = getDatabase(); const OD = require('../rpg/utils/OwnerDeparture');
      if ((participants || []).some(p => OD.isPrimaryOwner(db, p))) {
        if (action === 'remove') {
          OD.mark(db, chatId, saveDatabase);
          for (const [key, s] of Object.entries(getAllSockets())) OD.reconcile(s, db, key, saveDatabase).catch(e => console.warn('[OwnerDeparture]', key, e.message));
          return; // do not run the older staff-leave path that deletes tracking
        } else OD.clear(db, chatId, saveDatabase);
      }
    } catch (e) { console.error('[OwnerDeparture] participant event failed:', e.message); }
    // Push #96h-z10: a bot that lands in a GC is promoted to admin SILENTLY by any sibling bot already admin there.
    if (action === 'add') {
      try {
        const bares = _botBares(); const botsIn = (participants || []).map((p) => (typeof p === 'string' ? p : (p && (p.id || p.jid)) || '')).filter((j) => j && bares.has(String(j).split(':')[0].split('@')[0]));
        if (botsIn.length) setTimeout(() => { try { const AN = require('../rpg/utils/AdminNotices'); AN.promoteBots(sock, chatId, botsIn).catch(() => {}); if (_bootstrapDispatcher(personalityKey, chatId)) setTimeout(() => AN.promoteAllBots(getAllSockets(), chatId).catch(() => {}), 5000); } catch (e) {} }, 4000 + Math.floor(Math.random() * 3000));
      } catch (e) {}
    }
    const _bareOf = (p) => String(typeof p === 'string' ? p : (p && (p.id || p.jid)) || '').split(':')[0].split('@')[0];
    // Push #101: an EXILED number that joins any group is removed at once (first bot to see it acts).
    if (action === 'add') {
      try {
        const db = getDatabase(); const Ex = require('../rpg/utils/Exile');
        if (db.exiles && Object.keys(db.exiles).length && _bootstrapDispatcher(personalityKey, chatId)) {
          const kicked = await Ex.enforceInGroup(sock, db, chatId, participants);
          if (kicked.length) { try { saveDatabase(); } catch (e) {} console.log(`🚷 [${personalityKey}] auto-removed exiled ${kicked.join(', ')} from ${chatId}`); return; }
        }
      } catch (e) {}
    }
    // Push #77 / #96h-v / #96h-z18: THIS bot was just added → shared handler (also fed by groups.upsert).
    if (action === 'add') {
      try {
        const me = String(sock?.user?.id || '').split(':')[0].split('@')[0];
        const meLid = String(sock?.user?.lid || '').split(':')[0].split('@')[0];
        const addedMe = (participants || []).some((p) => { const b = _bareOf(p); return b && (b === me || (meLid && b === meLid)); });
        if (addedMe) { try { require('../rpg/utils/OwnerDeparture').noteBotAdded(getDatabase(), personalityKey, chatId, saveDatabase); } catch(e) {} await _onAddedHere(chatId, author); return; }
      } catch (e) {}
    }
    // Push #96h-v: a mod/owner LEAVING a non-main GC → every bot leaves too,
    // unless an Owner is still inside. If the one who left IS an Owner, all bots leave regardless.
    if (action === 'remove') {
      try {
        const db = getDatabase(); const GG = require('../rpg/utils/GroupGuard');
        const gone = (participants || []).map(_bareOf).filter(Boolean);
        const staffGone = gone.filter(b => Perms.isBotOwner(db, b) || Perms.isBotMod(db, b));
        if (staffGone.length && !GG.isMainGroup(db, chatId) && _bootstrapDispatcher(personalityKey, chatId)) {
          const ownerGone = staffGone.some(b => Perms.isBotOwner(db, b));
          // Push #96h-z18: bots stay while ANY owner/co-owner is still inside — even if one owner just left.
          let ownerStays = false;
          try { const meta = await sock.groupMetadata(chatId); ownerStays = (meta.participants || []).some(p => { const b = _bareOf(p), pn = String(p && p.phoneNumber || '').split(':')[0].split('@')[0]; return !gone.includes(b) && !gone.includes(pn) && (Perms.isBotOwner(db, b) || (pn && Perms.isBotOwner(db, pn))); }); } catch (e) { ownerStays = true; }
          if (!ownerStays) { setTimeout(() => GG.leaveAllBots(getAllSockets(), db, chatId, ownerGone ? 'owner left' : 'staff left', saveDatabase).catch(() => {}), 2000); return; }
        }
      } catch (e) {}
    }

    // Push #96h-t: THIS bot removed from the group → it is no longer present
    // there, and if it was the group's active bot the next present bot takes
    // over. Without this a departed bot stayed "present/active" forever and
    // the newly added bot was silenced ("commands break unless the old bot leaves").
    if (action === 'remove') {
      try {
        const me = String(sock?.user?.id || '').split(':')[0].split('@')[0];
        const meLid = String(sock?.user?.lid || '').split(':')[0].split('@')[0];
        const removedMe = (participants || []).some((p) => { const b = String(typeof p === 'string' ? p : (p && (p.id || p.jid)) || '').split(':')[0].split('@')[0]; return b && (b === me || (meLid && b === meLid)); });
        if (removedMe) { PersonalityManager.markAbsent(chatId, personalityKey); if (PersonalityManager.getActiveBot(chatId) === personalityKey) PersonalityManager.handoff(chatId, personalityKey, isBotUsable); return; }
      } catch (e) {}
    }

    // Push #87: Pro GC — remove non-eligible joiners (dispatcher bot only).
    if (action === 'add' && _bootstrapDispatcher(personalityKey, chatId)) {
      try { await require('../rpg/utils/ProGC').onParticipantsAdded(sock, getDatabase(), chatId, participants); } catch (e) {}
    }

    if (_bootstrapDispatcher(personalityKey, chatId)) {
      try {
        const { handleParticipantUpdate } = require('../rpg/utils/GroupNoticeManager');
        const db = getDatabase();
        await handleParticipantUpdate(sock, chatId, participants, action, db);
      } catch (e) {
        console.error('❌ GroupNotice error:', e.message);
      }
    }

    if (options.onGroupJoin) {
      try { await options.onGroupJoin(sock, personalityKey, chatId, participants, action); }
      catch (e) { console.error('❌ onGroupJoin error:', e.message); }
    }
  });

  // Push #78: INBOUND DISPATCH — the real "bot is silent" fix.
  // (1) Only messages[0] of each upsert was processed; WhatsApp batches several
  //     messages per upsert under load / after reconnect → the rest were lost.
  // (2) The command ran INSIDE the event callback; Baileys delivers upserts
  //     one after another, so one slow command (multi-part combat, paced
  //     sends) blocked every other chat's messages behind it. Under spam the
  //     backlog grew past MAX_MSG_AGE and got dropped → "silent to commands
  //     while spawns still arrive".
  // Now: every message is handled; each chat has its own serial queue (order
  // kept per chat), chats run in parallel, and a command is cut off after
  // CMD_TIMEOUT_MS so a hung one can never wedge the queue.
  const CMD_TIMEOUT_MS = Number(process.env.CMD_TIMEOUT_MS || 75 * 1000); // Push #92c: 90 s → 45 s · Push #103k: 75 s (raid turns stream 8–12 messages at 2 s gaps; the race only logs, it never cancels)
  const _chatQueues = new Map(); // chatId -> Promise tail
  let _inflightCmds = 0;
  // Push #80: inbound trace — /botstats shows where the last messages went.
  const _trace = (_inboundTrace[personalityKey] = _inboundTrace[personalityKey] || { received: 0, commands: 0, handled: 0, drops: {}, last: [] });
  const _dropped = (why, msg) => { try { const _mm = msg && msg.message || {}; const _tx = String(_mm.conversation || (_mm.extendedTextMessage && _mm.extendedTextMessage.text) || ''); if (_tx.startsWith('/') && !/^stale|^fromMe|^ownEcho/.test(why)) console.log(`🗑️ [${personalityKey}] dropped command ${_tx.slice(0, 40)} — ${why} (${String(msg?.key?.participant || '').split('@')[0]} in ${String(msg?.key?.remoteJid || '').split('@')[0].slice(-6)})`); } catch (e) {} _trace.drops[why] = (_trace.drops[why] || 0) + 1; _trace.last.push(`${new Date().toISOString().slice(11, 19)} ${String(msg?.key?.remoteJid || '').split('@')[0].slice(-6)} ✗ ${why}`); if (_trace.last.length > 12) _trace.last.shift(); };
  const _enqueueInbound = (msg) => {
    _trace.received++;
    const cid = String(msg?.key?.remoteJid || 'x');
    // Push #88n: queue per (chat, sender) — one player's multi-part output no
    // longer holds every other player in the group hostage. Order is still
    // kept per player; shared-state commands (dungeon turns) take their own
    // lock and answer immediately when someone else's turn is playing out.
    const qkey = cid + '|' + String(msg?.key?.participant || msg?.participant || cid);
    // Push #97: a KILLED bot hears nothing — not even the owner — until /reset <bot> from another bot.
    if (BotLane.isKilled(personalityKey)) return;
    const prev = _chatQueues.get(qkey) || Promise.resolve();
    const run = prev.then(async () => {
      _inflightCmds++;
      let timer;
      try {
        await Promise.race([
          BotLane.run(personalityKey, () => _handleInbound(msg)), // Push #97: every message is handled inside this bot's LANE
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`inbound handler timed out after ${CMD_TIMEOUT_MS / 1000}s`)), CMD_TIMEOUT_MS); }),
        ]);
      } catch (e) {
        // Push #103k: name the command — a 45 s+ raid turn (multi-message strike flow at 2 s gaps) is slow, not broken.
        let _what = ''; try { const mm = msg?.message || {}; _what = String(mm.conversation || mm.extendedTextMessage?.text || mm.buttonsResponseMessage?.selectedButtonId || mm.templateButtonReplyMessage?.selectedId || '').slice(0, 60); } catch (e2) {}
        console.error(`❌ [${displayName}] inbound error (${cid.split('@')[0]})${_what ? ` [${_what}]` : ''}:`, e && e.message);
      } finally { clearTimeout(timer); _inflightCmds--; }
    });
    _chatQueues.set(qkey, run);
    run.finally(() => { if (_chatQueues.get(qkey) === run) _chatQueues.delete(qkey); }).catch(() => {});
  };
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of (messages || [])) { if (m) _enqueueInbound(m); }
  });
  const _handleInbound = async (msg) => {
    // ── Group membership stubs (welcome/goodbye fallback) ──
    // Joins/leaves arrive here as stub messages even when the
    // group-participants.update event doesn't fire. Single-sender: the
    // dispatcher bot only; GroupNoticeManager dedups against the event path.
    // Push #92c: an UNDECRYPTABLE message (Bad MAC / closed session) arrives as
    // a CIPHERTEXT stub — remember WHO we cannot hear, so no auto-attack or PvP
    // turn timer punishes a hunter whose commands this bot can't read.
    try { if (msg.messageStubType === 2 || msg.messageStubType === 'CIPHERTEXT') noteDecryptFailure(msg.key?.remoteJid, msg.key?.participant || msg.key?.remoteJid); } catch (e) {}
    if (msg.messageStubType && msg.key?.remoteJid?.endsWith('@g.us')) {
      try {
        const GNM = require('../rpg/utils/GroupNoticeManager');
        const stubAct = GNM.stubAction ? GNM.stubAction(msg.messageStubType) : null;
        if (stubAct) {
          const stubChat = msg.key.remoteJid;
          // Batch-36: v7 stub params are JSON strings (or objects) — pass
          // everything non-empty through; GroupNoticeManager normalizes.
          const params = (msg.messageStubParameters || []).filter((p) => p !== null && p !== undefined && String(p).length > 0);
          if (params.length && _bootstrapDispatcher(personalityKey, stubChat)) {
            await GNM.announceMembership(sock, stubChat, params, stubAct, getDatabase());
          }
          return; // membership stubs never flow to commands/AI
        }
      } catch (e) {}
    }
    if (!msg.message || msg.key.fromMe) { if (msg.message) _dropped('fromMe', msg); return; }
    // Own-send echo (a SIBLING bot's message arriving back): never process.
    if (msg.key?.id && _wasSentByUs(msg.key.id)) { _dropped('ownEcho', msg); return; }
    // Push #74: STALE BACKLOG GUARD. After a reconnect WhatsApp replays the
    // offline queue as fresh 'notify' upserts — the bot then re-answered
    // commands sent HOURS ago, slowly, while ignoring new ones. Anything older
    // than MAX_MSG_AGE_MS is dropped on the floor (never a command, never AI).
    try {
      const tsRaw = msg.messageTimestamp;
      let tsNum = 0;
      if (tsRaw && typeof tsRaw === 'object') tsNum = typeof tsRaw.toNumber === 'function' ? tsRaw.toNumber() : Number(tsRaw.low || 0);
      else tsNum = Number(tsRaw) || 0;
      const ts = tsNum > 1e12 ? tsNum : tsNum * 1000;
      // Only trust plausible stamps (after 2024) — never drop on a bad clock.
      if (ts > 1.7e12 && (Date.now() - ts > MAX_MSG_AGE_MS || ts < _ignoreBeforeTs)) {
        _staleDropped++; _dropped(`stale(${Math.round((Date.now() - ts) / 60000)}m)`, msg);
        if (_staleDropped % 25 === 1) console.log(`🕰️ [${personalityKey}] dropped stale message(s) from backlog (${Math.round((Date.now() - ts) / 60000)} min old, total ${_staleDropped})`);
        // Push #86: a socket that only ever delivers stale traffic is LAGGING
        // (server replay queue never catches up) — the deaf detector treats
        // it exactly like silence, because to players it is silence.
        _lastStaleAt[personalityKey] = Date.now();
        return;
      }
    } catch (e) {}

    // Push #96h-z10: INBOUND DEDUPE. After a re-link WhatsApp can hand the SAME message to the socket twice
    // (retry receipts / replayed upserts) — the bot then answered every command twice. One id → one handling.
    try { const _k = `${personalityKey}|${msg.key?.remoteJid || ''}|${msg.key?.id || ''}`; if (msg.key?.id) { const _now = Date.now(); const _prev = _seenInbound.get(_k); if (_prev && _now - _prev < SEEN_INBOUND_TTL_MS) { _dropped('duplicate', msg); return; } _seenInbound.set(_k, _now); _seenDirty = true; if (_seenInbound.size > 5000) { for (const [kk, tt] of _seenInbound) { if (_now - tt > SEEN_INBOUND_TTL_MS) _seenInbound.delete(kk); if (_seenInbound.size <= 4000) break; } } } } catch (e) {}
    noteFreshInbound(personalityKey, msg); // Push #86: a decrypted, non-stale message = this socket hears
    try { noteDecryptSuccess(msg.key?.participant || msg.key?.remoteJid); } catch (e) {}

    // Unwrap Baileys message containers (ephemeralMessage, viewOnceMessage, documentWithCaptionMessage, editedMessage, etc.)
    const realMessage = unwrapMessage(msg);
    if (!realMessage) return;
    msg.message = realMessage;

    const rawRemoteJid = msg.key.remoteJid || '';
    const chatId   = cleanJid(rawRemoteJid);
    const isGroup  = chatId.endsWith('@g.us');

    const msgCtxInfo =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo ||
      msg.message?.documentMessage?.contextInfo ||
      msg.message?.stickerMessage?.contextInfo ||
      msg.message?.buttonsResponseMessage?.contextInfo ||
      msg.message?.listResponseMessage?.contextInfo;

    const rawSender = isGroup
      ? (msg.key.participant || msg.participant || msgCtxInfo?.participant || chatId)
      : chatId;
    const sender = cleanJid(rawSender);

    if (isGroup) {
      if (!sender) return;
    } else {
      if (!sender?.endsWith('@s.whatsapp.net') && !sender?.endsWith('@lid')) return;
    }

    let messageText =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message.imageMessage?.caption ||
      msg.message.videoMessage?.caption ||
      msg.message.documentMessage?.caption ||
      msg.message.buttonsResponseMessage?.selectedButtonId ||
      msg.message.listResponseMessage?.singleSelectReply?.selectedRowId ||
      msg.message.templateButtonReplyMessage?.selectedId ||
      msg.message.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson && (()=>{ try { const p=JSON.parse(msg.message.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson); return p.id || p.display_text || ''; } catch{ return ''; } })() ||
      msg.message.buttonsResponseMessage?.selectedDisplayText ||
      '';

    const db = getDatabase();
    const bareSender = String(sender).split('@')[0];
    // Push #88q: Baileys rc14 hands us the sender's OTHER identity
    // (key.participantAlt in groups / key.remoteJidAlt in DMs). Remember the
    // lid↔phone pair so wages/contracts/mentions resolve either form.
    try {
      const alt = msg.key?.participantAlt || msg.key?.remoteJidAlt;
      if (alt && db) {
        const a = String(rawSender).split(':')[0].split('@')[0], b = String(alt).split(':')[0].split('@')[0];
        if (a && b && a !== b && /^\d+$/.test(a) && /^\d+$/.test(b)) {
          if (!db.lidMap || typeof db.lidMap !== 'object') db.lidMap = {};
          if (db.lidMap[a] !== b || db.lidMap[b] !== a) { db.lidMap[a] = b; db.lidMap[b] = a; }
        }
      }
    } catch (e) {}

    // Resolve mentioned/replied-to players once at message ingress. This fixes
    // all commands consuming contextInfo.mentionedJid / participant (including
    // moderation and instance cleanup), rather than duplicating LID logic in
    // individual command handlers.
    try {
      const PlayerKey = require('../rpg/utils/PlayerKey');
      const normalizeContexts = (node, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 7) return;
        for (const [key, value] of Object.entries(node)) {
          if (key === 'contextInfo' && value && typeof value === 'object') {
            if (Array.isArray(value.mentionedJid)) value.mentionedJid = value.mentionedJid.map(j => PlayerKey.resolve(db, j) || j);
            if (value.quotedMessage && value.participant) value.participant = PlayerKey.resolve(db, value.participant) || value.participant;
          }
          if (value && typeof value === 'object') normalizeContexts(value, depth + 1);
        }
      };
      normalizeContexts(msg.message);
    } catch (e) {}

    const config = readConfigCached();
    // Push #96h-m: `!xp` works exactly like `/xp`.
    if (/^!xp\b/i.test(messageText.trim())) messageText = config.prefix + messageText.trim().slice(1);
    const isCommand = messageText.startsWith(config.prefix);
    // Push #96h-m: sack clock — executes expired 72h sack notices (throttled to once a minute).
    try { if (db && Date.now() - (global.__sackTick || 0) > 60e3) { global.__sackTick = Date.now(); const GSk = require('../rpg/utils/GuildSack'); const done = GSk.processDue(db); if (done.length) { try { saveDatabase?.(); } catch (e) {} const CM = require('../rpg/utils/GuildContractManager'); for (const d of done) { try { CM._dmPlayer(db, d.id, d.dm); } catch (e) {} try { CM._notifyMaster && CM._notifyMaster(db, d.guild, d.text); } catch (e) {} } } } } catch (e) {}

    // Sibling-bot loop prevention for non-command messages (e.g. AI chat).
    // Every sender form is checked — a sibling bot's message must NEVER be
    // treated as user chat (the "Seraph poems at Kira's messages" bug).
    // NOTE: contextInfo.participant is NOT checked (that's the quoted author —
    // quoting a bot must not silence the user).
    if (!isCommand) {
      const _forms = [bareSender];
      try {
        if (msg.key?.participant) _forms.push(String(msg.key.participant).split(':')[0].split('@')[0]);
        if (msg.participant) _forms.push(String(msg.participant).split(':')[0].split('@')[0]);
      } catch (e) {}
      if (_forms.some(f => f && _isOwnBotNumber(f))) return;
      // Push #96h-c: Jeju event — (a) /ejoin name/description replies (event GC or DM),
      // (b) in the Events GC, simply TAGGING a hunter strikes them.
      if (db && db.users && messageText.trim()) {
        try {
          const ES = require('../rpg/utils/EventSystem');
          const _pl = db.users[sender] || db.users[Object.keys(db.users).find(k => k.split('@')[0] === bareSender) || ''];
          // Push #96h-z: chatter no longer breaks event-AFK (it used to yank hunters off AFK — and out of raids — by accident). Only event actions do.
          if (_pl && ES.setupStep(_pl) && (!isGroup || ES.isEventGC(db, chatId))) {
            const r = ES.handleSetupReply(_pl, messageText);
            if (r) { try { saveDatabase?.(); } catch (e) {} await sock.sendMessage(chatId, { text: r }, { quoted: msg }); return; }
          }
        } catch (e) {}
      }
      // Push #102g: owner typed a reply to a bug report (armed by the 💬 Reply button / `/bug reply <id>`).
      if (!isGroup && db && messageText.trim()) {
        try {
          const BT = require('../rpg/utils/BugTracker');
          const pend = BT.pendingReply(db, sender);
          if (pend && require('../utils/permissions').isBotOwner(db, sender)) {
            BT.clearPending(db, sender);
            if (/^cancel$/i.test(messageText.trim())) { try { saveDatabase?.(); } catch (e) {} await sock.sendMessage(chatId, { text: `✖️ Reply to *${pend.id}* cancelled.` }, { quoted: msg }); return; }
            const r = await BT.sendReply(sock, db, sender, pend.id, messageText);
            try { saveDatabase?.(); } catch (e) {}
            await sock.sendMessage(chatId, { text: r.text }, { quoted: msg }); return;
          }
        } catch (e) {}
      }
      // Push #103k: owner typed a reply to a SUGGESTION (armed by its 💬 Reply button / `/suggestion reply <id>`).
      if (!isGroup && db && messageText.trim()) {
        try {
          const ST = require('../rpg/utils/SuggestionTracker');
          const pend = ST.pendingReply(db, sender);
          if (pend && require('../utils/permissions').isBotOwner(db, sender)) {
            ST.clearPending(db, sender);
            if (/^cancel$/i.test(messageText.trim())) { try { saveDatabase?.(); } catch (e) {} await sock.sendMessage(chatId, { text: `✖️ Reply to *${pend.id}* cancelled.` }, { quoted: msg }); return; }
            const r = await ST.sendReply(sock, db, sender, pend.id, messageText);
            try { saveDatabase?.(); } catch (e) {}
            await sock.sendMessage(chatId, { text: r.text }, { quoted: msg }); return;
          }
        } catch (e) {}
      }
      // Push #96d: domain name/description setup — plain DM replies are consumed here.
      if (!isGroup && db && db.users) {
        try {
          const _pl = db.users[sender] || db.users[Object.keys(db.users).find(k => k.split('@')[0] === bareSender) || ''];
          if (_pl && _pl.domain && _pl.domain.setup && messageText.trim()) {
            const DS = require('../rpg/utils/DomainSystem');
            // Push #103a (BUG-100): only a reply that QUOTES the prompt or starts with name:/desc: is a setup answer.
            let _q = ''; try { const qm = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage; _q = qm?.conversation || qm?.extendedTextMessage?.text || qm?.buttonsMessage?.contentText || ''; } catch (e) {}
            const r = DS.handleSetupReply(_pl, messageText, { quoted: _q });
            if (r) {
              if (r.submit) { try { const DA = require('../rpg/utils/DomainApprovals'); const sub = DA.submit(db, sender, _pl, r.submit, 'setup'); if (sub.ok) DA.notifyOwners(sock, db, sub.rec).catch(() => {}); } catch (e) {} }
              try { saveDatabase?.(); } catch (e) {}
              await sock.sendMessage(chatId, { text: r.reply }, { quoted: msg }); return;
            }
          }
        } catch (e) {}
      }
    }

    const commandName = isCommand
      ? messageText.slice(config.prefix.length).trim().split(/\s+/)[0].toLowerCase()
      : '';

    // Mark this socket as present in the group
    if (isGroup) {
      try { PersonalityManager.markPresent(chatId, personalityKey); } catch (_) {}
    }

    const BOOTSTRAP_COMMANDS = new Set([
      'start', 'switch', 'stopbot', 'bots', 'setainame', 'hi',
      'link', 'unlink', 'help', 'menu', 'restart', 'groupstatus', 'gstatus', 'set', 'setgroup'
    ]);
    // 10-30 (owner): in a /stop-ped group ONLY /start, /switch and /bots are heard (the way back in). /help, /menu, /hi… stay silent.
    const STOPPED_OK = new Set(['start', 'switch', 'bots']);
    const _stoppedNow = isGroup && PersonalityManager.isStopped && PersonalityManager.isStopped(chatId);
    const isBootstrap = BOOTSTRAP_COMMANDS.has(commandName) && (!_stoppedNow || STOPPED_OK.has(commandName));

    // Active bot determination with strict /start and /switch handling
    // Push #55: the "active bot" is now whoever can ACTUALLY reply, not
    // whoever the mapping happens to name. See resolveResponderKey.
    const rawActiveKey = isGroup ? PersonalityManager.getActiveBot(chatId) : null;
    let responderKey = isGroup ? resolveResponderKey(chatId, true) : personalityKey;
    // Push #78: a socket that RECEIVED a group message is, by definition, in
    // that group and online. If the resolver picked a bot that is not present
    // here (fresh boot before markPresent filled in, or nobody present at all),
    // the lowest-key PRESENT usable socket answers instead — never silence.
    if (isGroup && isCommand) {
      try {
        // Push #96h-t: a bot that stopped hearing this group (left/kicked) while THIS socket still does is not present.
        let present = (PersonalityManager.getPresentBots(chatId, personalityKey) || []).filter(isBotUsable);
        if (!present.includes(personalityKey) && isBotUsable(personalityKey)) present.push(personalityKey);
        if (!responderKey || !present.includes(responderKey)) {
          const pick = (rawActiveKey && present.includes(rawActiveKey)) ? rawActiveKey : present.sort()[0];
          if (pick) responderKey = pick;
        }
      } catch (e) {}
    }
    const isOnlineActive = !!responderKey;
    const activeKey = responderKey;
    // Push #24: /stop means SILENCE (bootstrap commands still handled below so the group can be reactivated).
    const isStopped = isGroup && PersonalityManager.isStopped && PersonalityManager.isStopped(chatId);

    let isTargetMentionedBot = false;
    let resolvedTarget = null;
    let hasSwitchTarget = false;

    if (isGroup && isCommand && (commandName === 'switch' || commandName === 'start')) {
      const parts = messageText.slice(config.prefix.length).trim().split(/\s+/);
      const targetArg = parts[1];
      if (targetArg) {
        hasSwitchTarget = true;
        resolvedTarget = PersonalityManager.resolvePersonality(targetArg);
        const _onlineList = () => Object.keys(botSockets).filter(k=>botSockets[k]?.user?.id).sort().join(', ') || 'none';
        // EVERY socket runs this block, so every live bot sends the chorus.
        const _offlineChorus = async (why) => {
          // Push #55: one voice answers, not five (the chorus was 5 identical
          // messages per bad command AND 5 blocks of duplicated work per group
          // message — a real share of the "bot is slow" symptom).
          if (personalityKey !== getFirstUsableSocketKey()) return;
          try {
            await sock.sendMessage(chatId, {
              text: `🚫 *THAT BOT IS OFFLINE*\n\n${why}\nThe /${commandName} command couldn't be processed.\n\n📋 *Online bots:* ${_onlineList()}\n\nTry */bots* to see all personalities.`,
            }, { quoted: msg });
          } catch (e) { console.error('offline chorus fail:', e.message); }
        };
        if (!resolvedTarget) {
          // Invalid name → ALL live bots respond, command dies here.
          await _offlineChorus(`"${targetArg}" doesn't match any bot.`);
          return;
        }
        const targetSock = botSockets[resolvedTarget];
        // FIX: Use same online check as Online list (user?.id) to avoid false offline when ws.readyState flaps
        const isTargetOnline = !!targetSock?.user?.id;

        if (!isTargetOnline) {
          // Valid name but not linked/online → ALL live bots respond.
          await _offlineChorus(`*${resolvedTarget}* is offline / not linked.`);
          return;
        }

        // Mentioned target bot IS online -> ONLY mentioned bot handles this /start or /switch!
        // Push #55: normally the mentioned bot acknowledges its own /switch.
        // If that bot is half-dead (user.id set, sends never land) the switch
        // used to die with it — which is how a banned bot muted every group and
        // /switch could not rescue it. Now the responding bot performs the
        // switch instead, so the escape hatch never depends on the broken bot.
        isTargetMentionedBot = isBotUsable(resolvedTarget)
          ? (personalityKey === resolvedTarget)
          : (personalityKey === (responderKey || getFirstUsableSocketKey()));
      }
    }

    let isActive = false;
    if (!isGroup) {
      isActive = true;
    } else if (commandName === 'hi') {
      if (isStopped) {
        isActive = false;
      } else {
        // Push #74: /hi is answered by EVERY bot individually (each socket
        // handles its own greeting; botpersonality /hi is per-bot now).
        isActive = !!sock?.user?.id;
      }
    } else if (isCommand && (commandName === 'start' || commandName === 'switch')) {
      if (resolvedTarget) {
        isActive = isTargetMentionedBot;
      } else {
        const firstKey = getFirstOnlineSocketKey();
        isActive = isOnlineActive ? (personalityKey === activeKey) : (personalityKey === firstKey);
      }
    } else if (isCommand) {
      if (isStopped && !isBootstrap) {
        isActive = false;
      } else {
        // Failover is baked into activeKey now: a dead "active" bot can no
        // longer mute a group, and no second bot duplicates the reply.
        isActive = (personalityKey === (activeKey || getFirstUsableSocketKey()));
      }
    } else {
      // AI chat stays stricter than commands: only the group's OWN bot chats,
      // and only while it can actually send. A group that was never activated
      // must not start receiving replies from some other online bot — and a
      // group whose bot went quiet goes back to chat-only silence instead of
      // being adopted by a bot nobody asked for.
      isActive = !!(rawActiveKey && isBotUsable(rawActiveKey)) && (personalityKey === rawActiveKey);
    }

    // Push #96h-z20: CROSS-SOCKET DEDUPE. Two sibling sockets in the same group can disagree about who the
    // responder is for a split second (presence map still filling after a reconnect) — then BOTH handled the
    // same message: double replies, /afk toggled straight back off, reactions landing twice. One message id is
    // handled by exactly ONE socket in this process, whoever claims it first.
    if (isGroup && isActive && msg.key?.id && commandName !== 'hi') { // /hi is answered by EVERY bot on purpose
      const _hk = `${chatId}|${msg.key.id}`;
      const _hprev = _handledInbound.get(_hk);
      if (_hprev && _hprev !== personalityKey) { _dropped('handledBySibling', msg); return; }
      _handledInbound.set(_hk, personalityKey);
      if (_handledInbound.size > 5000) { const _cut = _handledInbound.size - 4000; let _i = 0; for (const k of _handledInbound.keys()) { if (_i++ >= _cut) break; _handledInbound.delete(k); } }
    }

    // Push #96h-z18: NON-ADMIN BOTS ARE SILENT in groups — except to the Owner/co-owner. (No metadata → assume admin, never go deaf.)
    if (isGroup && isActive && !Perms.isBotOwner(db, sender)) {
      try { const adm = await _isGroupAdmin(personalityKey, chatId, sock?.user?.lid || sock?.user?.id); const adm2 = adm === false ? await _isGroupAdmin(personalityKey, chatId, sock?.user?.id) : adm; if (adm2 === false) { _dropped('bot-not-admin', msg); if (isCommand) { const k = `${personalityKey}|${chatId}`; const last = _notAdminSaidAt.get(k) || 0; if (Date.now() - last > 5 * 60000) { _notAdminSaidAt.set(k, Date.now()); try { await sock.sendMessage(chatId, { text: '⚠️ *Please make me admin before using commands.*' }, { quoted: msg }); } catch (e) {} } } return; } } catch (e) {}
    }
    // Push #96h-z18: GROUP MODERATION on EVERY group message (anti-link / anti-mention) — one bot acts per group.
    if (isGroup) {
      try {
        const _modKey = (rawActiveKey && isBotUsable(rawActiveKey)) ? rawActiveKey : (activeKey || getFirstUsableSocketKey());
        if (personalityKey === _modKey) {
          const GMod = require('../rpg/utils/GroupModeration');
          const exempt = Perms.isBotOwner(db, sender) || Perms.isBotMod(db, sender) || _botBares().has(bareSender);
          const hit = await GMod.check(sock, msg, db, saveDatabase, { sender, exempt, isGroupAdmin: (j) => _isGroupAdmin(personalityKey, chatId, j).then((v) => v !== false) });
          if (hit) return;
        }
      } catch (e) {}
    }
    if (isGroup) {
      try {
        const Mod = require('../rpg/utils/ModerationUtils');
        if (Mod.isGroupMuted(db, chatId, sender)) {
          if (isActive) {
            try { await sock.sendMessage(chatId, { delete: msg.key }); } catch (e) { /* best effort */ }
          }
          return;
        }
      } catch (e) { /* best effort */ }
    }

    // ── AFK MENTION OR REPLY CHECK (Active bot only) ───────────────────
    const _afkDeferred = []; // 10-30: AFK notices for command messages go out after the command
    if (isGroup && isActive && db.afkUsers) {
      const contextInfo =
        msg.message?.extendedTextMessage?.contextInfo ||
        msg.message?.imageMessage?.contextInfo ||
        msg.message?.videoMessage?.contextInfo ||
        msg.message?.documentMessage?.contextInfo ||
        msg.message?.stickerMessage?.contextInfo;
      const mentionedAlso = [
        ...(contextInfo?.mentionedJid || []),
        ...(contextInfo?.participant ? [contextInfo.participant] : [])
      ];

      for (const mj of mentionedAlso) {
        const bareNumber = String(mj).split(':')[0].split('@')[0];
        const afkEntry = Object.entries(db.afkUsers).find(
          ([k, v]) => String(k).split(':')[0].split('@')[0] === bareNumber
        );
        if (!afkEntry) continue;
        const [, afk] = afkEntry;
        const awayStr = _fmtHMS(Date.now() - (afk.since || Date.now()));
        const afkMention = `@${bareNumber}`;
        // 10-30 (owner, AFK bug): a COMMAND that replies to / mentions an AFK hunter (/send, /ban, /reset, /profile, /rob …)
        // must still RUN — AFK only means "they're away", it never hides the hunter. The notice is sent AFTER the command.
        const _afkNotice = { text: `⏳ ${afkMention} is AFK.` + String.fromCharCode(10) + `📝 Reason: ${afk.reason || 'AFK'}` + String.fromCharCode(10) + `🕒 Away:  ${awayStr}`, mentions: [String(mj)] };
        if (isCommand) { _afkDeferred.push(_afkNotice); continue; }
        try { await sock.sendMessage(chatId, _afkNotice, { quoted: msg }); } catch (e) { /* best effort */ }
      }
      // Push #97: a hunter deep inside an INSTANCE dungeon / the LABYRINTH is "not on this realm" — tagging them
      // gets the AFK-style notice (they cannot be pulled into raids or duels either).
      for (const mj of mentionedAlso) {
        try {
          const bareNumber = String(mj).split(':')[0].split('@')[0];
          const u = Object.values(db.users || {}).find(x => x && x.jid && String(x.jid).split(':')[0].split('@')[0] === bareNumber) || db.users?.[mj];
          if (!u) continue;
          const realm = (u.instance && u.instance.active) ? 'an *instance dungeon*' : (u.labyrinth && u.labyrinth.active) ? 'the *labyrinth*' : null;
          if (!realm) continue;
          await sock.sendMessage(chatId, { text: `🌀 @${bareNumber} is currently not on this realm — fighting inside ${realm}.\nThey will see your message when they return.`, mentions: [String(mj)] }, { quoted: msg });
        } catch (e) {}
      }
    }

    // ── AFK SELF WELCOME-BACK ──────────────────────────────────────────
    // Push #88r: speaking in the ANNOUNCEMENTS GC (db.announceGC, set via /setspace) never ends AFK.
    // Push #96h-z20: the /afk command itself (and anything the player sent BEFORE going AFK that arrives late /
    // replayed) must never end the AFK it just started.
    let _afkSelfOk = true;
    try {
      if (isCommand && /^(afk|eventafk)$/i.test(String(commandName || ''))) _afkSelfOk = false;
      const _a = db.afkUsers && db.afkUsers[sender];
      if (_a && _a.since) {
        const _r = msg.messageTimestamp; let _n = 0;
        if (_r && typeof _r === 'object') _n = typeof _r.toNumber === 'function' ? _r.toNumber() : Number(_r.low || 0); else _n = Number(_r) || 0;
        const _ms = _n > 1e12 ? _n : _n * 1000;
        if (_ms > 1.7e12 && _ms < Number(_a.since) + 3000) _afkSelfOk = false;
      }
    } catch (e) {}
    if (isGroup && isActive && _afkSelfOk && db.afkUsers && db.afkUsers[sender] && chatId !== db.announceGC) {
      const afk = db.afkUsers[sender];
      const duration = _fmtHMS(Date.now() - (afk.since || Date.now())); // Push #88j: h/m/s
      const mentionText = `@${sender.split('@')[0]}`;
      delete db.afkUsers[sender];
      try { saveDatabase(); } catch (e) {}
      try {
        await sock.sendMessage(chatId, {
          text:
            `👋 *Welcome back!* ${mentionText}` + String.fromCharCode(10) +
            `💤 You were ${afk.auto ? 'auto-AFK' : 'AFK'} for ${duration}.` + String.fromCharCode(10) +
            `📝 Reason: ${afk.reason || 'AFK'}`,
          mentions: [sender],
        }, { quoted: msg });
      } catch (e) { /* best effort */ }
    }

    // ── Push #88j: last-seen (any group, any bot) — feeds Pro auto-AFK ──
    if (isGroup && !msg.key.fromMe && sender && chatId !== db.announceGC) { // Push #88r: announcements GC doesn't count as activity
      try { if (!db.lastSeen) db.lastSeen = {}; db.lastSeen[sender] = Date.now(); } catch (e) {}
    }

    // ── Push #74: /link <bot> from a DM — anyone with the LINK PASSWORD.
    // Flow: /link <bot> → bot asks for the password → user replies with it →
    // pairing starts and every fresh QR is sent INTO this DM as an image
    // (same QR that prints in the terminal).
    const _runLinkFlow = async (targetKey) => {
      const tName = PersonalityManager.getDisplayName(targetKey);
      if (botSockets[targetKey]?.user?.id) {
        try { await sock.sendMessage(chatId, { text: `✅ ${tName} is already linked and online — no QR needed.` }, { quoted: msg }); } catch (e) {}
        return;
      }
      subscribeQr(targetKey, personalityKey, chatId);
      const sess = pairingSessions[targetKey];
      const sinceLink = Date.now() - (_linkKickAt[targetKey] || 0);
      if (sinceLink < 30000 && sess && sess.qr && isPlausibleQr(sess.qr)) {
        try { await sock.sendMessage(chatId, { text: `🔗 Pairing for *${tName}* is already running — sending you its QR now.` }, { quoted: msg }); } catch (e) {}
        try { await _pushQrToSubscribers(targetKey, sess.qr, sess.qrSeq); } catch (e) {}
        return;
      }
      _linkKickAt[targetKey] = Date.now();
      try { await sock.sendMessage(chatId, { text: `🔗 Starting pairing for *${tName}*… the QR image arrives here in a few seconds (fresh one every ${Math.round(QR_VALID_MS / 1000)}s for 5 min).` }, { quoted: msg }); } catch (e) {}
      try {
        await startAstraLink(targetKey, authDir, getDatabase, saveDatabase, { pairingMode: 'qr', forceRelink: true });
      } catch (e) {
        console.error(`❌ /link [${targetKey}] failed:`, e.message);
        try { await sock.sendMessage(chatId, { text: `❌ Could not start pairing for ${tName}: ${e.message}` }, { quoted: msg }); } catch (_) {}
      }
    };
    if (!isGroup && _linkPending[sender] && !isCommand && messageText.trim()) {
      const pend = _linkPending[sender];
      delete _linkPending[sender];
      if (Date.now() - pend.at > 2 * 60 * 1000) {
        try { await sock.sendMessage(chatId, { text: '⏳ That /link request expired. Send /link <bot> again.' }, { quoted: msg }); } catch (e) {}
        return;
      }
      if (messageText.trim() !== LINK_PASSWORD) {
        try { await sock.sendMessage(chatId, { text: '❌ Wrong password.' }, { quoted: msg }); } catch (e) {}
        return;
      }
      await _runLinkFlow(pend.targetKey);
      return;
    }
    if (!isGroup && isCommand && (commandName === 'stoplink' || commandName === 'linkstop' || commandName === 'stopqr')) {
      const stopped = stopLink(chatId);
      try { await sock.sendMessage(chatId, { text: stopped.length
        ? `🛑 Stopped QR delivery for *${stopped.map(k => PersonalityManager.getDisplayName(k)).join(', ')}*. Send /link <bot> to start again.`
        : `ℹ️ No QR delivery was running for you.` }, { quoted: msg }); } catch (e) {}
      return;
    }
    if (!isGroup && isCommand && commandName === 'link') {
      const parts = messageText.slice(config.prefix.length).trim().split(/\s+/);
      const targetArg = (parts[1] || '').toLowerCase();
      if (!targetArg) {
        const list = PersonalityManager.getAllPersonalities().map(k => `/link ${k}`).join('  ');
        try { await sock.sendMessage(chatId, { text:
          `🔗 *Link a bot's number*\n\n${list}\n\nYou'll be asked for the link password, then the QR is sent to you here.`
        }, { quoted: msg }); } catch (e) {}
        return;
      }
      const targetKey = PersonalityManager.resolvePersonality(targetArg);
      if (!targetKey) {
        try { await sock.sendMessage(chatId, { text:
          `❓ "${targetArg}" doesn't match any bot. Available: ${PersonalityManager.getAllPersonalities().join(', ')}`
        }, { quoted: msg }); } catch (e) {}
        return;
      }
      // Password may be supplied inline: /link lunar <password>
      if (parts[2]) {
        if (parts.slice(2).join(' ') === LINK_PASSWORD) { await _runLinkFlow(targetKey); return; }
        try { await sock.sendMessage(chatId, { text: '❌ Wrong password.' }, { quoted: msg }); } catch (e) {}
        return;
      }
      _linkPending[sender] = { targetKey, at: Date.now() };
      try { await sock.sendMessage(chatId, { text: `🔐 Send the *link password* to receive the QR for *${PersonalityManager.getDisplayName(targetKey)}*.` }, { quoted: msg }); } catch (e) {}
      return;
    }

    // ── RPG Command handling ──────────────────────────────────────────
    if (isCommand && options.rpgCommandHandler) {
      _trace.commands++;
      // Push #75: spam limiter — only the socket that would answer evaluates it.
      try {
        const sc = _spamCheck(chatId, sender, messageText, isGroup, msg.key?.id);
        if (sc.block) {
          _dropped('spam', msg);
          if (sc.warn && (!isGroup || isActive)) {
            try { await sock.sendMessage(chatId, { text: '🐢 Slow down — one command at a time.' }, { quoted: msg }); } catch (e) {}
          }
          return;
        }
      } catch (e) {}
      let shouldHandle = false;
      if (isGroup) {
        // Targeted /switch + /start are handled by the mentioned bot ONLY —
        // the dispatcher must not hand them to the active/first bot as well.
        shouldHandle = isActive || (isBootstrap && !hasSwitchTarget && _bootstrapDispatcher(personalityKey, chatId));
      } else {
        // DM Handling: the receiving socket answers its own DMs.
        shouldHandle = shouldHandleDMCommand();
      }
      if (!shouldHandle) _dropped(isGroup ? `notActive(active=${activeKey || 'none'},present=${(() => { try { return (PersonalityManager.getPresentBots(chatId) || []).join('+') || 'none'; } catch (e) { return '?'; } })()})` : 'dmNotHandled', msg);
      if (shouldHandle) {
        _trace.handled++; _trace.last.push(`${new Date().toISOString().slice(11, 19)} ${String(chatId).split('@')[0].slice(-6)} ✓ ${commandName}`); if (_trace.last.length > 12) _trace.last.shift();
        try {
          await options.rpgCommandHandler(sock, msg, messageText, config, getDatabase, saveDatabase);
          for (const n of _afkDeferred) { try { await sock.sendMessage(chatId, n, { quoted: msg }); } catch (e) {} } // 10-30: AFK notice after the command ran
        } catch (e) {
          console.error(`❌ [${displayName}] command handler error:`, e.message);
          try {
            // Push #24: if our own socket is dead, a LIVE sibling reports the error (no silent failures).
            const _fbKey = getFirstOnlineSocketKey();
            const _fbSock = (_fbKey && botSockets[_fbKey]) || sock;
            if (!/rate-overlimit|overlimit|timed out|Timed Out|Connection Closed|Connection Terminated|not-authorized|rate limit|too many|socket hang up|ECONNRESET|ETIMEDOUT/i.test(String(e && e.message))) await _fbSock.sendMessage(chatId, { text: `❌ Error: ${e.message}` }, { quoted: msg }); // Push #96h-z11: transport errors silent
          } catch {}
        }
      }
      return;
    }

    if (messageText.trim().toLowerCase() === '!mp3') {
      if (isActive) {
        try {
          const { handleMp3Reply } = require('../commands/rpg/utility');
          await handleMp3Reply(sock, msg, chatId);
        } catch (e) { console.error('❌ !mp3 handler error:', e.message); }
      }
      return;
    }

    // ── AI Personality Chat (groups AND DMs — every bot answers its own DMs) ──
    if (isCommand) return;
    if (!messageText.trim()) return;

    if (isGroup && !isActive) return;

    if (isGroup) {
      try {
        const AstralGroups = require('../rpg/utils/AstralGroups');
        const g = AstralGroups.gate(getDatabase(), chatId);
        if (!g.allow) return;
      } catch (e) { /* best effort */ }
    }

    // ── Multi-message registration replies (DOB / referral code) ───
    // Active bot only, so exactly one bot consumes the reply.
    try {
      const RegCmd = require('../commands/rpg/register');
      if (RegCmd?.handlePlainReply) {
        const consumed = await RegCmd.handlePlainReply(sock, msg, chatId, sender, messageText, getDatabase, saveDatabase);
        if (consumed) return;
      }
    } catch (e) { console.error('registration reply error:', e.message); }

    // ── Push #102: plain-text prompt answers (key rank letter, pattern id, skill name, "nil") ──
    try {
      const PP = require('../rpg/utils/PlainPrompt');
      const _forms = [sender, msg.key?.participant, msg.participant, msg.key?.participantAlt].filter(Boolean);
      if (PP.pending(chatId, _forms, getDatabase())) {
        const _isReply = !!(msg.message?.extendedTextMessage?.contextInfo?.quotedMessage || msg.message?.extendedTextMessage?.contextInfo?.stanzaId);
        const r = await PP.resolve(chatId, _forms, messageText, getDatabase(), { isReply: _isReply });
        if (r) {
          if (r.reply) { try { await sock.sendMessage(chatId, { text: r.reply, mentions: r.mentions || [] }, { quoted: msg }); } catch (e) {} }
          if (r.command && options.rpgCommandHandler) await options.rpgCommandHandler(sock, msg, r.command, config, getDatabase, saveDatabase);
          return;
        }
      }
    } catch (e) { console.error('plain prompt error:', e.message); }

    // ── Numbered-menu replies (button replacement) ────────────────
    // Quote-reply with the number, or just send the number (2-min window).
    try {
      const TextMenu = require('../utils/textMenu');
      if (TextMenu?.resolve && /^\d{1,2}$/.test(messageText.trim()) && options.rpgCommandHandler) {
        const _ci = msg.message?.extendedTextMessage?.contextInfo || null;
        const sel = TextMenu.resolve(chatId, messageText.trim(), _ci?.stanzaId || null);
        if (sel && sel.command) {
          await options.rpgCommandHandler(sock, msg, sel.command, config, getDatabase, saveDatabase);
          return;
        }
      }
    } catch (e) { console.error('menu reply error:', e.message); }

    // ── Batch-47: Typing Race answers are plain chat from ANY player —
    // they must be checked BEFORE the addressed/mute gates below (a race
    // answer never tags the bot, so the old hook behind the chat gate
    // could never fire — races were unwinnable).
    try {
      const TR = require('../rpg/games/TypingRace');
      if (TR?.checkAnswer && TR.getSession(chatId)) {
        const win = TR.checkAnswer(getDatabase(), chatId, sender, messageText, saveDatabase);
        if (win && win.text) {
          await sock.sendMessage(chatId, { text: win.text, mentions: win.mention ? [win.mention] : [] }, { quoted: msg });
          return;
        }
      }
    } catch (e) { console.error('typerace hook error:', e.message); }

    const botDisplayName = PersonalityManager.getDisplayName(personalityKey);
    const botJid = sock.user?.id;

    const contextInfo =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo ||
      msg.message?.documentMessage?.contextInfo ||
      msg.message?.stickerMessage?.contextInfo;
    const mentionedJids = contextInfo?.mentionedJid || [];
    const quotedParticipant = contextInfo?.participant;
    const botLid = sock.user?.lid || '';
    const isMentioned = isBotMentioned(mentionedJids, botJid, botLid);
    const isQuoted    = isBotQuoted(quotedParticipant, botJid, botLid);
    const nameInText  = messageText.toLowerCase().includes(botDisplayName.toLowerCase());

    // Batch-46: /chatbot off mutes chatter here (commands already returned above).
    try { if (typeof getDatabase === 'function' && isChatbotMuted(getDatabase(), chatId)) return; } catch (e) {}

    const inWindow = _inChatWindow(chatId, sender);
    if (!isChatAddressed({ isGroup, isMentioned, isQuoted, nameInText }) && !inWindow) return;

    try { await sock.sendPresenceUpdate('composing', chatId); } catch(e) {}

    const senderName = msg.pushName || sender.split('@')[0];
    try {
      const { text, attachment } = await AIHandler.generateResponse(
        chatId, personalityKey, messageText, senderName,
        sender, msg, getDatabase, saveDatabase
      );

      if (text && String(text).trim()) { // Push #28: silence blank chatter
        await sock.sendMessage(chatId, { text }, { quoted: msg });
      }

      if (attachment) {
        await sendAttachment(sock, chatId, attachment);
      }

      if ((text && String(text).trim()) || attachment) _touchChatWindow(chatId, sender); // Push #28

    } catch (err) {
      console.error(`❌ [${displayName}] AI error:`, err.message);
    }
    try { await sock.sendPresenceUpdate('paused', chatId); } catch(e) {}
  };

  return sock;
}

async function sendAttachment(sock, chatId, attachment, opts = {}) {
  if (!attachment) return;
  const isGroup = chatId?.endsWith?.('@g.us');

  const send = async (content) => {
    // Push #28: never emit blank text bubbles.
    if (content && typeof content.text === 'string' && !content.text.trim()) return;
    if (isGroup) return sock.sendMessage(chatId, content);
    return safeSendDM(sock, chatId, content, opts);
  };

  if (attachment.type === 'image' && attachment.buffer) {
    await send({ image: attachment.buffer, mimetype: 'image/jpeg' });
  } else if (attachment.type === 'audio' && attachment.buffer) {
    await send({
      audio: attachment.buffer,
      mimetype: 'audio/mpeg',
      fileName: attachment.fileName || 'audio.mp3',
      ptt: false,
    });
  } else if (attachment.type === 'lyrics') {
    await send({
      text: [
        `🎵 *${attachment.title}*`,
        attachment.artist ? `🎤 ${attachment.artist}` : null,
        ``,
        `🔗 ${attachment.url}`,
      ].filter(Boolean).join('\n'),
    });
  }
}

async function sendAs(personalityKey, chatId, content, opts = {}) {
  const isGroup = chatId?.endsWith?.('@g.us');
  if (isGroup) {
    // 10-30 (owner): nothing automated (spawns, strikes, timers, notices) is posted into a /stop-ped group.
    try { if (require('./PersonalityManager').isStopped(chatId) && !(opts && opts.evenIfStopped)) return { dropped: true, reason: 'group-stopped' }; } catch (e) {}
    const activeKey = PersonalityManager.getActiveBot(chatId);
    const targetKey = activeKey || personalityKey;
    const sock = (targetKey && isBotUsable(targetKey) ? botSockets[targetKey] : null) || getActiveSocket(chatId);
    if (sock) return sock.sendMessage(chatId, content);
    return { dropped: true, reason: 'no-socket' };
  }

  const db = opts.db || (typeof opts.getDatabase === 'function' ? opts.getDatabase() : null);
  let targetSock = botSockets[personalityKey];

  if (db && chatId) {
    const serfKey = SerfManager.getSerfBotKey(db, chatId);
    if (serfKey && botSockets[serfKey]) {
      targetSock = botSockets[serfKey];
    }
  }

  if (!targetSock) targetSock = getAnySocket();
  if (!targetSock) return { dropped: true, reason: 'no-socket' };

  return safeSendDM(targetSock, chatId, content, opts);
}

function canSendDM(db, playerJid, botJid, botKey) {
  if (!db || !playerJid) return { allowed: false, reason: 'no-db' };

  if (Perms.isBotMod(db, playerJid) || Perms.isBotOwner(db, playerJid)) {
    return { allowed: true, reason: 'privileged' };
  }

  const serfKey = SerfManager.getSerfBotKey(db, playerJid);
  if (!serfKey) {
    return { allowed: false, reason: 'no-serf' };
  }

  if (botKey && serfKey === botKey) {
    return { allowed: true, reason: 'serf-key' };
  }
  if (botJid && SerfManager.isJidPlayerSerf(db, playerJid, botJid)) {
    return { allowed: true, reason: 'serf-jid' };
  }

  return { allowed: false, reason: 'not-assigned-serf' };
}

// ── Push #101 (BUG-025): SERF OUTBOX ─────────────────────────────────────
// "Killua is online but doesn't send my gate keys": the serf's socket was
// stalled (ws open, nothing actually leaving). The IRON WALL stays — only the
// serf may DM — but a DM that cannot leave NOW is QUEUED (persisted in
// db.serfOutbox) and flushed the moment that serf verifies a fresh
// connection or its next health tick finds it usable. Callers get
// { queued: true } so the group notice says so instead of "sent".
const OUTBOX_MAX_PER_BOT = 200;
const OUTBOX_TTL_MS = 24 * 3600000;
let _outboxDb = null;
// Push #101b: ONE serf rule for every DM path (sendMessage wrapper AND utils/buttons relayMessage).
// Returns { ok:true, key, sock } (where the DM may leave from) or { ok:false, reason } (must not be sent).
//   • owners / mods: any bot
//   • unregistered number: any bot
//   • hunter with a serf: ONLY the serf's socket (offline → caller queues/drops)
//   • hunter with NO serf: NOT delivered (reason 'no-serf') — the sender must offer the group instead
function dmRoute(jid, fromKey, db) {
  try {
    const _j = String(jid || ''); if (!(_j.endsWith('@s.whatsapp.net') || _j.endsWith('@lid'))) return { ok: true, key: fromKey, sock: botSockets[fromKey] };
    const _db = db || (() => { try { const bp = Object.values(_bootParams).find(b => b && typeof b.getDatabase === 'function'); return bp ? bp.getDatabase() : _outboxDb; } catch (e) { return _outboxDb; } })();
    if (!_db || !_db.users) return { ok: true, key: fromKey, sock: botSockets[fromKey] };
    const _bare = _j.split('@')[0];
    const _pl = _db.users[_j] || _db.users[Object.keys(_db.users).find(k => k.split('@')[0] === _bare || (_db.lidMap && _db.lidMap[k.split('@')[0]] === _bare)) || ''];
    if (!_pl) return { ok: true, key: fromKey, sock: botSockets[fromKey] };
    if (Perms.isBotOwner(_db, _j) || Perms.isBotMod(_db, _j) || _isOwnBotNumber(_bare)) return { ok: true, key: fromKey, sock: botSockets[fromKey] };
    // a hunter who wrote to THIS bot in DM within 10 min is talking to it — replies stay with it (registration, /link, DM commands)
    if (fromKey && Date.now() - (_dmTalkAt.get(`${fromKey}|${_j}`) || 0) < 10 * 60 * 1000) return { ok: true, key: fromKey, sock: botSockets[fromKey] };
    const _serfKey = SerfManager.getSerfBotKey(_db, _pl.jid || _pl.id || _j) || SerfManager.getSerfBotKey(_db, _j);
    if (!_serfKey) return { ok: false, reason: 'no-serf' };
    const _ss = botSockets[_serfKey];
    if (!_ss || !_ss.user?.id) return { ok: false, reason: 'serf-offline', key: _serfKey };
    return { ok: true, key: _serfKey, sock: _ss };
  } catch (e) { return { ok: true, key: fromKey, sock: botSockets[fromKey] }; }
}
function _outbox(db) { const d = db || _outboxDb; if (!d) return null; _outboxDb = d; if (!d.serfOutbox || typeof d.serfOutbox !== 'object') d.serfOutbox = {}; return d.serfOutbox; }
function queueSerfDM(db, serfKey, jid, content, why) {
  const ob = _outbox(db); if (!ob) return false;
  if (!Array.isArray(ob[serfKey])) ob[serfKey] = [];
  ob[serfKey].push({ jid, content, at: Date.now(), why: why || 'unusable' });
  while (ob[serfKey].length > OUTBOX_MAX_PER_BOT) ob[serfKey].shift();
  return true;
}
function outboxSize(db, serfKey) { const ob = _outbox(db); return ob && Array.isArray(ob[serfKey]) ? ob[serfKey].length : 0; }
async function flushSerfOutbox(serfKey, db) {
  const ob = _outbox(db); if (!ob || !Array.isArray(ob[serfKey]) || !ob[serfKey].length) return 0;
  if (!isBotUsable(serfKey)) return 0;
  const sock = botSockets[serfKey]; if (!sock) return 0;
  const items = ob[serfKey]; let sent = 0; const now = Date.now();
  while (items.length) {
    const it = items[0];
    if (now - (it.at || 0) > OUTBOX_TTL_MS) { items.shift(); continue; }
    try {
      await Promise.race([sock.sendMessage(it.jid, it.content), new Promise((_, rej) => setTimeout(() => rej(new Error('send timeout')), SEND_TIMEOUT_MS))]);
      items.shift(); sent++; markSendResult(serfKey, true);
    } catch (e) { markSendResult(serfKey, false, e); break; }
  }
  if (sent) console.log(`📬 [${serfKey}] delivered ${sent} queued DM(s) from the serf outbox`);
  return sent;
}
setInterval(() => { try { const ob = _outbox(null); if (!ob) return; for (const k of Object.keys(ob)) if (ob[k] && ob[k].length) flushSerfOutbox(k, null); } catch (e) {} }, 60_000).unref?.();
// Push #101: safety-net sweep — every 10 min each exiled number is checked against every group (covers joins a bot missed).
setInterval(async () => {
  try {
    const db = _outboxDb; if (!db || !db.exiles || !Object.keys(db.exiles).length) return;
    const Ex = require('../rpg/utils/Exile');
    for (const b of Object.keys(db.exiles)) { const r = await Ex.sweepAll(botSockets, db, b); if (r.kicked) console.log(`🚷 sweep: removed exiled +${b} from ${r.kicked} seat(s)`); }
  } catch (e) {}
}, 10 * 60_000).unref?.();
async function _serfSendOrQueue(db, serfKey, playerJid, content) {
  const serfSock = botSockets[serfKey];
  const online = !!(serfSock && serfSock.user?.id);
  if (!online || !isBotUsable(serfKey)) {
    queueSerfDM(db, serfKey, playerJid, content, online ? 'stalled' : 'offline');
    return { dropped: true, queued: true, reason: 'serf-queued', message: `⏳ Your Serf (${PersonalityManager.getDisplayName(serfKey) || serfKey}) is ${online ? 'reconnecting' : 'offline'} — this DM is queued and will be delivered automatically the moment it is back (queue: ${outboxSize(db, serfKey)}).` };
  }
  try {
    const r = await Promise.race([serfSock.sendMessage(playerJid, content), new Promise((_, rej) => setTimeout(() => rej(new Error('send timeout')), SEND_TIMEOUT_MS))]);
    markSendResult(serfKey, true);
    return r;
  } catch (e) {
    markSendResult(serfKey, false, e);
    queueSerfDM(db, serfKey, playerJid, content, 'send-failed:' + (e && e.message));
    return { dropped: true, queued: true, reason: 'serf-queued', message: `⏳ Your Serf (${PersonalityManager.getDisplayName(serfKey) || serfKey}) could not send right now (${(e && e.message) || 'error'}) — this DM is queued and will be delivered automatically when it recovers.` };
  }
}
async function safeSendDM(sock, playerJid, content, opts = {}) {
  // Push #28: never emit blank text bubbles.
  if (content && typeof content.text === 'string' && !content.text.trim()) {
    return { dropped: true, reason: 'empty-text' };
  }
  if (opts.welcome) {
    return sock.sendMessage(playerJid, content);
  }
  const db = opts.db || (typeof opts.getDatabase === 'function' ? opts.getDatabase() : null);

  if (!db || !playerJid) {
    return { dropped: true, reason: 'no-db' };
  }

  // Privileged check (Owners & Mods can receive DM alerts from active socket if needed)
  if (Perms.isBotMod(db, playerJid) || Perms.isBotOwner(db, playerJid)) {
    const serfKey = SerfManager.getSerfBotKey(db, playerJid);
    const targetSock = (serfKey && botSockets[serfKey]) ? botSockets[serfKey] : sock;
    return targetSock.sendMessage(playerJid, content);
  }

  const serfKey = SerfManager.getSerfBotKey(db, playerJid);
  if (!serfKey) {
    return {
      dropped: true,
      reason: 'no-serf',
      message: '⚠️ Set up a Serf using /setserf @bot to receive DM notifications!'
    };
  }

  // IRON WALL: If player HAS a Serf, ONLY that specific Serf socket can send the DM!
  // Push #101: offline / stalled / failing → QUEUED for that same serf (never another bot).
  return _serfSendOrQueue(db, serfKey, playerJid, content);
}

async function sendHiChorus(chatId, responses, quotedMsg) {
  // Per-response isolation: one dead socket must NEVER abort the chorus or
  // cause duplicates — failures are collected and reported so the caller
  // can gap-fill ONLY the missing greetings. Never throws for send faults.
  const delivered = [];
  const failed = [];
  for (let i = 0; i < responses.length; i++) {
    const { personalityKey, displayName, text, attachment } = responses[i];
    try {
      const sock = botSockets[personalityKey];
      if (!sock || !sock.user?.id) { failed.push(personalityKey); continue; }

      const replyOpts = quotedMsg ? { quoted: quotedMsg, asSelf: true } : { asSelf: true };
      if (text && String(text).trim()) { // Push #28: silence blank chorus lines
        await sock.sendMessage(chatId, { text }, replyOpts);
      }

      if (attachment) {
        await sendAttachment(sock, chatId, attachment);
      }
      delivered.push(personalityKey);
    } catch (e) {
      console.error(`❌ sendHiChorus [${personalityKey}] failed:`, e.message);
      failed.push(personalityKey);
    }

    if (i < responses.length - 1) {
      await new Promise(r => setTimeout(r, 800));
    }
  }
  return { delivered, failed };
}

function getActiveSocket(chatId) {
  const PersonalityManager = require('./PersonalityManager');
  // Push #55: send through the active bot only when it can actually send.
  const activeKey = PersonalityManager.getActiveBot(chatId);
  if (activeKey && isBotUsable(activeKey)) return botSockets[activeKey];
  // Push #74: in a GROUP only a bot that is actually a member of that group
  // may stand in — never "any socket" (that is how a non-active bot ended up
  // posting in other bots' GCs).
  if (String(chatId || '').endsWith('@g.us')) {
    let present = [];
    try { present = (PersonalityManager.getPresentBots(chatId) || []).filter(isBotUsable).sort(); } catch (e) {}
    if (present.length) return botSockets[present[0]];
    if (activeKey && botSockets[activeKey]?.user?.id) return botSockets[activeKey];
    return null;
  }
  return getAnySocket();
}

module.exports = {
  dmRoute, noteFreshInbound, __setSocketForTest: (k, s) => { if (process.env.ASTRA_TEST) { if (s) botSockets[k] = s; else delete botSockets[k]; } }, // Push #101b
  _pace,
  isOwnBotNumber: _isOwnBotNumber, // Push #96b: sibling-bot guard for moderation paths
  getInboundTrace: () => _inboundTrace,
  connectBot,
  reconnectPolicy,
  RECONNECT_MAX_MS,
  startAstraLink,
  // Push #55: bot liveness / health
  isBotUsable,
  getFirstUsableSocketKey,
  botHealthReport,
  clearSendHealth, markRestart, stopLink,
  markSendResult,
  startStallSweeper,
  readConfigCached,
  getPairingSession,
  listPairingSessions,
  QR_VALID_MS,
  isPlausibleQr,
  // Push #63: WhatsApp version lookup (cached / 8s timeout / bundled fallback)
  getWaVersion,
  _bundledWaVersion,
  _waVersionTestReset,
  revokeSessionDir,
  getSocket,
  relinkStatus, sendBootStatusReport, SqliteAuth, FORBIDDEN_MAX,
  queueSerfDM, flushSerfOutbox, outboxSize,
  getPendingSocket,
  getLatestQr,
  getAllSockets,
  getAnySocket,
  getHostSocket,
  getHostKey,
  shouldHandleDMCommand,
  setBootOptionsFactory,
  healBadMac,
  isChatAddressed,
  isChatbotMuted,
  _inChatWindow,
  _touchChatWindow,
  isBotMentioned,
  isBotQuoted,
  sameBareUser,
  sendAs,
  sendHiChorus,
  sendAttachment,
  canSendDM,
  safeSendDM,
  getActiveSocket,
  chatHealthy,
  senderHealthy, chatDecryptOk, canAutoAct, noteDecryptFailure, noteDecryptSuccess,
  // Push #47: defined internally (line ~99) but never exported, so the
  // offline-active-bot failover in handlers/rpgCommandHandler.js called
  // undefined → TypeError → swallowed by its empty catch. Groups stayed silent
  // when their active bot dropped instead of failing over.
  getFirstOnlineSocketKey,
  backupAuthToDisk, backupAuthToDB,
  restoreAuth, restoreAuthFromDB,
  _bootstrapDispatcher,
  _isOwnBotNumber,
  _recordSentId,
  _fmtHMS,
  _rememberSentProto,
  _getSentProto,
  getSendLog, inspectOutgoing,
  _wasSentByUs,
  _sockets: () => botSockets,
  _pairing: () => pairingSessions,   // introspection/test hook
};
