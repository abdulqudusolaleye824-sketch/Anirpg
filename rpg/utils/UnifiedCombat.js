// ╔══════════════════════════════════════════════════════╗
// ║         Astra — UnifiedCombat                      ║
// ║  Single damage calculator for ALL battle systems  ║
// ║  PVP / Dungeon / Gate share same math ║
// ╚══════════════════════════════════════════════════════╝

'use strict';

const AttackDB = require('./AttackPatternDB');
const BarSystem = require('./BarSystem');
const SEM = require('./StatusEffectManager');

// Check if player is Pro
function isPro(player) {
  return !!(player && player.isPro && player.proExpiresAt && Date.now() < player.proExpiresAt);
}

// Get attack cooldown for player (pro 50% off)
function getCooldownMs(attack, player) {
  const base = attack.cooldownMs || 30000;
  return isPro(player) ? Math.floor(base * 0.5) : base;
}

// Check if attack is on cooldown for player
function isOnCooldown(player, attackId) {
  if (!player.attackCooldowns) return { onCd: false, remaining: 0 };
  const expiry = player.attackCooldowns[attackId];
  if (!expiry) return { onCd: false, remaining: 0 };
  const now = Date.now();
  if (now >= expiry) return { onCd: false, remaining: 0 };
  return { onCd: true, remaining: expiry - now };
}

// Set cooldown after using attack
function setCooldown(player, attackId, attack) {
  if (!player.attackCooldowns) player.attackCooldowns = {};
  player.attackCooldowns[attackId] = Date.now() + getCooldownMs(attack, player);
}

// Format cooldown remaining nicely
function formatCd(ms) {
  const sec = Math.ceil(ms / 1000);
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m ${s}s`;
  }
  return `${sec}s`;
}

// Push #76: sum of live temp buffs (%) for a stat. Negative = debuff.
function tempBuffPct(entity, stat) {
  let t = 0;
  try {
    for (const v of Object.values(entity.tempBuffs || {})) {
      if (!v || (v.duration || 0) <= 0) continue;
      if (v.stat === stat) t += Number(v.amount) || 0;
      else if (stat === 'atk' && v.bonus != null && !v.stat && false) t += 0;
    }
    const tb = entity.tempBuffs || {};
    if (stat === 'atk' && tb.atk && tb.atk.duration > 0 && tb.atk.bonus != null && !tb.atk.stat) t += (Number(tb.atk.bonus) || 0) * 100;
    if (stat === 'def' && tb.def && tb.def.duration > 0 && tb.def.bonus != null && !tb.def.stat) t += (Number(tb.def.bonus) || 0) * 100;
  } catch (e) {}
  return Math.max(-90, Math.min(300, t));
}
// Apply a skill's parsed buffs (to caster) and debuffs (to target). Returns notes.
function applyMoveBuffs(move, attacker, defender) {
  const notes = [];
  const tag = move.name || 'skill';
  for (const bf of (move.buffs || [])) {
    if (!bf || !bf.stat) continue;
    if (!attacker.tempBuffs) attacker.tempBuffs = {};
    try { require('./DailyQuestSystem').creditBuff(attacker); } catch (e) {} // Push #96h: buff quest
    if (bf.stat === 'maxHp') { // Fix (10-26, BUG-173): real temporary max-HP boost (added to current HP too), reverted when it wears off
      const key = `${tag}:maxHp`; const prev = attacker.tempBuffs[key];
      if (prev && prev.hpAdded && attacker.stats) { attacker.stats.maxHp = Math.max(1, (attacker.stats.maxHp || 1) - prev.hpAdded); attacker.stats.hp = Math.min(attacker.stats.hp || 0, attacker.stats.maxHp); }
      const pctv = Math.min(100, Math.abs(Number(bf.amount) || 0)); const add = attacker.stats ? Math.floor((attacker.stats.maxHp || 100) * pctv / 100) : 0;
      if (attacker.stats && add > 0) { attacker.stats.maxHp = (attacker.stats.maxHp || 100) + add; attacker.stats.hp = (attacker.stats.hp || 0) + add; }
      attacker.tempBuffs[key] = { stat: 'maxHp', amount: pctv, hpAdded: add, duration: Math.max(1, Number(bf.duration) || 3) + 1 };
      notes.push(`❤️ ${attacker.name || 'Caster'} MAX HP +${pctv}% (+${add}) for ${bf.duration || 3}t`);
      continue;
    }
    attacker.tempBuffs[`${tag}:${bf.stat}`] = { stat: bf.stat, amount: Math.abs(Number(bf.amount) || 0), duration: Math.max(1, Number(bf.duration) || 2) + 1 };
    notes.push(bf.stat === 'lifesteal' ? `🩸 ${attacker.name || 'Caster'} LIFESTEAL ${Math.abs(Number(bf.amount) || 0)}% of damage dealt (${bf.duration || 2}t)` : `⬆️ ${attacker.name || 'Caster'} ${String(bf.stat).toUpperCase()} +${Math.abs(Number(bf.amount) || 0)}% (${bf.duration || 2}t)`);
  }
  for (const db of (move.debuffs || [])) {
    if (!db || !db.stat) continue;
    try { const MR = require('./MagicResist'); const r = MR.check(defender, attacker); if (r.resisted) { notes.push(`🔰 ${defender.name || 'Target'} resisted ${String(db.stat).toUpperCase()} debuff (MR ${r.mr} vs MP ${r.mp})`); continue; } } catch (e) {} // Push #103b
    if (!defender.tempBuffs) defender.tempBuffs = {};
    const amt = Number(db.amount) || 0;
    // damageTaken debuff means the target takes MORE damage → positive amount
    const signed = db.stat === 'damageTaken' ? Math.abs(amt) : -Math.abs(amt);
    defender.tempBuffs[`${tag}:${db.stat}`] = { stat: db.stat, amount: signed, duration: Math.max(1, Number(db.duration) || 3) + 1 };
    notes.push(`⬇️ ${defender.name || 'Target'} ${db.stat === 'damageTaken' ? 'takes' : String(db.stat).toUpperCase()} ${db.stat === 'damageTaken' ? `+${Math.abs(amt)}% damage` : `-${Math.abs(amt)}%`} (${db.duration || 3}t)`);
  }
  for (const sd of (move.selfDebuffs || [])) {
    if (!sd || !sd.stat) continue;
    if (!attacker.tempBuffs) attacker.tempBuffs = {};
    attacker.tempBuffs[`${tag}:self:${sd.stat}`] = { stat: sd.stat, amount: sd.stat === 'damageTaken' ? Math.abs(Number(sd.amount) || 0) : -Math.abs(Number(sd.amount) || 0), duration: Math.max(1, Number(sd.duration) || 2) + 1 };
  }
  return notes;
}

function applyPeriodicEffects(attacker, defender) {
  const lines=[];if(!attacker?.stats||!defender?.stats)return {drained:0,healed:0,lines};
  const aura=Object.values(attacker.tempBuffs||{}).find(v=>v&&v.stat==='periodicDrain'&&(Number(v.duration)||0)>0);
  if(!aura)return {drained:0,healed:0,lines};
  const max=Math.max(1,Number(defender.stats.maxHp)||100),hp=Math.max(0,Number(defender.stats.hp)||0);
  const drained=Math.min(Math.max(0,hp-1),Math.max(1,Math.floor(max*(Number(aura.amount)||0)/100)));
  if(!drained)return {drained:0,healed:0,lines};
  defender.stats.hp=Math.max(1,hp-drained);let mx=Number(attacker.stats.maxHp)||100;try{mx=require('./GearSystem').effectiveMaxHp(attacker)||mx;}catch(e){}
  const before=Number(attacker.stats.hp)||0;attacker.stats.hp=Math.min(mx,before+drained);const healed=attacker.stats.hp-before;
  lines.push(`🩸 ${attacker.name||'Blood Knight'}'s blood domain drains ${drained} HP from ${defender.name||'the enemy'}${healed?` and restores ${healed} HP`:''}.`);
  return {drained,healed,lines};
}

// Unified damage calculation — uses Atk/Def/Speed/Crit/Accuracy + status
function calcMoveDamage(attacker, defender, move) {
  if (move && move.saiyanChargeOnly) return { damage: 0, missed: false, crit: false, effective: 'charging', capability: 0, synergyNotes: ['Genki Bomb charging'] };
  // move can be attack pattern or skill-like object
  // attacker/defender are player objects with stats

  // Accuracy check first — stunned defenders can't dodge (auto-hit).
  // Attacker accuracy mods (blind/fear) come from the status table.
  const _defFx = defender.statusEffects || [];
  const _noDodge = _defFx.some(e => ['stun', 'freeze', 'paralyze'].includes((e.type || '').toLowerCase()));
  // Push #96h-j: one combined roll — accuracy (blind/buffs/gear) minus a capped dodge.
  let _pmA = null, _pmD = null;
  try { const CP = require('./ClassPower'); _pmA = CP.passiveMultipliers(attacker); _pmD = CP.passiveMultipliers(defender); } catch (e) {}
  const _hc = hitCheck(attacker, defender, { ...move, accuracy: move.accuracy != null ? move.accuracy : 85 }, { pmD: _pmD });
  let _domainStrike = false; try { _domainStrike = !!require('./DomainSystem').isShielded(attacker); } catch (e) {}
  if (!_hc.hit) {
    const _wasDodge = !_hc.blind && _hc.dodge > 0 && /dodged/.test(_hc.why || '');
    return { damage: 0, missed: true, dodged: _wasDodge, crit: false, effective: 'missed', capability: 1, dodgeChance: _hc.dodge, hitChance: _hc.chance, missWhy: _hc.why };
  }

  // Base ATK vs DEF — equipped gear always counts (players AND monsters
  // flow through here; monsters simply have no equippedGear → +0).
  let _gearAtk = 0, _gearDef = 0, _gearSpdA = 0, _gearSpdD = 0;
  try {
    const { getEquippedBonuses } = require('./GearSystem');
    const ga = getEquippedBonuses(attacker) || {};
    const gd = getEquippedBonuses(defender) || {};
    _gearAtk = ga.atk || 0; _gearDef = gd.def || 0;
    _gearSpdA = ga.speed || 0; _gearSpdD = gd.speed || 0;
  } catch (e) {}
  // Equipped weapons count too (shop/banner/class weapons; monsters have none → +0).
  let _wpnAtk = 0, _wpnDef = 0;
  try {
    _wpnAtk = attacker.weapon?.attack || attacker.weapon?.bonus || 0;
    _wpnDef = defender.weapon?.defense || 0;
  } catch (e) {}
  // Push #85: title boosts + Last Gift (pet death buff) are real stats too.
  let _tA = 0, _tD = 0, _gA = 1, _gD = 1;
  try { const TS = require('./TitleSystem'); _tA = TS.getEquippedBoost(attacker).atk || 0; _tD = TS.getEquippedBoost(defender).def || 0; } catch (e) {}
  try { const PM = require('./PetManager'); _gA = PM.lastGiftMultiplier(attacker) || 1; _gD = PM.lastGiftMultiplier(defender) || 1; } catch (e) {}
  // Push #88: kill-stack flat ATK (Devourer) + armour penetration passives (Ranger/Phantom).
  let _auA = 1; try { _auA = require('./AuraSystem').AuraSystem.atkMult(attacker); } catch (e) {} // Push #96f: aura title ATK%
  // Push #102f (BUG-040): constellation sponsor + pet flat ATK/DEF are part of the /stats total — they count here too.
  let _cA = 0, _cD = 0, _ptA = 0, _ptD = 0;
  try { const CS = require('./ConstellationSystem'); if (attacker.inventory || attacker.jid) _cA = Number(CS.getSponsorBonus(attacker).atk) || 0; if (defender.inventory || defender.jid) _cD = Number(CS.getSponsorBonus(defender).def) || 0; } catch (e) {}
  // (pet ATK is added as flat damage by the PvP / raid callers — not here, no double count; pet DEF was counted nowhere)
  try { const PC = require('./PetCombat'); const jd = defender.jid || defender.id; if (jd && !defender.isBoss && defender.inventory) _ptD = PC.defBonus(jd) || 0; } catch (e) {}
  let atkBase = ((attacker.stats?.atk || attacker.stats?.attack || 50) + _gearAtk + _wpnAtk + _tA + _cA + _ptA + ((_pmA && _pmA.atkFlat) || 0)) * _gA * _auA;
  // Push #102f (BUG-040): a SKILL cast by a caster scales with Magic Power like it does in raids (atk×0.7 + magic×0.5) —
  // never below the plain ATK figure, so non-casters lose nothing.
  if (move && move.isSkill) { let _mg = Number(attacker.stats?.magicPower || 0); try { _mg = require('./GearSystem').effectiveMagicPower(attacker); } catch (e) {} /* Push #102h (BUG-081): gear/weapon magic counts */ if (_mg > 0) atkBase = Math.max(atkBase, atkBase * 0.7 + _mg * 0.5); }
  const defBase = ((defender.stats?.def || defender.stats?.defense || 20) + _gearDef + _wpnDef + _tD + _cD + _ptD) * _gD * (1 - Math.min(1, (((_pmA && _pmA.armorPen) || 0) + (Number(move && move.armorPen) || 0)) / 100)); // Push #103h: skill armour penetration counts

  // Multipliers from attack pattern
  const atkMult = move.atkMult || 1;
  const defMult = move.defMult || 1; // attack's def factor (defense penetration style)
  const dmgMult = move.dmgMult || 1;
  const critMult = move.critMult || 1.5;
  const speedMult = move.speedMult || 1; // not used in dmg, used for turn order

  // Effective ATK/DEF after multipliers
  // Attacker's ATK multiplied by attack's Atk mult
  // Defender's DEF reduced by defMult inverse? If defMult >1, it's attacker defense? Actually treat as defender DEF * (1/defMult) for high defMult attacks that pierce?
  // Simpler: atkMult boosts attacker, defMult boosts attacker defense? We'll interpret as:
  // effectiveAtk = atkBase * atkMult, effectiveDef = defBase / defMult (so higher defMult on move means more armor pen)
  // Push #74: class passives (quality-scaled) are real stat multipliers.
  const _passAtk = 1 + ((_pmA && _pmA.atk) || 0) / 100;
  const _passDef = 1 + ((_pmD && _pmD.def) || 0) / 100;
  // Push #76: skill stat buffs/debuffs (Fortress Stance DEF+50%, Hunter's Mark,
  // War Cry ATK+…) live in tempBuffs and now really change the numbers.
  let _tbAtk = 1 + tempBuffPct(attacker, 'atk') / 100;
  try { _tbAtk *= require('./Necromancy').ruinAtkMult(attacker); } catch (e) {} // Push #93: Curse of Ruin −70% ATK
  const _tbDef = 1 + tempBuffPct(defender, 'def') / 100;
  const _tbTaken = 1 + tempBuffPct(defender, 'damageTaken') / 100;
  const _tbDamage = 1 + tempBuffPct(attacker,'damage')/100;
  // Fix (10-30, BUG-231): Magic Power buffs (Ancestral Avatar "Magic Power +50%") scale SKILL damage.
  if (move && move.isSkill) { try { const _mpB = tempBuffPct(attacker, 'magicPower'); if (_mpB) _tbAtk *= Math.max(0.1, 1 + _mpB / 100); } catch (e) {} }
  const effectiveAtk = atkBase * atkMult * _passAtk * Math.max(0.1, _tbAtk) * ((_pmA && _pmA.formAtk) || 1);
  const effectiveDef = (defBase * _passDef * Math.max(0, _tbDef) * ((_pmD && _pmD.formDef) || 1)) / Math.max(0.1, defMult);

  // Status multipliers — single-sourced from StatusEffectManager (weakness
  // -75% ATK, fear -50% all stats, stun -50% speed, curse/enfeeble DEF cuts).
  // Paralyzed/frozen/stunned fighters never reach this calc (canAct skips).
  let atkMods = { atkMod: 1, defMod: 1, speedMod: 1, accuracyMod: 1 };
  let defMods = { atkMod: 1, defMod: 1, speedMod: 1, accuracyMod: 1 };
  try {
    atkMods = SEM.getStatModifiers(attacker);
    defMods = SEM.getStatModifiers(defender);
  } catch (e) {}
  const statusAtkMult = atkMods.atkMod;
  const statusDefMult = defMods.defMod;

  const finalAtk = effectiveAtk * statusAtkMult * (move.isSkill && _pmA && _pmA.skillDmg ? 1 + _pmA.skillDmg / 100 : 1);
  const finalDef = effectiveDef * statusDefMult;

  // Push #96g: DEF is REAL. The old "(ATK − DEF/2)" was swamped by ×3–5
  // pattern multipliers, so 2,000 DEF changed nothing. Now armour soaks a
  // share of the hit: mitigation = DEF / (DEF + attacker's base ATK), capped
  // at 70% — pattern/skill multipliers scale the hit, not the armour.
  const _atkRef = Math.max(1, finalAtk / Math.max(0.1, atkMult));
  const _mit = Math.min(0.70, finalDef / (finalDef + _atkRef));
  let raw = finalAtk * (1 - _mit) * dmgMult * Math.max(0.1, _tbTaken) * Math.max(0.1,_tbDamage);
  try { raw = Math.floor(raw * require('./SaiyanSystem').bossDamageMult(attacker, defender)); } catch (e) {}
  raw = Math.max(5, raw);
  // Move capability: max pre-variance, pre-crit potential. The effectiveness
  // tier compares dealt damage against this (very effective ≥ 80%).
  const capability = Math.max(1, Math.floor(raw));

  // Variation 0.9–1.1
  const variance = 0.9 + Math.random() * 0.2;
  raw = Math.floor(raw * variance);

  // Crit check — base 5% + speed edge + critMult influence
  let critChance = 0.05;
  if (critMult > 1.6) critChance += 0.05;
  if (critMult > 2.0) critChance += 0.07;
  // Speed difference adds crit chance slightly
  const atkSpd = ((attacker.stats?.speed || 50) + _gearSpdA) * (atkMods.speedMod || 1) * ((_pmA && _pmA.formSpeed) || 1);
  const defSpd = ((defender.stats?.speed || 50) + _gearSpdD) * (defMods.speedMod || 1) * ((_pmD && _pmD.formSpeed) || 1);
  if (atkSpd > defSpd) critChance += 0.02;

  // Push #87: gear crit (vambrace etc.) + title crit were collected but never applied.
  let _gCrit = 0, _gCritDmg = 0, _tCrit = 0;
  try { const gb = require('./GearSystem').getEquippedBonuses(attacker) || {}; _gCrit = gb.crit || 0; _gCritDmg = gb.critDmg || 0; } catch (e) {}
  try { _tCrit = require('./TitleSystem').getEquippedBoost(attacker).crit || 0; } catch (e) {}
  try { _tCrit += require('./AuraSystem').AuraSystem.critPct(attacker); } catch (e) {} // Push #96f: aura title Crit%
  critChance += ((attacker.stats?.critChance || 0) + ((_pmA && _pmA.crit) || 0) + _gCrit + _tCrit + tempBuffPct(attacker, 'critChance') + tempBuffPct(attacker, 'crit')) / 100; // Push #96h-k: "+20% crit chance" buffs count
  let isCrit=false, hitBreakdown=null, crimsonFinalHitApplied=false;
  const _critMultWithBonuses=critMult+(_gCritDmg+((_pmA&&_pmA.critDamage)||0)+tempBuffPct(attacker,'critDamage'))/100;
  if(move&&move.crimsonEffect==='tripleStrike'&&Number(move.hits||move.crimsonContract?.hits)===3){
    const n=3,whole=Math.floor(raw),each=Math.floor(whole/n),rem=whole-each*n,bonus=Number(move.crimsonContract?.finalHitBonus)||0;hitBreakdown=[];let total=0;
    for(let i=0;i<n;i++){const base=each+(i<rem?1:0),crit=Math.random()<Math.min(0.75,critChance);let hit=crit?Math.floor(base*_critMultWithBonuses):base;if(i===n-1&&bonus>0){hit=Math.floor(hit*(1+bonus/100));crimsonFinalHitApplied=true;}hitBreakdown.push({damage:hit,crit});total+=hit;}
    raw=total;isCrit=hitBreakdown.some(h=>h.crit);
  }else{isCrit=Math.random()<Math.min(0.75,critChance);if(isCrit)raw=Math.floor(raw*_critMultWithBonuses);}
  // Push #74: WEAKEN on the defender → takes more damage; passive damage reduction.
  try {
    const _wk = weakenTakenMult(defender);
    try { raw = Math.max(1, Math.floor(raw * require('./JobSystem').targetMult(attacker, defender, {}))); } catch (e) {} // Push #95: job prey/elite bonuses
    if (_wk !== 1) raw = Math.max(1, Math.floor(raw * _wk));
  } catch (e) {}
  if (_pmD && _pmD.dmgTaken) raw = Math.max(1, Math.floor(raw * (1 + _pmD.dmgTaken / 100)));

  // Push #72: status synergy — moves hit harder vs a target already afflicted.
  let synergyNotes = [];
  try {
    const syn = require('./StatusSynergy').bonusFor(move, defender);
    if (syn.mult !== 1) { raw = Math.max(1, Math.floor(raw * syn.mult)); synergyNotes = syn.notes; }
  } catch (e) {}

  // Push #102f (BUG-037): a 🛡️ Shield Scroll (/buff shield — "absorbs one hit") was sold but never consumed in combat.
  // It now eats the first hit that lands on its holder — PvP and raid alike.
  try {
    const BM = require('./BuffManager');
    if (raw > 0 && !_domainStrike && defender && defender.inventory && BM.hasShield(defender)) { BM.consumeShield(defender); synergyNotes = [...synergyNotes, `🛡️ *${defender.name || 'Target'}'s Shield Scroll* absorbed the whole hit (${raw} dmg → 0)`]; raw = 0; }
  } catch (e) {}
  if (move && move.saiyanEffect === 'prideFinisher' && defender && defender.stats && !defender.isBoss && !defender.boss) { const mx=Number(defender.stats.maxHp)||100; if ((Number(defender.stats.hp)||0)/mx < (Number(move.executeBelowPct)||25)/100) raw=Math.max(raw,Number(defender.stats.hp)||0); }
  // Determine effectiveness for longer description
  const effectiveness = raw > 200 ? 'devastating' : raw > 120 ? 'powerful' : raw > 60 ? 'solid' : 'light';

  return { damage: raw, missed: false, crit: isCrit, hitBreakdown, crimsonFinalHitApplied, effective: effectiveness, capability, variance, atkMult, defMult, speedMult, critMult, accuracy: _hc.acc, hitChance: _hc.chance, synergyNotes, domainStrike: _domainStrike };
}

// Process status effect application
// Push #74: dodge chance (percent) for defender vs attacker.
//   base 3% + speed edge (each point of speed the defender has over the
//   attacker = +0.25%, capped +20%) + gear evasion + passive dodge − attacker
//   speed edge. Clamped 0–45%. Frozen/stunned/paralyzed never dodge.
// Push #96h-j: ONE accuracy model for every engine.
//   hit% = accuracy × blind/fear modifier × (1 + temp accuracy buffs) − defender dodge
//   accuracy = the move's own accuracy (attack patterns) or the hunter's stat (skills, default 90)
//   blind halves it (status table), "−X% accuracy" debuffs cut it, "+X% accuracy" buffs raise it,
//   gear/artifacts with accuracy add; dodge is the defender's speed edge (capped so a 98%
//   move cannot be turned into a coin flip by a sped-up beast).
function accuracyOf(attacker, move) {
  let acc = move && move.accuracy != null ? Number(move.accuracy) : Number(attacker?.stats?.accuracy || 90);
  try { acc += require('./GearSystem').getEquippedBonuses(attacker).accuracy || 0; } catch (e) {}
  let mod = 1; try { mod = SEM.getStatModifiers(attacker).accuracyMod; } catch (e) {}
  let tb = 0; try { tb = tempBuffPct(attacker, 'accuracy'); } catch (e) {}
  // Push #96h-n: only a LIVE blind/fear (duration left) cuts accuracy — and the label says which one.
  const _bf = (attacker?.statusEffects || []).find(e => e && ['blind', 'fear'].includes(String(e.type || '').toLowerCase()) && (e.duration == null || e.duration > 0));
  const blind = !!_bf; const blindType = _bf ? String(_bf.type).toLowerCase() : null;
  return { acc: Math.max(5, Math.min(100, acc * mod * (1 + tb / 100))), base: acc, mod, blind, blindType };
}
const DODGE_CAP_VS_ACC = 8; // a beast's speed edge takes at most 8 points off your hit chance
function hitCheck(attacker, defender, move, opts = {}) {
  const a = accuracyOf(attacker, move);
  const held = (defender?.statusEffects || []).some(e => ['stun', 'freeze', 'paralyze', 'petrify'].includes(String(e.type || '').toLowerCase()));
  let dodge = 0;
  if (!held && !(move && move.undodgeable)) { try { dodge = Math.min(opts.dodgeCap != null ? opts.dodgeCap : DODGE_CAP_VS_ACC, dodgeChance(attacker, defender, opts.pmD || null)); } catch (e) {} }
  // Push #96h-o: while YOUR domain stands, your moves cannot miss (owner only — not teammates).
  let domainSure = false; try { const DS = require('./DomainSystem'); domainSure = !!DS.isShielded(attacker); } catch (e) {}
  let archerSure = false; try { archerSure = require('./ClassPower').baseClassName(attacker) === 'Archer'; } catch(e) {}
  if (archerSure) { a.acc = 100; a.blind = false; dodge = 0; } // Archer's class contract: every shot always connects, including through blind/evasion.
  if (move && move.undodgeable && !a.blind) { a.acc = 100; dodge = 0; } // Push #103h (BUG-122): "ignores dodge / never misses" — only BLIND can still make it miss
  if (domainSure) { a.acc = 100; a.blind = false; dodge = 0; }
  const hit = (held || domainSure || archerSure) ? 100 : Math.max(5, Math.min(100, a.acc - dodge));
  const roll = Math.random() * 100;
  const out = { hit: roll < hit, chance: Math.round(hit), acc: Math.round(a.acc), dodge: Math.round(dodge), blind: a.blind, held, domainSure };
  out.why = out.hit ? null : (a.blind ? (a.blindType === 'fear' ? `😱 FEAR — accuracy cut to ${Math.round(a.acc)}%` : `🌫️ BLIND — accuracy cut to ${Math.round(a.acc)}%`) : dodge > 0 && roll >= a.acc - dodge && roll < a.acc ? `💨 dodged (${Math.round(dodge)}% speed edge)` : `🎯 missed (${Math.round(a.acc)}% accuracy)`);
  hitCheck.last = out;
  return out;
}
function dodgeChance(attacker, defender, pmD) {
  let gearEvaD = 0, gearSpdA = 0, gearSpdD = 0;
  try {
    const { getEquippedBonuses } = require('./GearSystem');
    const ga = getEquippedBonuses(attacker) || {}; const gd = getEquippedBonuses(defender) || {};
    gearEvaD = gd.evasion || 0; gearSpdA = ga.speed || 0; gearSpdD = gd.speed || 0;
  } catch (e) {}
  let am = { speedMod: 1 }, dm = { speedMod: 1 }, pmA = { speed: 0, formSpeed: 1 }, pmActualD=pmD||{speed:0,formSpeed:1};
  try { am = SEM.getStatModifiers(attacker); dm = SEM.getStatModifiers(defender); } catch (e) {}
  try { pmA = require('./ClassPower').passiveMultipliers(attacker); if(!pmD)pmActualD=require('./ClassPower').passiveMultipliers(defender); } catch (e) {}
  const aTemp=1+tempBuffPct(attacker,'speed')/100, dTemp=1+tempBuffPct(defender,'speed')/100;
  const aSpd = ((attacker.stats?.speed || 50) + gearSpdA) * (am.speedMod || 1) * aTemp * (1+(pmA.speed||0)/100) * ((pmA.formSpeed)||1);
  const dSpd = ((defender.stats?.speed || 50) + gearSpdD) * (dm.speedMod || 1) * dTemp * (pmActualD.formSpeed||1) * (1+(pmActualD.speed||0)/100);
  const edge = Math.max(-20, Math.min(20, (dSpd - aSpd) * 0.25));
  let dodge = 3 + edge + gearEvaD + ((pmActualD && pmActualD.dodge) || 0) + (defender.stats?.evasion || 0) + (defender.stats?.dodge || 0);
  if (pmActualD && pmActualD.formDodge) dodge = Math.max(dodge, pmActualD.formDodge);
  // Temporary dodge buffs (Evasive Step, Gale Ward …)
  try {
    const tb = defender.tempBuffs || {};
    for (const v of Object.values(tb)) { if (v && (v.stat === 'dodge' || v.stat === 'evasion') && v.duration > 0) dodge += Number(v.amount) || 0; }
    if (tb.dodge && tb.dodge.duration > 0) dodge += (Number(tb.dodge.bonus) || 0) * 100;
  } catch (e) {}
  return Math.max(0, Math.min(Math.max(45, Number(pmActualD && pmActualD.formDodge) || 0), dodge));
}

// Push #74: WEAKEN / WEAKENED / ENFEEBLE = the target TAKES more damage.
//   weaken/weakness +25%, weakened +15%, enfeeble +10% (stacking, cap +50%).
function weakenTakenMult(entity) {
  const fx = (entity && entity.statusEffects) || [];
  let add = 0;
  for (const e of fx) {
    const t = String(e.type || '').toLowerCase();
    if (t === 'weaken' || t === 'weakness') add += 25;
    else if (t === 'weakened') add += 15;
    else if (t === 'enfeeble') add += 10;
  }
  let ruin = 1; try { ruin = require('./Necromancy').ruinTakenMult(entity); } catch (e) {}
  return (1 + Math.min(50, add) / 100) * ruin; // Push #93: Curse of Ruin +70% damage taken (outside the weaken cap)
}

function tryApplyEffect(attack, attacker, defender) {
  if (!attack.effect) return null;
  // DJO revamp: charging a Genki Bomb or riding a Legendary Surge grants crowd-control immunity.
  try { const _f = require('./SaiyanSystem').formFlags(defender); if (_f.ccImmune && /^(stun|freeze|paralyze|petrify|sleep|silence|root|charm|fear)$/i.test(String(attack.effect.type || ''))) { if (defender) defender._lastStatusBlock = 'Saiyan — crowd-control immune'; return null; } } catch (e) {}
  let chance = attack.effect.chance || 50;
  try { const CE=require('./CrimsonEmpressSystem'), r=CE.statusResistance(defender,attack.effect.type); if(r.immune){defender._lastStatusBlock='Imperial Tenacity';return null;} if(r.resist)chance*=1-r.resist/100; } catch(e) {}
  // Push #95: Enchanter procs more; Brawler resists CC; Beast King ignores FEAR.
  try {
    const JS = require('./JobSystem');
    if (attacker && attacker.job) { const sc = JS.mod(attacker, 'statusChance'); if (sc) chance = chance * (1 + sc / 100); }
    if (defender && defender.job) {
      const t = String(attack.effect.type || '').toLowerCase();
      if (t === 'fear' && JS.mod(defender, 'fearImmune')) { defender._lastStatusBlock = 'Beast King — fear is beneath you'; return null; }
      if (['stun', 'freeze', 'paralyze', 'petrify'].includes(t)) { const cr = JS.mod(defender, 'ccResist'); if (cr && Math.random() * 100 < cr) { defender._lastStatusBlock = 'Unbreakable — shrugged it off'; return null; } }
    }
  } catch (e) {}
  // Push #97: TERRAIN nudges the odds both ways (burn in a snowfield, poison in a swamp…) — hunters and beasts alike.
  try { const _ter = require('./BotLane').scratch().terrain; if (_ter) chance = chance * require('../data/Terrains').statusMult(_ter, attack.effect.type); } catch (e) {}
  if (Math.random() * 100 > chance) return null;
  // Fix (10-26): absolute blocks (passive 'immune to X', B-rank+ blind/fear rule) — see StatusEffectManager.hardBlock.
  try { const hb = require('./StatusEffectManager').hardBlock(defender, attack.effect.type, attacker); if (hb) { defender._lastStatusBlock = hb; return null; } } catch (e) {}
  // Push #103b: MAGIC RESISTANCE — MR above the caster's Magic Power can shrug the effect off; MP above MR
  // breaks through gear/class immunities.
  let _mrOverride = false;
  try { const MR = require('./MagicResist'); const r = MR.check(defender, attacker); if (r.resisted) { defender._lastStatusBlock = `resisted (MR ${r.mr} vs MP ${r.mp})`; return null; } _mrOverride = r.overrides && r.mr > 0; } catch (e) {}
  // Push #76: store gear defence — S immunity, B/A resist roll, −1 turn.
  let _turnCut = 0;
  try {
    const sd = require('./ArmoryStore').statusDefense(defender, attack.effect.type);
    if (sd.blocked && (sd.absolute || !_mrOverride)) { defender._lastStatusBlock = sd.reason; return null; }
    _turnCut = _mrOverride ? 0 : (sd.turnReduce || 0);
  } catch (e) {}
  // Check domain protection before BOTH new application and refresh; an
  // already-present status must not be extended while its owner is shielded.
  try { const DS = require('./DomainSystem'); const d = DS.isShielded(defender); if (d) { defender._lastStatusBlock = `inside ${d.name} — immune to new status effects`; return null; } } catch (e) {}
  // Apply to defender
  if (!defender.statusEffects) defender.statusEffects = [];
  // Check existing — refresh
  const existing = defender.statusEffects.find(e => e.type === attack.effect.type);
  if (existing) {
    const _min = String(attack.effect.type || '').toLowerCase() === 'poison' ? 4 : 2;
    existing.duration = Math.max(existing.duration, Number(attack.effect.duration) || 2, _min);
    return existing;
  }
  // Push #72: player-applied statuses last at least 2 turns (they used to
  // expire on the very next tick, so DoTs/debuffs never mattered).
  let _dur = Math.max(2, Number(attack.effect.duration) || 2);
  // Push #74: POISON is a real DoT — never shorter than 4 turns.
  if (String(attack.effect.type || '').toLowerCase() === 'poison') _dur = Math.max(4, _dur);
  // Push #97: gear turn-reduction STACKS (three −1 pieces = −3) with no floor — a status cut to 0 turns never lands.
  if (_turnCut) { _dur = _dur - _turnCut; if (_dur <= 0) { defender._lastStatusBlock = `gear cut ${attack.effect.type} to 0 turns`; return null; } }
  const eff = { type: attack.effect.type, duration: _dur, sourceAttack: attack.id, ...(Number(attack.effect.pctPerTurn)>0?{pctPerTurn:Number(attack.effect.pctPerTurn)}:{}), ...(attack.effect.crimsonDomain?{crimsonDomain:true}:{}), source:attack.effect.source||null };
  defender.statusEffects.push(eff);
  return eff;
}

// Tick status effects: reduce duration by 1, apply DoT, return log lines
// Push #94: reflect helper (shared by PvP/dungeon playTurn and raid monsterDamage).
function reflectDamage(defender, attacker, dmg) {
  const rf = defender && defender.tempBuffs && defender.tempBuffs.reflect;
  if (!rf || !(rf.pct > 0) || !(dmg > 0) || !attacker) return null;
  const back = Math.max(1, Math.floor(dmg * Math.min(100, rf.pct) / 100));
  if (attacker.stats && typeof attacker.stats.hp === 'number') attacker.stats.hp = Math.max(0, attacker.stats.hp - back);
  else if (typeof attacker.hp === 'number') attacker.hp = Math.max(0, attacker.hp - back);
  else return null;
  return { back, line: `🪞 ${rf.source || 'Reflect'} sends ${back} damage back at ${attacker.name || 'the attacker'}` };
}

function tickStatuses(entity) {
  const logs = [];
  // Crimson Empress: one "turn" ends here — Dominion's extra reduction and Crown's Reprisal
  // are each once per turn, so the counter advances with the same tick that ages buffs.
  try { const CEt = require('./CrimsonEmpressSystem'); if (CEt.isEmpress(entity)) CEt.beginTurn(entity); } catch (e) {}
  // Push #88w: Monster-class transformations count down per turn (and the
  // innate random Quarter form may surge) — one tick per combat turn, everywhere.
  try { if (entity && entity.stats && (entity.transform || entity.classBase || entity.class)) logs.push(...require('./Transformation').tick(entity)); } catch (e) {}
  // Push #76: temp stat buffs/debuffs count down with the turn too.
  try {
    for (const [k, v] of Object.entries(entity.tempBuffs || {})) {
      if (!v) { delete entity.tempBuffs[k]; continue; }
      // Push #94: regeneration (HoT) really heals every turn it is up.
      // Push #96h-t: "converted" damage comes back as HP on the next turn.
      if (k === 'convertHeal' && v.amount > 0 && entity.stats && (entity.stats.hp || 0) > 0) {
        let max = entity.stats.maxHp || 100; try { max = require('./GearSystem').effectiveMaxHp(entity) || max; } catch (e) {}
        const before = entity.stats.hp || 0; entity.stats.hp = Math.min(max, before + Math.floor(v.amount));
        if (entity.stats.hp > before) logs.push(`🩸 ${entity.name || 'Hunter'} recovers +${entity.stats.hp - before} HP (${v.source || 'Blood Armor'})`);
        delete entity.tempBuffs[k]; continue;
      }
      if (v.stat === 'energyRegen' && entity.stats && Number(entity.stats.maxEnergy) > 0) {
        const cap = Number(entity.stats.maxEnergy) || 0; const before = Number(entity.stats.energy) || 0;
        entity.stats.energy = Math.min(cap, before + Math.floor(cap * (Number(v.amount) || 0) / 100));
        if (entity.stats.energy > before) logs.push(`⚡ ${entity.name || 'Hunter'} +${entity.stats.energy - before} energy (${v.amount}% regen)`);
      }
      if (v.stat === 'exhaustAfter' && (Number(v.duration) || 0) <= 1) {
        for (const st of (v.stats || [])) entity.tempBuffs[`bloodExhaustion:${st.stat}`] = { stat: st.stat, amount: Number(st.amount) || 0, duration: (Number(v.turns) || 4) + 1, source: 'Blood Exhaustion' };
        logs.push(`🩸 Blood Exhaustion sets in for ${v.turns || 4} turns`);
      }
      if (k === 'regen' && v.pct > 0 && entity.stats && (entity.stats.hp || 0) > 0) {
        let max = entity.stats.maxHp || 100; try { max = require('./GearSystem').effectiveMaxHp(entity) || max; } catch (e) {}
        const amt = Math.max(1, Math.floor(max * v.pct / 100 * (v.power || 1)));
        const before = entity.stats.hp || 0; entity.stats.hp = Math.min(max, before + amt);
        if (entity.stats.hp > before) logs.push(`💞 ${entity.name || 'Hunter'} regenerates +${entity.stats.hp - before} HP (${v.source || 'Regen'})`);
      }
      v.duration = (v.duration || 0) - 1;
      if (v.duration <= 0 && v.stat === 'maxHp' && v.hpAdded && entity.stats) { entity.stats.maxHp = Math.max(1, (entity.stats.maxHp || 1) - v.hpAdded); if ((entity.stats.hp || 0) > entity.stats.maxHp) entity.stats.hp = entity.stats.maxHp; } // Fix (10-26): temporary max HP comes back off
      if (v.duration <= 0) { delete entity.tempBuffs[k]; if (v.stat) logs.push(`✨ ${String(v.stat).toUpperCase()} ${(v.amount || 0) >= 0 ? 'buff' : 'debuff'} wore off`); else if (k === 'shield' && v.immune) logs.push(`🛡️ Immunity faded`); else if (k === 'shield') logs.push(`🛡️ ${v.source || 'Shield'} faded`); else if (k === 'regen') logs.push(`💞 Regeneration ended`); else if (k === 'reflect') logs.push(`🪞 Reflect faded`); }
    }
  } catch (e) {}
  if (!entity.statusEffects || entity.statusEffects.length === 0) return logs;
  const toRemove = [];
  for (let i = 0; i < entity.statusEffects.length; i++) {
    const e = entity.statusEffects[i];
    // DoT — routed through the StatusEffectManager table (burn 5%, bleed
    // 4%, freeze 4%, poison 3% of max HP). Same log lines as before.
    const _dt = (e.type || '').toLowerCase();
    const _dd = (SEM.EFFECTS && SEM.EFFECTS[_dt]) || {};
    const _dpct = e.pctPerTurn || _dd.pctPerTurn || 0;
    if (_dpct > 0) {
      if (entity.stats) {
        let dmg = Math.floor((entity.stats.maxHp || 100) * _dpct); if(_dt==='bleed'&&e.crimsonDomain)dmg=Math.floor(dmg*1.35);
        if((_dt==='bleed'||_dt==='burn')&&e.crimsonDomain){try{const _mk=require('./CrimsonEmpressSystem').markAmp(entity);if(_mk>0)dmg=Math.floor(dmg*(1+_mk/100));}catch(err){}}
        const _wasAlive = (entity.stats.hp || 0) > 0;
        entity.stats.hp = Math.max(0, (entity.stats.hp || 0) - dmg);
        const _dlabel = { bleed: '🩸 Bleeding', burn: '🔥 Burning', poison: '☠️ Poison', freeze: '❄️ Frozen' }[_dt] || `✨ ${_dd.name || e.type}`;
        logs.push(`${_dlabel} — ${dmg} dmg`);
        // Push #96h-t: a death to a status effect SAYS so (and names the domain if the status came from one).
        if (_wasAlive && entity.stats.hp <= 0) { const _src = e.source || e.from || ''; logs.push(`💀 *${entity.name || 'Hunter'}* dies to *${(_dd.name || e.type || 'status').toString().toUpperCase()}*${_src ? ` (${_src})` : ''} — not to a blow.`); entity._deathCause = { type: 'status', effect: _dt, source: _src || null }; }
      } else if (_dt === 'freeze') {
        logs.push(`❄️ Frozen solid`);
      }
    }
    e.duration -= 1;
    if (e.duration <= 0) {
      toRemove.push(i);
      logs.push(`✨ ${e.type} wore off`);
    }
  }
  // Remove expired
  for (let i = toRemove.length -1; i >=0; i--) {
    entity.statusEffects.splice(toRemove[i], 1);
  }
  return logs;
}

// Can this entity act this turn? Frozen / stunned / paralyzed targets ALWAYS
// lose their turn (skip works exactly like a cooldown skip: 0 dmg, status -1).
// Fear only cuts stats for its turn — it never skips.
// Returns { canAct: boolean, reason: 'frozen' | 'stunned' | 'paralyzed' | null }
function canAct(entity) {
  const fx = entity?.statusEffects || [];
  if (fx.some(e => (e.type || '').toLowerCase() === 'freeze'))   return { canAct: false, reason: 'frozen' };
  if (fx.some(e => (e.type || '').toLowerCase() === 'stun'))     return { canAct: false, reason: 'stunned' };
  if (fx.some(e => (e.type || '').toLowerCase() === 'paralyze')) return { canAct: false, reason: 'paralyzed' };
  return { canAct: true, reason: null };
}

// Basic strike — pure ATK, no pattern multipliers. Used when a fighter
// attacks without choosing a pattern (no free pattern stats).
function basicStrike() {
  return {
    id: 0,
    rank: 'E',
    name: 'Basic Strike',
    flavour: 'A plain weapon swing using pure attack power.',
    description: 'No pattern, no technique — just a straightforward strike with pure attack power.',
    dmgMult: 1,
    atkMult: 1,
    defMult: 1,
    speedMult: 1,
    critMult: 1.5,
    accuracy: 100,
    effect: null,
    cooldownMs: 0,
    cooldownSec: 0,
  };
}

// Build detailed turn narrative — long description, no "faster moves first"
function buildTurnMessage(attacker, defender, move, result, isPlayerTurn = true) {
  const atkName = move.name || 'Attack';
  const rankEmoji = AttackDB.RANK_EMOJI[move.rank] || '⚔️';
  let msg = `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  msg += `${rankEmoji} *${attacker.name || 'Hunter'}* unleashed *${atkName}* [${move.rank || '?'}]\n`;
  msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  // Long description if available
  if (move.description) {
    // Batch-47: NO truncation — attack descriptions show in full.
    msg += `_${move.description}_\n`;
    msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  }
  // Stats line
  msg += `📊 Atk×${move.atkMult || 1} Def×${move.defMult || 1} Spd×${move.speedMult || 1} Crit×${move.critMult || 1} Acc ${move.accuracy || 85}%\n`;
  msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  if (result.missed) {
    msg += `💨 *Missed!* The strike sliced air — no damage.${result.missWhy ? ` (${result.missWhy})` : ''}\n`;
  } else {
    if (result.crit) msg += `💥 *CRITICAL!* ×${move.critMult} — the hit found the perfect opening!\n`;
    for (const n of (result.synergyNotes || [])) msg += `⚡ *SYNERGY* ${n}\n`;
    msg += `💢 Dealt *${result.damage}* damage`;
    if (result.effective === 'devastating') msg += ` — _devastating impact, the ground trembled_`;
    else if (result.effective === 'powerful') msg += ` — _powerful, the defender staggered_`;
    else if (result.effective === 'solid') msg += ` — _solid connection_`;
    else msg += ` — _light but precise_`;
    msg += `\n`;
  }
  if (move.effect) {
    msg += `${move.effect.emoji} Effect chance: ${move.effect.chance}% — _${move.effect.label} (${move.effect.duration}t)_ — ${move.effect.desc}\n`;
  }
  msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  // HP bars with pro vs regular
  const pIsPro = isPro(attacker);
  const dIsPro = isPro(defender);
  // We'll show defender HP after damage — attacker HP unchanged this action
  // Caller should provide updated HP; we render both
  // This function expects stats.hp already updated; if not, it will show current
  const aBar = BarSystem.getHPBar(attacker.stats?.hp || 0, attacker.stats?.maxHp || 100, pIsPro);
  const dBar = BarSystem.getHPBar(defender.stats?.hp || 0, defender.stats?.maxHp || 100, dIsPro);
  msg += `❤️ ${attacker.name || 'You'}: ${aBar}\n`;
  msg += `❤️ ${defender.name || 'Foe'}: ${dBar}\n`;
  msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━━`;
  return msg;
}

// Delay helpers — Push #92c: was 3–5 s per bubble (six of them per PvP round
// = up to 30 s of pure waiting). Now 0.7–1.2 s: still reads as a beat, not a stall.
function randomDelay() {
  return 700 + Math.floor(Math.random() * 500); // 0.7-1.2s
}
async function slowSend(sock, chatId, content, opts = {}) {
  await new Promise(r => setTimeout(r, randomDelay()));
  return sock.sendMessage(chatId, content, opts);
}

// Effectiveness tier for the battle flow.
//   missed    → the attack didn't land
//   very      → dealt ≥80% of the move's capability AND a status landed
//   weak      → dealt <35% of capability (walled by DEF / defensive skill)
//   effective → everything else (solid hit)
function effectivenessTier(result, statusApplied) {
  if (!result || result.missed) return 'missed';
  const cap = Math.max(1, result.capability || result.damage || 1);
  const ratio = (result.damage || 0) / cap;
  if (statusApplied && ratio >= 0.8) return 'very';
  if (ratio < 0.35) return 'weak';
  return 'effective';
}

function _fxWord(type) {
  const m = { burn: 'burning', bleed: 'bleeding', poison: 'poisoned', freeze: 'frozen', stun: 'stunned', paralyze: 'paralyzed', fear: 'feared', weaken: 'weakened', weakness: 'weakened', weakened: 'weakened', curse: 'cursed', enfeeble: 'enfeebled', blind: 'blinded', silence: 'silenced', trueslow: 'slowed', slow: 'slowed' };
  return m[(type || '').toLowerCase()] || (type || 'afflicted');
}

// ── Standard 5-message battle turn (PvP + gates share this) ──
// o: { attacker, defender, move, result?, mentions?, tag?, prepend?,
//      defenderBar?: 'monster'|'boss', gapMs? }
//   attacker/defender: { name, stats:{hp,maxHp}, statusEffects }
//   move: { name, description?, flavour?, cooldownMs?, effect? }
//   result: precomputed calcMoveDamage-style { damage, crit?, missed?,
//     capability? } — when omitted the damage is rolled here.
// Sends: 1) "<Atk> Uses <Move>!"  2) description + cooldown  3) effectiveness
// 4) "<Atk> dealt <N> damage!"  5) HP bars. Applies damage + move effect.
// Returns { result, statusApplied, tier, texts }.
async function playTurn(sock, chatId, o) {
  const attacker = o.attacker, defender = o.defender, move = o.move || {};
  const atkName = attacker.name || 'Hunter';
  const defName = defender.name || 'Foe';
  const moveName = move.name || 'Attack';
  const mentions = o.mentions || [];
  const gap = o.gapMs != null ? o.gapMs : 500;

  // Push #76: self-buffs land BEFORE the strike (Fortress Stance protects this
  // turn; War Cry powers this hit). Debuffs land only if the hit connects.
  let _buffNotes = [];
  try { if ((move.buffs || []).length || (move.selfDebuffs || []).length) _buffNotes = applyMoveBuffs({ ...move, debuffs: [] }, attacker, defender); } catch (e) {}
  // Crimson Empress self-support that belongs to the move itself (Overdrive immunity,
  // Crown of Ascension DR, Covenant heal-on-damage, Authority regen/discount).
  try { if (attacker && (move.crimsonTransformation || move.immuneTurns || move.damageTakenPct || move.energyRegenPct || move.energyDiscountPct || move.healOnDamagePct || move.exhaustion)) _buffNotes = _buffNotes.concat(require('./CrimsonEmpressSystem').applySelfSupport(move, attacker)); } catch (e) {}
  const result = o.result || calcMoveDamage(attacker, defender, move);
  if(result.damage>0&&move.crimsonEffect==='consumeBleed'&&Array.isArray(defender.statusEffects)){
    try{const r=require('./CrimsonEmpressSystem').consumeBleed(defender,move);if(r.added){result.damage+=r.added;if(r.note)_buffNotes.push(r.note);}}catch(e){}
  }
  // Crimson Throne: the LAST of the three strikes lands harder (+50% Lv.1 → +100% Lv.5).
  if(result.damage>0&&move.crimsonEffect==='tripleStrike'&&!result.crimsonFinalHitApplied){
    try{const extra=require('./CrimsonEmpressSystem').finalHitBonus(move,result.damage);if(extra>0){result.damage+=extra;_buffNotes.push(`👑 The final strike of *${moveName}* lands for +${extra}.`);}}catch(e){}
  }
  // Imperial Mark: reapplication refreshes the window (never stacks) and amplifies Bleed/Burn.
  if(move.crimsonEffect==='mark'){defender.tempBuffs=defender.tempBuffs||{};
    try{const c=move.crimsonContract||{};const amp=Number(c.markAmp)||0;if(amp>0)defender.tempBuffs['crimsonMark']={stat:'crimsonMark',amount:amp,duration:Number(c.debuffs&&c.debuffs[0]&&c.debuffs[0].duration)||3,source:'Imperial Mark'};}catch(e){}
  }
  // Empress's Final Decree: up to 2/4 of the target's live buffs change hands, durations intact.
  if(move.crimsonEffect==='stealBuffs'){
    try{
      const CE=require('./CrimsonEmpressSystem'),limit=Math.max(1,Number(move.crimsonContract?.buffLimit)||1);let got=CE.stealBuffs(attacker,defender,limit);
      for(const ally of (o.allies||[])){if(got.length>=limit)break;if(!ally||ally===attacker||ally===defender||!ally.tempBuffs)continue;const more=CE.stealBuffs(attacker,ally,limit-got.length);if(more.length){got=got.concat(more);_buffNotes.push(`🤝 Final Decree also claims ${more.join(', ')} from ${ally.name||'an ally'}`);}}
      if(got.length)_buffNotes.push(`👑 Final Decree seizes ${got.join(', ')} in total`);
    }catch(e){}
  }
  // Sanguine Harvest: drain a share of the target's max HP, heal a share of the drain, restore Blood.
  if(move.crimsonEffect==='sanguineHarvest'&&attacker.stats&&defender.stats){
    try{
      const c=move.crimsonContract||{};const mx=Number(defender.stats.maxHp)||0;
      const drained=Math.max(0,Math.min(Number(defender.stats.hp)||0,Math.floor(mx*(Number(c.drainPct)||0)/100)));
      if(drained>0){result.damage+=drained;const heal=Math.floor(drained*(Number(c.drainHealPct)||0)/100);let amx=Number(attacker.stats.maxHp)||100;try{amx=require('./GearSystem').effectiveMaxHp(attacker)||amx;}catch(e){}
        const before=Number(attacker.stats.hp)||0;attacker.stats.hp=Math.min(amx,before+heal);_buffNotes.push(`🩸 Sanguine Harvest drains ${drained} HP; ${attacker.stats.hp-before} restored`);}
    }catch(e){}
  }
  try {
    const CE=require('./CrimsonEmpressSystem');
    if(CE.isEmpress(attacker)&&result.damage>0&&move.isSkill){
      if(CE.skillExecution(attacker,move,defender)){const hp=Number(defender.stats?.hp??defender.hp)||0;result.damage=hp;_buffNotes.push(`⚖️ Empress’s Judgment executes ${defender.name||'the non-boss enemy'} below 30% HP.`);}
      else {const m=CE.bossJudgmentMult(attacker,defender);if(m>1){result.damage=Math.floor(result.damage*m);_buffNotes.push('⚖️ Empress’s Judgment: +20% damage to a boss below 15% HP.');}}
    }
  } catch(e) {}
  // Saiyan Instant Step (DJO revamp) — evade the next attack completely, then counter for 200% ATK.
  if (result.damage > 0 && Number(defender.saiyanCounterTurns) > 0) {
    const _inc = result.damage; result.damage = 0;
    const _pct = Number(defender.saiyanCounterPct) || 200;
    if (defender.tempBuffs && defender.tempBuffs.shield && defender.tempBuffs.shield.immune) delete defender.tempBuffs.shield;
    if (!defender.saiyanCounterFired) {
      defender.saiyanCounterFired = true;
      let _ctr = Math.floor((Number(defender.stats && defender.stats.atk) || 0) * _pct / 100);
      try { const pmp = require('./ClassPower').passiveMultipliers(defender); _ctr = Math.floor(_ctr * (1 + (pmp.atk || 0) / 100) * (pmp.formAtk || 1)); } catch (e) {}
      if (attacker.stats) attacker.stats.hp = Math.max(0, (Number(attacker.stats.hp) || 0) - _ctr);
      _buffNotes.push(`Instant Step evaded ${_inc} damage and countered for ${_ctr}.`);
    } else {
      _buffNotes.push(`Instant Step evaded ${_inc} damage.`);
    }
  } else if (result.damage > 0 && move.immunityPierce && defender.tempBuffs && defender.tempBuffs.shield && defender.tempBuffs.shield.immune) {
    _buffNotes.push(`🌪️ *${moveName}* pierces damage immunity (the immunity itself remains).`);
  } else if (result.damage > 0 && defender.tempBuffs && defender.tempBuffs.shield && defender.tempBuffs.shield.immune) {
    const incoming=result.damage; result.damage=0; delete defender.tempBuffs.shield;
    const pct=Number(defender.saiyanCounterPct)||200; delete defender.saiyanCounterPct; delete defender.saiyanCounterTurns;
    let counter=Math.floor((Number(defender.stats?.atk)||0)*pct/100);
    try { const pm=require('./ClassPower').passiveMultipliers(defender); counter=Math.floor(counter*(1+(pm.atk||0)/100)*(pm.formAtk||1)); } catch(e) {}
    if(attacker.stats) attacker.stats.hp=Math.max(0,(Number(attacker.stats.hp)||0)-counter);
    _buffNotes.push(`Instant Step evaded ${incoming} damage and countered for ${counter}.`);
  }
  // Crimson Empress defensive passives: one threshold reduction per combat action; lethal guard is raid-only.
  try {
    const CE=require('./CrimsonEmpressSystem'), CP=require('./ClassPower');
    if(result.damage>0 && CE.isEmpress(defender)){
      const pm=CP.passiveMultipliers(defender); const mx=Number(defender.stats?.maxHp)||100;
      const _turnStamp=String(o.turn ?? defender.pvpBattle?.turn ?? (CE.raidState(defender).turn||0));
      if(pm.crimsonDominion && result.damage>mx*.10){if(defender._crimsonDomTurn!==_turnStamp){result.damage=Math.floor(result.damage*.85);defender._crimsonDomTurn=_turnStamp;}}
      if(defender.stats && Number(defender.stats.hp||0)-result.damage<=0 && pm.crimsonLastStand){if(CE.shouldLastStand(defender,true)){result.damage=Math.max(0,(Number(defender.stats.hp)||0)-1);_buffNotes.push('👑 The Empress’s Last Stand leaves her at 1 HP.');}}
    }
  } catch(e) {}
  let statusApplied = null;
  // Push #96: Brawler momentum counts in duels/dungeons too (resets on a miss); mark the target for pack bonuses.
  try { const JS = require('./JobSystem'); JS.noteHit(attacker, !result.missed && (result.damage || 0) > 0); if (result.dodged || (!result.missed && (result.damage || 0) > 0)) JS.noteStruck(defender); if (!result.missed && (result.damage || 0) > 0 && defender) defender.lastHitBy = attacker.jid || attacker.id || defender.lastHitBy; } catch (e) {}
  if (!result.missed && (result.damage || 0) > 0) {
    // Push #96: job on-hit procs (Brawler Iron Fist stun) — same in PvP and dungeons.
    try { const pm = require('./ClassPower').passiveMultipliers(attacker); for (const oh of (pm.onHit || [])) { if (!oh || Math.random() * 100 > (oh.chance || 0)) continue; const got = tryApplyEffect({ id: 'job', effect: { type: oh.type, chance: 100, duration: oh.duration || 1 } }, attacker, defender); if (got && !statusApplied) statusApplied = got; } } catch (e) {}
    // Push #93: shields (Bone Wall …) really absorb now.
    try {
      if (result.preAbsorbed) { if (result.absorbedNote) _buffNotes.push(result.absorbedNote); }
      // immunity-piercing strikes ignore the shield pool.
      else if (!result.domainStrike && !move.immunityPierce) { const NX = require('./Necromancy'); const _ab = NX.absorb(defender, result.damage); if (_ab.absorbed) { result.damage = _ab.dmg; result.absorbed = _ab.absorbed; _buffNotes.push(NX.shieldLine(_ab, defender.name || 'Target')); } }
    } catch (e) {}
    const _defHpBefore = defender.stats ? (defender.stats.hp || 0) : result.damage;
    let _ny=null; try { _ny=require('./SaiyanSystem').tryNeverYield(defender,result.damage); if(_ny){result.damage=_ny.damage;_buffNotes.push(`Never Yield: ${_ny.hp} HP; ATK +50%`);} } catch(e) {}
    if(defender.stats&&!_ny&&Number(defender.stats.hp||0)>0&&Number(defender.stats.hp||0)-Number(result.damage||0)<=0&&!defender._undyingVigorUsed){try{const pm=require('./ClassPower').passiveMultipliers(defender);if(pm.surviveLethal){result.damage=Math.max(0,Number(defender.stats.hp||0)-1);defender._undyingVigorUsed=true;_buffNotes.push(`🧬 *UNDYING VIGOR!* ${defender.name||'Hunter'} survives at 1 HP (once this battle).`);}}catch(e){}}
    if (defender.stats) {
      defender.stats.hp = Math.max(0, (defender.stats.hp || 0) - result.damage);
      // Crimson Covenant: allies heal a share of max HP when damaged, once per turn each.
      try {
        const _hod = Object.entries(defender.tempBuffs || {}).find(([k, v]) => v && v.stat === 'healOnDamage' && (Number(v.duration) || 0) > 0);
        const _stamp = String(o.turn ?? defender.pvpBattle?.turn ?? defender._crimsonCombatAction ?? 0);
        if (_hod && result.damage > 0 && Number(defender.stats.hp) > 0 && _hod[1].usedTurn !== _stamp) {
          _hod[1].usedTurn = _stamp;
          let _mx = Number(defender.stats.maxHp) || 100; try { _mx = require('./GearSystem').effectiveMaxHp(defender) || _mx; } catch (e) {}
          let _hr = 1; try { _hr = require('./CrimsonEmpressSystem').healReceivedMult(defender); } catch (e) {}
          const _b = Number(defender.stats.hp) || 0;
          defender.stats.hp = Math.min(_mx, _b + Math.floor(_mx * (Number(_hod[1].amount) || 0) / 100 * _hr));
          if (defender.stats.hp > _b) _buffNotes.push(`🤝 Crimson Covenant restores ${defender.stats.hp - _b} HP to ${defender.name || 'the ally'}`);
        }
      } catch (e) {}
    }
    // Crimson Empress: Royal Blood, one-way Reprisal, and kill-triggered domain effects.
    try {
      const CE=require('./CrimsonEmpressSystem'), CP=require('./ClassPower');
      if(move.crimsonEffect==='sanguineHarvest'&&attacker.stats){const c=move.crimsonContract||{};const cap=CE.bloodCapacity(attacker,!!CE.raidState(attacker).domainActive);const old=Number(attacker.stats.energy)||0;attacker.stats.energy=Math.min(cap,old+Math.floor((Number(attacker.stats.maxEnergy)||0)*(Number(c.bloodRestore)||0)/100));if(attacker.stats.energy>old)_buffNotes.push(`🩸 Sanguine Harvest restores ${attacker.stats.energy-old} Blood`);}
      if(CE.isEmpress(attacker)&&Number(attacker.level)>=30&&result.damage>0&&attacker.stats){
        let mx=Number(attacker.stats.maxHp)||100;try{mx=require('./GearSystem').effectiveMaxHp(attacker)||mx;}catch(e){}
        const heal=Math.floor(Math.min(result.damage,_defHpBefore)*.20),before=Number(attacker.stats.hp)||0;
        attacker.stats.hp=Math.min(mx,before+heal);const excess=Math.max(0,before+heal-mx);
        if(excess>0){attacker.tempBuffs=attacker.tempBuffs||{};const cap=Math.floor(mx*.20),old=attacker.tempBuffs.shield;const pool=Math.min(cap,Math.max(0,Number(old?.amount)||0)+excess);attacker.tempBuffs.shield={amount:pool,pct:1,duration:Math.max(2,Number(old?.duration)||0),source:'Royal Blood'};}
        if(attacker.stats.hp>before)_buffNotes.push(`🩸 Royal Blood restores ${attacker.stats.hp-before} HP`);
      }
      if(CE.isEmpress(defender)&&Number(defender.level)>=100&&result.damage>0&&!move.isCounter&&CE.counterReady(defender)){
        const def=Number(defender.stats?.def)||0;const back=Math.max(1,Math.floor(def));
        if(attacker.stats)attacker.stats.hp=Math.max(0,(Number(attacker.stats.hp)||0)-back);else if(typeof attacker.hp==='number')attacker.hp=Math.max(0,attacker.hp-back);
        _buffNotes.push(`👑 Crown’s Reprisal counters for ${back} DEF-based damage`);
      }
    } catch(e) {}
    // Crimson Empress battle mechanics: Authority is raid-only; Blood Throne procs only for its active owner.
    try {
      const CE=require('./CrimsonEmpressSystem'), DS=require('./DomainSystem');
      if(CE.isEmpress(attacker)){
        const activeDomain=DS.isShielded(attacker);
        // Authority is raid-only; Blood Extraction is active only inside this Empress's domain.
        if(result.damage>0){const h=CE.recordCombatHit(attacker,defender,Math.min(result.damage,_defHpBefore),{inRaid:!!o.inRaid,raidId:o.raidId,domainActive:!!activeDomain});if(h.authority>0)_buffNotes.push(`👑 Authority +${h.authority} (${CE.raidState(attacker).authority}/90)`);if(h.blood>0)_buffNotes.push(`🩸 Blood Extraction +${h.blood} Blood`);}
        if(activeDomain&&result.damage>0){CE.raidState(attacker).domainActive=true;const added=CE.applyAffliction(defender,type=>tryApplyEffect({id:'crimson-domain',effect:{type,chance:100,duration:3,pctPerTurn:.04,crimsonDomain:true,source:'Crimson Empress'}},attacker,defender));for(const st of defender.statusEffects||[])if(String(st.type).toLowerCase()==='bleed'&&st.duration>0)st.crimsonDomain=true;if(added.length)_buffNotes.push(`🩸 Crimson Affliction: ${added.join(' + ').toUpperCase()} (4% max HP/turn, 3 turns)`);}
        if(_defHpBefore>0&&Number(defender.stats?.hp||0)<=0){const killedInDomain=!!activeDomain;const k=CE.recordKill(attacker,{inRaid:!!o.inRaid,inDomain:killedInDomain,maxHp:attacker.stats?.maxHp,domainTurns:activeDomain?.turnsLeft});if(k.atk||k.heal)_buffNotes.push(`👑 ${killedInDomain?'Crimson Execution':'Imperial Conquest'}: +${k.atk}% ATK${k.heal?`; restored ${k.heal} HP`:''}`);}
      }
    } catch(e) {}
    if(defender.stats&&defender.stats.hp<=0){try{const SS=require('./SaiyanSystem');if(SS.isSaiyan(defender)&&defender.saiyanForm)SS.endForm(defender,{switching:true});}catch(e){}}
    // PvP Zenkai: a Saiyan earns +1% ATK only for the current turn after actually taking a hit.
    try { if (defender.pvpBattle && require('./SaiyanSystem').isSaiyan(defender) && Number(result.damage)>0) defender.saiyanPvpZenkaiTurn=Number(defender.pvpBattle.turn)||1; } catch(e) {}
    // Push #96h-z20: LIFESTEAL contract on the move (PvP / dungeon moves carry entry.lifestealPct) — paid on the HP that was actually there.
    try { if ((Number(move.lifestealPct) || 0) > 0 && !o.lifestealHandled) { const _ls = require('./SkillCatalog').applyLifesteal({ name: moveName, lifestealPct: move.lifestealPct }, attacker, Math.min(result.damage, _defHpBefore), (u) => { try { return require('./GearSystem').effectiveMaxHp(u); } catch (e) { return u.stats.maxHp; } }); if (_ls.line) _buffNotes.push(_ls.line); } } catch (e) {}
    // Fix (10-26, BUG-172/173/213): LIFESTEAL BUFFS (Crimson Immortality, Vampiric Overlord…) ride every strike while up.
    try {
      let _lsb = 0; for (const v of Object.values(attacker.tempBuffs || {})) if (v && v.stat === 'lifesteal' && (v.duration || 0) > 0) _lsb += Number(v.amount) || 0;
      _lsb = Math.min(100, _lsb);
      if (_lsb > 0 && result.damage > 0 && attacker.stats && (attacker.stats.hp || 0) > 0) {
        let _mx = attacker.stats.maxHp || 100; try { _mx = require('./GearSystem').effectiveMaxHp(attacker) || _mx; } catch (e) {}
        const _b = attacker.stats.hp || 0; attacker.stats.hp = Math.min(_mx, _b + Math.max(1, Math.floor(Math.min(result.damage, _defHpBefore) * _lsb / 100)));
        if (attacker.stats.hp > _b) _buffNotes.push(`🩸 ${attacker.name || 'Attacker'} drinks *${attacker.stats.hp - _b}* HP (${_lsb}% lifesteal) → ${attacker.stats.hp}/${_mx}`);
      }
    } catch (e) {}
    try { const cost=require('./SaiyanSystem').chargeUltraEgoHit(attacker,Math.min(result.damage,_defHpBefore)); if(cost)_buffNotes.push(`Ultra Ego HP cost: ${cost}`); } catch(e) {}
    // Push #94: reflect — the defender's mirror sends part of the hit back.
    try { const _rf = reflectDamage(defender, attacker, result.damage); if (_rf) _buffNotes.push(_rf.line); } catch (e) {}
    try { statusApplied = tryApplyEffect(move, attacker, defender); } catch (e) { statusApplied = null; }
    // Push #76: skills can carry SEVERAL statuses (move.statuses) — roll each.
    try {
      const _skipFirstStatus = (move.effect && typeof move.effect === 'object' && move.effect.type) ? 1 : 0; // string effect text must not eat a status
      for (const st of (move.statuses || []).slice(_skipFirstStatus)) {
        if (!st || !st.type) continue;
        if(move.crimsonEffect==='skillLock'&&(defender.isBoss||defender.boss||defender.isRaidBoss))continue;
        if(st.bossImmune&&(defender.isBoss||defender.boss||defender.isRaidBoss))continue;
        const _fx = { type: st.type, chance: st.chance ?? 60, duration: st.duration || 2 };
        if (Number(st.pctPerTurn) > 0) _fx.pctPerTurn = Number(st.pctPerTurn); // Crimson Bloodstorm: 4%→8% max HP Bleed
        const got = tryApplyEffect({ id: 'skill', effect: _fx }, attacker, defender);
        if (got && !statusApplied) statusApplied = got;
      }
      if ((move.debuffs || []).length) _buffNotes = _buffNotes.concat(applyMoveBuffs({ ...move, buffs: [], selfDebuffs: [] }, attacker, defender));
    } catch (e) {}
    // Push #74: absorbed weapon on-hit statuses (crafted venom blades …)
    try {
      for (const [type, w] of Object.entries(attacker.weaponEffects || {})) {
        if (!w || Math.random() * 100 > (w.chance || 0)) continue;
        const got = tryApplyEffect({ id: 'weapon', effect: { type, chance: 100, duration: w.duration || 4 } }, attacker, defender);
        if (got && !statusApplied) statusApplied = got;
      }
    } catch (e) {}
    // Push #76: STORE weapon on-hit effects (B one/low, A one/high, S 2–3).
    try {
      const Armory = require('./ArmoryStore');
      for (const fx of Armory.weaponEffects(attacker)) {
        if (!fx || Math.random() * 100 > (fx.chance || 0)) continue;
        const got = tryApplyEffect({ id: 'storeweapon', effect: { type: fx.type, chance: 100, duration: fx.duration || 4 } }, attacker, defender);
        if (got && !statusApplied) statusApplied = got;
      }
      // Durability: weapon wears on a landed hit, defender's gear wears on being hit.
      const bw = Armory.wearWeapon(attacker);
      if (bw) o._broke = (o._broke || []).concat([`💥 ${attacker.name || 'Attacker'}'s *${bw.name}* SHATTERED — destroyed, lost for good`]);
      for (const bg of Armory.wearGear(defender)) o._broke = (o._broke || []).concat([`💥 ${defender.name || 'Defender'}'s *${bg.name}* BROKE — destroyed, lost for good`]);
      // Push #88q: Pro low-durability warning / auto-mend for both sides.
      try { const _w = [].concat(Armory.lowDurabilityCheck(attacker), Armory.lowDurabilityCheck(defender)); if (_w.length) o._broke = (o._broke || []).concat(_w); } catch (e) {}
    } catch (e) {}
  }
  try { const _pe=applyPeriodicEffects(attacker,defender); if(_pe.lines.length)_buffNotes=_buffNotes.concat(_pe.lines); } catch(e) {}
  if (!result.missed && result.damage <= 0 && move && (move.saiyanEffect === 'royalPresence' || (move.crimsonContract && (move.debuffs || []).length)) && (move.debuffs || []).length) {
    // Support skills with no damage (Royal Blood Suppression, Scarlet Throne's Dominion…) still land their debuffs.
    try { _buffNotes = _buffNotes.concat(applyMoveBuffs({ ...move, buffs: [], selfDebuffs: [] }, attacker, defender)); } catch(e) {}
  }
  const tier = effectivenessTier(result, !!statusApplied);

  const cdMs = move.cooldownMs != null ? move.cooldownMs : getCooldownMs(move, attacker);
  const desc = (move.description || move.flavour || '').trim();
  const effLabel = move.effect
    ? `${move.effect.emoji || '✨'} May inflict: ${move.effect.label || move.effect.type} (${move.effect.chance != null ? move.effect.chance : 50}%${move.effect.duration ? `, ${move.effect.duration}t` : ''})`
    : null;

  const tag = o.tag ? `${o.tag}\n` : '';
  const t1 = `${tag}${o.prepend ? o.prepend + '\n' : ''}⚔️ *${atkName} Uses ${moveName}!*`;
  const t2 = [desc ? `_${desc}_` : null, effLabel, `⏳ Cooldown: ${formatCd(cdMs)}`].filter(Boolean).join('\n'); // batch-47: full description
  let t3;
  if (tier === 'missed') t3 = (result.dodged ? `💨 *DODGED!* ${defName} slipped clear of ${atkName}'s attack!` : `💨 *It missed!* ${atkName}'s attack sliced air.`) + (result.missWhy ? ` _(${result.missWhy})_` : '');
  else if (tier === 'very') t3 = `🔥 *It is very effective!* ${defName} is ${_fxWord(statusApplied.type)}!`;
  else if (tier === 'weak') t3 = `🛡️ *It is not effective...* ${defName}'s defense held firm.`;
  else t3 = statusApplied
    ? `⚔️ *It is effective!* ✨ ${defName} is ${_fxWord(statusApplied.type)}!`
    : `⚔️ *It is effective!* A solid hit.`;
  const t4 = result.missed
    ? `💢 *${atkName} dealt 0 damage.*`
    : `💢 *${atkName} dealt ${result.damage} damage!*${result.crit ? ' 💥 CRITICAL!' : ''}${(result.synergyNotes || []).length ? ' ⚡ ' + result.synergyNotes.join(' · ') : ''}`;
  const aBar = BarSystem.getHPBar(attacker.stats?.hp || 0, attacker.stats?.maxHp || 100, isPro(attacker));
  let dBar;
  if (o.defenderBar === 'boss' && BarSystem.getBossHPBar) dBar = BarSystem.getBossHPBar(defender.stats?.hp || 0, defender.stats?.maxHp || 100);
  else if (o.defenderBar === 'monster' && BarSystem.getMonsterHPBar) dBar = BarSystem.getMonsterHPBar(defender.stats?.hp || 0, defender.stats?.maxHp || 100);
  else dBar = BarSystem.getHPBar(defender.stats?.hp || 0, defender.stats?.maxHp || 100, isPro(defender));
  const t5 = `❤️ ${atkName}: ${aBar}\n❤️ ${defName}: ${dBar}`;

  const _blk = defender._lastStatusBlock ? `🛡️ ${defender._lastStatusBlock}.` : null; defender._lastStatusBlock = null;
  const _extra4 = [].concat(_buffNotes || [], (o._broke && o._broke.length) ? o._broke : []);
  const texts = [t1, t2, _blk ? `${t3}\n${_blk}` : t3, _extra4.length ? `${t4}\n${_extra4.join('\n')}` : t4, t5];
  if (o.silent) return { result, statusApplied, tier, texts }; // Push #96h-z: caller sends (lets the event pack a whole turn into ONE message)
  for (let i = 0; i < texts.length; i++) {
    await sock.sendMessage(chatId, { text: texts[i], ...(mentions.length ? { mentions } : {}) });
    if (i < texts.length - 1 && gap > 0) await new Promise((r) => setTimeout(r, gap));
  }
  return { result, statusApplied, tier, texts };
}

// Push #96h-t: call after a hunter takes damage — banks the converted share for next turn.
function noteDamageTaken(entity, dmg) {
  try { const c = entity && entity.tempBuffs && entity.tempBuffs.convert; if (!c || !(dmg > 0)) return 0; const amt = Math.floor(dmg * c.pct / 100); if (amt <= 0) return 0; const cur = entity.tempBuffs.convertHeal; entity.tempBuffs.convertHeal = { amount: (cur && cur.amount || 0) + amt, duration: 2, source: c.source || 'Blood Armor' }; return amt; } catch (e) { return 0; }
}
try { const _BL = require('./BotLane'); Object.defineProperty(hitCheck, 'last', { configurable: true, get() { return _BL.scratch().uc_hitLast; }, set(v) { _BL.scratch().uc_hitLast = v; } }); } catch (e) {} // Push #97: per-lane slot
module.exports = { noteDamageTaken, accuracyOf, hitCheck, DODGE_CAP_VS_ACC, applyPeriodicEffects,
  tempBuffPct, applyMoveBuffs, reflectDamage,
  dodgeChance, weakenTakenMult,
  isPro,
  getCooldownMs,
  isOnCooldown,
  setCooldown,
  formatCd,
  calcMoveDamage,
  tryApplyEffect,
  tickStatuses,
  canAct,
  basicStrike,
  buildTurnMessage,
  randomDelay,
  slowSend,
  effectivenessTier,
  playTurn,
};
