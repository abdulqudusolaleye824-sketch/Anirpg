'use strict';

// ═══════════════════════════════════════════════════════════════
// SAIYAN WARRIOR — forms, upkeep, aftermath
// ═══════════════════════════════════════════════════════════════
// Values follow DJO's class guide. ATK/DEF/SPD are PHYSICALLY multiplied on the
// player (LAYER 5 of StatScaling) so /stats, raids, dungeons and PvP all read the
// transformed numbers; revert is exact even after a level-up rebuild.
//   · Form multipliers: SS ×4 · SS2 ×5 · SS3 ×6 · SSG ×6.5 · SS4 ×6.8 · SSB ×7
//     · Blue Evolved ×8 · Beast ×8.5 · Ultra Ego ×8.5 (rises to ×10 as HP falls)
//     · UI Sign ×9 · MUI ×10 · Kaioken ×2 stacked on top of the current form.
//   · HP pool (12-02): every form multiplies max HP by ≈ 1+(ATK−1)×0.5
//     (MUI ≈ ×5.5, SSG ≈ ×3.75 …) — Great Ape keeps its explicit ×3 HP chassis.
//   · Upkeep PER COMBAT ACTION (turn) of the form's tier: base 10 · ascended 15
//     · god 5 · ss4 20 · transcendent 30. Each transformation SKILL level cuts
//     · the upkeep by 20% multiplicatively and raises the form's ATK multiplier
//     · by +25% (gentler than the ×1.75 ladder so MUI can't one-shot raids).
//     · Not enough Ki → the form breaks (with aftermath). DJO revamp 1.0.244.
//   · Aftermath: Weaken 5 (base) / 8 (ascended) / 10 (transcendent) + Bleed 3t,
//     +1 turn each per 5 turns the form was held (max +3).
// ═══════════════════════════════════════════════════════════════

const FORMS = [
  { name: 'Great Ape', aliases: ['Oozaru'], level: 3, tier: 'base', atk: 3, hp: 3, speed: 0.7 },
  { name: 'Super Saiyan', level: 5, tier: 'base', mult: 4 },
  { name: 'Kaioken', level: 6, tier: 'base', mult: 2, stack: true, hpCost: 0.10 },
  { name: 'Super Saiyan 2', aliases: ['SS2'], level: 8, tier: 'base', mult: 5 },
  { name: 'Ultimate Gohan', level: 9, tier: 'ascended', mult: 5, noAftermath: true },
  { name: 'Majin Vegeta', level: 10, tier: 'ascended', atk: 5.5, def: 3 },
  { name: 'Super Saiyan 3', aliases: ['SS3'], level: 12, tier: 'ascended', mult: 6 },
  { name: 'Super Saiyan God', aliases: ['SSG', 'God', 'SS God'], level: 20, tier: 'god', mult: 6.5 },
  { name: 'Super Saiyan 4', aliases: ['SS4'], level: 22, tier: 'ss4', mult: 6.8, regen: 0.15, burnImmune: true, needsOozaru: true },
  { name: 'Super Saiyan Blue', aliases: ['SSB'], level: 25, tier: 'god', mult: 7 },
  { name: 'Blue Evolved', aliases: ['SSB Evolved'], level: 30, tier: 'god', mult: 8, armorPen: 30 },
  { name: 'Super Saiyan Beast', aliases: ['Beast', 'Beast Gohan'], level: 40, tier: 'transcendent', mult: 8.5, critDamage: 50 },
  { name: 'Ultra Ego', level: 45, tier: 'transcendent', mult: 8.5, missingHpStep: 0.25, maxMult: 10, hitHpCost: 0.10 },
  { name: 'Ultra Instinct Sign', aliases: ['UI Sign', 'Ultra Instinct'], level: 50, tier: 'transcendent', mult: 9, dodge: 40 },
  { name: 'Mastered Ultra Instinct', aliases: ['MUI'], level: 60, tier: 'transcendent', mult: 10, dodge: 70, oncePerFight: true },
];

// Upkeep per combat action, by tier (class guide, per-turn revamp 1.0.244).
const TIER_UPKEEP = { base: 10, ascended: 15, god: 5, ss4: 20, transcendent: 30 };
const TIER_WEAKEN = { base: 5, ascended: 8, god: 8, ss4: 8, transcendent: 10 };
const AFTERMATH_BLEED = 3;
const SURGE_FORMS = new Set(['Super Saiyan', 'Super Saiyan 2', 'Super Saiyan 3', 'Super Saiyan 4', 'Ultimate Gohan', 'Majin Vegeta', 'Super Saiyan Blue', 'Blue Evolved']);
const FORM_STATS = ['maxHp', 'atk', 'def', 'speed'];

const cc = (p) => { const raw = typeof p?.class === 'string' ? p.class : p?.class?.name; return String(raw || p?.classBase || '').toLowerCase() === 'saiyan warrior'; };
function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function findForm(name) { const n = norm(name); return FORMS.find(f => norm(f.name) === n || (f.aliases || []).some(a => norm(a) === n)) || null; }
function level(p) { return Math.max(1, Number(p?.level || p?.stats?.level || 1)); }
function upkeepFor(f, skillLevel) {
  if (!f) return 0;
  const base = TIER_UPKEEP[f.tier] || TIER_UPKEEP.base;
  const lv = Math.max(1, Number(skillLevel) || 1);
  return Math.max(1, Math.ceil(base * Math.pow(0.8, lv - 1))); // −20% per transformation skill level
}

/** Combat multipliers for the active form (Ultra Ego rises as HP falls; Kaioken stacks ×2). */
function formMultiplier(p, form = p?.saiyanForm) {
  if (!form) return { atk: 1, def: 1, speed: 1, armorPen: 0, critDamage: 0, dodge: 0 };
  const f = findForm(form); if (!f) return { atk: 1, def: 1, speed: 1, armorPen: 0, critDamage: 0, dodge: 0 };
  let mult = f.mult || 1;
  if (f.missingHpStep) {
    const hp = Number(p?.stats?.hp || 0), max = Math.max(1, Number(p?.stats?.maxHp || 1));
    mult = Math.min(f.maxMult, mult + Math.floor((1 - hp / max) * 10) * f.missingHpStep);
  }
  if (f.name === 'Kaioken') return { atk: 2, def: 2, speed: 2, armorPen: 0, critDamage: 0, dodge: 0 };
  const k = p.saiyanKaioken ? 2 : 1;
  const skillBoost = 1 + 0.25 * Math.max(0, (Number(p.saiyanFormSkillLevel) || 1) - 1); // DJO revamp: form skill level raises the form's damage bonus
  return { atk: (f.atk || mult) * k * skillBoost, def: (f.def || mult) * k, speed: (f.speed || mult) * k, armorPen: f.armorPen || 0, critDamage: f.critDamage || 0, dodge: f.dodge || 0 };
}

/**
 * HP multiplier for a form (owner, 12-02): HP scales at half the form's ATK growth —
 *   HP mult ≈ 1 + (ATK − 1) × 0.5   →  MUI (ATK ×10) ≈ ×5.5, SS (×4) ×2.5 …
 * Great Ape keeps its explicit ×3 HP pool (a beast chassis, not a ki form).
 * Kaioken (×2) → ×1.5.
 */
function hpMultFor(f) {
  if (!f) return 1;
  if (f.hp != null) return Math.max(1, Number(f.hp) || 1); // explicit override (Great Ape ×3)
  const atk = Number(f.atk || f.mult || 1) || 1;
  return Math.max(1, 1 + (atk - 1) * 0.5);
}

/** Multipliers that are PHYSICALLY on the player's stats right now (1× when not applied). */
function appliedMultipliers(p) {
  const a = p && p.saiyanFormApplied;
  if (!a || !p.saiyanForm) return { atk: 1, def: 1, speed: 1, maxHp: 1 };
  return { atk: Number(a.mults?.atk) || 1, def: Number(a.mults?.def) || 1, speed: Number(a.mults?.speed) || 1, maxHp: Number(a.mults?.maxHp) || 1 };
}

function _effMaxHp(p) { try { return require('./GearSystem').effectiveMaxHp(p); } catch (e) { return Number(p?.stats?.maxHp) || 1; } }

/** LAYER 5 apply: multiply ATK/DEF/SPD (and Great Ape's HP pool) on the live stats. */
function applyFormStats(p, f) {
  if (!p || !p.stats) return null;
  const form = typeof f === 'string' ? findForm(f) : (f || findForm(p.saiyanForm));
  if (!form || !p.saiyanForm) return null;
  revertFormStats(p, { silent: true }); // always start from a clean, un-transformed base
  const m = formMultiplier(p, form.name);
  const mults = { atk: Number(m.atk) || 1, def: Number(m.def) || 1, speed: Number(m.speed) || 1, maxHp: hpMultFor(form) }; // 12-02: HP mult ≈ 1+(ATK−1)×0.5 (Great Ape keeps ×3)
  const pre = {}, applied = {};
  for (const k of FORM_STATS) {
    const cur = Number(p.stats[k]) || 0;
    const mult = Number(mults[k]) || 1;
    const add = Math.round(cur * (mult - 1)); // may be negative (Great Ape's ×0.7 SPD)
    pre[k] = cur; applied[k] = add; p.stats[k] = cur + add;
  }
  p.saiyanFormApplied = { form: form.name, mults, pre, applied, at: Date.now() };
  // HP: a ×3 pool (Great Ape) also fills proportionally, capped by the real ceiling.
  if (mults.maxHp !== 1) {
    const cap = _effMaxHp(p);
    p.stats.hp = Math.max(1, Math.min(cap, Math.round((Number(p.stats.hp) || 1) * mults.maxHp)));
  }
  return p.saiyanFormApplied;
}

/** LAYER 5 revert: exact restore, safe even if the stats were rebuilt mid-form. */
function revertFormStats(p, { silent = false } = {}) {
  const a = p && p.saiyanFormApplied;
  if (!a || !p.stats) return null;
  const frac = (Number(p.stats.hp) || 0) / Math.max(1, Number(p.stats.maxHp) || 1);
  for (const k of FORM_STATS) {
    const cur = Number(p.stats[k]) || 0;
    const add = Number(a.applied[k]) || 0;
    const pre = Number(a.pre[k]);
    let v;
    if (Math.abs(cur - (pre + add)) <= 1) v = pre;                        // untouched → exact
    else if (add > 0 && cur <= pre + Math.floor(add / 2)) v = cur;        // rebuilt while formed → leave
    else v = Math.max(0, cur - add);                                      // grew during the form → strip the bonus
    p.stats[k] = Math.max(k === 'maxHp' ? 1 : 0, v);
  }
  delete p.saiyanFormApplied;
  if (Number(a.mults?.maxHp) !== 1) {
    const cap = _effMaxHp(p);
    p.stats.hp = Math.max(1, Math.min(cap, Math.ceil(cap * frac)));
  }
  if (!silent && p.stats.energy > p.stats.maxEnergy) p.stats.energy = p.stats.maxEnergy;
  return a;
}

/** Called after every stat rebuild (StatAllocationSystem / StatScaling.recompute). */
function reapplyFormStats(p) {
  if (!p || !p.stats || !p.saiyanForm) return false;
  const f = findForm(p.saiyanForm); if (!f) return false;
  const a = p.saiyanFormApplied;
  if (!a) { applyFormStats(p, f); return true; }
  let need = false;
  for (const k of FORM_STATS) {
    const cur = Number(p.stats[k]) || 0, add = Number(a.applied?.[k]) || 0, pre = Number(a.pre?.[k]);
    if (Math.abs(cur - (pre + add)) <= 1) continue;                        // form still on
    if (add > 0 && cur <= pre + Math.floor(add / 2)) { need = true; break; } // rebuilt → bonus gone
    if (add < 0) { need = true; break; }                                    // debuff wiped by rebuild
  }
  if (!need) return false;
  applyFormStats(p, f);
  return true;
}

function cast(p, name, opts) {
  if (!cc(p)) return { ok: false, error: 'Saiyan forms are only available to Saiyan Warriors.' };
  const f = findForm(name); if (!f) return { ok: false, error: 'Unknown Saiyan form.' };
  const _opts = opts || {};
  // DJO revamp: a transformation rune stone (a bonus Ultra Instinct rune, e.g.) bypasses the level gate.
  if (level(p) < f.level) {
    let _learned = false;
    try { _learned = require('./SkillRunes').isLearned(p, f.name); } catch (e) {}
    if (!_learned) return { ok: false, error: `${f.name} unlocks at level ${f.level}.` };
  }
  let formSkillLevel = Math.max(1, Number(_opts.skillLevel) || 0);
  if (!formSkillLevel) {
    try { const _r = require('./SkillCatalog').resolveSkill(p, f.name, { allowLibrary: true }); formSkillLevel = Math.max(1, Number((_r && ((_r.entry && _r.entry.level) || (_r && _r.skill && _r.skill.level))) || 1) || 1); } catch (e) {}
  }
  if (f.needsOozaru && !p.saiyanOozaruThisFight) return { ok: false, error: 'Super Saiyan 4 requires Great Ape (Oozaru) earlier in this fight.' };
  if (f.oncePerFight && p.saiyanMUIUsed) return { ok: false, error: 'Mastered Ultra Instinct has already been used this fight.' };
  const old = p.saiyanForm && findForm(p.saiyanForm);
  if (f.name !== 'Kaioken') p.saiyanFormSkillLevel = formSkillLevel; else p.saiyanKaiokenSkillLevel = formSkillLevel;
  const upkeep = upkeepFor(f, formSkillLevel);
  const reserve = upkeep;
  if (f.name === 'Kaioken') {
    // Kaioken STACKS ×2 on top of the form already held (guide), it does not
    // replace it. A second cast turns the stack off again.
    if (p.saiyanKaioken) {
      p.saiyanKaioken = false;
      const baseForm = findForm(p.saiyanForm);
      if (baseForm) applyFormStats(p, baseForm);
      return { ok: true, form: f, cost: 0, upkeep, stacked: false, unstacked: true };
    }
    if ((Number(p.stats?.energy) || 0) < reserve) return { ok: false, error: `Not enough Ki — Kaioken needs ${reserve} for upkeep.` };
    if (old && old.name !== 'Kaioken') {
      p.saiyanKaioken = true;
      applyFormStats(p, old);
      return { ok: true, form: f, cost: 0, upkeep, stacked: true, on: old.name };
    }
    p.saiyanForm = 'Kaioken'; p.saiyanFormTier = f.tier; p.saiyanFormTurns = 0; p._saiyanKiTickAt = Date.now(); p.saiyanKaioken = false; p.saiyanLegendarySurgeUsed = false;
    applyFormStats(p, f);
    return { ok: true, form: f, cost: 0, upkeep, stacked: false, replaced: null };
  }
  if (old && old.name === f.name) return { ok: false, error: `${f.name} is already active.` };
  if ((Number(p.stats?.energy) || 0) < reserve) return { ok: false, error: `Not enough Ki — ${f.name} needs ${reserve} for upkeep.` };
  if (old && old.name !== f.name) endForm(p, { switching: true });
  p.saiyanForm = f.name; p.saiyanFormTier = f.tier; p.saiyanFormTurns = 0; p._saiyanKiTickAt = Date.now(); p.saiyanLegendarySurgeUsed = false; p.saiyanKaioken = false;
  if (f.name === 'Great Ape') p.saiyanOozaruThisFight = true;
  if (f.name === 'Mastered Ultra Instinct') p.saiyanMUIUsed = true;
  applyFormStats(p, f);
  return { ok: true, form: f, cost: 0, upkeep, stacked: false, replaced: old ? old.name : null };
}

function endForm(p, { switching = false, voluntary = false } = {}) {
  const f = findForm(p?.saiyanForm); if (!f) return null;
  const turns = Math.max(0, Number(p.saiyanFormTurns) || 0);
  revertFormStats(p);
  p.saiyanForm = null; delete p._saiyanKiTickAt; p.saiyanFormTier = null; p.saiyanFormTurns = 0; p.saiyanKaioken = false;
  if (switching || f.noAftermath) return { form: f.name, aftermath: null };
  const weaken0 = TIER_WEAKEN[f.tier] || TIER_WEAKEN.base;
  const extra = Math.min(3, Math.floor(turns / 5));           // +1 per 5 turns held, max +3
  const weaken = weaken0 + extra;
  const bleed = AFTERMATH_BLEED + extra;
  p.saiyanAftermath = { weaken, bleed, remaining: Math.max(weaken, bleed), form: f.name };
  p.statusEffects = Array.isArray(p.statusEffects) ? p.statusEffects : [];
  for (const [type, duration] of [['weaken', weaken], ['bleed', bleed]]) {
    const ex = p.statusEffects.find(e => String(e.type || '').toLowerCase() === type);
    if (ex) ex.duration = Math.max(Number(ex.duration) || 0, duration);
    else p.statusEffects.push({ type, duration, source: 'saiyan-form-aftermath' });
  }
  return { form: f.name, aftermath: p.saiyanAftermath, voluntary };
}
function revert(p) { if (!cc(p)) return { ok: false, error: 'Only Saiyan Warriors can revert forms.' }; const ended = endForm(p, { voluntary: true }); return ended ? { ok: true, ...ended } : { ok: false, error: 'You are not transformed.' }; }

function upkeep(p) {
  if (!cc(p) || !p.saiyanForm) return null;
  const f = findForm(p.saiyanForm); if (!f) return endForm(p);
  if (Number(p.saiyanLegendarySurgeTurns) > 0) p.saiyanLegendarySurgeTurns--;
  const cost = upkeepFor(f, Number(p.saiyanFormSkillLevel) || 1) + (p.saiyanKaioken ? upkeepFor(findForm('Kaioken'), Number(p.saiyanKaiokenSkillLevel) || 1) : 0);
  if ((Number(p.stats?.energy) || 0) < cost) { p.stats.energy = 0; const ended = endForm(p); return { ...ended, upkeep: cost, broke: true }; }
  p.stats.energy -= cost; p.saiyanFormTurns = (Number(p.saiyanFormTurns) || 0) + 1;
  const hpCost = f.hpCost || (p.saiyanKaioken && f.name !== 'Kaioken' ? 0.10 : 0);
  if (hpCost) { const max = Number(p.stats?.maxHp) || 100; p.stats.hp = Math.max(1, (Number(p.stats.hp) || 0) - Math.ceil(max * hpCost)); }
  if (f.regen) { const max = Number(p.stats?.maxHp) || 100; p.stats.hp = Math.min(max, (Number(p.stats.hp) || 0) + Math.floor(max * f.regen)); }
  let surge = false;
  if (SURGE_FORMS.has(f.name) && !p.saiyanLegendarySurgeUsed && Math.random() < 0.50) { p.saiyanLegendarySurgeUsed = true; p.saiyanLegendarySurgeTurns = 2; surge = true; }
  return { form: f.name, upkeep: cost, tier: f.tier, surge };
}

// Transformations persist across turns. DJO revamp: form upkeep is charged per combat ACTION (markCombatAction ->
// onCombatAction), never on the wall clock — no more Ki drain while idling.
// Kept as a compatibility shim for RegenManager's "is the Saiyan formed" check.
function tickFormKi(p, now = Date.now()) {
  if (!cc(p) || !p.saiyanForm || !p.stats) return { active: false, drained: 0 };
  if (Number(p.stats.hp) <= 0) { const ended = endForm(p); return { active: false, drained: 0, ended: true, form: ended?.form }; }
  return { active: true, drained: 0 };
}

function resetFight(p) { if (!p) return; delete p.saiyanOozaruThisFight; delete p.saiyanMUIUsed; delete p.saiyanLegendarySurgeUsed; delete p.saiyanLegendarySurgeTurns; delete p.saiyanNeverYieldUsed; delete p.saiyanCharging; delete p.saiyanGenkiReady; delete p.saiyanGenkiReadyAt; delete p.saiyanKaioTurns; delete p.saiyanKaioHpPct; delete p._saiyanUpkeepAt; delete p.saiyanZenkaiStacks; delete p.saiyanPvpZenkaiTurn; delete p.saiyanCounterPct; delete p.saiyanCounterTurns; delete p.saiyanCounterFresh; delete p.saiyanCounterFired; delete p.saiyanFormSkillLevel; delete p.saiyanKaiokenSkillLevel; }
function chargeUltraEgoHit(p, damage) { if (!cc(p) || findForm(p?.saiyanForm)?.name !== 'Ultra Ego' || !(Number(damage) > 0)) return 0; const cost = Math.ceil(Number(damage) * 0.10); p.stats.hp = Math.max(0, (Number(p.stats?.hp) || 0) - cost); if (p.stats.hp <= 0) endForm(p); return cost; }
function prepareSkillEntry(entry, p) { if (!entry || !cc(p)) return entry; const out = { ...entry, buffs: (entry.buffs || []).map(x => ({ ...x })), debuffs: (entry.debuffs || []).map(x => ({ ...x })) }; if (entry.saiyanEffect === 'zenkaiSurge') { const pct = p.stats?.maxHp ? 100 * (Number(p.stats.hp || 0) / Number(p.stats.maxHp)) : 100; const stacks = Math.min(5, Math.floor((100 - pct) / 10)); const scale = Math.pow(1.75, Math.max(0, (Number(entry.level) || 1) - 1)); out.buffs = [{ stat: 'atk', amount: Math.round(10 * stacks * scale), duration: 3 }]; out.cleanse = true; out.usableWhileControlled = true; } if (entry.saiyanEffect === 'instantStep') { out.immuneTurns = 1; out.counterPct = 200; } if (entry.saiyanEffect === 'royalPresence') { out.damageTakenPct = Number(entry.selfDamageTakenPct) || 30; out.damageTakenTurns = Number(entry.duration) || 2; } return out; } // DJO revamp: Zenkai cleanses ALL debuffs & is castable while controlled
function noteSkillCast(p, entry) { if (!cc(p) || !entry) return null; if (entry.saiyanEffect === 'kaioAura') { p.saiyanKaioTurns = 3; p.saiyanKaioHpPct = 8; } if (entry.saiyanEffect === 'instantStep') { p.saiyanCounterPct = Number(entry.counterPct) || 200; p.saiyanCounterTurns = 1; p.saiyanCounterFresh = true; } if (entry.saiyanEffect === 'genkiBomb') { if (!p.saiyanCharging) { p.saiyanCharging = true; p.saiyanGenkiReady = true; return { charging: true }; } p.saiyanCharging = false; p.saiyanGenkiReady = false; return { released: true }; } // DJO revamp: turn-based charge — next cast releases
  return null; }
function onCombatAction(p) { if (!cc(p)) return null; let kaioLoss = 0; if (Number(p.saiyanKaioTurns) > 0) { const mx = Number(p.stats?.maxHp) || 100; kaioLoss = Math.ceil(mx * (Number(p.saiyanKaioHpPct) || 8) / 100); p.stats.hp = Math.max(1, (Number(p.stats.hp) || 0) - kaioLoss); p.saiyanKaioTurns--; if (!p.saiyanKaioTurns) delete p.saiyanKaioHpPct; } if (p.saiyanCharging) p.saiyanGenkiReady = true; let formTick = null; try { if (p.saiyanForm) formTick = upkeep(p); } catch (e) {} if (p.saiyanCounterFresh) { delete p.saiyanCounterFresh; } else if (Number(p.saiyanCounterTurns) > 0) { p.saiyanCounterTurns--; if (p.saiyanCounterTurns <= 0) { delete p.saiyanCounterPct; delete p.saiyanCounterTurns; delete p.saiyanCounterFired; } } return { kaioLoss, upkeep: formTick && formTick.upkeep ? formTick.upkeep : 0, formBroke: !!(formTick && (formTick.broke || formTick.aftermath !== undefined)), form: formTick ? formTick.form : null, surge: !!(formTick && formTick.surge), genkiReady: !!p.saiyanGenkiReady }; }
function tryNeverYield(p, incoming) { if (!cc(p) || !p.stats || p.saiyanNeverYieldUsed || !(Number(incoming) > 0) || Number(p.stats.hp) - Number(incoming) > 0) return null; p.saiyanNeverYieldUsed = true; const max = Number(p.stats.maxHp) || 100, target = Math.ceil(max * .35), hp = Number(p.stats.hp) || 0; const actual = Math.max(0, hp - target); if (hp < target) p.stats.hp = target; p.tempBuffs = p.tempBuffs || {}; p.tempBuffs.saiyanNeverYield = { stat: 'atk', amount: 50, duration: 3 }; return { damage: actual, hp: p.stats.hp, prevented: Math.max(0, Number(incoming) - actual) }; }
function bossDamageMult(p, target) { if (!cc(p) || !target) return 1; const higher = target.isBoss || target.boss || rankValue(target.rank || target.tier) > rankValue(p.awakenRank || p.rank); return higher ? 1.2 : 1; }
function rankValue(r) { return ({ F: 1, E: 2, D: 3, C: 4, B: 5, A: 6, S: 7, SS: 8, SSS: 9 })[String(r || '').toUpperCase()] || 0; }
function formFlags(p) { const f = findForm(p?.saiyanForm); return { burnImmune: !!f?.burnImmune, ccImmune: !!f?.ccImmune || Number(p?.saiyanLegendarySurgeTurns) > 0 || !!p?.saiyanCharging, armorPen: f?.armorPen || 0, critDamage: f?.critDamage || 0, dodge: f?.dodge || 0 }; }
// Saiyan Zenkai Boost: +1% ATK for every fight survived below 30% HP, max +15%.
// Lives outside the per-fight reset (it is permanent progression).
function noteSurvivedFight(p) {
  if (!cc(p) || !p.stats) return 0;
  const hp = Number(p.stats.hp) || 0, max = Math.max(1, Number(p.stats.maxHp) || 1);
  if (hp <= 0 || hp / max >= 0.30) return 0;
  const before = Math.max(0, Math.min(15, Number(p.saiyanZenkaiPct) || 0));
  if (before >= 15) return 0;
  p.saiyanZenkaiPct = before + 1;
  return 1;
}
function zenkaiPct(p) { return Math.max(0, Math.min(15, Number(p && p.saiyanZenkaiPct) || 0)); }
/** 12-02: one-line note for transformation skills in /skills — ATK at current level, Max HP mult, upkeep after the −20%/level discount. */
function transformSkillNote(entry, p) {
  if (!entry) return null;
  const isTransform = String(entry.saiyanEffect || '') === 'transformForm' || !!entry.formName;
  if (!isTransform) return null;
  const f = findForm(entry.formName || entry.name); if (!f) return null;
  const lv = Math.max(1, Number(entry.level) || 1);
  const hpMult = hpMultFor(f);
  const baseAtk = Number(f.atk || f.mult || 1) || 1;
  const atkNow = baseAtk * (1 + 0.25 * Math.max(0, lv - 1));
  const up = upkeepFor(f, lv);
  const baseUp = upkeepFor(f, 1);
  const r = (n) => String(Math.round(n * 10) / 10).replace(/\.0$/, '');
  return `ATK ×${r(atkNow)}${lv > 1 ? ` (base ×${r(baseAtk)} · +25%/Lv)` : ''} · ❤️ Max HP ×${r(hpMult)} · 🟡 Upkeep ${up} Ki/action${lv > 1 ? ` (base ${baseUp} · −20%/Lv)` : ''}`;
}

function removeClassState(p) { if (!p) return; revertFormStats(p); for (const k of Object.keys(p)) if (k.startsWith('saiyan') || k.startsWith('_saiyan')) delete p[k]; }
function revertText(p) { const f = findForm(p?.saiyanForm); if (!f) return 'You are not transformed.'; return `Revert ${f.name}?`; }

// ── Per-form transformation call-outs (class guide flavor, one set per form) ──
const FORM_CALLS = {
  'Great Ape': { aura: '🌕', lines: ['The moonlight hits and the sky goes red.', 'Bones lengthen. Armor splits. A colossal ape roars at the moon.', 'Nothing on this battlefield is your size anymore.'] },
  'Super Saiyan': { aura: '⚡', lines: ['The air turns to static. Loose stone lifts off the ground.', 'Golden light erupts — hair bleached, eyes burning green, aura screaming.', 'For the first time in a thousand years, a legend opens its eyes.'] },
  'Kaioken': { aura: '🔴', lines: ['A crimson shell snaps shut around the body.', 'Every heartbeat lands like a war drum. Muscles tear and rebuild mid-beat.', 'KAIŌ-KEN — power bought with the body itself.'] },
  'Super Saiyan 2': { aura: '⚡', lines: ['The golden aura thickens, then cracks.', 'Blue-white lightning whips the ground as the hair sharpens and the eyes go cold.', 'This is what a Super Saiyan becomes when it stops holding back.'] },
  'Ultimate Gohan': { aura: '💥', lines: ['No shouting. No aura. Just a quiet, terrible exhale.', 'The old limits peel away like dead skin — calm, complete, overwhelming.', 'Ultimate power, fully under control.'] },
  'Majin Vegeta': { aura: '🌀', lines: ['The Majin mark burns white-hot against the forehead.', 'Pride curdles into something hungry, and the aura turns violet.', 'He will win. He does not care what it costs.'] },
  'Super Saiyan 3': { aura: '🌩️', lines: ['The ground sinks a full inch under the pressure.', 'Golden hair pours down to the waist; the aura floods the arena like a tide.', 'The sky itself shudders — SUPER SAIYAN 3.'] },
  'Super Saiyan God': { aura: '🔥', lines: ['The battlefield falls silent — even the dust stops moving.', 'Divine ki ignites in a crimson halo; the body slims, the eyes turn red.', 'A god walks among hunters now.'] },
  'Super Saiyan 4': { aura: '🐒', lines: ['Primal fury answers the godly ki and the two fuse.', 'Red fur races over the arms, eyes blaze gold, the silhouette grows feral.', 'SUPER SAIYAN 4 — the apex of Saiyan instinct.'] },
  'Super Saiyan Blue': { aura: '🌌', lines: ['God ki and Super Saiyan collide, and the color burns out of the air.', 'A clear blue flame wraps the body, controlled to the millimeter.', 'SUPER SAIYAN BLUE.'] },
  'Blue Evolved': { aura: '💠', lines: ['The blue compresses until it hums like a struck bell.', 'Then it detonates — royal blue storm, armor of light.', 'BLUE EVOLVED. Power with no wasted motion.'] },
  'Super Saiyan Beast': { aura: '🐉', lines: ['A silver-white shockwave splits the arena in half.', 'The aura grows fangs. Instinct takes the wheel.', 'SAIYAN BEAST — raw, monstrous, precise.'] },
  'Ultra Ego': { aura: '🟣', lines: ['A violet aura devours the light around the body.', 'Every wound becomes fuel. The more it hurts, the wider the grin.', 'ULTRA EGO — pain is the power source.'] },
  'Ultra Instinct Sign': { aura: '🌠', lines: ['The body moves before the thought arrives.', 'A silver shimmer crawls over the skin; the eyes go still and empty.', 'ULTRA INSTINCT SIGN.'] },
  'Mastered Ultra Instinct': { aura: '✨', lines: ['The arena erupts in silver radiance.', 'Perfect calm. Perfect motion. No wasted breath, no wasted strike.', 'MASTERED ULTRA INSTINCT.'] },
};

function transformationLine(form, playerName = 'Saiyan') {
  const f = typeof form === 'string' ? findForm(form) : form; if (!f) return `✨ ${playerName} powers up!`;
  const call = FORM_CALLS[f.name] || { aura: '✨', lines: [`${f.name} awakens!`] };
  const m = f.name === 'Great Ape' ? { atk: 3, def: 3, speed: 0.7 } : { atk: f.atk || f.mult || 1, def: f.def || f.mult || 1, speed: f.speed || f.mult || 1 };
  const hpMult = hpMultFor(f);
  const multTxt = `⚔️ ATK ×${m.atk} · 🛡️ DEF ×${m.def} · 💨 SPD ×${m.speed}${hpMult !== 1 ? ` · ❤️ HP ×${hpMult}` : ''}`;
  const upkeep = upkeepFor(f);
  const wk = TIER_WEAKEN[f.tier] || TIER_WEAKEN.base;
  const extra = [`${call.aura} *${playerName}* — ${call.lines[0]}`, ...call.lines.slice(1)];
  extra.push(multTxt);
  extra.push(f.noAftermath ? `🟡 Upkeep ${upkeep} Ki / turn · ✨ No post-form Weaken or Bleed` : `🟡 Upkeep ${upkeep} Ki / turn · ⚠️ Aftermath: Weaken ${wk}t + Bleed ${AFTERMATH_BLEED}t (grows the longer you hold it)`);
  return extra.join('\n');
}

module.exports = {
  FORMS, TIER_UPKEEP, TIER_WEAKEN, AFTERMATH_BLEED, SURGE_FORMS, FORM_CALLS,
  isSaiyan: cc, findForm, formMultiplier, appliedMultipliers, hpMultFor,
  applyFormStats, revertFormStats, reapplyFormStats,
  cast, endForm, revert, upkeep, resetFight, removeClassState, revertText,
  chargeUltraEgoHit, formFlags, noteSurvivedFight, zenkaiPct, upkeepFor, tickFormKi,
  transformSkillNote,
  prepareSkillEntry, noteSkillCast, onCombatAction, tryNeverYield, bossDamageMult, transformationLine,
};
