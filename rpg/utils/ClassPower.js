// ═══════════════════════════════════════════════════════════════
// CLASS POWER — Push #74
//
// The class system rolled a quality % and *described* bonuses, but for a
// lot of hunters nothing ever reached their stats:
//   • applyClassToPlayer() ran once at awakening; players migrated from the
//     old class object form, /recon'd players, or players whose class was
//     set directly (`player.class = className` in some paths) never got it.
//   • Skill passives ("+15% ATK", "+20% DEF while below half HP") were text.
//
// This module makes class power REAL and idempotent:
//   ensureClassBonuses(player)  — apply the quality-scaled maxBonuses once,
//                                 recorded in player.classBonusApplied so it
//                                 is never double-applied. Re-applies when
//                                 class/quality changes (recon, awaken).
//   passiveMultipliers(player)  — {atk, def, speed, crit, dodge, dmgTaken}
//                                 parsed from unlocked passive skills,
//                                 scaled by class quality %.
//   recalibrate(player)         — strip + re-apply everything (used by
//                                 /globalskill and /recon).
// ═══════════════════════════════════════════════════════════════
'use strict';

const BONUS_STATS = ['hp', 'maxHp', 'atk', 'def', 'speed', 'maxEnergy', 'critChance', 'critDamage', 'lifesteal', 'magicPower'];

function _cs() { try { return require('./ClassSystem'); } catch (e) { return null; } }
function _sc() { try { return require('./SkillCatalog'); } catch (e) { return null; } }

function className(player) {
  if (!player) return null;
  const raw = player.class;
  const n = raw && typeof raw === 'object' ? (raw.name || raw.className) : raw;
  return n ? String(n) : null;
}
function baseClassName(player) {
  const CS = _cs();
  const n = className(player);
  if (!n) return null;
  if (player.classBase) {
    const base=player.classBase;
    if(CS&&typeof CS.resolveClassName==='function'){const resolved=CS.resolveClassName(base);if(resolved)return resolved;}
    return base;
  }
  if (CS && CS.CLASS_DATA && CS.CLASS_DATA[n]) return n;
  if (CS && Array.isArray(CS.MONSTER_VARIANTS) && CS.MONSTER_VARIANTS.some(v => v && v.name === n)) return 'Monster';
  return n;
}
function isMonsterClass(player) { try { return baseClassName(player) === 'Monster' || !!(player && player.monsterVariant); } catch (e) { return false; } }
function quality(player) {
  if (isMonsterClass(player)) { if (player && player.classQuality !== 100) player.classQuality = 100; return 100; } // Push #96h-d: Monster class is always 100% — current and future
  try { const CS = _cs(); const base = baseClassName(player); const fixed = CS?.CLASS_DATA?.[base]?.qualityFixed; if (fixed >= 1 && fixed <= 100) { if (player.classQuality !== fixed) player.classQuality = fixed; return fixed; } } catch (e) {}
  const q = Number(player && player.classQuality);
  return q >= 1 && q <= 100 ? q : 100;
}
function scaled(max, q) {
  if (typeof max !== 'number' || isNaN(max)) return 0;
  return Math.max(0, Math.floor(max * q / 100));
}

/** The quality-scaled bonus block this player's class grants. */
let _calcRatio = 1; // last ratio computed by classBonuses() — frozen into classBonusApplied
function classBonuses(player) {
  const CS = _cs();
  const base = baseClassName(player);
  const data = CS && CS.CLASS_DATA && base ? CS.CLASS_DATA[base] : null;
  if (!data || !data.maxBonuses) return null;
  const q = quality(player);
  const out = {};
  // Quality grants a level-scaled HP pool bonus for every class. Existing quality
  // rarity labels define the bands; within each band, quality interpolates the HP range.
  const hpBand = q >= 95 ? [100000,150000,95,100] : q >= 85 ? [70000,80000,85,94] : q >= 70 ? [40000,60000,70,84] : q >= 50 ? [30000,40000,50,69] : q >= 30 ? [10000,20000,30,49] : [1000,10000,1,29];
  const hpAtQuality = Math.round(hpBand[0] + (hpBand[1]-hpBand[0]) * ((q-hpBand[2]) / Math.max(1,hpBand[3]-hpBand[2])));
  out.maxHp = Math.round(hpAtQuality * Math.max(1, Number(player.level)||1) / 33);
  for (const [stat, max] of Object.entries(data.maxBonuses)) {
    const key = stat === 'hp' ? 'maxHp' : stat;
    if (!BONUS_STATS.includes(key)) continue;
    if (key !== 'maxHp') out[key] = (out[key] || 0) + scaled(max, q);
  }
  // Apply the same relative gain as the HP pool to core combat stats.
  const applied=player.classBonusApplied?.bonuses||{};
  const oldHp=Math.max(1,(Number(player.baseStats?.hp)||Number(player.stats?.maxHp)||1)-(Number(applied.maxHp)||0));
  // HP quality bonuses can dwarf early unranked HP. Convert only a bounded
  // slice of that ratio to other stats: quality still matters, but cannot grant
  // a 10×–40× ATK/DEF/Magic multiplier because the HP baseline is tiny.
  //
  // The ratio is FROZEN at the first application and stored on the record.
  // Recomputing it from the live base made the derived ATK/DEF bonus shrink as
  // the pure base grew — which is what made a level-up show LOWER stats.
  const _rec0 = player.classBonusApplied;
  const _sameClass = _rec0 && _rec0.cls === base && Number(_rec0.quality) === q;
  const hpRatio = (_sameClass && Number(_rec0.ratio) > 0)
    ? Number(_rec0.ratio)
    : Math.min(0.25, (out.maxHp / oldHp) * 0.01);
  _calcRatio = hpRatio;
  // Read the unranked source, never a truthy-fallback to rank-scaled live stats.
  // In particular, an explicit baseStats.magicPower = 0 is authoritative: falling
  // back to stats.magicPower can feed a corrupted/rank-scaled value back into the
  // class bonus and multiply it again on every recalibration.
  let rankMult=1, upMult=1, allocConfig={};
  try { const RP=require('./RankPower'); rankMult=RP.mult(player)||1; upMult=RP.upMult(player)||rankMult; allocConfig=require('./StatAllocationSystem').STAT_CONFIG||{}; } catch(e) {}
  for(const stat of ['atk','def','speed','magicPower']){
    const hasBase=player.baseStats&&Object.prototype.hasOwnProperty.call(player.baseStats,stat)&&Number.isFinite(Number(player.baseStats[stat]));
    const allocations=Number(player.statAllocations?.[stat])||0;
    const allocBase=allocations*(Number(allocConfig[stat]?.valuePerPoint)||0);
    let raw=hasBase?Number(player.baseStats[stat]):0;
    if(!hasBase&&!player.baseStats){const live=Number(player.stats?.[stat])||0;raw=Math.max(0,(live-allocBase*upMult)/rankMult);}
    const baseline=Math.max(0,raw-(Number(applied[stat])||0)+allocBase);
    if(baseline>0)out[stat]=(out[stat]||0)+Math.round(baseline*hpRatio);
  }
  return out;
}

// baseStats mirror: StatAllocationSystem.applyAllocationsToStats() (run by
// /stats, /upgrade, /equip) recomputes stats.X = baseStats.X + allocations —
// a bonus that lives only in `stats` is wiped the next time it runs. So every
// class bonus is applied to BOTH.
const _BASE_KEY = { maxHp: 'hp' };
function _baseAdj(player, stat, v) {
  if (!player.baseStats || typeof player.baseStats !== 'object') return;
  const k = _BASE_KEY[stat] || stat;
  player.baseStats[k] = Math.max(0, (player.baseStats[k] || 0) + v);
}
function _reapplyAlloc(player) {
  try { if (player.statAllocations) require('./StatAllocationSystem').applyAllocationsToStats(player); } catch (e) {}
}
function _remove(player, applied) {
  if (!player.stats || !applied) return;
  // LAYER 2 lives in baseStats only (see StatScaling.js). Removing it there and
  // rebuilding keeps the rank multiplier exact — subtracting a flat bonus from
  // already rank-multiplied live numbers used to LOSE value at every level-up
  // (S×5.5 players dropped by bonus × 4.5 on the recalibration).
  for (const [stat, v] of Object.entries(applied)) {
    if (!v) continue;
    _baseAdj(player, stat, -v);
  }
  _reapplyAlloc(player);
}
function _add(player, bonuses) {
  if (!player.stats || !bonuses) return;
  for (const [stat, v] of Object.entries(bonuses)) {
    if (!v) continue;
    _baseAdj(player, stat, v);
  }
  _reapplyAlloc(player);
}

/**
 * Make sure this player's stats carry EXACTLY their class's quality-scaled
 * bonuses. Idempotent: the applied block is stored in player.classBonusApplied
 * = { cls, quality, bonuses }. Returns { changed, bonuses }.
 */
function ensureClassBonuses(player) {
  if (!player || !player.stats) return { changed: false, bonuses: null };
  const cls = baseClassName(player);
  const rec = player.classBonusApplied || null;
  if (!cls) {
    if (rec && rec.bonuses) { _remove(player, rec.bonuses); delete player.classBonusApplied; return { changed: true, bonuses: null }; }
    return { changed: false, bonuses: null };
  }
  const want = classBonuses(player);
  const q = quality(player);
  // Push #74b: a `legacy` record was written by the first #74 build WITHOUT
  // adding anything to stats (it assumed awakening had). Convert it: nothing
  // to strip, apply now, record as real.
  if (rec && rec.legacy) {
    _add(player, want);
    player.classBonusApplied = { cls, quality: q, bonuses: want, ratio: _calcRatio, at: Date.now(), base: true };
    player.classPowerV74 = true;
    return { changed: true, bonuses: want };
  }
  if (rec && rec.cls === cls && rec.quality === q && JSON.stringify(rec.bonuses || {}) === JSON.stringify(want || {})) {
    // Freeze the derived-stat ratio once (see classBonuses): without this, legacy
    // records recompute it from a growing base and lose ATK/DEF every level-up.
    if (rec.ratio == null) rec.ratio = _calcRatio;
    if (!rec.base) {
      // Push #74c: record from a build that only touched `stats`; mirror into
      // baseStats now and let the allocation recompute restore any stat that
      // applyAllocationsToStats had already overwritten.
      for (const [stat, v] of Object.entries(want)) if (v) _baseAdj(player, stat, v);
      rec.base = true;
      _reapplyAlloc(player);
      return { changed: true, bonuses: want };
    }
    return { changed: false, bonuses: want };
  }
  // Push #74b: legacy hunters (awakened before this module) are NOT skipped
  // any more — the old "already applied at awakening" assumption was wrong for
  // most of them (recon / migration / direct class set paths never applied a
  // thing), and the ones it was right for get a one-time modest top-up rather
  // than staying permanently short. Applied exactly once; idempotent after.
  if (rec && rec.bonuses) {
    _remove(player, rec.bonuses);
    // Rebuild rank/upgrade layers from the clean base before applying the
    // replacement block; direct subtraction from rank-scaled live stats leaves
    // the old multiplied value behind.
    _reapplyAlloc(player);
  }
  _add(player, want);
  player.classBonusApplied = { cls, quality: q, bonuses: want, ratio: _calcRatio, at: Date.now(), base: true };
  player.classPowerV74 = true;
  return { changed: true, bonuses: want };
}

// ── Passive skill multipliers ────────────────────────────────────────────────
const _PCT = '([+-]?\\d+(?:\\.\\d+)?)\\s*%';
function _parsePassive(text, out, hpPct, q) {
  let t = String(text || '').toLowerCase();
  if (!t) return;
  // Push #88: a "Below N% HP: A, B, C" block is conditional as a WHOLE — pull
  // it out so its stats never leak into the always-on parse, and apply every
  // stat inside it only when the hunter really is below the threshold.
  {
    const cb = t.match(/(?:below|under)\s+(\d+)%\s*hp\s*:\s*([^\n]*)/);
    if (cb) {
      t = t.replace(cb[0], ' ');
      if (hpPct < +cb[1]) {
        const seg = cb[2];
        const a = seg.match(new RegExp(`atk\\s*\\+${_PCT}`)); if (a) out.atk += parseFloat(a[1]) * q / 100;
        const d = seg.match(new RegExp(`def\\s*\\+${_PCT}`)); if (d) out.def += parseFloat(d[1]) * q / 100;
        const dt = seg.match(new RegExp(`damage taken\\s*-${_PCT}`)); if (dt) out.dmgTaken -= parseFloat(dt[1]) * q / 100;
        const c = seg.match(new RegExp(`${_PCT}\\s*crit`)); if (c) out.crit += parseFloat(c[1]) * q / 100;
        const l = seg.match(new RegExp(`lifesteal\\s*\\+${_PCT}`)); if (l) out.lifesteal += parseFloat(l[1]) * q / 100;
      }
    }
  }
  const qs = (v) => v * q / 100;
  const cond = (re) => {
    const m = t.match(re);
    if (!m) return null;
    return parseFloat(m[1]);
  };
  const below = (n) => hpPct < n;
  // Conditional "+X% ATK when/while hp < N" or "below half HP"
  // Reversed form: "Below 30% HP: ATK +60%"
  const condAtkR = t.match(new RegExp(`(?:below|under)\\s+(\\d+)%\\s*hp[^.\\n]*?atk\\s*\\+${_PCT}`));
  const condAtk = t.match(new RegExp(`\\+${_PCT}\\s*atk[^.\\n]*?(?:hp\\s*<\\s*(\\d+)|below\\s+(\\d+)%|below\\s+half)`));
  if (condAtkR) {
    if (below(+condAtkR[1])) out.atk += qs(parseFloat(condAtkR[2]));
  } else if (condAtk) {
    const thr = condAtk[2] ? +condAtk[2] : condAtk[3] ? +condAtk[3] : 50;
    if (below(thr)) out.atk += qs(parseFloat(condAtk[1]));
  } else {
    const a = cond(new RegExp(`\\+${_PCT}\\s*atk`)); if (a) out.atk += qs(a);
  }
  const condDef = t.match(new RegExp(`\\+${_PCT}\\s*def[^.\\n]*?(?:hp\\s*<\\s*(\\d+)|below\\s+(\\d+)%|below\\s+half)`));
  if (condDef) {
    const thr = condDef[2] ? +condDef[2] : condDef[3] ? +condDef[3] : 50;
    if (below(thr)) out.def += qs(parseFloat(condDef[1]));
  } else {
    const d = cond(new RegExp(`\\+${_PCT}\\s*def`)); if (d) out.def += qs(d);
  }
  const s = cond(new RegExp(`\\+${_PCT}\\s*(?:spd|speed)`)); if (s) out.speed += qs(s);
  const c = cond(new RegExp(`(?:crit(?:ical)?\\s*chance\\s*\\+|\\+)${_PCT}\\s*crit`)); if (c) out.crit += qs(c);
  const c2 = cond(new RegExp(`crit(?:ical)?\\s*chance\\s*\\+${_PCT}`)); if (c2 && !c) out.crit += qs(c2);
  const dg = cond(new RegExp(`\\+${_PCT}\\s*(?:dodge|evasion)`)); if (dg) out.dodge += qs(dg);
  const dg2 = cond(new RegExp(`(?:dodge|evasion)\\s*(?:chance)?\\s*\\+${_PCT}`)); if (dg2 && !dg) out.dodge += qs(dg2);
  const rd = cond(new RegExp(`reduces? (?:all )?damage taken by ${_PCT}`)); if (rd) out.dmgTaken -= qs(rd);
  const rd2 = cond(new RegExp(`-${_PCT}\\s*damage taken`)); if (rd2) out.dmgTaken -= qs(rd2);
  const sd = cond(new RegExp(`\\+${_PCT}\\s*skill damage`)) || cond(new RegExp(`(?:all\\s+)?skill damage\\s*\\+${_PCT}`)); if (sd) out.skillDmg += qs(sd);
  const ls = cond(new RegExp(`(?:lifesteal|heals? for)\\s*\\+?${_PCT}`)); if (ls) out.lifesteal += qs(ls);
  // ── Push #88: every class-file passive now maps to a real number ──
  // "Heal 30% of all damage dealt back as HP" → lifesteal
  const ls2 = cond(new RegExp(`heal\\s+${_PCT}\\s+of\\s+(?:all\\s+)?damage dealt`)); if (ls2) out.lifesteal += qs(ls2);
  // "Physical damage reduced by 25%" / "Reduces all incoming damage by 20%" / "damage taken -50%" / "Party takes 15% less magic damage"
  const rd3 = cond(new RegExp(`(?:physical|magic|all|incoming)?\\s*damage\\s+(?:taken\\s+)?reduced by ${_PCT}`)); if (rd3) out.dmgTaken -= qs(rd3);
  const rd4 = cond(new RegExp(`reduces? (?:all )?incoming damage by ${_PCT}`)); if (rd4) out.dmgTaken -= qs(rd4);
  const rd5 = cond(new RegExp(`damage taken\\s*-${_PCT}`)); if (rd5) out.dmgTaken -= qs(rd5);
  const rd6 = cond(new RegExp(`takes?\\s+${_PCT}\\s+less (?:magic |physical )?damage`)); if (rd6) out.dmgTaken -= qs(rd6);
  // "Every 3rd skill deals 20% bonus damage" / "All elemental damage deals 25% bonus damage" → averaged skill damage
  const bonusEvery = t.match(new RegExp(`every\\s+(\\d+)(?:st|nd|rd|th)\\s+skill deals\\s+${_PCT}\\s+bonus`)); if (bonusEvery) out.skillDmg += qs(parseFloat(bonusEvery[2]) / Math.max(1, parseInt(bonusEvery[1], 10)));
  const bonusAll = cond(new RegExp(`(?:all\\s+)?(?:elemental|magic|physical)?\\s*damage deals\\s+${_PCT}\\s+bonus`)); if (bonusAll) out.skillDmg += qs(bonusAll);
  // "next attack ignores 20% DEF" / "ignores 20% of it" / "Enemy DEF revealed" → armor pen
  const pen = cond(new RegExp(`ignores?\\s+${_PCT}\\s+(?:of\\s+)?(?:it|(?:enemy\\s+)?def)`)); if (pen) out.armorPen += qs(pen);
  // "Reflects 30% of blocked damage" → reflect
  const refl = cond(new RegExp(`reflects?\\s+${_PCT}`)); if (refl) out.reflect += qs(refl);
  // "Each turn restores 15 HP" / "regenerate 5 HP/turn" → flat regen per turn
  const regen = t.match(/(?:restores?|regenerates?)\s+(\d+)\s*hp(?:\s*\/\s*turn|\s+(?:each|per|every)\s+turn)?/) || t.match(/(?:each|every|per)\s+turn\s+restores?\s+(\d+)\s*hp/);
  if (regen) out.regenFlat += Math.max(0, Math.floor(parseInt(regen[1], 10) * q / 100));
  // "Cannot be killed below 1 HP once per fight" → survive lethal
  if (/cannot be killed|survive(?:s)? (?:a )?lethal|last stand|prevents? fatal damage[^\n]*once|fatal damage[^\n]*leave(?:s|ing)? (?:the )?(?:monster|hunter) at 1 hp/.test(t)) out.surviveLethal = 1;
  // Push #103k (BUG-158): "Upon fatal damage, revives at 60% HP with full energy (once per battle)" → revive-on-death passive
  { const rv = t.match(/(?:upon|on)\s+(?:fatal|lethal|killing)\s+(?:damage|blow|hit)[^\n]*?reviv\w*\s+(?:at|with)\s+(\d{1,3})\s*%\s*(?:max\s+)?hp/) || t.match(/reviv\w*\s+(?:at|with)\s+(\d{1,3})\s*%\s*(?:max\s+)?hp[^\n]*?(?:once per (?:battle|fight|raid))/);
    if (rv) out.reviveOnDeath = { pct: Math.max(10, Math.min(100, parseInt(rv[1], 10))), energy: /full\s+(?:energy|mana)/.test(t) }; }
  // "All physical attacks apply bleed: 15% ATK per turn" → on-hit status
  const onhit = t.match(/(?:all\s+)?(?:physical\s+)?(?:attacks|hits)\s+(?:apply|inflict)\s+(poison|burn|bleed|stun|freeze|weaken|fear|blind|paralyze|curse|silence)/);
  if (onhit) out.onHit.push({ type: onhit[1], chance: Math.round(60 * q / 100), duration: 3 });
  // "Each physical hit has 25% chance to trigger a free spell" → bonus proc damage
  const proc = t.match(new RegExp(`${_PCT}\\s+chance to trigger`)); if (proc) out.procDmg += qs(parseFloat(proc[1]));
  // "Each active summon grants +30% total damage" → assume 1 summon → atk
  const summon = cond(new RegExp(`each active summon grants \\+${_PCT}`)); if (summon) out.atk += qs(summon);
  // "Each kill increases ATK by 20 permanently (this run)" → kill stack (applied by combat via player._runKills)
  const killStack = t.match(/each kill increases atk by (\d+)/); if (killStack) out.atkPerKill += Math.floor(parseInt(killStack[1], 10) * q / 100);
  // "ATK +30% per 10% HP missing (max 3 stacks)"
  const perMissing = t.match(new RegExp(`atk\\s*\\+${_PCT}\\s+per\\s+(\\d+)%\\s*hp missing(?:[^\\n]*max\\s+(\\d+)\\s+stacks)?`));
  if (perMissing) { const stacks = Math.min(perMissing[3] ? parseInt(perMissing[3], 10) : 3, Math.floor((100 - hpPct) / Math.max(1, parseInt(perMissing[2], 10)))); if (stacks > 0) out.atk += qs(parseFloat(perMissing[1]) * stacks); }
  // Healer: "All heals +20% effectiveness" / "Healing received ... 15% stronger"
  const hp1 = cond(new RegExp(`(?:all\\s+)?heals?\\s*\\+${_PCT}`)); if (hp1) out.healPower += qs(hp1);
  const hp2 = cond(new RegExp(`healing received[^\\n]*?${_PCT}\\s+stronger`)); if (hp2) out.healReceived += qs(hp2);
  // ── Push #103b: revamp phrasings (Bard / Druid / Archer …) ──
  // "Critical strike chance +15%" / "crit rate +10%"
  const c3 = cond(new RegExp(`crit(?:ical)?\\s*(?:strike|hit)?\\s*(?:chance|rate)\\s*\\+${_PCT}`)); if (c3 && !c && !c2) out.crit += qs(c3);
  // "4% HP regeneration at the start of every turn" / "regenerates 3% max HP per turn" → % regen (resolved against max HP by the caller)
  const rp = t.match(new RegExp(`${_PCT}\\s*(?:max\\s*)?hp\\s+regen(?:eration)?(?:\\s+(?:at the start of|each|every|per)\\s+(?:every\\s+)?turn)?`)) || t.match(new RegExp(`regenerates?\\s+${_PCT}\\s*(?:of\\s+)?(?:max\\s*)?hp\\s+(?:each|every|per)\\s+turn`));
  if (rp) out.regenPct = (out.regenPct || 0) + qs(parseFloat(rp[1]));
  // "Max HP and energy regen +15%" / "Max energy and energy recovery rate +20%" → max HP / max energy
  const mh = cond(new RegExp(`max\\s*hp(?:\\s+and\\s+energy\\s+regen)?\\s*\\+${_PCT}`)); if (mh) out.maxHp = (out.maxHp || 0) + qs(mh);
  const me = cond(new RegExp(`max\\s*energy(?:\\s+and\\s+energy\\s+recovery\\s+rate)?\\s*\\+${_PCT}`)); if (me) out.maxEnergy = (out.maxEnergy || 0) + qs(me);
  // "Melee attackers take 25% physical damage back as thorns" → reflect
  const th = cond(new RegExp(`attackers?\\s+take\\s+${_PCT}\\s+(?:physical\\s+|magic\\s+)?damage\\s+back`)); if (th) out.reflect += qs(th);
  // "DEF scaling +15% outdoors/dungeon gates" → DEF
  const ds = cond(new RegExp(`def\\s+scaling\\s*\\+${_PCT}`)); if (ds) out.def += qs(ds);
  // "Poison/disease/crowd-control resistance +50%" → status resistance (read by the status engine)
  const sr = cond(new RegExp(`(?:crowd-control|status|poison|cc)[^\\n]*?resistance\\s*\\+${_PCT}`)); if (sr) out.statusResist = (out.statusResist || 0) + qs(sr);
  // "Triggers 25% max HP heal when dropping below 15% HP (once)" → survive-lethal style emergency heal
  const em = t.match(new RegExp(`triggers?\\s+${_PCT}\\s*max\\s*hp\\s+heal\\s+when\\s+dropping\\s+below\\s+(\\d+)%`)); if (em) out.emergencyHeal = { pct: qs(parseFloat(em[1])), below: parseInt(em[2], 10) };
  // "Doubles illusion/trance duration on elites/bosses" → status duration bonus
  if (/doubles?\s+[^\n]*duration/.test(t)) out.statusTurnBonus = (out.statusTurnBonus || 0) + 1;
  // "Bleed and poison effects tick 20% faster" → DoT power
  const dt = cond(new RegExp(`(?:bleed|poison|burn|dot)[^\\n]*?tick\\s+${_PCT}\\s+faster`)); if (dt) out.dotPower = (out.dotPower || 0) + qs(dt);
}

/**
 * Percent multipliers from every unlocked passive skill of this player,
 * scaled by class quality. All values are PERCENT (e.g. atk: 15 → ×1.15).
 */
// ── Push #96h-t: BLOOD DEBT (Berserker) ──────────────────────────────────────
// Damage taken is banked as debt. Every 5% of max HP taken = 1 stack
// (max 15). Each stack: +3% ATK, +1% lifesteal → cap +45% ATK / +15% lifesteal.
// Debt clears when the fight ends (hp back to full / endBloodDebt).
const BLOOD_DEBT = { STEP_PCT: 5, MAX_STACKS: 15, ATK_PER: 3, LS_PER: 1 };
function isBerserker(player) { try { return /^berserker$/i.test(String(baseClassName(player) || '')); } catch (e) { return false; } }
function bloodDebt(player) {
  if (!player || !isBerserker(player)) return { stacks: 0, atkPct: 0, lifestealPct: 0 };
  const stacks = Math.min(BLOOD_DEBT.MAX_STACKS, Math.max(0, Math.floor(Number(player.bloodDebtStacks) || 0)));
  return { stacks, atkPct: stacks * BLOOD_DEBT.ATK_PER, lifestealPct: stacks * BLOOD_DEBT.LS_PER };
}
// Call when a Berserker takes `dmg`. Returns a line when a new stack lands, else null.
function noteBloodDebt(player, dmg) {
  if (!player || !(dmg > 0) || !isBerserker(player)) return null;
  let max = (player.stats && player.stats.maxHp) || 100; try { max = require('./GearSystem').effectiveMaxHp(player) || max; } catch (e) {}
  const before = Math.min(BLOOD_DEBT.MAX_STACKS, Math.floor(Number(player.bloodDebtStacks) || 0));
  player.bloodDebtPool = (Number(player.bloodDebtPool) || 0) + dmg;
  const step = Math.max(1, Math.floor(max * BLOOD_DEBT.STEP_PCT / 100));
  const gained = Math.floor(player.bloodDebtPool / step);
  if (gained <= 0) return null;
  player.bloodDebtPool -= gained * step;
  player.bloodDebtStacks = Math.min(BLOOD_DEBT.MAX_STACKS, before + gained);
  if (player.bloodDebtStacks === before) return null;
  const bd = bloodDebt(player);
  return `🩸 *BLOOD DEBT* ×${bd.stacks} — *${player.name}* grows stronger from the wound: ATK +${bd.atkPct}%, lifesteal +${bd.lifestealPct}%${bd.stacks >= BLOOD_DEBT.MAX_STACKS ? ' (MAX)' : ''}.`;
}
function clearBloodDebt(player) { if (!player) return; delete player.bloodDebtStacks; delete player.bloodDebtPool; }

function passiveMultipliers(player) {
  const out = { atk: 0, def: 0, speed: 0, crit: 0, dodge: 0, dmgTaken: 0, skillDmg: 0, lifesteal: 0, formAtk: 1, formDef: 1, formSpeed: 1, formDodge: 0,
    // Push #88: the rest of the class-file passives are real now.
    armorPen: 0, reflect: 0, regenFlat: 0, surviveLethal: 0, onHit: [], procDmg: 0, atkPerKill: 0, healPower: 0, healReceived: 0 };
  if (!player) return out;
  try { if (require("./SaiyanSystem").isSaiyan(player)) {
    // LAYER 5 is physically on the stats (SaiyanSystem.applyFormStats), so only the
    // REMAINING ratio belongs in the combat multiplier — otherwise a form's power
    // is counted twice (×8.5 on stats × ×8.5 damage = ×72).
    const SS = require("./SaiyanSystem");
    const fm = SS.formMultiplier(player), am = SS.appliedMultipliers(player);
    out.formAtk = (Number(fm.atk) || 1) / (Number(am.atk) || 1);
    out.formDef = (Number(fm.def) || 1) / (Number(am.def) || 1);
    out.formSpeed = (Number(fm.speed) || 1) / (Number(am.speed) || 1);
    out.formDodge = fm.dodge; out.armorPen += fm.armorPen; out.critDamage = (out.critDamage || 0) + fm.critDamage; out.dodge += fm.dodge;
  } } catch (e) {}
  const q = quality(player);
  if (baseClassName(player) === "Saiyan Warrior") { out.atk += 40 * q / 100 + ((player.pvpBattle && Number(player.saiyanPvpZenkaiTurn) === Number(player.pvpBattle.turn)) ? 1 : 0); out.atk += Math.max(0, Math.min(15, Number(player.saiyanZenkaiPct) || 0)); out.speed += 25 * q / 100; out.dmgTaken -= 25 * q / 100; out.critDamage = (out.critDamage || 0) + 25 * q / 100; out.damageVsBoss = 20; out.statusResist = Number(player.saiyanLegendarySurgeTurns) > 0 ? 100 : 40; if (Number(player.saiyanLegendarySurgeTurns) > 0) { out.atk += 50; out.lifesteal += 20; } }
  const hpPct = player.stats && player.stats.maxHp ? ((player.stats.hp || 0) / player.stats.maxHp) * 100 : 100;
  // Crimson Empress passives are structured rules, not prose-inferred bonuses.
  if (baseClassName(player) === 'Crimson Empress') {
    const lv=Number(player.level)||1, CE=require('./CrimsonEmpressSystem');
    if(lv>=10){const b=CE.stageBonuses(player);out.atk+=b.atk;out.def+=b.def;out.speed+=b.speed;out.lifesteal+=b.lifesteal;out.authorityStage=b.stage;out.atk+=Math.min(50,Number(CE.raidState(player).conquest)||0);}
    if(lv>=20&&hpPct<50)out.dmgTaken-=25;
    if(lv>=30)out.lifesteal+=20;
    if(lv>=50)out.dmgTaken-=35;
    if(lv>=65){out.atkFlat=(out.atkFlat||0)+Math.floor((Number(player.stats?.def)||0)*.25);}
    if(lv>=80)out.speed+=20;
    if(lv>=100)out.counterPct=100;
    if(lv>=25)out.crimsonJudgment=true;
    if(lv>=15)out.crimsonLastStand=true;
    if(lv>=30)out.crimsonRoyalBlood=true;
    if(lv>=50)out.crimsonDominion=true;
    if(lv>=100)out.crimsonReprisal=true;
  }
  const seen = new Set();
  const consider = (sk) => {
    if (!sk || !sk.name) return;
    if (baseClassName(player) === 'Crimson Empress') return;
    const k = String(sk.name).toLowerCase();
    if (baseClassName(player) === 'Saiyan Warrior' && /saiyan zenkai boost|saiyan never yield|saiyan warrior's hunger|saiyan legendary surge/.test(k)) return;
    if (seen.has(k)) return;
    seen.add(k);
    _parsePassive(`${sk.effect || ''}\n${sk.desc || ''}\n${sk.description || ''}`, out, hpPct, q);
  };
  const SC = _sc();
  if (SC) {
    try { for (const p of SC.passiveSkills(player)) if (SC.isUnlockedFor(player, p)) consider(p); } catch (e) {}
  }
  for (const p of (player.skills && player.skills.passive) || []) consider(p);
  // Class-file passives (e.g. Archer "Eagle Eye: Crit chance +25%") — always on.
  // Read from the class file itself (quality-scaled here), so they count even
  // for hunters whose classSkills were never written.
  try {
    const CS = _cs();
    const base = baseClassName(player);
    const data = CS && CS.CLASS_DATA && base ? CS.CLASS_DATA[base] : null;
    for (const sk of (data && data.skills) || []) {
      if (String(sk.type || '').toLowerCase() !== 'passive') continue;
      const pot = scaled(Number(sk.maxPotency) || 0, 100); // desc gets the MAX; q scales below
      consider({ name: sk.name, desc: String(sk.desc || '').replace(/{p\/(\d+)}/g, (_, d) => String(Math.floor(pot / parseInt(d, 10)))).replace(/{p}/g, String(pot)) });
    }
  } catch (e) {}
  for (const p of player.classSkills || []) if (String(p.type || '').toLowerCase() === 'passive') consider(p);
  // Push #103b: "% HP regeneration per turn" passives resolve against EFFECTIVE max HP.
  if (out.regenPct && player.stats) { let mx = Number(player.stats.maxHp) || 0; try { mx = require('./GearSystem').effectiveMaxHp(player) || mx; } catch (e) {} out.regenFlat += Math.max(1, Math.floor(mx * out.regenPct / 100)); }
  // Push #96h-t: BLOOD DEBT — Berserker passive. Every hit a Berserker takes
  // becomes debt: +ATK and a little lifesteal per stack (see bloodDebt()).
  try { const bd = bloodDebt(player); if (bd.stacks) { out.atk += bd.atkPct; out.lifesteal += bd.lifestealPct; } } catch (e) {}
  // Push #95: JOB modifiers ride on the same rails (real numbers, every engine).
  try {
    const JS = require('./JobSystem'); const jm = JS.mods(player);
    for (const k of ['atk', 'def', 'speed', 'crit', 'dodge', 'dmgTaken', 'skillDmg', 'lifesteal', 'armorPen', 'reflect', 'healPower']) if (jm[k]) out[k] += jm[k];
    if (jm.surviveLethal) out.surviveLethal = 1;
    if (jm.reviveOnDeath && !out.reviveOnDeath) out.reviveOnDeath = jm.reviveOnDeath;
    if (jm.regenPct && player.stats && player.stats.maxHp) out.regenFlat += Math.floor(player.stats.maxHp * jm.regenPct / 100);
    if (jm.onHitStun) out.onHit.push({ type: 'stun', chance: jm.onHitStun, duration: 1 });
    if (jm.momentumPerHit) { const hits = Math.min(10, Number(player._comboHits || 0)); if (hits > 0) out.atk += jm.momentumPerHit * hits; }
    out.job = jm;
  } catch (e) {}
  // Push #95: temp buffs for the stats no engine read from tempBuffs before
  // (domain / skill crit, lifesteal, armour pierce, speed) — atk/def/dodge/
  // damageTaken are already read directly by the engines, so NOT repeated here.
  try {
    const UC = require('./UnifiedCombat');
    for (const k of ['crit', 'lifesteal', 'armorPen', 'speed']) { const v = UC.tempBuffPct(player, k); if (v) out[k] += v; }
  } catch (e) {}
  try { require('./ClassSnippets').passiveMods(player, out); } catch (e) {} // Push #103b: class-level snippet rules
  // Clamp to sane bounds.
  out.atk = Math.min(150, out.atk); out.def = Math.min(150, out.def); out.speed = Math.min(100, out.speed);
  out.crit = Math.min(60, out.crit); out.dodge = Math.min(out.formDodge > 0 ? Math.max(40, out.formDodge) : 40, out.dodge); out.dmgTaken = Math.max(-60, out.dmgTaken);
  out.skillDmg = Math.min(100, out.skillDmg); out.lifesteal = Math.min(50, out.lifesteal);
  out.armorPen = Math.min(60, out.armorPen); out.reflect = Math.min(50, out.reflect); out.healPower = Math.min(80, out.healPower); out.healReceived = Math.min(60, out.healReceived);
  // Devourer-style kill stacks: ATK +N per kill this run (capped at 10 kills).
  if (out.atkPerKill > 0) { const kills = Math.min(10, Number(player._runKills || 0)); if (kills > 0) out.atkFlat = (out.atkFlat || 0) + out.atkPerKill * kills; }
  return out;
}

/** Strip and re-apply class bonuses + rebuild the skill ladder. */
function recalibrate(player) {
  if (!player) return { ok: false };
  const before = JSON.stringify(player.stats || {});
  if (player.classBonusApplied && player.classBonusApplied.bonuses && !player.classBonusApplied.legacy) _remove(player, player.classBonusApplied.bonuses);
  delete player.classBonusApplied;
  player.classPowerV74 = true;
  const res = ensureClassBonuses(player);
  let skills = { changed: false };
  const SC = _sc();
  if (SC && className(player)) { try { skills = SC.syncPlayerSkills(player); } catch (e) {} }
  // Refresh quality-scaled classSkills text from the class file.
  try {
    const CS = _cs();
    const base = baseClassName(player);
    const data = CS && CS.CLASS_DATA && base ? CS.CLASS_DATA[base] : null;
    if (data && Array.isArray(data.skills)) {
      const q = quality(player);
      player.classSkills = data.skills.map(skill => ({
        name: skill.name, type: skill.type,
        potency: scaled(skill.maxPotency, q),
        desc: String(skill.desc || '').replace(/{p}/g, String(scaled(skill.maxPotency, q)))
          .replace(/{p\/(\d+)}/g, (_, d) => String(Math.floor(scaled(skill.maxPotency, q) / parseInt(d, 10)))),
        maxPotency: skill.maxPotency, quality: q,
      }));
    }
  } catch (e) {}
  try { ensureClassWeapon(player, true); } catch (e) {}
  return { ok: true, statsChanged: before !== JSON.stringify(player.stats || {}), bonuses: res.bonuses, skills };
}

// ── Push #88: class weapon provisioning ─────────────────────────────────────
// Every class has a starter weapon + level ladder in PlayerManager. A recon
// used to leave the OLD class's weapon in hand. This gives the hunter the
// best class weapon their level allows. A store weapon (fromStore/id) is
// never replaced unless `force` says the class changed underneath it.
// Push #92: class weapons are BOUGHT, not auto-unlocked. The Lv.1 starter is
// free; every ladder step must be purchased (/class weapons buy <level>) once
// the hunter has the level. Ownership: player.classWeaponsOwned[cls] = [names].
// Hunters already holding a ladder weapon are grandfathered as owners.
const CLASS_WEAPON_PRICE = { 10: 25000, 20: 60000, 30: 150000, 40: 350000, 50: 750000 };
function classWeaponPrice(level) { return CLASS_WEAPON_PRICE[Number(level)] || Math.max(25000, Math.round(Number(level || 10) * 5000)); }
function ownedClassWeapons(player, cls) {
  if (!player.classWeaponsOwned || typeof player.classWeaponsOwned !== 'object') player.classWeaponsOwned = {};
  if (!Array.isArray(player.classWeaponsOwned[cls])) player.classWeaponsOwned[cls] = [];
  return player.classWeaponsOwned[cls];
}
function ownsClassWeapon(player, cls, name) { return ownedClassWeapons(player, cls).includes(name); }
function _ladder(def) { return [{ level: 1, ...(def.weapon || {}) }, ...(def.levelWeapons || [])].filter(w => w && w.name); }
// Grandfather: whatever ladder weapon is in hand (or parked) is owned, plus every lower step.
function _grandfather(player, cls, def) {
  const owned = ownedClassWeapons(player, cls);
  const lad = _ladder(def);
  const held = [player.weapon, player.classWeapon].filter(Boolean).map(w => w.name);
  let top = -1; lad.forEach((w, i) => { if (held.includes(w.name)) top = Math.max(top, i); });
  // Push #92: Monsters that still hold the old shared ladder ("Primal Claws"…)
  // are matched step-for-step onto their variant ladder.
  let _PM = null; try { _PM = require('../player/PlayerManager'); } catch (e) {}
  if (/^monster$/i.test(cls) && _PM && _PM.classDefinitions && _PM.classDefinitions.Monster) {
    const gen = _ladder(_PM.classDefinitions.Monster);
    gen.forEach((w, i) => { if (held.includes(w.name)) top = Math.max(top, i); });
    gen.forEach((w, i) => { if (owned.includes(w.name) && lad[i] && !owned.includes(lad[i].name)) owned.push(lad[i].name); });
  }
  for (let i = 0; i <= top; i++) if (!owned.includes(lad[i].name)) owned.push(lad[i].name);
  if (lad[0] && !owned.includes(lad[0].name)) owned.push(lad[0].name);
  return owned;
}
function bestOwnedClassWeapon(player, cls, def) {
  const owned = _grandfather(player, cls, def);
  const lad = _ladder(def).filter(w => w.level <= (player.level || 1) && owned.includes(w.name));
  return lad.length ? lad[lad.length - 1] : (def.weapon || null);
}
// Buy a ladder step. Returns { ok, weapon, price, equipped } or { ok:false, error }.
function buyClassWeapon(player, query) {
  let PM = null; try { PM = require('../player/PlayerManager'); } catch (e) { return { ok: false, error: 'Weapon table unavailable.' }; }
  const cls = baseClassName(player);
  let def = PM && PM.classDefinitions ? PM.classDefinitions[cls] : null;
  if (def && /^monster$/i.test(cls)) return { ok: false, error: 'Abnormalities have no dedicated weapons — your gift (fangs, claws, fists…) grows with every level. See /class weapons.' };
  if (!def) return { ok: false, error: 'You have no class yet — awaken first.' };
  const lad = _ladder(def);
  const q = String(query || '').trim().toLowerCase();
  const w = lad.find(x => String(x.level) === q || String(x.name).toLowerCase() === q) || lad.find(x => x.level > 1 && String(x.name).toLowerCase().includes(q));
  if (!w) return { ok: false, error: `No ${cls} class weapon matching *${query}*. See /class weapons.` };
  if (w.level <= 1) return { ok: false, error: `*${w.name}* is your free starter weapon.` };
  if (ownsClassWeapon(player, cls, w.name) || _grandfather(player, cls, def).includes(w.name)) return { ok: false, error: `You already own *${w.name}*.` };
  if ((player.level || 1) < w.level) return { ok: false, error: `*${w.name}* needs Level ${w.level} (you are Lv.${player.level || 1}).` };
  const price = classWeaponPrice(w.level);
  if ((player.gold || 0) < price) return { ok: false, error: `*${w.name}* costs 💠 ${price.toLocaleString()} Nexus — you have ${(player.gold || 0).toLocaleString()}.` };
  player.gold -= price;
  try { require('./TransactionLog').logSpend(player, 'class_weapon', price, 0); } catch (e) {}
  ownedClassWeapons(player, cls).push(w.name);
  const r = ensureClassWeapon(player, false);
  return { ok: true, weapon: w, price, equipped: !!(r && r.changed), cls };
}

function ensureClassWeapon(player, force = false) {
  if (!player) return { changed: false };
  let PM = null; try { PM = require('../player/PlayerManager'); } catch (e) { return { changed: false }; }
  const base = baseClassName(player);
  let def = PM && PM.classDefinitions ? PM.classDefinitions[base] : null;
  // Push #92: each Monster variant has its own natural-weapon ladder.
  if (def && /^monster$/i.test(base)) { try { const TF = require('./Transformation'); const v = TF.variantName(player); if (v && !/^monster$/i.test(v)) def = { ...def, ...require('../data/MonsterKits103').naturalDef(v, player.level) }; } catch (e) {} } // Push #103b: natural gift grows per level
  if (!def) return { changed: false };
  const w = player.weapon;
  const isStore = !!(w && (w.fromStore || w.id || w.sku));
  if (isStore && !force) return { changed: false };
  if (isStore && force) {
    // keep the store weapon equipped — just park the best OWNED class weapon as fallback
    const best = bestOwnedClassWeapon(player, base, def);
    player.classWeapon = best ? { name: best.name, bonus: best.bonus, cls: base } : null;
    return { changed: false, parked: true };
  }
  const best = bestOwnedClassWeapon(player, base, def);
  if (!best) return { changed: false };
  const ladderNames = new Set(_ladder(def).map(x => x.name));
  const wrongClass = !w || !w.name || !ladderNames.has(w.name);
  if (wrongClass || (w.bonus || 0) < best.bonus) {
    player.weapon = { name: best.name, bonus: best.bonus, cls: base };
    return { changed: true, weapon: player.weapon };
  }
  return { changed: false };
}

/** Human line for /class: "+45 ATK · +60 HP · …" */
function formatBonuses(b) {
  if (!b) return 'none';
  const label = { maxHp: 'HP', atk: 'ATK', def: 'DEF', speed: 'SPD', maxEnergy: 'Energy', critChance: 'Crit%', lifesteal: 'Lifesteal%', magicPower: 'Magic' };
  const parts = Object.entries(b).filter(([, v]) => v).map(([k, v]) => `+${v} ${label[k] || k}`);
  return parts.length ? parts.join(' · ') : 'none';
}

module.exports = { BLOOD_DEBT, bloodDebt, noteBloodDebt, clearBloodDebt, isBerserker, isMonsterClass, _remove, _add, classWeaponPrice, ownsClassWeapon, buyClassWeapon, bestOwnedClassWeapon, ensureClassBonuses, classBonuses, passiveMultipliers, recalibrate, formatBonuses, className, baseClassName, quality, scaled, ensureClassWeapon };
