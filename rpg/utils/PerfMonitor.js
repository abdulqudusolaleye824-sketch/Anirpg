/**
 * ╔══════════════════════════════════════════════════════════════╗
 * ║           Astra — PerfMonitor (event-loop + persistence)     ║
 * ╚══════════════════════════════════════════════════════════════╝
 *
 * Push #47. "The bot is slow / not responding" was never observable before: the
 * cost was the whole-document serialize on every save (381 call sites), which
 * blocks the loop the WhatsApp sockets need. This module makes it visible and
 * cheap to check:
 *
 *   • counters.writes / serializes / coalescedSaves  → is persistence thrashing?
 *   • counters.lastSerializeMs / lastWriteMs          → how long the loop stalls
 *   • counters.lagMs / maxLagMs                       → measured event-loop drift
 *   • a throttled 🐌 log line whenever lag > 1.5s
 *
 * Exposed in chat via /dbstatus and over HTTP at /api/db-health.
 */
'use strict';

const LAG_WARN_MS = 1500;
const LAG_THROTTLE_MS = 60_000;

const counters = {
  writes: 0, // JSON recovery-mirror writes
  sqliteWrites: 0,
  serializes: 0,
  coalescedSaves: 0,
  savesRequested: 0,
  lagMs: 0,
  maxLagMs: 0,
  lastSerializeMs: 0,
  lastSQLiteWriteMs: 0,
  lastWriteMs: 0,
  startedAt: Date.now(),
};

let _last = 0;
let _warnAt = 0;

/** One tick of the 1s heartbeat — drift = time the loop could not run. */
function tick() {
  try {
    const now = Date.now();
    if (_last) {
      const drift = now - _last - 1000;
      counters.lagMs = Math.max(0, drift);
      if (drift > counters.maxLagMs) counters.maxLagMs = drift;
      if (drift > LAG_WARN_MS && now - _warnAt > LAG_THROTTLE_MS) {
        _warnAt = now;
        const _mu = process.memoryUsage(); const _st = (() => { try { const r = require('./SlowTask').recent; return r.slice(-3).map(x => `${x.ms}ms ${x.label.slice(0, 60)}`).join(' | ') || 'no slow task seen (GC?)'; } catch (e) { return '?'; } })(); console.error(`🐌 EVENT LOOP LAG ${drift}ms — heap ${Math.round(_mu.heapUsed / 1048576)}MB rss ${Math.round(_mu.rss / 1048576)}MB — recent slow: ${_st} (last serialize ${counters.lastSerializeMs}ms, writes ${counters.writes}, saves merged ${counters.coalescedSaves}). If this repeats, check DB size and inline blobs: /dbstatus`);
      }
    }
    _last = now;
  } catch (e) { /* monitoring must never break the bot */ }
}

function snapshot() {
  return {
    ...counters,
    uptimeSec: Math.round((Date.now() - counters.startedAt) / 1000),
    savesPerWrite: counters.sqliteWrites ? +(counters.savesRequested / counters.sqliteWrites).toFixed(1) : 0,
  };
}

function format() {
  const s = snapshot();
  return [
    `⏱️ *PERFORMANCE*`,
    `  🐌 loop lag now: *${s.lagMs}ms* · worst: *${s.maxLagMs}ms*`,
    `  🧮 SQLite save: *${s.lastSQLiteWriteMs}ms* · JSON serialize: *${s.lastSerializeMs}ms* · mirror I/O: *${s.lastWriteMs}ms*`,
    `  💾 SQLite commits: *${s.sqliteWrites}* · JSON mirror writes: *${s.writes}* · serializes: *${s.serializes}*`,
    `  📊 saveDatabase() calls per SQLite commit: *${s.savesPerWrite}* (higher = the coalescer is doing its job)`,
  ].join('\n');
}

module.exports = { counters, tick, snapshot, format, LAG_WARN_MS };
