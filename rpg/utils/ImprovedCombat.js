const SkillDescriptions = require('./SkillDescriptions');
const SkillCatalog = require('./SkillCatalog');
const StatusEffectManager = require('./StatusEffectManager');
const EffectParser = require('./EffectParser');
let ArtifactSystem; try { ArtifactSystem = require('./ArtifactSystem'); } catch(e) { console.warn('[SILENT] ImprovedCombat: ArtifactSystem not available'); }
let BuffManager; try { BuffManager = require('./BuffManager'); } catch(e) { console.warn('[SILENT] ImprovedCombat: BuffManager not available'); }

class ImprovedCombat {

  // ═══════════════════════════════════════════════════════════════
  // EXECUTE SKILL
  // attacker: player object with .stats, .skills.active, .weapon, .class
  // defender: entity with .stats.hp/.def/.maxHp, .name
  // skillName: string
  // ═══════════════════════════════════════════════════════════════
  static executeSkill(attacker, defender, skillName) {
    // ── Resolve through SkillCatalog ────────────────────────────────
    // Accepts a name, a name prefix or a 1-based number; searches equipped
    // slots AND the library; refuses locked skills with the level that frees
    // them. Replaces the old "exact match inside player.skills.active"
    // lookup, which is what produced "Skill not found" for library skills and
    // for every Monster-class player.
    const res = SkillCatalog.resolveSkill(attacker, skillName, { allowLibrary: true });
    if (!res.ok) {
      return { success: false, message: res.error, locked: !!res.locked };
    }
    const skill = res.skill;
    let entry = res.entry || SkillCatalog.buildRoster(attacker).find(r => r.name === skill.name) || null;
    const _Saiyan = require('./SaiyanSystem');
    // Monster form skills must be real transformations in solo/party dungeons too,
    // not generic support moves that spend energy and leave stats unchanged.
    if(entry&&!_Saiyan.isSaiyan(attacker)){
      try{
        const TF=require('./Transformation');
        if(TF.isTransformSkill(entry)){
          const cost=SkillCatalog.effectiveCost(entry,attacker);
          if((Number(attacker.stats?.energy)||0)<cost)return {success:false,message:`❌ Not enough ${attacker.energyType||'energy'} — need ${cost}, have ${attacker.stats?.energy||0}.`};
          const cd=this.checkCooldown(attacker,skill.name);if(!cd.ready)return {success:false,message:cd.message};
          const tr=TF.cast(attacker,entry);if(!tr.ok)return {success:false,message:`❌ ${tr.error}`};
          attacker.stats.energy=Math.max(0,(attacker.stats.energy||0)-cost);SkillCatalog.setCooldown(attacker,entry);
          try{require('./RegenManager').markCombatAction(attacker);}catch(e){}
          return {success:true,damage:0,isCrit:false,message:(tr.lines||[]).join('\n')};
        }
      }catch(e){console.error('[Monster transformation]',e);return {success:false,message:'❌ Transformation failed safely; no form was applied.'};}
    }
    if (entry && _Saiyan.isSaiyan(attacker)) {
      entry = _Saiyan.prepareSkillEntry(entry, attacker);
      if (entry.saiyanEffect === 'transformForm') {
        const tr=_Saiyan.cast(attacker,entry.formName||entry.name);
        return tr.ok ? {success:true,damage:0,isCrit:false,message:`✨ *${attacker.name}* transforms into *${tr.form.name}*! Form multipliers affect combat stats only; upkeep applies each action.`} : {success:false,message:`❌ ${tr.error}`};
      }
    }

    // Catalog entry is authoritative (lore + effect + animation + costs);
    // SkillDescriptions is only the fallback for un-catalogued classes.
    const skillInfo = entry || SkillDescriptions.getSkillDescription(
      SkillCatalog.canonicalClassName(attacker) || 'Unknown', skill.name);

    // ── Energy cost ───────────────────────────────────────────
    const _genkiReady = !!(entry && entry.saiyanEffect === 'genkiBomb' && (attacker.saiyanGenkiReady || (attacker.saiyanCharging && Date.now() >= (Number(attacker.saiyanGenkiReadyAt) || 0))));
    let energyCost = entry ? SkillCatalog.effectiveCost(entry, attacker)
      : (skillInfo.dragonCost || skillInfo.manaCost || skillInfo.holyCost ||
         skillInfo.hungerCost  || skillInfo.rageCost || skillInfo.focusCost ||
         skillInfo.energyCost  || skill.energyCost || 20);
    if (_genkiReady) energyCost = 0;

    const costType = attacker.energyType || 'Energy';

    if ((attacker.stats.energy || 0) < energyCost) {
      return {
        success: false,
        message: `❌ Not enough ${costType}!\nNeed: ${energyCost} | Have: ${attacker.stats.energy}`
      };
    }

    // ── Cooldown ──────────────────────────────────────────────
    const cooldownResult = _genkiReady ? { ready: true } : this.checkCooldown(attacker, skill.name);
    if (!cooldownResult.ready) {
      return { success: false, message: cooldownResult.message };
    }

    { const _hg = require('./ClassSnippets').healGate(attacker, entry); if (!_hg.ok) return { success: false, message: _hg.error }; } // Push #103b: heal budget per fight
    // ── Deduct energy & set cooldown ──────────────────────────
    attacker.stats.energy = Math.max(0, (attacker.stats.energy || 0) - energyCost);
    let _saiyanCastState=null;
    if (entry && _Saiyan.isSaiyan(attacker) && entry.saiyanEffect === 'genkiBomb' && !_genkiReady) {
      _saiyanCastState=_Saiyan.noteSkillCast(attacker,entry);
      try { require('./RegenManager').markCombatAction(attacker); } catch (e) {}
      return { success:true, damage:0, isCrit:false, message:`🌌 *${attacker.name}* begins charging the Genki Bomb for one turn. You are immune to crowd control while charging. Energy: ${attacker.stats.energy}/${attacker.stats.maxEnergy || 100}.` };
    }
    if (!_genkiReady) SkillCatalog.setCooldown(attacker, entry || skill);
    if (entry && _Saiyan.isSaiyan(attacker) && entry.saiyanEffect !== 'genkiBomb') _saiyanCastState=_Saiyan.noteSkillCast(attacker,entry);
    else if (_genkiReady) { _saiyanCastState=_Saiyan.noteSkillCast(attacker,entry); SkillCatalog.setCooldown(attacker, entry || skill); }
    try { require('./RegenManager').markCombatAction(attacker); } catch (e) {}
    try { require('./ClassSnippets').noteHeal(attacker, entry); } catch (e) {}

    // ── Push #88o: the monster may DODGE a damaging skill (cooldown + energy already spent) ──
    let _monDodged = false;
    try {
      const _isHealEarly = String((entry && entry.type) || skill.type || '').toLowerCase() === 'heal';
      const GRd = require('../dungeons/GateRaid');
      const _monView = { rank: monster.rank, speed: monster.stats?.speed || monster.speed || 10, statusEffects: monster.statusEffects || [] };
      if (!_isHealEarly && GRd.monsterDodges(_monView, attacker, entry || skill)) _monDodged = true;
    } catch (e) {}

    // ── Parse effects from SkillDescriptions effect text ──────
    const parsedEffects = EffectParser.parseSkillEffects(skillInfo.effect);
    if (_genkiReady) { parsedEffects.damage = true; parsedEffects.damageMultiplier = 6; }

    // ── Also apply structured effect from skill object directly ──
    // (PlayerManager skills have effect: { type, chance, duration })
    if (skill.effect && typeof skill.effect === 'object') {
      const se = skill.effect;
      if (se.type && se.type !== 'shield' && se.type !== 'lifesteal') {
        const alreadyHas = parsedEffects.statusEffects.some(e => e.type === se.type);
        if (!alreadyHas) {
          parsedEffects.statusEffects.push({
            type: se.type,
            chance: Math.round((se.chance || 1.0) * 100),
            duration: se.duration || 2
          });
        }
      }
      if (se.type === 'lifesteal' && se.percent) {
        parsedEffects.damage = true;
        parsedEffects.special.push({ type: 'lifesteal', amount: Math.round(se.percent * 100) });
      }
      // Secondary effects nested in effect (e.g. Devourer's poison: { chance, duration })
      if (se.poison) {
        parsedEffects.statusEffects.push({ type: 'poison', chance: Math.round((se.poison.chance || 0.25) * 100), duration: se.poison.duration || 3 });
      }
      if (se.fear) {
        parsedEffects.statusEffects.push({ type: 'fear', chance: Math.round((se.fear.chance || 0.3) * 100), duration: se.fear.duration || 2 });
      }
      // Ensure damage is true if skill has damage value
      if ((skill.damage || 0) > 0) parsedEffects.damage = true;
      if (parsedEffects.damageMultiplier === 0 && (skill.damage || 0) > 0) parsedEffects.damageMultiplier = 1.0;
    }

    // Push #71: RECOVERY SKILLS. Catalog entries carry `healingPct` for every
    // heal-type skill (Last Breath, Inner Peace, Renew, …) but the engine only
    // honoured a regex `selfHeal` parsed from prose — so most classes' heals
    // "activated" and restored 0 HP. Feed the catalog value into the same
    // special so every class heals for real, in every combat path.
    try {
      const _hp = Number(entry && entry.healingPct) || 0;
      const _isHeal = String((entry && entry.type) || skill.type || '').toLowerCase() === 'heal';
      // Hybrid moves (Holy Strike, Dark Feast, Water Wave…) both hit AND heal;
      // pure heal-type moves heal only.
      if (_hp > 0 && !parsedEffects.special.some(s => s.type === 'selfHeal')) {
        parsedEffects.special.push({ type: 'selfHeal', percent: _hp });
      }
      if (_isHeal) { parsedEffects.damage = false; parsedEffects.damageMultiplier = 0; }
    } catch (e) {}

    // ── Calculate base damage ─────────────────────────────────
    const weaponBonus = attacker.weapon?.bonus || attacker.weapon?.attack || 0;

    // Apply active ATK buffs + passives + status effect modifiers
    // Apply equipped artifact stat bonuses
    let _artBonus = { atk: 0, def: 0, critChance: 0, critDamage: 0 };
    if (ArtifactSystem?.getEquippedArtifactStats) {
      _artBonus = ArtifactSystem.getEquippedArtifactStats(attacker);
    }
    const _atkBuffBoost = BuffManager ? BuffManager.getAtkBoost(attacker) : 0;
    let effectiveAtk = (attacker.stats.atk || 0) + (_artBonus.atk || 0) + _atkBuffBoost;
    // Push #74: quality-scaled class passives (+X% ATK / skill damage)
    try { const _pm = require('./ClassPower').passiveMultipliers(attacker); effectiveAtk = Math.floor(effectiveAtk * (1 + ((_pm.atk || 0) + (_pm.skillDmg || 0)) / 100) * ((_pm.formAtk) || 1)); } catch (e) {}
    try { effectiveAtk = Math.floor(effectiveAtk * require('./AuraSystem').AuraSystem.atkMult(attacker)); } catch (e) {} // Push #96f: aura title ATK%

    // Apply passive skills (Rampage, Blood Rage, etc.)
    const passives = attacker.skills?.passive || [];
    const hpPercent = (attacker.stats.hp / attacker.stats.maxHp) * 100;
    for (const passive of passives) {
      const eff = (passive.effect || '').toLowerCase();
      if (eff.includes('+20% atk when hp < 50') && hpPercent < 50) effectiveAtk = Math.floor(effectiveAtk * 1.2);
      if (eff.includes('+30% atk when hp < 40') && hpPercent < 40) effectiveAtk = Math.floor(effectiveAtk * 1.3);
      if (eff.includes('+50% atk when hp < 30') && hpPercent < 30) effectiveAtk = Math.floor(effectiveAtk * 1.5);
      if (eff.includes('10 billion% resolve') || (eff.includes('+50%') && eff.includes('hp < 30'))) {
        if (hpPercent < 30) effectiveAtk = Math.floor(effectiveAtk * 1.5);
      }
      if (eff.includes('+40% skill damage') || eff.includes('+40% skill')) {
        effectiveAtk = Math.floor(effectiveAtk * 1.4);
      } else if (eff.includes('+15% spell damage') || eff.includes('+15% skill damage')) {
        const bonus = eff.includes('40%') ? 1.4 : 1.15;
        effectiveAtk = Math.floor(effectiveAtk * bonus);
      }
    }

    // Apply status effect ATK modifiers (weaken, etc.)
    const atkMod = StatusEffectManager.getStatModifiers(attacker).atkMod;
    effectiveAtk = Math.floor(effectiveAtk * atkMod);

    if (Array.isArray(attacker.buffs)) {
      for (const buff of attacker.buffs) {
        if (buff.stat === 'atk' && buff.amount > 0) {
          effectiveAtk = Math.floor(effectiveAtk * (1 + buff.amount / 100));
        }
      }
    }

    // Push #88: tempBuffs (from buff skills / supportCast) are real ATK too.
    try {
      const _tb = require('./UnifiedCombat').tempBuffPct ? require('./UnifiedCombat').tempBuffPct(attacker, 'atk') : 0;
      if (_tb) effectiveAtk = Math.floor(effectiveAtk * (1 + _tb / 100));
    } catch (e) {}

    const baseAtk = effectiveAtk + weaponBonus;
    const mult = parsedEffects.damageMultiplier || 1.0;

    // A skill is a MULTIPLIER of real attack power plus its flat technique
    // bonus. The old maths (flat skill.damage + 35% ATK) put every skill
    // within a few points of a base attack — that is why "skills do nothing"
    // and why the boss chamber looked like it ignored them.
    const skillLevel = skill.level || 1;
    const skillLevelMult = (() => { try { return SkillCatalog.levelBonus(entry || skill).dmgMult; } catch (e) { return 1 + (skillLevel - 1) * 0.12; } })(); // Push #103f (BUG-101): same +12%/level as raids & PvP (was a lonely 8%)
    const pctMult = (entry && entry.damagePct) ? (entry.damagePct / 100) : mult;
    const skillFlatDmg = (entry && entry.flatDamage) || skill.damage || 0;
    // Push #88: a BUFF skill (e.g. "+100% ATK") is not a wasted turn any more —
    // it strikes at its catalog damagePct AND applies the buff (same as the
    // gate/PvP paths). Pure heals stay support-only.
    if (!parsedEffects.damage && entry && String(entry.type || '').toLowerCase() === 'buff' && (entry.damagePct || 0) > 0) {
      parsedEffects.damage = true;
      parsedEffects.damageMultiplier = entry.damagePct / 100;
    }
    let baseDamage = parsedEffects.damage
      ? Math.floor((baseAtk * pctMult + skillFlatDmg) * skillLevelMult * Math.max(0.1,1+require('./UnifiedCombat').tempBuffPct(attacker,'damage')/100))
      : 0;

    // ── Crit ──────────────────────────────────────────────────
    const guaranteedCrit = parsedEffects.special.some(s => s.type === 'guaranteedCrit');
    let _auraCrit = 0; try { _auraCrit = require('./AuraSystem').AuraSystem.critPct(attacker); } catch (e) {} // Push #96f
    let _pmCrit={crit:0,critDamage:0};try{_pmCrit=require('./ClassPower').passiveMultipliers(attacker);}catch(e){}
    const critChance = 0.15 + ((attacker.stats.critChance || 0) / 100) + ((_artBonus.critChance || 0) / 100) + _auraCrit / 100 + ((_pmCrit.crit || 0) / 100);
    let isCrit = guaranteedCrit || Math.random() < critChance;
    if (isCrit && baseDamage > 0) {
      let _tempCritDamage=0;try{_tempCritDamage=require('./UnifiedCombat').tempBuffPct(attacker,'critDamage');}catch(e){}
      const critMult = 1.5 + ((attacker.stats.critDamage || 0) / 100) + ((_pmCrit.critDamage || 0) / 100) + (_tempCritDamage/100);
      baseDamage = Math.floor(baseDamage * critMult);
    }

    // ── Defense reduction (with armor penetration) ────────────
    const armorPen = parsedEffects.special.find(s => s.type === 'armorPenetration');
    let _pmArmor=0;try{_pmArmor=require('./ClassPower').passiveMultipliers(attacker).armorPen||0;}catch(e){}
    const penAmount=Math.min(100,Math.max(Number(armorPen&&armorPen.amount)||0,Number(entry&&entry.armorPen)||0)+_pmArmor);
    const penFactor=1-penAmount/100;

    // Apply active DEF debuffs on defender
    let _defArtBonus = ArtifactSystem?.getEquippedArtifactStats ? ArtifactSystem.getEquippedArtifactStats(defender) : { def: 0 };
    let effectiveDef = (defender.stats?.def || 0) + (_defArtBonus.def || 0);
    try { const _dpm=require('./ClassPower').passiveMultipliers(defender); effectiveDef=Math.floor(effectiveDef*(1+(_dpm.def||0)/100)*(_dpm.formDef||1)); } catch(e) {}
    // Push #96 (PvP parity): the defender's DEF buffs/debuffs (monster shells, domain debuffs, Hunter's Mark…) count here too.
    try { effectiveDef = Math.max(0, Math.floor(effectiveDef * (1 + require('./UnifiedCombat').tempBuffPct(defender, 'def') / 100))); } catch (e) {}
    if (Array.isArray(defender.debuffs)) {
      for (const db of defender.debuffs) {
        if (db.stat === 'def') effectiveDef = Math.max(0, Math.floor(effectiveDef * (1 - db.amount / 100)));
      }
    }

    // DEF reduces damage but has diminishing returns (max 70% reduction)
    const defRatio = effectiveDef / (effectiveDef + baseDamage * 0.5 + 1);
    const defReductionPct = Math.min(0.70, defRatio) * penFactor;
    const defReduction = Math.floor(baseDamage * defReductionPct);
    baseDamage = Math.max(parsedEffects.damage ? 5 : 0, baseDamage - defReduction);
    // Push #96 (PvP parity): WEAKEN / damage-taken debuffs on the target, job prey/elite/pack bonuses.
    if (baseDamage > 0) {
      try { const UCp = require('./UnifiedCombat'); baseDamage = Math.max(1, Math.floor(baseDamage * UCp.weakenTakenMult(defender) * (1 + UCp.tempBuffPct(defender, 'damageTaken') / 100))); } catch (e) {}
      try { baseDamage = Math.max(1, Math.floor(baseDamage * require('./JobSystem').targetMult(attacker, defender, { boss: !!defender.isBoss }))); } catch (e) {}
    }

    // ── Apply all effects ─────────────────────────────────────
    const effectResult = EffectParser.applyEffects(
      parsedEffects, attacker, defender, baseDamage, StatusEffectManager
    );

    let finalDamage = effectResult.damage;
    if (entry && entry.saiyanEffect === 'prideFinisher' && defender && defender.stats && !defender.isBoss && !defender.boss) { const _mx=Number(defender.stats.maxHp)||100; if ((Number(defender.stats.hp)||0)/_mx < (Number(entry.executeBelowPct)||25)/100) finalDamage=Math.max(finalDamage,Number(defender.stats.hp)||0); }
    // Push #88b: exact %-HP drains / self-costs stated in the skill text.
    let _hpxLines = [];
    try { const _x = SkillCatalog.applyHpPercents(entry, attacker, defender); _hpxLines = _x.lines || []; } catch (e) {}
    // Push #94: support contract on the caster (immunity / shield / regen / reflect / cleanse / energy).
    try { const _sf = SkillCatalog.applySupportFields(entry, attacker, attacker, { name: attacker.name }); _hpxLines = _hpxLines.concat(_sf.lines || []); } catch (e) {}

    // Push #103b: class snippet rules (execution · holy vs dark · stealth strike · riposte · elemental rotation · consume · illusions)
    let _snipS = { mult: 1, lines: [], statuses: [], noMiss: false };
    try { _snipS = require('./ClassSnippets').damageMods(attacker, entry, defender); if (_snipS.noMiss) _monDodged = false; if (!_monDodged && _snipS.mult !== 1 && finalDamage > 0) finalDamage = Math.max(1, Math.floor(finalDamage * _snipS.mult)); _hpxLines = _hpxLines.concat(_snipS.lines); if (entry && _snipS.statuses.length) entry = { ...entry, statuses: [...(entry.statuses || []), ..._snipS.statuses] }; } catch (e) {}
    try { if (!_monDodged && finalDamage > 0) _hpxLines = _hpxLines.concat(require('./ClassSnippets').multiHitLines(attacker, entry, finalDamage, isCrit)); } catch (e) {}
    try { const _sup = String((entry && entry.type) || '').toLowerCase(); if (_sup === 'buff' || _sup === 'heal') { _hpxLines = _hpxLines.concat(require('./ClassSnippets').onSupportCast(attacker, entry)); _hpxLines = _hpxLines.concat(require('./Summons').applySummonBuff(attacker, entry)); } } catch (e) {}
    // Push #88o: dodged → no damage, no on-hit statuses; cooldown already spent.
    if (_monDodged) { finalDamage = 0; isCrit = false; try { parsedEffects.statusEffects = []; } catch (e) {} }
    try { require('./JobSystem').noteHit(attacker, !_monDodged && finalDamage > 0); if (!_monDodged && finalDamage > 0) defender.lastHitBy = attacker.jid || attacker.id || defender.lastHitBy; } catch (e) {}
    // Push #96 (PvP parity): the catalog contract — structured statuses (same chance as the duel),
    // stat buffs/debuffs/self-debuffs on the move, and passive lifesteal — apply in dungeons too.
    if (!_monDodged && entry) {
      try {
        const UCp = require('./UnifiedCombat');
        if (finalDamage > 0) {
          for (const st of (entry.statuses || [])) {
            if (!st || !st.type) continue;
            const t = String(st.type).toLowerCase();
            if ((defender.statusEffects || []).some(e => String(e.type || '').toLowerCase() === t)) continue;
            let ch = Number(st.chance ?? 60);
            try { const sc = require('./JobSystem').mod(attacker, 'statusChance'); if (sc) ch = ch * (1 + sc / 100); } catch (e) {}
            if (Math.random() * 100 > ch) continue;
            const dur = Math.max(2, Number(st.duration) || 2);
            if (StatusEffectManager.applyEffect(defender, t, dur, attacker)) _hpxLines.push(`☠️ ${defender.name || 'Target'} is ${t.toUpperCase()} (${dur}t)`); else if (/resisted/.test(String(defender._lastStatusBlock || ''))) _hpxLines.push(`🔰 ${defender.name || 'Target'} ${defender._lastStatusBlock}`); // Push #103b MR
          }
        }
        const notes = UCp.applyMoveBuffs({ name: entry.name, buffs: entry.buffs || [], debuffs: (finalDamage > 0 || String(entry.type || '').toLowerCase() === 'debuff') ? (entry.debuffs || []) : [], selfDebuffs: entry.selfDebuffs || [] }, attacker, defender);
        if (notes && notes.length) _hpxLines = _hpxLines.concat(notes);
        if (finalDamage > 0) {
          const pm = require('./ClassPower').passiveMultipliers(attacker);
          for (const oh of (pm.onHit || [])) { if (!oh || Math.random() * 100 > (oh.chance || 0)) continue; if (StatusEffectManager.applyEffect(defender, oh.type, oh.duration || 1)) _hpxLines.push(`👊 ${defender.name || 'Target'} is ${String(oh.type).toUpperCase()}!`); }
          const ls = ((attacker.stats.lifesteal || 0) + (pm.lifesteal || 0)) / 100;
          if (ls > 0 && !parsedEffects.special.some(s => s.type === 'lifesteal')) { let max = attacker.stats.maxHp || 100; try { max = require('./GearSystem').effectiveMaxHp(attacker) || max; } catch (e) {} const b = attacker.stats.hp; attacker.stats.hp = Math.min(max, b + Math.floor(finalDamage * ls)); if (attacker.stats.hp > b) _hpxLines.push(`🩸 Lifesteal +${attacker.stats.hp - b} HP`); }
        }
      } catch (e) {}
    }
    // Saiyan Never Yield: once/fight, prevent lethal damage and return at 35% HP.
    if (finalDamage > 0) { try { const _ny=_Saiyan.tryNeverYield(defender,finalDamage); if(_ny){finalDamage=_ny.damage;_hpxLines.push(`🧬 NEVER YIELD — survived at ${_ny.hp} HP; ATK +50% for 2 turns`);} } catch(e){} }
    // Apply damage to defender
    const _saiyanActualDamage=Math.min(finalDamage,Number(defender.stats?.hp)||0);
    if (finalDamage > 0) {
      defender.stats.hp = Math.max(0, defender.stats.hp - finalDamage);
      
      // Lifesteal — heal attacker based on damage dealt
      const lifestealEffect = parsedEffects.special.find(s => s.type === 'lifesteal');
      if (lifestealEffect && finalDamage > 0) {
        const healAmt = Math.floor(finalDamage * (lifestealEffect.amount / 100));
        attacker.stats.hp = Math.min(require('./GearSystem').effectiveMaxHp(attacker), attacker.stats.hp + healAmt);
        effectResult.narrative += `💚 *Lifesteal!* Healed ${healAmt} HP!\n`;
      }
    }

    if (finalDamage > 0) { try { const _cost=_Saiyan.chargeUltraEgoHit(attacker,_saiyanActualDamage); if(_cost)_hpxLines.push(`🩸 Ultra Ego cost ${_cost} HP`); } catch(e){} }
    // ── Apply passive lifesteal (Immortal Formula etc.) ─────────
    if (finalDamage > 0 && Array.isArray(attacker.skills?.passive)) {
      for (const passive of attacker.skills.passive) {
        const eff = (passive.effect || '').toLowerCase();
        if (eff.includes('heal') && eff.includes('damage dealt')) {
          const healPct = parseFloat(eff.match(/(\d+)%/)?.[1] || '0') / 100;
          const healAmt = Math.floor(finalDamage * healPct);
          if (healAmt > 0) {
            attacker.stats.hp = Math.min(require('./GearSystem').effectiveMaxHp(attacker), (attacker.stats.hp || 0) + healAmt);
          }
        }
      }
    }

    try { const _pe=require('./UnifiedCombat').applyPeriodicEffects(attacker,defender); if(_pe.lines.length)_hpxLines.push(..._pe.lines); } catch(e) {}

    // ── Build message ─────────────────────────────────────────
    let message = `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
    message += `✨ *${attacker.name}* used *${skill.name}*!\n`;
    message += `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;

    if (skillInfo.animation) {
      message += `${skillInfo.animation}\n`;
      message += `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
    }

    if (_genkiReady) message += `🌌 The charged Genki Bomb detonates!\n`;
    if (isCrit && finalDamage > 0) message += `💥 *CRITICAL HIT!*\n`;

    if (_monDodged) {
      message += `💨 *DODGED!* ${defender.name || 'The enemy'} slipped clear of *${skill.name}*! (still on cooldown)\n`;
    } else if (finalDamage > 0) {
      message += `⚔️ Dealt *${finalDamage}* damage to ${defender.name || 'enemy'}!\n`;
    } else if (!parsedEffects.damage) {
      message += `✨ Support skill activated!\n`;
    }

    message += effectResult.narrative;
    if (_hpxLines.length) message += _hpxLines.join('\n') + '\n';
    message += `${attacker.energyColor || '💙'} ${costType}: ${attacker.stats.energy}/${attacker.stats.maxEnergy}\n`;

    return {
      success: true,
      message,
      damage: finalDamage,
      isCrit,
      instakill: effectResult.instakill
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // CHECK COOLDOWN
  // ═══════════════════════════════════════════════════════════════
  static checkCooldown(player, skillName) {
    if (!player.lastSkillUse) player.lastSkillUse = {};

    const now = Date.now();
    const lastUse = player.lastSkillUse[skillName];
    if (!lastUse) return { ready: true };

    // Resolve via the catalog (equipped + library), and honour the timestamp
    // the catalog already stamped so a cooldown cannot be bypassed by naming
    // the skill differently.
    const cd = SkillCatalog.onCooldown(player, { name: skillName });
    const resolved = SkillCatalog.resolveSkill(player, skillName, { allowLibrary: true });
    const skill = (resolved.ok && resolved.skill) || player.skills?.active?.find(s => s.name === skillName);
    if (!skill) return { ready: false, message: resolved.error || `❌ Skill not found!` };
    if (cd.ready === false) {
      return { ready: false, timeLeft: cd.msLeft,
               message: `⏳ ${skillName} is on cooldown! (${Math.ceil(cd.msLeft / 1000)}s remaining)` };
    }

    const className = SkillCatalog.canonicalClassName(player)
      || (typeof player.class === 'string' ? player.class : (player.class?.name || 'Awaiting'));
    const entry = resolved.entry || SkillCatalog.buildRoster(player).find(r => r.name === skillName);
    const skillInfo = entry || SkillDescriptions.getSkillDescription(className, skillName);
    const cooldownMs = entry ? SkillCatalog.cooldownMs(entry)
                             : (((skillInfo?.cooldown) || skill.cooldown || 3) * 1000);

    const timeLeft = lastUse + cooldownMs - now;
    if (timeLeft > 0) {
      return {
        ready: false,
        timeLeft,
        message: `⏳ ${skillName} is on cooldown! (${Math.ceil(timeLeft / 1000)}s remaining)`
      };
    }

    return { ready: true };
  }

  // ═══════════════════════════════════════════════════════════════
  // SKILLS MENU
  // ═══════════════════════════════════════════════════════════════
  static getSkillsMenu(player) {
    const energyDisplay = `${player.energyColor || '💙'} ${player.energyType || 'Energy'}: ${player.stats.energy}/${player.stats.maxEnergy}`;

    let menu = `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n✨ YOUR SKILLS ✨\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n${energyDisplay}\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;

    if (!player.skills?.active?.length) {
      return menu + '❌ No skills learned!\n━━━━━━━━━━━━━━━━━━━━━━━━━━━';
    }

    const className = typeof player.class === 'string'
      ? player.class : (player.class?.name  || 'Awaiting');

    player.skills.active.forEach((skill, i) => {
      const skillInfo = SkillDescriptions.getSkillDescription(className, skill.name);
      const cooldownCheck = this.checkCooldown(player, skill.name);
      const isReady = cooldownCheck.ready ? '✅' : '🔒';

      const energyCost = skillInfo
        ? (skillInfo.dragonCost || skillInfo.manaCost || skillInfo.holyCost ||
           skillInfo.hungerCost || skillInfo.rageCost || skillInfo.focusCost ||
           skillInfo.energyCost || skill.energyCost || 20)
        : (skill.energyCost || 20);

      // Show actual damage multiplier from parsed effects
      let dmgDisplay = '—';
      if (skillInfo?.effect) {
        const mult = EffectParser.parseDamageMultiplier(skillInfo.effect);
        if (mult > 0) dmgDisplay = `${Math.round(mult * 100)}%`;
        else dmgDisplay = 'Support';
      }

      menu += `${i + 1}. ${isReady} *${skill.name}*\n`;
      menu += `   ⚔️ Damage: ${dmgDisplay} ATK\n`;
      menu += `   ${player.energyColor || '💙'} Cost: ${energyCost} ${player.energyType || 'Energy'}\n`;
      if (skillInfo?.cooldown) menu += `   ⏰ Cooldown: ${skillInfo.cooldown}s\n`;
      if (skillInfo?.description) menu += `   📖 ${skillInfo.description.substring(0, 60)}\n`;
      if (!cooldownCheck.ready) menu += `   🔒 Ready in: ${Math.ceil(cooldownCheck.timeLeft / 1000)}s\n`;
      menu += '\n';
    });

    menu += `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n📌 /dungeon use [skill name]\n━━━━━━━━━━━━━━━━━━━━━━━━━━━`;
    return menu;
  }

  static getDetailedSkillsMenu(player) { return this.getSkillsMenu(player); }

  // ═══════════════════════════════════════════════════════════════
  // PROCESS ATTACK (used by /battle attack)
  // ═══════════════════════════════════════════════════════════════
  static processAttack(player, monster, battle) {
    const weaponBonus = player.weapon?.bonus || player.weapon?.attack || 0;
    let _pm = { atk: 0, crit: 0, def: 0, dmgTaken: 0 };
    try { _pm = require('./ClassPower').passiveMultipliers(player); } catch (e) {}
    let _au = { atk: 1, crit: 0 }; try { const AS = require('./AuraSystem').AuraSystem; _au = { atk: AS.atkMult(player), crit: AS.critPct(player) }; } catch (e) {} // Push #96f
    const baseAtk = Math.floor(((player.stats.atk || 10) + weaponBonus) * (1 + (_pm.atk || 0) / 100) * _au.atk);
    const isCrit = Math.random() < (0.1 + ((player.stats.critChance || 0) + (_pm.crit || 0) + _au.crit) / 100);
    let damage = Math.max(1, baseAtk - Math.floor((monster.stats?.def || monster.def || 0) * 0.4));
    if (isCrit) damage = Math.floor(damage * 1.5);
    try { damage = Math.max(1, Math.floor(damage * require('./UnifiedCombat').weakenTakenMult(monster))); } catch (e) {}

    const monsterHp = monster.stats ? monster.stats : monster;
    const hpKey = monster.stats ? 'hp' : 'hp';
    if (monster.stats) monster.stats.hp = Math.max(0, monster.stats.hp - damage);
    else monster.hp = Math.max(0, (monster.hp || 0) - damage);

    const currentHp = monster.stats ? monster.stats.hp : monster.hp;
    const maxHp = monster.stats ? monster.stats.maxHp : monster.maxHp;

    let narrative = `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n⚔️ ATTACK\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
    narrative += `${isCrit ? '💥 *CRITICAL HIT!* ' : ''}⚔️ ${player.name} attacks ${monster.name}!\n`;
    narrative += `💥 Dealt *${damage}* damage!\n`;
    narrative += `👹 ${monster.name}: ❤️ ${currentHp}/${maxHp}\n`;

    const victory = currentHp <= 0;

    if (!victory) {
      // Monster counter-attack
      const monsterAtk = monster.stats?.atk || monster.atk || 10;
      let _gD = 0, _tD = 0; try { _gD = require('./GearSystem').getEquippedBonuses(player).def || 0; } catch (e) {} try { _tD = require('./TitleSystem').getEquippedBoost(player).def || 0; } catch (e) {} // Push #96g: gear + title DEF count
      const _defTot = ((player.stats.def || 0) + _gD + _tD + (player.weapon?.defense || 0)) * (1 + (_pm.def || 0) / 100);
      let monsterDmg = Math.max(1, Math.floor(monsterAtk * (1 - Math.min(0.70, _defTot / (_defTot + monsterAtk)))));
      let _dodged = false;
      try {
        const UC = require('./UnifiedCombat');
        const mon = { stats: { speed: monster.stats?.speed || monster.speed || 10 }, statusEffects: monster.statusEffects || [] };
        if (Math.random() * 100 < UC.dodgeChance(mon, player, _pm)) { _dodged = true; monsterDmg = 0; }
        else monsterDmg = Math.max(1, Math.floor(monsterDmg * UC.weakenTakenMult(player) * (1 + (_pm.dmgTaken || 0) / 100)));
      } catch (e) {}
      let _mCrit = false; // Push #88o: monster crits
      try { const GRc = require('../dungeons/GateRaid'); if (!_dodged && Math.random() * 100 < GRc.monsterCritChance(monster)) { _mCrit = true; monsterDmg = Math.floor(monsterDmg * 1.5); } } catch (e) {}
      player.stats.hp = Math.max(0, player.stats.hp - monsterDmg);
      narrative += `\n👹 ${monster.name} counter-attacks!\n`;
      narrative += _dodged ? `💨 *DODGED!* You slipped clear of the attack!\n` : `${_mCrit ? '💥 *CRITICAL HIT!* ' : ''}💢 You took *${monsterDmg}* damage!\n`;
      narrative += `❤️ Your HP: ${player.stats.hp}/${(()=>{try{return require('./GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n`;
    }

    const defeat = player.stats.hp <= 0;

    return { narrative, victory, defeat };
  }

  // ═══════════════════════════════════════════════════════════════
  // PROCESS SKILL (used by /battle use [num])
  // ═══════════════════════════════════════════════════════════════
  static processSkill(player, monster, skillName, battle) {
    const monsterEntity = {
      name: monster.name,
      stats: monster.stats || { hp: monster.hp || 100, def: monster.def || 0, maxHp: monster.maxHp || 100 },
      statusEffects: monster.statusEffects || []
    };

    const result = this.executeSkill(player, monsterEntity, skillName);

    if (!result.success) return { success: false, message: result.message };

    // Sync HP back to original monster object
    if (monster.stats) monster.stats.hp = monsterEntity.stats.hp;
    else monster.hp = monsterEntity.stats.hp;

    // Sync status effects back (e.g. stun/burn applied by skill)
    if (monster.statusEffects !== undefined) {
      monster.statusEffects = monsterEntity.statusEffects;
    }

    const currentHp = monster.stats ? monster.stats.hp : monster.hp;
    const maxHp = monster.stats ? monster.stats.maxHp : monster.maxHp;

    let narrative = result.message;

    const isPvP = battle && battle.pvp === true;
    const victory = currentHp <= 0;

    if (!isPvP) {
      // PvE only: show HP bar and monster counter-attack
      narrative += `👹 ${monster.name}: ❤️ ${currentHp}/${maxHp}\n`;
      if (!victory) {
        const monsterAtk = monster.stats?.atk || monster.atk || 10;
        let _gD = 0, _tD = 0; try { _gD = require('./GearSystem').getEquippedBonuses(player).def || 0; } catch (e) {} try { _tD = require('./TitleSystem').getEquippedBoost(player).def || 0; } catch (e) {} // Push #96g
        const _defTot = (player.stats.def || 0) + _gD + _tD + (player.weapon?.defense || 0);
        const monsterDmg = Math.max(1, Math.floor(monsterAtk * (1 - Math.min(0.70, _defTot / (_defTot + monsterAtk)))));
        player.stats.hp = Math.max(0, player.stats.hp - monsterDmg);
        narrative += `\n👹 ${monster.name} counter-attacks!\n`;
        narrative += `💢 You took *${monsterDmg}* damage!\n`;
        narrative += `❤️ Your HP: ${player.stats.hp}/${(()=>{try{return require('./GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n`;
      }
    }

    const defeat = player.stats.hp <= 0;

    return { success: true, narrative, victory, defeat, damage: result.damage, isCrit: result.isCrit };
  }

  // ═══════════════════════════════════════════════════════════════
  // USE ITEM (used by /battle item [num])
  // ═══════════════════════════════════════════════════════════════
  static useItem(player, itemNum) {
    if (!player.inventory) player.inventory = {};

    if (itemNum === 1) {
      // Health Potion
      const count = player.inventory.healthPotions || 0;
      if (count <= 0) return { success: false, message: '❌ You have no Health Potions!' };
      const healAmount = Math.floor(player.stats.maxHp * 0.4);
      player.stats.hp = Math.min(require('./GearSystem').effectiveMaxHp(player), player.stats.hp + healAmount);
      player.inventory.healthPotions--;
      return {
        success: true,
        narrative: `🧪 Used *Health Potion*!\n❤️ Restored *${healAmount}* HP!\n❤️ HP: ${player.stats.hp}/${(()=>{try{return require('./GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n`
      };
    }

    // Energy potions are scrapped. Energy is the skill resource and it refills
    // out of combat only, by rank (E 2/s · D 3/s · C 4/s · B 5/s · A 8/s ·
    // S 10/s) — see RegenManager.getEnergyRegenRate. Anything still sitting in
    // an inventory is inert, and mid-fight recovery is no longer purchasable.
    if (itemNum === 2) {
      return {
        success: false,
        message: `❌ *${player.energyType || 'Energy'} potions no longer exist.*\n` +
                 `${player.energyColor || '💙'} ${player.energyType || 'Energy'} refills out of battle only:\n` +
                 `   E 2/s · D 3/s · C 4/s · B 5/s · A 8/s · S 10/s\n` +
                 `Regen is paused while you are fighting.\n` +
                 `${player.energyColor || '💙'} Current: ${player.stats.energy}/${player.stats.maxEnergy}`
      };
    }

    return { success: false, message: '❌ Invalid item number! Use 1 (Health Potion).' };
  }

  // ═══════════════════════════════════════════════════════════════
  // GET ITEMS MENU (used by /battle items)
  // ═══════════════════════════════════════════════════════════════
  static getItemsMenu(player) {
    const inv = player.inventory || {};
    const healthPots = inv.healthPotions || 0;
    const energyPots = inv.energyPotions || inv.manaPotions || 0;

    let menu = `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n🎒 ITEMS\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
    menu += `1. 🧪 Health Potion x${healthPots}\n   Restores 40% HP\n\n`;
    menu += `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n📌 /battle item 1\n━━━━━━━━━━━━━━━━━━━━━━━━━━━`;
    return menu;
  }

  static getBattleMenu(player, monster) {
    const energyDisplay = `${player.energyColor || '💙'} ${player.energyType || 'Energy'}: ${player.stats.energy}/${player.stats.maxEnergy}`;
    let menu = `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n⚔️ BATTLE ⚔️\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n👤 ${player.name}\n❤️ HP: ${player.stats.hp}/${(()=>{try{return require('./GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n${energyDisplay}\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n👹 ${monster.name}\n❤️ HP: ${monster.stats?.hp || monster.hp}/${monster.stats?.maxHp || monster.maxHp}\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n/dungeon attack | /dungeon use [skill] | /dungeon run\n━━━━━━━━━━━━━━━━━━━━━━━━━━━`;
    if (player.statusEffects?.length) menu += `\n💫 Your effects: ${player.statusEffects.map(e => e.type).join(', ')}`;
    if (monster.statusEffects?.length) menu += `\n💀 Enemy effects: ${monster.statusEffects.map(e => e.type).join(', ')}`;
    return menu;
  }
}

module.exports = ImprovedCombat;