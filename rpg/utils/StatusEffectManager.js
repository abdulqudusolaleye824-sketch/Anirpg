// ═══════════════════════════════════════════════════════════════
// STATUS EFFECT MANAGER - 13 Effects
// ═══════════════════════════════════════════════════════════════
const { checkEffectResistance, getClassName } = require('./ClassMatchups');

class StatusEffectManager {
  // Single source of truth for status numbers. DoTs are max-HP fractions
  // (pctPerTurn) so burns/bleeds scale — flat damagePerTurn survives only
  // on legacy entity effects already stored in player objects.
  static EFFECTS = {
    poison:    { name: 'Poison',    emoji: '☠️', pctPerTurn: 0.03, duration: 3 },
    burn:      { name: 'Burn',      emoji: '🔥', pctPerTurn: 0.05, duration: 3 },
    bleed:     { name: 'Bleed',     emoji: '🩸', pctPerTurn: 0.04, duration: 4 },
    stun:      { name: 'Stun',      emoji: '💫', skipTurnChance: 1.0, speedReduction: 0.5, duration: 1 },
    freeze:    { name: 'Freeze',    emoji: '❄️', pctPerTurn: 0.04, skipTurnChance: 1.0, duration: 2 },
    weaken:    { name: 'Weaken',    emoji: '💔', atkReduction: 0.75, duration: 3 },
    weakness:  { name: 'Weakness',  emoji: '💔', atkReduction: 0.75, duration: 3 },
    weakened:  { name: 'Weakened',  emoji: '💔', atkReduction: 0.3, duration: 3 },
    enfeeble:  { name: 'Enfeeble',  emoji: '🐢', defReduction: 0.3, duration: 3 },
    fear:      { name: 'Fear',      emoji: '😱', atkReduction: 0.5, defReduction: 0.5, speedReduction: 0.5, accuracyReduction: 0.5, duration: 1 },
    trueSlow:  { name: 'TrueSlow',  emoji: '🐌', speedReduction: 0.35, duration: 3 },
    trueslow:  { name: 'TrueSlow',  emoji: '🐌', speedReduction: 0.35, duration: 3 },
    silence:   { name: 'Silence',   emoji: '🤐', noSkills: true, duration: 2 },
    blind:     { name: 'Blind',     emoji: '🌫️', accuracyReduction: 0.5, duration: 2 },
    paralyze:  { name: 'Paralyze',  emoji: '🔱', skipTurnChance: 1.0, duration: 3 },
    curse:     { name: 'Curse',     emoji: '💀', defReduction: 0.15, duration: 3 },
    lifesteal: { name: 'Lifesteal', emoji: '💚', isPassive: true, duration: 3 }
  };

  // Push #103b: engines name the caster so Magic Resistance can be checked (StatusEffectManager.withCaster(att, () => ...)).
  static get STATUS_GRACE_MS() { return 90 * 1000; }
  static isHunter(e) { return !!(e && !e.isMonster && !e.isBoss && (e.jid || e.statAllocations || e.inventory || e.awakenRank)); }
  static withCaster(caster, fn) { const prev = StatusEffectManager._caster; StatusEffectManager._caster = caster || null; try { return fn(); } finally { StatusEffectManager._caster = prev; } }
  // Fix (10-26, BUG-183/189/199): ABSOLUTE blocks that no Magic Power breaks, shared by every status path
  // (UnifiedCombat.tryApplyEffect, MonsterSkillFX.applyStatus, EffectParser, ImprovedCombat, domains):
  //   • passives / class text that say "immune to <status>" (e.g. "immune to fear") — the hunter's own kit is law;
  //   • only B-rank+ beasts (and every boss) may BLIND or FEAR a hunter (owner rule, Push #103h).
  // Returns a reason string when blocked, else null.
  static hardBlock(entity, effectType, caster = null) {
    const key = String(effectType || '').toLowerCase();
    if (!entity || !key) return null;
    const _c = caster || StatusEffectManager._caster;
    try {
      if (StatusEffectManager.isHunter(entity)) {
        const ALIAS = { fear: /\bfear(?:ed)?\b|terror|frighten/, blind: /\bblind(?:ed|ness)?\b/, stun: /\bstun(?:ned|s)?\b/, freeze: /\bfreez|frozen/, poison: /\bpoison/, burn: /\bburn(?:ing|ed|s)?\b/, bleed: /\bbleed/, curse: /\bcurse/, silence: /\bsilence/, paralyze: /\bparaly/, weaken: /\bweaken/, slow: /\bslow/, confuse: /\bconfus/, charm: /\bcharm/, petrify: /\bpetrif/ };
        const re = ALIAS[key] || new RegExp(`\\b${key}`);
        const srcs = [...((entity.skills && entity.skills.passive) || []), ...((entity.skills && entity.skills.active) || []).filter(x => x && x.isPassive)];
        for (const p of srcs) {
          const t = String((p && (p.effect || p.description || p.text)) || '');
          for (const seg of t.split(/[.;\n•]/)) {
            const l = seg.toLowerCase();
            if (!/immun|cannot be|can't be|unaffected by/.test(l)) continue;
            if (/enemy|enemies|target|foe|monster|beast/.test(l) && !/you|self|the (?:hunter|caster|wielder)/.test(l)) continue; // talks about the target, not the owner
            if (/all status|every status|any status|all debuff|crowd control|\bcc\b/.test(l) || re.test(l)) return `${(p && p.name) || 'passive'} — immune to ${key}`;
          }
        }
        if ((key === 'blind' || key === 'fear') && _c && typeof _c === 'object' && _c !== entity && !StatusEffectManager.isHunter(_c) && !_c.isBoss && !_c.boss) {
          const ri = ['F', 'E', 'D', 'C', 'B', 'A', 'S', 'SS'].indexOf(String(_c.rank || _c.tier || 'E').toUpperCase().replace(/[^A-Z]/g, ''));
          if (ri >= 0 && ri < 4) return `a ${String(_c.rank || _c.tier || 'low').toUpperCase()}-rank beast cannot ${key} a hunter`;
        }
      }
    } catch (e) {}
    return null;
  }
  static applyEffect(entity, effectType, duration, caster = null) {
    const key = effectType.toLowerCase();
    const def = this.EFFECTS[key] || this.EFFECTS[key.replace('trueslow','trueSlow')];
    if (!def) return false;
    { const hb = StatusEffectManager.hardBlock(entity, key, caster); if (hb) { entity._lastStatusBlock = hb; return false; } }
    const className = getClassName(entity);
    let _mrOverride = false;
    const _c = caster || StatusEffectManager._caster;
    if (_c && _c !== entity) {
      try { const MR = require('./MagicResist'); const r = MR.check(entity, _c); if (r.resisted) { entity._lastStatusBlock = `resisted (MR ${r.mr} vs MP ${r.mp})`; return false; } _mrOverride = r.overrides && r.mr > 0; } catch (e) {}
    }
    // Saiyan form immunities and Warrior's Hunger crowd-control resistance.
    try {
      const SS = require('./SaiyanSystem');
      if (SS.isSaiyan(entity)) {
        const flags = SS.formFlags(entity);
        if (key === 'burn' && flags.burnImmune) { entity._lastStatusBlock = 'Saiyan form — immune to burn'; return false; }
        const cc = new Set(['stun','freeze','fear','paralyze','silence','blind','trueslow','slow','charm','confuse']);
        if (cc.has(key)) {
          if (flags.ccImmune) { entity._lastStatusBlock = 'Saiyan surge — crowd-control immune'; return false; }
          const resist = require('./ClassPower').passiveMultipliers(entity).statusResist || 0;
          if (resist >= 100 || (resist > 0 && Math.random() * 100 < resist)) { entity._lastStatusBlock = `Saiyan crowd-control resistance (${resist}%)`; return false; }
        }
      }
    } catch (e) {}
    const { resisted } = checkEffectResistance(className, key);
    if (resisted && !_mrOverride) return false;
    // Push #103b: class snippet immunities (Warrior rank ladder · Druid nature · Paladin holy) — MR override still breaks through.
    if (entity && entity.class && (!_mrOverride || /warrior/i.test(String(className || entity.class)))) { try { if (require('./ClassSnippets').statusResist(entity, key)) { entity._lastStatusBlock = `${className || 'class'} resilience — shrugged off ${key.toUpperCase()}`; return false; } } catch (e) {} }
    // Push #96g: the owner of an active domain is immune to NEW statuses inside it.
    try { const DS = require('./DomainSystem'); const d = DS.isShielded(entity); if (d) { entity._lastStatusBlock = `inside ${d.name} — immune to new status effects`; return false; } } catch (e) {}
    // Push #76: store gear immunity / resistance / turn reduction (skip if the
    // caller already ran it — UnifiedCombat.tryApplyEffect passes _armoryChecked).
    // Push #103h (BUG-115): gear immunity is ABSOLUTE — a beast's Magic Power never breaks "immune to blind" gear.
    // Only the turn-reduction perk is skipped when the caster's MP overrides.
    if (!entity._armoryChecked) {
      try {
        const sd = require('./ArmoryStore').statusDefense(entity, key);
        if (sd.blocked) { entity._lastStatusBlock = sd.reason; return false; }
        if (sd.turnReduce && !_mrOverride) duration = Math.max(1, (duration || def.duration) - sd.turnReduce);
      } catch (e) {}
    }
    entity.statusEffects = entity.statusEffects || [];
    const existing = entity.statusEffects.find(e => e.type === key);
    // Push #103h (BUG-119): hunters get a GRACE window — the same status cannot be re-applied within STATUS_GRACE_MS of
    // its last application (and an active one is not extended). 30 blinds in one raid is over.
    if (_c && _c !== entity && StatusEffectManager.isHunter(entity) && !def.isPassive) {
      entity._statusGrace = entity._statusGrace || {};
      const last = Number(entity._statusGrace[key]) || 0;
      if (Date.now() - last < StatusEffectManager.STATUS_GRACE_MS) { entity._lastStatusBlock = `shrugged off ${def.name} — recently afflicted`; return false; }
      entity._statusGrace[key] = Date.now();
    }
    if (existing) { existing.duration = Math.max(existing.duration, duration || def.duration); return true; }
    entity.statusEffects.push({
      type: key, name: def.name, emoji: def.emoji,
      duration: duration || def.duration,
      damagePerTurn: def.damagePerTurn || 0,
      pctPerTurn: def.pctPerTurn || 0,
      skipTurnChance: def.skipTurnChance || 0,
      atkReduction: def.atkReduction || 0,
      defReduction: def.defReduction || 0,
      speedReduction: def.speedReduction || 0,
      accuracyReduction: def.accuracyReduction || 0,
      noSkills: def.noSkills || false,
      isPassive: def.isPassive || false
    });
    return true;
  }

  static processTurnEffects(entity) {
    if (!entity.statusEffects || !entity.statusEffects.length)
      return { damage: 0, messages: [], canAct: true, canUseSkills: true };
    let totalDamage = 0, canAct = true, canUseSkills = true;
    const messages = [];
    for (const effect of entity.statusEffects) {
      // Unified DoT routing: %-of-max-HP from the entity effect, else the
      // EFFECTS table (covers UnifiedCombat-applied type-only effects),
      // else legacy flat damagePerTurn stored on old player objects.
      const _def = this.EFFECTS[(effect.type || '').toLowerCase()] || {};
      // Explicit entity values win; the table only fills gaps (type-only
      // effects) — legacy flat damagePerTurn keeps working untouched.
      const _pct = effect.pctPerTurn || (!effect.damagePerTurn && _def.pctPerTurn) || 0;
      const _ename = effect.name || _def.name || effect.type;
      const _eemoji = effect.emoji || _def.emoji || '✨';
      if (_pct > 0 && entity.stats) {
        let dmg = Math.floor((entity.stats.maxHp || 100) * _pct);
        // Crimson Bloodline Supremacy: Bleed from her domain deals +35%, and her
        // mark amplifies it. (UnifiedCombat already does this; this legacy tick
        // path is used by bosses/instances and must match.)
        if (String(effect.type || '').toLowerCase() === 'bleed' && effect.crimsonDomain) {
          dmg = Math.floor(dmg * 1.35);
          try { const _mk = require('./CrimsonEmpressSystem').markAmp(entity); if (_mk > 0) dmg = Math.floor(dmg * (1 + _mk / 100)); } catch (e) {}
        }
        entity.stats.hp = Math.max(0, (entity.stats.hp || 0) - dmg);
        totalDamage += dmg;
        messages.push(_eemoji + ' ' + entity.name + ' suffers ' + dmg + ' ' + _ename + ' damage!');
      } else if (effect.damagePerTurn > 0 && entity.stats) {
        const dmg = effect.damagePerTurn;
        entity.stats.hp = Math.max(0, (entity.stats.hp || 0) - dmg);
        totalDamage += dmg;
        messages.push(_eemoji + ' ' + entity.name + ' suffers ' + dmg + ' ' + _ename + ' damage!');
      }
      const _fxType = (effect.type || '').toLowerCase();
      // Bridge: UnifiedCombat-applied freeze/stun (no skipTurnChance field) still hard-skip
      const _hardSkip = _fxType === 'freeze' || _fxType === 'stun';
      if (_hardSkip || (effect.skipTurnChance > 0 && Math.random() < effect.skipTurnChance)) {
        canAct = false;
        const past = { stun: 'stunned', freeze: 'frozen', paralyze: 'paralyzed', fear: 'feared' }[_fxType]
          || ((effect.name || effect.type || 'afflicted').toLowerCase() + 'd');
        messages.push((effect.emoji || '✨') + ' ' + entity.name + ' is ' + past + ' and cannot act!');
      }
      if (effect.noSkills) {
        canUseSkills = false;
        messages.push(effect.emoji + ' ' + entity.name + ' is Silenced — skills locked!');
      }
      effect.duration--;
    }
    const expired = entity.statusEffects.filter(e => e.duration <= 0);
    entity.statusEffects = entity.statusEffects.filter(e => e.duration > 0);
    for (const e of expired) messages.push((e.emoji || '✨') + ' ' + entity.name + "'s " + (e.name || e.type) + ' wore off!');
    return { damage: totalDamage, messages, canAct, canUseSkills };
  }

  static getStatModifiers(entity) {
    if (!entity.statusEffects || !entity.statusEffects.length)
      return { atkMod: 1.0, defMod: 1.0, speedMod: 1.0, accuracyMod: 1.0 };
    let atkMod = 1.0, defMod = 1.0, speedMod = 1.0, accuracyMod = 1.0;
    for (const e of entity.statusEffects) {
      if (!e || (e.duration != null && Number(e.duration) <= 0)) continue; // Push #96h-n: expired effects no longer linger on stats
      // Explicit per-effect values win; otherwise fall back to the EFFECTS
      // table (UnifiedCombat-applied effects carry type+duration only).
      const d = this.EFFECTS[(e.type || '').toLowerCase()] || {};
      let atkR = (e.atkReduction > 0 ? e.atkReduction : 0) || d.atkReduction || 0;
      if ((e.type || '').toLowerCase() === 'weakened' && e.reduction > 0) atkR = e.reduction / 100;
      const defR = (e.defReduction > 0 ? e.defReduction : 0) || d.defReduction || 0;
      const spdR = (e.speedReduction > 0 ? e.speedReduction : 0) || d.speedReduction || 0;
      const accR = (e.accuracyReduction > 0 ? e.accuracyReduction : 0) || d.accuracyReduction || 0;
      if (atkR > 0) atkMod      -= atkR;
      if (defR > 0) defMod      -= defR;
      if (spdR > 0) speedMod    -= spdR;
      if (accR > 0) accuracyMod -= accR;
    }
    if(String(entity.classBase||entity.class||'').toLowerCase()==='crimson empress'){
      const lv=Number(entity.level)||1,hp=Number(entity.stats?.hp)||0,mx=Number(entity.stats?.maxHp)||100,pct=mx?100*hp/mx:100;
      let resist=0;
      if(lv>=80)resist=pct<50?0.60:0.40;        // Empress Pursuit: Slows are 40% less effective, SPD stays ≥60%
      else if(lv>=20&&pct<50)resist=0.60;       // Imperial Tenacity: 60% Slow resistance below 50% HP
      if(resist>0)speedMod=1-Math.min(lv>=80?0.40:0.40,Math.max(0,1-speedMod)*(1-resist));
    }
    return {
      atkMod: Math.max(0.1, atkMod), defMod: Math.max(0.1, defMod),
      speedMod: Math.max(0.6, speedMod), accuracyMod: Math.max(0.1, accuracyMod)
    };
  }

  static isSilenced(entity) { return entity.statusEffects?.some(e => e.type === 'silence') || false; }
  static isStunned(entity)  { return entity.statusEffects?.some(e => ['stun','freeze','paralyze'].includes(e.type)) || false; }
  static formatStatus(entity) {
    if (!entity.statusEffects?.length) return '';
    return entity.statusEffects.map(e => e.emoji + e.name + '(' + e.duration + ')').join(' ');
  }
  static clearAll(entity) { entity.statusEffects = []; }
}

module.exports = StatusEffectManager;
