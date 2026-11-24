// ═══════════════════════════════════════════════════════════════
// Push #88w — MONSTER-CLASS TRANSFORMATIONS
// Six castable transformations replace the Lv.10/20/30/40/50/60 slots of the
// Monster class ladder (every variant). Below Lv.15 only, a random BERSERK
// Quarter Transformation may trigger; Lv.15+ hunters transform only by casting.
// Transformations multiply ALL stats (ATK / DEF /
// SPD / max HP, current HP scaled with it) for N turns, everywhere (raids,
// dungeons, PvP). Stats are physically multiplied on the player and restored
// when the form ends; a safety sweep reverts anything older than 20 min.
// ═══════════════════════════════════════════════════════════════
'use strict';

const TIERS = [
  { key: 'quarter',       level: 10, name: 'Quarter Transformation',          mult: 5, turns: 3 },
  { key: 'quarter_full',  level: 20, name: 'Complete Quarter Transformation', mult: 5, turns: 10 },
  { key: 'half',          level: 30, name: 'Half Transformation',             mult: 5, turns: 3 },
  { key: 'half_full',     level: 40, name: 'Complete Half Transformation',    mult: 5, turns: 10 },
  { key: 'full',          level: 50, name: 'Full Transformation',             mult: 5, turns: 3 },
  { key: 'full_full',     level: 60, name: 'Complete Full Transformation',    mult: 5, turns: 10 },
];
const PASSIVE_CHANCE = 0;             // deprecated compatibility export: no passive proc at Lv.15+
const BERSERK_CHANCE = 0.47;          // per combat turn below Lv.15 only
const BERSERK_LEVEL = 15;
// Aftermath when ANY transformation ends: the body pays for it.
const AFTERMATH = [{ type: 'weaken', duration: 10 }, { type: 'stun', duration: 2 }, { type: 'bleed', duration: 7 }];
const MAX_AGE_MS = 20 * 60 * 1000;    // safety: no form outlives 20 minutes
const STATS = ['atk', 'def', 'speed', 'maxHp'];
const HP_MULT = 3;      // Push #103b: every form = ×3 max HP, ×5 ATK/DEF/SPD; tiers differ by duration. ONE transformation per fight (berserk + cast share it), no timed cooldown.
const REGEN_PCT = 4;    // Push #96h-z20: +4% max HP every transformed turn

function baseClass(player) {
  try { return String(require('./ClassPower').baseClassName(player) || ''); } catch (e) { return String(player?.classBase || player?.class || ''); }
}
function isMonster(player) { return !!player && /^monster$/i.test(baseClass(player)); }
function variantName(player) {
  if (!player) return 'Monster';
  const v = player.monsterVariant;
  if (v && typeof v === 'object' && v.name) return String(v.name);
  if (typeof v === 'string' && v) return v;
  const c = player.class && typeof player.class === 'object' ? player.class.name : player.class;
  return c && !/^monster$/i.test(String(c)) ? String(c) : 'Monster';
}
function skillName(tier, player) { return `${tier.name}: ${variantName(player)}`; }
function tierByName(name) {
  const n = String(name || '').toLowerCase();
  // longest names first so "Complete Quarter…" doesn't match "Quarter…"
  return TIERS.slice().sort((a, b) => b.name.length - a.name.length).find(t => n.startsWith(t.name.toLowerCase())) || null;
}
function isTransformSkill(entry) { return !!(entry && (entry.crimsonTransformation || entry.transform || tierByName(entry.name))); }

function active(player) {
  const t = player && player.transform;
  if (!t) return null;
  if ((t.turnsLeft || 0) <= 0 || Date.now() - (t.startedAt || 0) > MAX_AGE_MS) { end(player); return null; }
  return t;
}

function apply(player, tier, source = 'cast') {
  if (!player || !player.stats || !tier) return { ok: false, lines: [], error: 'No stats.' };
  // Lv.15+ Monster hunters may still cast a form, but passive/pack procs are disabled.
  if (source === 'passive' && Number(player.level || 1) >= BERSERK_LEVEL) return { ok: false, lines: [], error: 'Passive transformations end at Lv.15.' };
  const cur = active(player);
  if (cur) {
    if (cur.mult >= tier.mult) return { ok: false, lines: [], error: `Already transformed (*${cur.name}*, ${cur.turnsLeft} turn${cur.turnsLeft === 1 ? '' : 's'} left).` };
    end(player); // upgrade: drop the weaker form first
  }
  const mult = Number(tier.mult) || 1;
  const hpMult = tier.hpMult == null ? HP_MULT : Math.max(1, Number(tier.hpMult) || 1); // custom forms can leave max HP unchanged
  const applied = {}; const pre = {};
  for (const k of STATS) {
    const v = Number(player.stats[k]) || 0;
    const add = Math.floor(v * ((k === 'maxHp' ? hpMult : mult) - 1));
    applied[k] = add; pre[k] = v;
    player.stats[k] = v + add;
  }
  const hpBefore = Math.max(0, Number(player.stats.hp) || 0);
  player.stats.hp = Math.min(require('./GearSystem').effectiveMaxHp(player), Math.floor(hpBefore * hpMult));
  const berserk = source === 'passive' && (player.level || 1) < BERSERK_LEVEL;
  player.transform = {
    key: tier.key, name: skillName(tier, player), tierName: tier.name, mult, hpMult, regenPct: REGEN_PCT, turnsLeft: tier.turns + 1, // +1: the casting turn's tick
    variant: variantName(player), startedAt: Date.now(), applied, pre, source, berserk, crimson:!!tier.crimson, endDebuffs:Array.isArray(tier.endDebuffs)?tier.endDebuffs.map(x=>({...x})):null, applyDefaultAftermath:tier.applyDefaultAftermath,
  };
  const lines = [
    `🧬 *${player.name || 'Hunter'}* transforms — *${player.transform.name}*! ${source === 'passive' ? '(innate surge) ' : ''}×${mult} ATK/DEF/SPD${hpMult !== 1 ? ` · ×${hpMult} HP` : ''}${Number(tier.regenPct ?? REGEN_PCT) > 0 ? ` · 💚 +${Number(tier.regenPct ?? REGEN_PCT)}% HP regen/turn` : ''} for ${tier.turns} turns`,
    ...(berserk ? [`😈 *BERSERK!* The beast is in control — *${player.name || 'Hunter'}* attacks on their own and cannot be commanded. Teammates: stand clear during their turns!`] : []),
    `⚔️ ATK ${player.stats.atk} · 🛡️ DEF ${player.stats.def} · 💨 SPD ${player.stats.speed} · ❤️ ${player.stats.hp}/${(()=>{try{return require('./GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}`,
  ];
  return { ok: true, lines, transform: player.transform };
}

function applyAftermath(player, extraTurn = 0) {
  if (!player.statusEffects) player.statusEffects = [];
  for (const a of AFTERMATH) {
    const ex = player.statusEffects.find(e => String(e.type || '').toLowerCase() === a.type);
    const dur = a.duration + extraTurn;
    if (ex) ex.duration = Math.max(ex.duration || 0, dur); else player.statusEffects.push({ type: a.type, duration: dur, source: 'transformation' });
  }
  return `💔 The strain hits — *${player.name || 'Hunter'}* is WEAKENED (10t), STUNNED (2t) and BLEEDING (7t)!`;
}

// aftermath=true → weaken 10 / stun 2 / bleed 7 (natural end). Upgrades pass false.
function end(player, aftermath = false, fromTick = false) {
  const t = player && player.transform;
  if (!t) return null;
  const mult = Number(t.mult) || 1;
  try {
    // Fix (10-26, BUG-196/208/212): stats may have been REBUILT from base while the form was up (/stats, /addup, level-up,
    // gear, class refresh all call applyAllocationsToStats). Blindly subtracting the ×5 bonus from already-normal numbers
    // left hunters at 1/1 HP and double-digit ATK. Revert per stat against the snapshot instead.
    const a = t.applied || {}; const pre = t.pre || {};
    const maxBefore = Math.max(1, Number(player.stats.maxHp) || 1);
    const hpFrac = Math.min(1, Math.max(0, (Number(player.stats.hp) || 0) / maxBefore));
    for (const k of STATS) {
      const cur = Number(player.stats[k]) || 0; const add = Number(a[k]) || 0; const base = pre[k] != null ? Number(pre[k]) : null;
      let v;
      if (base == null) v = (cur - add) >= (add / Math.max(1, (k === 'maxHp' ? (Number(t.hpMult) || HP_MULT) : mult) - 1)) * 0.9 ? cur - add : cur; // legacy form (no snapshot): only subtract if the bonus is clearly still on
      else if (Math.abs(cur - (base + add)) <= 1) v = base;              // untouched since apply → exact revert
      else if (cur <= base + Math.floor(add / 2)) v = cur;               // already rebuilt (normal numbers) → leave it
      else v = Math.max(base, cur - add);                                // grew during the form (level-up etc.) → strip the bonus only
      player.stats[k] = Math.max(k === 'maxHp' ? 1 : 0, v);
    }
    const newMax = require('./GearSystem').effectiveMaxHp(player);
    const hpWas = Number(player.stats.hp) || 0;
    player.stats.hp = hpWas > 0 ? Math.max(1, Math.min(newMax, Math.ceil(newMax * hpFrac))) : 0; // keep the same HP fraction, never a stray 1
  } catch (e) {}
  delete player.transform;
  let line = `🧬 *${player.name || 'Hunter'}*'s ${t.tierName || 'transformation'} fades — back to normal form.`;
  if (aftermath) {
    try {
      if (Array.isArray(t.endDebuffs)) {
        player.tempBuffs=player.tempBuffs||{};
        for (const d of t.endDebuffs) { const stat=String(d.stat||''); if(!stat)continue; player.tempBuffs[`bloodExhaustion:${stat}`]={stat,amount:Number(d.amount)||0,duration:(Number(d.duration)||1)+(fromTick?1:0),source:d.source||'Blood Exhaustion'}; }
        line += `\n🩸 *Blood Exhaustion* sets in for ${Math.max(1,...t.endDebuffs.map(d=>Number(d.duration)||1))} turns: ${t.endDebuffs.map(d=>`${String(d.stat).toUpperCase()} ${Number(d.amount)<0?'−':'+'}${Math.abs(Number(d.amount)||0)}%`).join(', ')}.`;
      } else if (t.applyDefaultAftermath !== false) line += '\n' + applyAftermath(player, fromTick ? 1 : 0);
    } catch (e) {}
  }
  return line;
}

// Fix (10-26): called after any stat rebuild (StatAllocationSystem.applyAllocationsToStats). If a form is up, re-lay the
// bonus on top of the fresh base so the hunter stays transformed and the later revert is exact.
function reapply(player) {
  const t = player && player.transform; if (!t || !player.stats) return false;
  const mult = Number(t.mult) || 1, hpMult = Number(t.hpMult) || HP_MULT;
  t.applied = t.applied || {}; t.pre = t.pre || {};
  let changed = false;
  for (const k of STATS) {
    const cur = Number(player.stats[k]) || 0; const add = Number(t.applied[k]) || 0; const base = t.pre[k] != null ? Number(t.pre[k]) : null;
    if (base != null && Math.abs(cur - (base + add)) <= 1) continue;   // still transformed — nothing to do
    if (base != null && cur > base + Math.floor(add / 2)) continue;    // grew while transformed (buffs) — leave it
    const nb = cur; const na = Math.floor(nb * ((k === 'maxHp' ? hpMult : mult) - 1));
    t.pre[k] = nb; t.applied[k] = na; player.stats[k] = nb + na; changed = true;
  }
  if (changed) { try { const cap = require('./GearSystem').effectiveMaxHp(player); if ((player.stats.hp || 0) > cap) player.stats.hp = cap; } catch (e) {} }
  return changed;
}

// Called once per combat turn for the entity (UnifiedCombat.tickStatuses).
function tick(player) {
  const lines = [];
  if (!player || !player.stats) return lines;
  const t = player.transform;
  if (t) {
    // If a hunter crosses Lv.15 mid-form, preserve the transformation but return control immediately.
    if (t.berserk && Number(player.level || 1) >= BERSERK_LEVEL) {
      t.berserk = false;
      lines.push(`🧠 *${player.name || 'Hunter'}* has mastered the beast at Lv.${BERSERK_LEVEL} — BERSERK control ends; the form remains until it fades.`);
    }
    if (Date.now() - (t.startedAt || 0) > MAX_AGE_MS) { const l = end(player, true, true); if (l) lines.push(l); return lines; }
    t.turnsLeft = (t.turnsLeft || 0) - 1;
    if (t.turnsLeft <= 0) { const l = end(player, true, true); if (l) lines.push(l); }
    else {
      // Push #96h-z20: the transformed body knits itself — a slight regen pulse every turn (replaces the old ×5 HP pool).
      let regenTxt = '';
      try { const pct = Number(t.regenPct) || 0; if (pct > 0 && (player.stats.hp || 0) > 0) { const max = require('./GearSystem').effectiveMaxHp(player); const heal = Math.max(1, Math.floor(max * pct / 100)); const before = player.stats.hp; player.stats.hp = Math.min(max, before + heal); const got = player.stats.hp - before; if (got > 0) regenTxt = ` · 💚 +${got} HP`; } } catch (e) {}
      lines.push(`🧬 ${t.tierName}${t.berserk ? ' (BERSERK)' : ''} — ${t.turnsLeft} turn${t.turnsLeft === 1 ? '' : 's'} left${regenTxt}`);
    }
    return lines;
  }
  // Innate passive/BERSERK surge is for Monster hunters below Lv.15 only.
  // At Lv.15+ all transformations are intentional casts; never roll a random form.
  const level = Number(player.level || 1);
  if (!isMonster(player) || level >= BERSERK_LEVEL) return lines;
  let chance = BERSERK_CHANCE;
  // Push #92: PACK RULE — with another living Monster on the team the surge
  // chance is HALVED, but when it fires the whole pack rampages TOGETHER with
  // a combo bonus (+25% ATK for the duration). Lv.15+ packmates are excluded.
  const pack = packmates(player).filter(m => Number(m.level || 1) < BERSERK_LEVEL);
  if (pack.length) chance *= PACK_CHANCE_MULT;
  if (usedThisFight(player)) return lines; // one passive surge per fight
  if (Math.random() < chance) {
    const r = apply(player, TIERS[0], 'passive');
    if (r.ok) markUsed(player);
    if (r.ok) {
      lines.push(...r.lines);
      if (pack.length) {
        const joined = [player];
        for (const m of pack) { if (usedThisFight(m)) continue; const rr = apply(m, TIERS[0], 'passive'); if (rr.ok) { markUsed(m); joined.push(m); lines.push(...rr.lines); } }
        if (joined.length > 1) {
          for (const m of joined) _comboBoost(m);
          lines.push(`🐺 *PACK RAMPAGE!* ${joined.map(m => `*${m.name || 'Hunter'}*`).join(' & ')} rampage TOGETHER — combo strikes: +${Math.round((PACK_COMBO_MULT - 1) * 100)}% ATK while the pack rages!`);
        }
      }
    }
  }
  return lines;
}

// ── Push #92: pack context ──────────────────────────────────────────────
const PACK_CHANCE_MULT = 0.5;   // 2+ Monsters on a team → surge chance −50%
const PACK_COMBO_MULT = 1.25;   // joint rampage combo bonus (ATK)
let _pack = null;               // allies of the hunter currently ticking (set via withPack)
function withPack(allies, fn) {
  const prev = _pack; _pack = Array.isArray(allies) ? allies : null;
  try { return fn(); } finally { _pack = prev; }
}
function packmates(player) {
  if (!_pack || !player) return [];
  return _pack.filter(m => m && m !== player && m.stats && (m.stats.hp || 0) > 0 && isMonster(m) && !active(m)
    && !(m.jid && player.jid && m.jid === player.jid) && !(m.name && player.name && m.name === player.name && m.level === player.level));
}
function _comboBoost(player) {
  const t = player && player.transform; if (!t || t.pack) return;
  const add = Math.floor((Number(player.stats.atk) || 0) * (PACK_COMBO_MULT - 1));
  player.stats.atk = (Number(player.stats.atk) || 0) + add;
  t.applied = t.applied || {}; t.applied.atk = (Number(t.applied.atk) || 0) + add; // end() reverses it with the form
  t.pack = true;
}

// Cast from a skill entry (support cast / PvP). Returns { ok, lines, error }.
function cast(player, entry) {
  if(entry&&entry.crimsonTransformation)return applyCrimson(player,entry);
  const tier = (entry && entry.transform && TIERS.find(t => t.key === entry.transform)) || tierByName(entry && entry.name);
  if (!tier) return { ok: false, lines: [], error: 'Not a transformation.' };
  if (!isMonster(player)) return { ok: false, lines: [], error: 'Only Monster-class hunters can transform.' };
  if ((player.level || 1) < tier.level) return { ok: false, lines: [], error: `*${tier.name}* unlocks at Lv.${tier.level}.` };
  // Push #96h-z12: ONE transformation cooldown everywhere (raids, instances, PvP, dungeons — the island has
  // the same rule in EventSystem): 1 h, 30 min for Pro. Upgrading tiers while still transformed stays free.
  if (usedThisFight(player) && !active(player)) return { ok: false, lines: [], error: `🧬 You have already transformed this fight — passive surges below Lv.15 count toward the one-form limit.` };
  const r = apply(player, tier, 'cast');
  if (r && r.ok) markUsed(player);
  return r;
}
function applyCrimson(player,entry={}) {
  if(!player||!player.stats)return {ok:false,lines:[],error:'No stats.'};
  const cur=active(player);
  if(cur){if(cur.crimson)return {ok:false,lines:[],error:`Already transformed as *${cur.name}* (${cur.turnsLeft} turns left).`};end(player,false,false);}
  const contract=entry.crimsonContract||{};
  const exhaustion=contract.exhaustion||entry.exhaustion||{duration:4,stats:[{stat:'atk',amount:-75},{stat:'def',amount:-25},{stat:'speed',amount:-30},{stat:'lifesteal',amount:-50}]};
  const tier={key:'blood_overdrive',name:'Blood Overdrive',formName:entry.formName||'Blood Overdrive',mult:2,hpMult:2,regenPct:0,turns:6,crimson:true,applyDefaultAftermath:false,endDebuffs:(exhaustion.stats||[]).map(x=>({...x,duration:exhaustion.duration||4,source:'Blood Exhaustion'}))};
  const r=apply(player,tier,'cast');
  if(r.ok){r.transform.name=tier.formName;r.lines[0]=`🧬 *${player.name||'The Empress'}* enters the *${tier.formName} transformation* — ×2 ATK, DEF, SPD and max HP for 6 turns.`;}
  return r;
}

// Push #103b: no timed cooldown — ONE transformation per fight. The flag is cleared by
// CombatReset.clearForBattle (fight start) and RegenManager.endCombat (fight end).
const TF_COOLDOWN_MS = 0;
function usedThisFight(player) { return !!(player && player.tfUsedFight); }
function markUsed(player) { if (player) { player.tfUsedFight = true; player.tfCastAt = Date.now(); } }
function clearFightUse(player) { if (player) delete player.tfUsedFight; }
function cooldownMsFor() { return 0; }
function cooldownLeftMs(player) { return usedThisFight(player) && !active(player) ? 1 : 0; }

function isBerserk(player) {
  const t = active(player);
  if (t && t.berserk && Number(player.level || 1) >= BERSERK_LEVEL) { t.berserk = false; return false; }
  return !!(t && t.berserk);
}
const BERSERK_TEXT = '😈 You are BERSERK — the beast controls your body. You cannot command it until the transformation fades.';

// Random move for a berserk hunter: an equipped attack pattern or an unlocked damage skill.
// Returns { kind:'attack', patternId } | { kind:'skill', name } | { kind:'attack', patternId:null } (basic strike).
function berserkPick(player) {
  const opts = [];
  try { for (const id of (player.attackPatterns?.equipped || [])) if (id) opts.push({ kind: 'attack', patternId: id }); } catch (e) {}
  try {
    const SC = require('./SkillCatalog');
    for (const e of SC.getRoster(player)) {
      if (!e || e.isPassive || e.transform) continue;
      if (!SC.isUnlockedFor(player, e)) continue; // Push #103b: learned (rune) + rank
      const ty = String(e.type || '').toLowerCase();
      if (ty !== 'damage' && ty !== 'debuff') continue;
      if (!SC.onCooldown(player, e).ready) continue;
      if ((player.stats?.energy || 0) < SC.effectiveCost(e, player)) continue;
      opts.push({ kind: 'skill', name: e.name });
    }
  } catch (e) {}
  if (!opts.length) return { kind: 'attack', patternId: null };
  return opts[Math.floor(Math.random() * opts.length)];
}

// Safety sweep for the whole DB (index.js, every minute).
function sweep(db) {
  let n = 0;
  try {
    let CS = null; try { CS = require('./ClassSystem'); } catch (e) {}
    for (const u of Object.values((db && db.users) || {})) {
      // Push #88y: a Monster whose class is still the bare word "Monster" gets its variant.
      try { if (CS && u && (/^monster$/i.test(String(u.class || '')) )) { CS.ensureMonsterVariant(u); n++; } } catch (e) {}
      if (u && u.transform && Date.now() - (u.transform.startedAt || 0) > MAX_AGE_MS) { end(u, true); n++; }
    }
  } catch (e) {}
  return n;
}

// Roster entries for the Monster ladder (SkillCatalog injects them at Lv.10…60).
function rosterEntries(variant) {
  return TIERS.map(t => ({
    name: variant ? `${t.name}: ${variant}` : t.name,
    type: 'buff', maxPotency: t.mult, transform: t.key, unlocksAtLevel: t.level,
    energyCost: 30 + t.level, cooldown: 4,
    effect: `• Transform into your ${variant || 'monster'} form: ×${t.mult} ATK, DEF, SPD · ×${HP_MULT} HP for ${t.turns} turns\n• One transformation per fight (passive surges count below Lv.${BERSERK_LEVEL})`,
    description: `${t.name}${variant ? ` (${variant})` : ''} — the beast beneath the hunter surfaces. ATK/DEF/SPD ×${t.mult} and HP ×${HP_MULT} for ${t.turns} turns; random BERSERK surges are limited to Monster hunters below Lv.${BERSERK_LEVEL}. At Lv.${BERSERK_LEVEL}+, cast transformations at will.`,
    animation: `🧬 Bones crack. Skin splits. The ${variant || 'monster'} takes over...\n👹 ${t.name.toUpperCase()}!`,
  }));
}

module.exports = { reapply, HP_MULT, usedThisFight, markUsed, clearFightUse, cooldownLeftMs, cooldownMsFor, TF_COOLDOWN_MS, PACK_CHANCE_MULT, PACK_COMBO_MULT, withPack, packmates, TIERS, PASSIVE_CHANCE, BERSERK_CHANCE, BERSERK_LEVEL, AFTERMATH, MAX_AGE_MS, isBerserk, BERSERK_TEXT, berserkPick, applyAftermath, isMonster, variantName, skillName, tierByName, isTransformSkill, active, apply, applyCrimson, end, tick, cast, sweep, rosterEntries };
