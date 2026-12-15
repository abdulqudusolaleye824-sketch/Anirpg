/**
 * ═══════════════════════════════════════════════════════════════
 *   GateRaid — party / solo gate raid engine (code-driven)
 * ═══════════════════════════════════════════════════════════════
 *  Flow:
 *   1. Owner/guild buys a gate  → /gate buy  → bot DMs the GATE CODE.
 *   2. In a registered dungeon GC, members use /party create --<CODE>.
 *   3. Guild members (or affiliates) of the owning guild get a party.
 *   4. A non-member / non-affiliate instantly gets a SOLO raid.
 *   5. Combat proceeds floor-by-floor with /gateraid attack|skill|
 *      status|boss.
 * ═══════════════════════════════════════════════════════════════
 */

'use strict';

const RI = require('../utils/RewardInventory');

// Fix (10-30, BUG-233): energy refusals now say how fast energy comes back in battle, so "regen doesn't work" is answered on the spot.
function _regenHint(p) { try { const RM = require('../utils/RegenManager'); return `⚡ In-battle regen: +${RM.battleEnergyRate(p && p.awakenRank)} energy / 10 s (${String((p && p.awakenRank) || 'E').toUpperCase()}-rank).`; } catch (e) { return ''; } }
const GKM = require('./GateKeyManager');
const { GateManager, GATE_RANKS } = require('./GateManager');

const MAX_PARTY = 10;

// ── Combat math (shared with the command for consistent damage) ──
function playerDamage(player, skillName = null, target = null) {
  let _gearAtkGR = 0, _gearCritGR = 0, _gearCritDmgGR = 0, _titleCritGR = 0, _titleAtkGR = 0;
  try { const gb = require('../utils/GearSystem').getEquippedBonuses(player) || {}; _gearAtkGR = gb.atk || 0; _gearCritGR = gb.crit || 0; _gearCritDmgGR = gb.critDmg || 0; } catch (e) {}
  try { const tb = require('../utils/TitleSystem').getEquippedBoost(player) || {}; _titleCritGR = tb.crit || 0; _titleAtkGR = tb.atk || 0; } catch (e) {}
  _gearAtkGR += _titleAtkGR; // Push #87: title ATK counts in raids too
  let _auraGR = { atk: 1, crit: 0 }; try { const AS = require('../utils/AuraSystem').AuraSystem; _auraGR = { atk: AS.atkMult(player), crit: AS.critPct(player) }; } catch (e) {} // Push #96f
  let _pm74 = { atk: 0, crit: 0, skillDmg: 0 };
  try { _pm74 = require('../utils/ClassPower').passiveMultipliers(player); } catch (e) {}
  // Push #74: class passives (+X% ATK, quality-scaled) apply to every raid hit.
  let _gift = 1; try { _gift = require('../utils/PetManager').lastGiftMultiplier(player) || 1; } catch (e) {}
  // Push #88: live temp buffs (War Cry / Spirit Link "+X% ATK") multiply the
  // raid strike too — they only reached PvP/pattern maths before. Kill stacks
  // (Devourer) add flat ATK.
  let _tbAtk = 0; try { _tbAtk = require('../utils/UnifiedCombat').tempBuffPct(player, 'atk'); } catch (e) {}
  const atk = Math.floor(((player.stats?.atk || 10) + _gearAtkGR + (player.weapon?.attack || player.weapon?.bonus || 0) + (_pm74.atkFlat || 0)) * (1 + (_pm74.atk || 0) / 100) * ((_pm74.formAtk) || 1) * (1 + Math.max(-90, _tbAtk) / 100) * (1+require('../utils/UnifiedCombat').tempBuffPct(player,'damage')/100) * _gift * _auraGR.atk);
  let magicPower = player.stats?.magicPower || 0; try { magicPower = require('../utils/GearSystem').effectiveMagicPower(player); } catch (e) {} // Push #102h (BUG-081)
  // Raid skill damage must use the same active Magic Power buff the stats
  // card and domain calculation show (e.g. Ancestral Avatar).
  try { const mpPct = require('../utils/UnifiedCombat').tempBuffPct(player, 'magicPower'); magicPower = Math.max(0, Math.floor(magicPower * (1 + mpPct / 100))); } catch (e) {}
  if (skillName) {
    // SkillCatalog: name / prefix / number, equipped OR library, and it tells
    // you the level that unlocks a locked skill. The old lookup demanded an
    // exact hit inside player.skills.active — anything else answered
    // "Skill *X* not found" (which is what the boss chamber did, and what
    // every Monster-class player hit constantly).
    const SC = require('../utils/SkillCatalog');
    const res = SC.resolveCastSkill(player, skillName, { allowLibrary: true });
    if (!res.ok) return { damage: 0, blocked: true, reason: res.error, locked: !!res.locked };
    const skill = res.skill;
    let entry = res.entry;
    const Saiyan = require('../utils/SaiyanSystem');
    const _isSaiyan = Saiyan.isSaiyan(player);
    if (_isSaiyan && entry) entry = Saiyan.prepareSkillEntry(entry, player);

    const _genkiReady = !!(_isSaiyan && entry && entry.saiyanEffect==='genkiBomb' && player.saiyanCharging); // DJO revamp: turn-based charge
    const cd = _genkiReady ? {ready:true} : SC.onCooldown(player, entry || skill);
    if (!cd.ready) return { damage: 0, blocked: true, reason: `*${skill.name}* is on cooldown! (${Math.ceil(cd.msLeft / 1000)}s)` };
    const cost = _genkiReady ? 0 : (entry ? SC.effectiveCost(entry, player) : (skill.energyCost || 0));
    if ((player.stats?.energy || 0) < cost) return { damage: 0, blocked: true, reason: `Not enough energy for *${skill.name}*! Need ${cost} (you have ${Math.floor(player.stats?.energy || 0)}). ${_regenHint(player)}` };

    if (_isSaiyan && entry && entry.saiyanEffect === 'transformForm') {
      const tr=Saiyan.cast(player,entry.formName||entry.name);
      if(!tr.ok)return {damage:0,blocked:true,reason:tr.error};
      try { require('../utils/RegenManager').markCombatAction(player); } catch(e) {}
      return {damage:0,isCrit:false,skillUsed:skill,statuses:[],healed:0,synergyNotes:[Saiyan.transformationLine(tr.form,player.name)],buffs:[],debuffs:[]};
    }
    if (_isSaiyan && entry && entry.saiyanEffect === 'genkiBomb' && !_genkiReady) {
      player.stats.energy=Math.max(0,(player.stats.energy||0)-cost);
      Saiyan.noteSkillCast(player,entry);
      try { require('../utils/RegenManager').markCombatAction(player); } catch(e) {}
      return {damage:0,isCrit:false,skillUsed:skill,statuses:[],healed:0,synergyNotes:['🌌 Genki Bomb charging for one turn; crowd-control immune.'],buffs:[],debuffs:[],chargeOnly:true};
    }
    if (_isSaiyan && entry && entry.saiyanEffect !== 'genkiBomb') Saiyan.noteSkillCast(player,entry);
    else if (_genkiReady) Saiyan.noteSkillCast(player,entry);
    // Skills are a multiplier of ATK (plus magic power for casters), not the
    // old flat `skill.damage || 20` — that flat number is why a Lv.90 skill
    // landed like a base attack on the boss.
    const synergyNotes = [];
    // Push #88: skills scale from the FULL effective ATK (gear + weapon + buffs
    // + passives), not bare stats.atk — a "+100% ATK" buff now doubles the hit.
    let dmg = SC.computeDamage({ ...player, stats: { ...(player.stats || {}), atk, magicPower } }, entry || skill, { includeMagic: magicPower > 0, crit: false, target, notes: synergyNotes });
    if (_pm74.skillDmg) dmg = Math.max(1, Math.floor(dmg * (1 + (_pm74.skillDmg || 0) / 100)));
    try { const _lv = Number((entry || skill).level || 1); if (_lv > 1) synergyNotes.push(`⬆️ Lv.${_lv} +${Math.round((SC.levelBonus(entry || skill).dmgMult - 1) * 100)}% DMG`); } catch (e) {} // Push #103f (BUG-101): the level bonus is SHOWN
    let _tDefMult95 = 1, _tTaken95 = 1; try { const _UC95 = require('../utils/UnifiedCombat'); _tDefMult95 = Math.max(0.1, 1 + _UC95.tempBuffPct(target || {}, 'def') / 100); _tTaken95 = 1 + _UC95.tempBuffPct(target || {}, 'damageTaken') / 100; } catch (e) {} // Push #95: monster shells / domain debuffs are real
    // Push #103h (BUG-117/120/122): DEF mitigation is PROPORTIONAL to the strike — a 220% skill is exactly 2.2× a basic hit
    // against the same beast (both lose the same share), never below 25% of the raw roll; skill armour penetration
    // ("ignores 30% DEF", "ignoring defense" = 100%) stacks with passive penetration.
    if (target && typeof target.def === 'number' && target.def > 0) {
      const _pen = Math.min(1, ((_pm74.armorPen || 0) + (Number((entry || skill).armorPen) || 0)) / 100);
      const _mit = Math.floor(target.def * _tDefMult95 * 0.35 * (1 - _pen));
      const _ratio = atk > 0 ? dmg / atk : 1;
      dmg = Math.max(1, Math.max(Math.floor(dmg * 0.25), dmg - Math.floor(_mit * _ratio)));
      if (_pen > 0) synergyNotes.push(_pen >= 1 ? `🗡️ ignores DEF` : `🗡️ ignores ${Math.round(_pen * 100)}% DEF`);
    }
    if (target && _tTaken95 !== 1) dmg = Math.max(1, Math.floor(dmg * _tTaken95));
    if (target) { try { dmg = Math.max(1, Math.floor(dmg * require('../utils/UnifiedCombat').weakenTakenMult(target))); } catch (e) {} }
    if (target) { try { dmg = Math.max(1, Math.floor(dmg * require('../utils/JobSystem').targetMult(player, target, { boss: !!target.isBoss }))); } catch (e) {} } // Push #95: job prey/elite/pack bonuses
    if (target && _isSaiyan) { try { dmg = Math.floor(dmg * Saiyan.bossDamageMult(player,target)); } catch(e){} }
    let isCrit=false, hitBreakdown=null, crimsonFinalHitApplied=false;
    const _critChance=((player.stats?.critChance || 2) + (_pm74.crit || 0) + _gearCritGR + _titleCritGR + _auraGR.crit + _critBuffGR(player)) / 100;
    const _critMult=((player.stats?.critDamage || 150) + _gearCritDmgGR + (_pm74.critDamage || 0) + require('../utils/UnifiedCombat').tempBuffPct(player,'critDamage')) / 100;
    if(entry&&entry.crimsonEffect==='tripleStrike'&&Number(entry.hits)===3){
      const n=3,whole=Math.floor(dmg),each=Math.floor(whole/n),rem=whole-each*n,bonus=Number(entry.crimsonContract?.finalHitBonus)||0;hitBreakdown=[];let total=0;
      for(let i=0;i<n;i++){const base=each+(i<rem?1:0),crit=Math.random()<_critChance;let hit=crit?Math.floor(base*_critMult):base;if(i===n-1&&bonus>0){hit=Math.floor(hit*(1+bonus/100));crimsonFinalHitApplied=true;}hitBreakdown.push({damage:hit,crit});total+=hit;}
      dmg=total;isCrit=hitBreakdown.some(h=>h.crit);synergyNotes.push(`⚔️ Three strikes resolve separately: ${hitBreakdown.map(h=>`${h.damage}${h.crit?' CRIT':''}`).join(' / ')} damage.`);
    }else{isCrit=Math.random()<_critChance;if(isCrit)dmg=Math.floor(dmg*_critMult);}
    // Push #103b: class snippet rules (execution, holy vs dark, stealth strike, riposte, elemental rotation, consume…)
    let _snip = { mult: 1, lines: [], statuses: [], noMiss: false };
    try { _snip = require('../utils/ClassSnippets').damageMods(player, entry || skill, target); if (_snip.mult !== 1) dmg = Math.max(1, Math.floor(dmg * _snip.mult)); synergyNotes.push(..._snip.lines); } catch (e) {}
    if (_isSaiyan && entry && entry.saiyanEffect === 'royalPresence') dmg=0;
    if (target) { try { require('../utils/JobSystem').noteHit(player, true); target.lastHitBy = player.jid || player.id || target.lastHitBy; } catch (e) {} } // Push #95

    player.stats.energy = Math.max(0, (player.stats.energy || 0) - cost);
    if (_genkiReady || !entry || entry.saiyanEffect !== 'genkiBomb') SC.setCooldown(player, entry || skill);
    try { require('../utils/RegenManager').markCombatAction(player); } catch (e) {}
    // Push #88o: the monster may DODGE a damaging skill — cooldown + energy are
    // already spent (a dodged/missed move still enters cooldown).
    if (target && !_isHealSkillEarly(entry, skill) && !(['buff','debuff'].includes(String(entry?.type||'').toLowerCase()) && !(Number(entry?.damagePct)>0)) && !_snip.noMiss && monsterDodges(target, player, entry || skill)) {
      try { require('../utils/JobSystem').noteHit(player, false); } catch (e) {} // Push #95: Brawler momentum breaks on a miss
      return { damage: 0, isCrit: false, dodged: true, missed: true, missWhy: (monsterDodges.last && monsterDodges.last.why) || null, skillUsed: skill, statuses: [], healingPct: 0, healed: 0, hpPercentLines: [], drained: 0, hpCost: 0, synergyNotes: [], buffs: [] };
    }
    // Push #71: RECOVERY SKILLS — healingPct was computed here and returned,
    // but no caller ever applied it, so heals in gate raids restored 0 HP.
    // Apply it to the hunter now (heal-type skills deal no damage).
    const _healPct = Number((entry && entry.healingPct) || 0);
    const _isHealSkill = String((entry && entry.type) || skill.type || '').toLowerCase() === 'heal';
    let healed = 0;
    // Hybrids (Holy Strike, Dark Feast, Water Wave…) hit AND heal; pure heal
    // moves heal only.
    let _hpx = { lines: [], drained: 0, healed: 0, cost: 0 };
    try { _hpx = SC.applyHpPercents(entry || skill, player, target, (u) => { try { return require('../utils/GearSystem').effectiveMaxHp(u); } catch (e) { return u.stats.maxHp; } }); } catch (e) {}
    if (_healPct > 0) {
      let maxHp = player.stats.maxHp || 100; try { maxHp = require('../utils/GearSystem').effectiveMaxHp(player); } catch (e) {} // Push #102h (BUG-077)
      const before = player.stats.hp || 0;
      let _hr=1;try{_hr=require('../utils/CrimsonEmpressSystem').healReceivedMult(player);}catch(e){}
      player.stats.hp = Math.min(maxHp, before + Math.floor(maxHp * _healPct / 100 * _hr));
      healed = player.stats.hp - before;
      if (_isHealSkill) dmg = 0;
    }
    // Push #94: hybrid strikes keep their promises too — immunity / shield /
    // regen / reflect / cleanse on the caster, and "all allies +X%" buffs on
    // every living party member (playerDamage.partyAllies set by the caller).
    try {
      if (entry) {
        const _selfBuffs=require('../utils/UnifiedCombat').applyMoveBuffs({name:entry.name,buffs:entry.buffs||[],debuffs:[],selfDebuffs:entry.selfDebuffs||[]},player,player);
        if(_selfBuffs.length)_hpx.lines=[...(_hpx.lines||[]),..._selfBuffs];
        const _sf = SC.applySupportFields(entry, player, player, { name: player.name });
        _hpx.lines = [...(_hpx.lines || []), ..._sf.lines];
        const _allies = playerDamage.partyAllies || [];
        const _partySupport = !!(entry.party && (((entry.buffs || []).length) || Number(entry.energyRegenPct) > 0 || Number(entry.energyDiscountPct) > 0 || Number(entry.healOnDamagePct) > 0));
        if (_partySupport && _allies.length) {
          const UCp = require('../utils/UnifiedCombat');
          let n = 0;
          for (const ally of _allies) {
            if (!ally || ally === player || (ally.stats?.hp ?? 0) <= 0) continue;
            if ((entry.buffs || []).length) UCp.applyMoveBuffs({ name: skill.name, buffs: entry.buffs, debuffs: [], selfDebuffs: [] }, ally, ally);
            try { const _sfA = SC.applySupportFields(entry, player, ally, { name: ally.name || 'ally' }); if (_sfA.lines.length) _hpx.lines.push(..._sfA.lines); } catch (e) {}
            n++;
          }
          if (n && (entry.buffs || []).length) _hpx.lines.push(`🤝 ${entry.buffs.map(b => `${String(b.stat).toUpperCase()} +${Math.abs(Number(b.amount) || 0)}%`).join(', ')} shared with ${n} all${n === 1 ? 'y' : 'ies'}`);
        }
      }
    } catch (e) {}
    // Push #102f (BUG-049): weapons wear in raids too — −1 durability on a landed hit (the only place they wore was PvP).
    try { if (dmg > 0) { const bw = require('../utils/ArmoryStore').wearWeapon(player); if (bw) synergyNotes.push(`💥 *${player.name}'s ${bw.name}* SHATTERED — destroyed, lost for good`); } } catch (e) {}
    try { if (dmg > 0) { const _mh = require('../utils/ClassSnippets').multiHitLines(player, entry || skill, dmg, isCrit); if (_mh.length) synergyNotes.push(..._mh); } } catch (e) {} // Push #103b: Archer per-arrow log
    let _periodic=null;try{_periodic=require('../utils/UnifiedCombat').applyPeriodicEffects(player,target);if(_periodic.lines.length)synergyNotes.push(..._periodic.lines);}catch(e){}
    let crimsonBaseDamage=dmg;
    const crimsonHighestHpName=target&&target._crimsonHighestHpName?String(target._crimsonHighestHpName):null;
    const highestBonus=Number(entry&&entry.crimsonContract&&entry.crimsonContract.highestHpBonus)||0;
    if(highestBonus>0&&target&&target._crimsonHighestHpTarget){crimsonBaseDamage=dmg;dmg=Math.floor(dmg*(1+highestBonus/100));synergyNotes.push(`🌋 Highest-HP enemy takes an additional ${highestBonus}% Cataclysm damage.`);}
    return {
      damage: dmg, crimsonBaseDamage, crimsonHighestHpName, isCrit, hitBreakdown, crimsonFinalHitApplied, skillUsed: entry || skill,
      statuses: [ ...((entry && entry.statuses) || skill.statuses || []), ...((_pm74.onHit || [])), ...(_snip.statuses || []) ],
      healingPct: _healPct,
      healed: healed + (_hpx.healed || 0),
      hpPercentLines: [...(_hpx.lines||[]), ...((_periodic&&_periodic.lines)||[])], drained: (_hpx.drained||0)+((_periodic&&_periodic.drained)||0), hpCost: _hpx.cost,
      lifestealPct: Number(entry && entry.lifestealPct) || 0, entryName: entry && entry.name, // Push #96h-z20: engines siphon AFTER the real hit lands
      synergyNotes,
      buffs: (entry && entry.buffs) || [],
      debuffs: (entry && entry.debuffs) || [], selfDebuffs: (entry && entry.selfDebuffs) || [], saiyanEffect: entry && entry.saiyanEffect || null, type: entry && entry.type || null, executeBelowPct: entry && entry.executeBelowPct || null, // Saiyan + class skill effects: "-40% enemy DEF" lands
    };
  }
  if (target && monsterDodges(target, player)) { try { require('../utils/JobSystem').noteHit(player, false); } catch (e) {} return { damage: 0, isCrit: false, dodged: true, missed: true, missWhy: (monsterDodges.last && monsterDodges.last.why) || null, synergyNotes: [], statuses: [] }; } // Push #88o
  let dmg = Math.max(5, atk * (0.85 + Math.random() * 0.30) * (1+require('../utils/UnifiedCombat').tempBuffPct(player,'damage')/100));
  let _tDefMult95 = 1, _tTaken95 = 1; try { const _UC95 = require('../utils/UnifiedCombat'); _tDefMult95 = Math.max(0.1, 1 + _UC95.tempBuffPct(target || {}, 'def') / 100); _tTaken95 = 1 + _UC95.tempBuffPct(target || {}, 'damageTaken') / 100; } catch (e) {} // Push #95: monster shells / domain debuffs are real
  if (target && typeof target.def === 'number' && target.def > 0) dmg = Math.max(5, Math.max(Math.floor(dmg * 0.25), dmg - Math.floor(target.def * _tDefMult95 * 0.35 * (1 - Math.min(0.6, (_pm74.armorPen || 0) / 100))))); // Push #103h: never below 25% of the roll
  if (target && _tTaken95 !== 1) dmg = Math.max(5, Math.floor(dmg * _tTaken95));
  if (target) { try { dmg = Math.max(1, dmg * require('../utils/UnifiedCombat').weakenTakenMult(target)); } catch (e) {} }
  if (target) { try { dmg = Math.max(1, dmg * require('../utils/JobSystem').targetMult(player, target, { boss: !!target.isBoss })); } catch (e) {} } // Push #95
  const isCrit = Math.random() < ((player.stats?.critChance || 2) + (_pm74.crit || 0) + _gearCritGR + _titleCritGR + _auraGR.crit + _critBuffGR(player)) / 100;
  if (isCrit) dmg = Math.floor(dmg * ((player.stats?.critDamage || 150) + _gearCritDmgGR + (_pm74.critDamage || 0) + require('../utils/UnifiedCombat').tempBuffPct(player,'critDamage')) / 100);
  if (target) { try { require('../utils/JobSystem').noteHit(player, true); target.lastHitBy = player.jid || player.id || target.lastHitBy; } catch (e) {} } // Push #95
  let synergyNotes = [];
  if (target) { try { const syn = require('../utils/StatusSynergy').bonusFor({ name: 'strike', description: 'basic strike' }, target); if (syn.mult !== 1) { dmg *= syn.mult; synergyNotes = syn.notes; } } catch (e) {} }
  // Push #88: SpellBlade "free spell" proc + BloodKnight on-hit bleed on basic strikes.
  let procNote = null;
  if (_pm74.procDmg > 0 && Math.random() * 100 < _pm74.procDmg) { const extra = Math.floor(dmg * 0.5); dmg += extra; procNote = `✨ Arcane proc +${extra}`; }
  if (procNote) synergyNotes = [...synergyNotes, procNote];
  try { if (dmg > 0) { const bw = require('../utils/ArmoryStore').wearWeapon(player); if (bw) synergyNotes = [...synergyNotes, `💥 *${player.name}'s ${bw.name}* SHATTERED — destroyed, lost for good`]; } } catch (e) {} // Push #102f (BUG-049)
  let _periodic=null;try{_periodic=require('../utils/UnifiedCombat').applyPeriodicEffects(player,target);if(_periodic.lines.length)synergyNotes.push(..._periodic.lines);}catch(e){}
  return { damage: Math.floor(dmg), isCrit, synergyNotes, statuses: (_pm74.onHit || []), drained:_periodic?.drained||0, hpPercentLines:_periodic?.lines||[] };
}

// Push #88o: monsters can CRIT (10% base, +2% per rank step above E, ×1.5)
// and DODGE hunter strikes (speed edge over the hunter, 4–25%).
const MON_CRIT_MULT = 1.5;
// Push #88q: RAID monsters (gate floors + gate bosses, flagged `_raid`) hit
// twice as hard on every axis — ATK ×2, DEF ×2, crit chance ×2 (cap 50%),
// crit damage ×2 (×3.0 instead of ×1.5), status chance ×2 — and roll
// INITIATIVE against the hunter (see raidInitiative). Tower/dungeon monsters
// (ImprovedCombat / DungeonManager) are unchanged.
const RAID_X2 = 2;
function critMultFor(monster) { return monster && monster._raid ? MON_CRIT_MULT * RAID_X2 : MON_CRIT_MULT; }
function monsterCritChance(monster) {
  const rankIdx = { E: 0, D: 1, C: 2, B: 3, A: 4, S: 5, SS: 6, SSS: 7 }[String(monster?.rank || 'E').toUpperCase()] || 0;
  const base = Math.min(25, 10 + rankIdx * 2 + (monster?.isBoss ? 5 : 0)) + (Number(monster?.critBonus) || 0); // Push #96h: sleek families crit more
  return monster && monster._raid ? Math.min(60, base * RAID_X2) : base;
}
// Push #88q: SPEED / INITIATIVE. Chance (%) that the raid monster acts BEFORE
// the hunter this turn: 35% at equal speed, ±1.5% per point of speed edge,
// clamped 10–80. Held (stunned/frozen) monsters never win initiative.
// Push #88t: ONLY a genuinely faster monster can win initiative — 0% when its
// speed is equal or lower; +4% per point of speed edge, capped at 80%.
// Push #102: LIVE speed — base stat × active SPEED buffs/debuffs (Lupine Dash +200%…) × status (stun −50%).
// Before this the initiative and dodge rolls read the bare stat, so a +200% SPEED buff changed nothing.
function liveSpeed(ent, jid = null) {
  if (!ent) return 10;
  let base = Number(ent.speed || ent.stats?.speed || 10);
  // Push #102d: a HUNTER's speed is the /stats total — base + gear + title + constellation + pet + class passives.
  // (282 on /stats, 200 in the initiative roll: a 247-speed beast "lunged first" — that was this gap.)
  if (ent.stats && !ent.speed && (ent.inventory || ent.equippedGear || ent.class || ent.jid)) {
    try { base += Number(require('../utils/GearSystem').getEquippedBonuses(ent).speed) || 0; } catch (e) {}
    try { base += Number(require('../utils/TitleSystem').getEquippedBoost(ent).speed) || 0; } catch (e) {}
    try { base += Number(require('../utils/ConstellationSystem').getSponsorBonus(ent).speed) || 0; } catch (e) {}
    try { const j = jid || ent.jid; if (j) base += Number(require('../utils/PetCombat').spdBonus(j)) || 0; } catch (e) {}
    try { const pm = require('../utils/ClassPower').passiveMultipliers(ent); if (pm && pm.speed) base *= 1 + pm.speed / 100; if (pm && pm.formSpeed) base *= pm.formSpeed; } catch (e) {}
  }
  let m = 1;
  try { m *= 1 + require('../utils/UnifiedCombat').tempBuffPct(ent, 'speed') / 100; } catch (e) {}
  try { const SEM = require('../utils/StatusEffectManager'); const mods = SEM.getStatModifiers ? SEM.getStatModifiers(ent) : null; if (mods && mods.speedMod) m *= mods.speedMod; } catch (e) {}
  return Math.max(1, Math.round(base * Math.max(0.1, m)));
}
function raidInitiativeChance(monster, player) {
  const ms = liveSpeed(monster);
  const ps = liveSpeed(player);
  if (ms <= ps) return 0;
  return Math.min(80, Math.round((ms - ps) * 4));
}
// Push #102: MINI STAT CARD — shown whenever a beast steps forward (initiative strike, next monster up).
function monsterCard(monster, gate, title = null) {
  if (!monster) return '';
  const rank = String(monster.rank || gate?.rank || '?').toUpperCase();
  const hp = Math.max(0, Math.floor(monster.hp || 0)), mhp = Math.max(hp, Math.floor(monster.maxHp || monster.hp || 0));
  const atk = Math.floor(monster.atk || monster.stats?.atk || 0), def = Math.floor(monster.def || monster.stats?.def || 0);
  const spd = liveSpeed(monster);
  const skills = (Array.isArray(monster.skills) ? monster.skills : []).map(k => String(k.name || k).trim()).filter(Boolean).slice(0, 4);
  const fx = (monster.statusEffects || []).filter(e => e && (e.duration == null || e.duration > 0)).map(e => `${String(e.type || e.name || '').toLowerCase()}${e.duration ? ` ${e.duration}t` : ''}`).filter(Boolean);
  const lines = [
    `${title || `${monster.emoji || '👹'} *${monster.name}* steps forward!`}`,
    `🏷️ Rank ${rank} · ❤️ ${hp.toLocaleString()}/${mhp.toLocaleString()}`,
    `⚔️ ATK ${atk.toLocaleString()} · 🛡️ DEF ${def.toLocaleString()} · 💨 SPD ${spd}`,
    ...(monster.kitClass ? [`🎓 Fights like a *${monster.kitClass}*`] : []), // Push #103k
  ];
  try { const MRs = require('../utils/MagicResist'); const mm = (monster.magicPower != null && monster.magicResist != null) ? { mp: monster.magicPower, mr: monster.magicResist } : MRs.monsterMagic(monster, rank); lines.push(`✨ MAGIC PWR ${Math.round(mm.mp)} · 🔰 MAGIC RES ${Math.round(MRs.effective({ magicResist: mm.mr, tempBuffs: monster.tempBuffs }))}`); } catch (e) {} // Push #103f
  if (skills.length) lines.push(`✨ Skills: ${skills.join(' · ')}`);
  if (fx.length) lines.push(`🌀 Status: ${fx.join(', ')}`);
  return lines.join('\n');
}
function raidMonsterGoesFirst(monster, player) {
  if (!monster || !player) return false;
  // Push #96h-n: a HELD beast (stun/freeze/paralyze/sleep/petrify) never moves first — and says so.
  const heldFx = (monster.statusEffects || []).find(e => /^(stun|stunned|freeze|frozen|paralyze|paralyzed|paralysis|sleep|asleep|petrify|petrified)$/i.test(String(e.type || '')));
  raidMonsterGoesFirst.lastHeld = heldFx ? String(heldFx.type) : null;
  if (heldFx) return false;
  try { if (require('../utils/DomainSystem').isShielded(player)) return false; } catch (e) {} // Push #96h-s: a domain caster always moves first
  return Math.random() * 100 < raidInitiativeChance(monster, player);
}
function monsterDodgeChance(monster, player) {
  const ms = liveSpeed(monster);
  const ps = liveSpeed(player);
  return Math.max(4, Math.min(25, 6 + (ms - ps) * 0.25));
}
// Roll a monster dodge against a hunter's strike. Frozen/stunned monsters never dodge.
function monsterDodges(monster, player, move = null) {
  if (!monster) return false;
  // Push #96h-j: the hunter's ACCURACY decides (stat / move accuracy, gear, +/− accuracy
  // buffs, BLIND halves it) minus a capped speed dodge. Held monsters never dodge.
  try {
    const UC = require('../utils/UnifiedCombat');
    const mon = { stats: { speed: liveSpeed(monster), atk: Number(monster.atk || monster.stats?.atk || 10) }, statusEffects: monster.statusEffects || [] };
    let pm = null; try { pm = require('../utils/ClassPower').passiveMultipliers(mon); } catch (e) {}
    const hc = UC.hitCheck(player, mon, move || { accuracy: player?.stats?.accuracy || 90 }, { pmD: pm });
    monsterDodges.last = hc; playerDamage.lastMiss = hc.hit ? null : hc;
    return !hc.hit;
  } catch (e) {
    if (move && move.undodgeable) return false;
    const held = (monster.statusEffects || []).some(e => ['stun', 'freeze', 'paralyze'].includes(String(e.type || '').toLowerCase()));
    if (held) return false;
    return Math.random() * 100 < monsterDodgeChance(monster, player);
  }
}
function _critBuffGR(p) { try { const UC = require('../utils/UnifiedCombat'); return (UC.tempBuffPct(p, 'critChance') || 0) + (UC.tempBuffPct(p, 'crit') || 0); } catch (e) { return 0; } } // Push #96h-k
function _isHealSkillEarly(entry, skill) { return String((entry && entry.type) || (skill && skill.type) || '').toLowerCase() === 'heal'; }
// Push #89: ONE definition of a hunter's defence for every monster hit —
// base + weapon + equipped gear + equipped TITLE + pet bonus + temp DEF buffs.
// (Guards used to be resolved without title/pet, and titles were never counted.)
function effectiveDef(player, jid = null) {
  if (!player) return 5;
  let def = (player.stats?.def || 5) + (player.weapon?.defense || 0);
  try { def += require('../utils/GearSystem').getEquippedBonuses(player).def || 0; } catch (e) {}
  try { def += require('../utils/TitleSystem').getEquippedBoost(player).def || 0; } catch (e) {}
  try { if (jid) def += require('../utils/PetCombat').defBonus(jid) || 0; } catch (e) {}
  try { const UC = require('../utils/UnifiedCombat'); if (typeof UC.tempBuffPct === 'function') def = Math.floor(def * (1 + (UC.tempBuffPct(player, 'def') || 0) / 100)); } catch (e) {}
  return Math.max(0, Math.floor(def));
}

function monsterDamage(monster, def, player = null) {
  monsterDamage.last = { crit: false, dodged: false, absorbed: 0, shieldLine: null };
  // Push #74: the hunter can DODGE (speed vs monster speed + evasion +
  // passives); passives also cut damage taken; WEAKEN on the hunter hurts.
  if (player) {
    try {
      const UC = require('../utils/UnifiedCombat');
      const CP = require('../utils/ClassPower');
      const pm = CP.passiveMultipliers(player);
      const mon = { stats: { speed: monster.speed || 10, atk: monster.atk || 10 }, statusEffects: monster.statusEffects || [] };
      const held = (player.statusEffects || []).some(e => ['stun', 'freeze', 'paralyze'].includes(String(e.type || '').toLowerCase()));
      if (!held && Math.random() * 100 < UC.dodgeChance(mon, player, pm)) { monsterDamage.last.dodged = true; return 0; }
      // Push #96h-j: a BLINDED beast swings wide — its accuracy is halved like a hunter's.
      try { const _am = require('../utils/StatusEffectManager').getStatModifiers(mon).accuracyMod; if (_am < 1 && !held && Math.random() >= _am) { monsterDamage.last.dodged = true; monsterDamage.last.blindMiss = true; return 0; } } catch (e) {}
      // Push #85: defence soaks at most 60% of the hit and a landed hit is
      // never below 4% of the hunter's max HP — high-DEF hunters used to
      // take a flat 3 from everything.
      let mAtk = (monster.atk || 10);
      try { mAtk = Math.floor(mAtk * (1 + UC.tempBuffPct(monster, 'atk') / 100)); } catch (e) {} // Push #95: monster roars / domains change its ATK
      // Push #89: DEF soaks 1:1 (was 0.5) — still capped at 60% of the hit. A
      // 200-DEF hunter vs a 500-ATK boss now takes ~300 instead of ~400.
      // Push #96g: ratio mitigation — DEF/(DEF+ATK), capped 70% (was flat soak ≤60%).
      const _defEff = Math.floor((def || 5) * (1 + (pm.def || 0) / 100) * ((pm.formDef)||1));
      const _mit = Math.min(0.70, _defEff / (_defEff + Math.max(1, mAtk)));
      const floorDmg = Math.max(3, Math.floor((player.stats?.maxHp || 100) * 0.03));
      let raw = Math.max(floorDmg, Math.floor(mAtk * (1 - _mit)));
      raw = raw * (0.8 + Math.random() * 0.4) * UC.weakenTakenMult(player) * (1 + (pm.dmgTaken || 0) / 100);
      try { require('../utils/JobSystem').noteStruck(player); } catch (e) {} // Push #96: Brawler counter window
      try { raw = raw * (1 + UC.tempBuffPct(player, 'damageTaken') / 100); } catch (e) {} // Push #95: damage-taken buffs/debuffs (domains, skills)
      if (pm.job && pm.job.monsterDmgTaken) raw = raw * (1 + pm.job.monsterDmgTaken / 100); // Push #95: Beast King
      try { raw = raw / (require('../utils/PetManager').lastGiftMultiplier(player) || 1); } catch (e) {}
      if (Math.random() * 100 < monsterCritChance(monster)) { raw *= critMultFor(monster); monsterDamage.last.crit = true; }
      // Push #93: a monster under Curse of Ruin hits for −70%; Bone Wall / shields absorb.
      try { const NX = require('../utils/Necromancy'); raw = raw * NX.ruinAtkMult(monster); const ab = NX.absorb(player, Math.floor(raw)); if (ab.absorbed) { monsterDamage.last.absorbed = ab.absorbed; monsterDamage.last.shieldLine = NX.shieldLine(ab, player.name || 'Hunter'); raw = ab.dmg; } } catch (e) {}
      // Push #94: reflect — part of the landed hit bounces back onto the monster.
      // Push #96h-z20: a LEAKED beast may carry insta-kill stats, but it never one-shots. A hunter standing
      // above 25% HP always survives a leak's hit with at least 1 HP (a mortally wounded hunter can still fall).
      if (monster.leaked) {
        const _hpNow = Number(player.stats?.hp) || 0, _mx = Number(player.stats?.maxHp) || 100;
        if (_hpNow > _mx * 0.25 && Math.floor(raw) >= _hpNow) { raw = Math.max(1, _hpNow - 1); monsterDamage.last.leakSpared = true; }
      }
      try { const CSn = require('../utils/ClassSnippets'); if (raw > 0) { const _ih = CSn.incomingHit(player, monster, Math.floor(raw)); if (_ih.lines.length) { raw = _ih.raw; monsterDamage.last.soakLines = [...(monsterDamage.last.soakLines || []), ..._ih.lines]; if (_ih.parried) monsterDamage.last.parried = true; } } } catch (e) {} // Push #103b: Warrior parry / stealth break
      try { const SM = require('../utils/Summons'); if (raw > 0) { const _sk = SM.soak(player, Math.floor(raw)); if (_sk.lines.length) { raw = _sk.dmg; monsterDamage.last.soakLines = _sk.lines; } } } catch (e) {} // Push #103b: summons soak (Linked Fate / Golem / Sanctuary)
      try { const BM = require('../utils/BuffManager'); if (raw > 0 && BM.hasShield(player)) { BM.consumeShield(player); monsterDamage.last.absorbed = (monsterDamage.last.absorbed || 0) + Math.floor(raw); monsterDamage.last.shieldScroll = Math.floor(raw); raw = 0; } } catch (e) {} // Push #102f (BUG-037): Shield Scroll eats one hit
      try { if (raw > 0 && player.tempBuffs && player.tempBuffs.reflect) { const _rf = require('../utils/UnifiedCombat').reflectDamage(player, monster, Math.floor(raw)); if (_rf) { monsterDamage.last.reflected = _rf.back; monsterDamage.last.shieldLine = [monsterDamage.last.shieldLine, _rf.line].filter(Boolean).join('\n'); if (monster.hp <= 0) monster.hp = 1; } } } catch (e) {}
      return Math.max(0, Math.floor(raw));
    } catch (e) {}
  }
  let raw = Math.max(3, (monster.atk || 10) - Math.floor((def || 5) * 0.5)) * (0.8 + Math.random() * 0.4);
  if (Math.random() * 100 < monsterCritChance(monster)) { raw *= critMultFor(monster); monsterDamage.last.crit = true; }
  return Math.floor(raw);
}

// Push #88: after a monster hit lands on `player` — reflect, survive-lethal,
// per-turn regen. Returns lines. Call AFTER the damage was applied.
function afterMonsterHit(player, monster, dmg) {
  // Push #103b: summon soak lines + Transcendent Lich Ascendancy (survive via a minion)
  const _l103 = [];
  try { if (monsterDamage.last && monsterDamage.last.soakLines) { _l103.push(...monsterDamage.last.soakLines); delete monsterDamage.last.soakLines; } } catch (e) {}
  try { if (player && player.stats && (player.stats.hp || 0) <= 0) { const SM = require('../utils/Summons'); const _ls = SM.lichSave(player); if (_ls) _l103.push(_ls); } } catch (e) {}
  try { const ny=require('../utils/SaiyanSystem').tryNeverYield(player,1); if(ny)_l103.push(`🧬 NEVER YIELD — survived at ${ny.hp} HP; ATK +50% for 2 turns`); } catch(e) {}
  try { require('../utils/ClassSnippets').noteHp(player); } catch (e) {} // Push #103b: Chronomancer timeline
  if (_l103.length) { const _rest = afterMonsterHit._inner ? afterMonsterHit._inner(player, monster, dmg) : []; return [..._l103, ..._rest]; }
  return afterMonsterHit._inner(player, monster, dmg);
}
afterMonsterHit._inner = function (player, monster, dmg) {
  const lines = [];
  // Push #102f (BUG-049): armour wears when a beast lands a hit (−1 durability per piece; broken pieces fall off).
  try { if (dmg > 0) { const Armory = require('../utils/ArmoryStore'); for (const bg of Armory.wearGear(player)) lines.push(`💥 *${player.name}'s ${bg.name}* BROKE — destroyed, lost for good`); const _w = Armory.lowDurabilityCheck ? Armory.lowDurabilityCheck(player) : []; if (_w && _w.length) lines.push(..._w); } } catch (e) {}
  try { const _bdl = require('../utils/ClassPower').noteBloodDebt(player, dmg); if (_bdl) lines.push(_bdl); } catch (e) {}
  try { const UCc = require('../utils/UnifiedCombat'); const banked = UCc.noteDamageTaken(player, dmg); if (banked > 0) lines.push(`🩸 *${player.name}* banks ${banked} HP of that hit — it returns next turn (${player.tempBuffs.convert.source}).`); } catch (e) {}
  let pm = null; try { pm = require('../utils/ClassPower').passiveMultipliers(player); } catch (e) { return lines; }
  if (!pm) return lines;
  // Push #103k (BUG-158): revive-on-death passives (Reincarnation Ritual…) — once per fight, cleared by RegenManager.endCombat.
  if (pm.reviveOnDeath && (player.stats?.hp ?? 1) <= 0 && !player._reviveUsedFight) {
    let mx = player.stats.maxHp || 100; try { mx = require('../utils/GearSystem').effectiveMaxHp(player); } catch (e) {}
    player.stats.hp = Math.max(1, Math.floor(mx * pm.reviveOnDeath.pct / 100)); player._reviveUsedFight = Date.now();
    if (pm.reviveOnDeath.energy) player.stats.energy = player.stats.maxEnergy || player.stats.energy || 100;
    try { player.statusEffects = []; } catch (e) {}
    lines.push(`🕊️ *REINCARNATION!* ${player.name} falls — and rises again at ${player.stats.hp.toLocaleString()}/${mx.toLocaleString()} HP${pm.reviveOnDeath.energy ? ' with full energy' : ''} (once per battle).`);
  }
  if (pm.surviveLethal && (player.stats?.hp ?? 1) <= 0 && !player._undyingVigorUsed) {
    player.stats.hp = 1; player._undyingVigorUsed = true;
    lines.push(`🛡️ *Unbreakable!* ${player.name} refuses to fall — survives at 1 HP (once per fight).`);
  }
  if (pm.reflect > 0 && dmg > 0 && monster && typeof monster.hp === 'number') {
    const r = Math.max(1, Math.floor(dmg * pm.reflect / 100));
    monster.hp = Math.max(0, monster.hp - r);
    lines.push(`↩️ *Counterguard* reflects ${r} damage back!`);
  }
  if (pm.regenFlat > 0 && (player.stats?.hp ?? 0) > 0) {
    let max = player.stats.maxHp || 100; try { max = require('../utils/GearSystem').effectiveMaxHp(player); } catch (e) {}
    const before = player.stats.hp; player.stats.hp = Math.min(max, before + pm.regenFlat);
    if (player.stats.hp > before) lines.push(`🌿 Passive regen +${player.stats.hp - before} HP`);
  }
  return lines;
}

function lifeSteal(player, dmg) {
  let pls = 0; try { pls = require('../utils/ClassPower').passiveMultipliers(player).lifesteal || 0; } catch (e) {}
  let tls = 0; try { for (const v of Object.values(player.tempBuffs || {})) if (v && v.stat === 'lifesteal' && (v.duration || 0) > 0) tls += Number(v.amount) || 0; } catch (e) {} // Fix (10-26): lifesteal BUFFS count in raids
  const ls = Math.min(100, (player.stats?.lifesteal || 0) + pls + tls) / 100;
  return ls > 0 ? Math.floor(dmg * ls) : 0;
}

// ── Resolve a gate code → gate + keyData ─────────────────────────
// Batch-47: gates used to live ONLY in GateManager.activeGates (memory), so
// ANY restart wiped every running raid — parties at the boss floor came
// back to a reset/fresh gate ("gate was cleared"). Persist a live snapshot
// in db.activeGates on every mutation; resolveCode revives from it.
function saveGateState(db, gate) {
  if (!db || !gate || !gate.id) return;
  try {
    if (!db.activeGates) db.activeGates = {};
    db.activeGates[gate.id] = gate; // live ref — serialised at save time
  } catch (e) {}
}

// Push #96h-z20: is the key a dungeon GC is holding still a LIVE raid? A wiped / cleared / expired / vanished
// gate must never hold a GC hostage ("already has an active gate raid" after everyone died in a double dungeon).
function keyStillLive(key, db = null) {
  try {
    const k = String(key || '').toUpperCase(); if (!k) return false;
    const kd = GKM.getKey(k, db) || (db && db.gateKeys && db.gateKeys[k]) || null;
    if (!kd) return false;
    if (kd.claimed || kd.raidComplete || kd.expired || kd.burnedAt || (kd.expiresAt && Date.now() > kd.expiresAt)) return false;
    const g = GateManager.getGate(kd.gateId) || (db && db.activeGates && db.activeGates[kd.gateId]) || null;
    if (!g) return !!kd.raidStarted && Date.now() - (kd.raidStartedAt || kd.usedAt || kd.createdAt || 0) < 2 * 3600e3; // no snapshot: give a fresh raid 2 h
    if (g.cleared || g.broken) return false;
    const st = String((g.raid && g.raid.status) || '');
    if (g.raid && !/^(recruiting|active)$/.test(st)) return false;
    if (g.raid && st === 'active' && Date.now() - (g.raid.lastTurnAt || g.raid.startedAt || 0) > 3 * 3600e3) return false; // abandoned for 3 h
    // Push #96h-z21: every member dead (double-dungeon wipe that never got flagged) = the raid is over.
    if (g.raid && st === 'active' && Array.isArray(g.raid.members) && g.raid.members.length && g.raid.members.every(m => m && Number(m.hp) <= 0)) return false;
    return true;
  } catch (e) { return false; }
}
// Free a dungeon GC whose held key is dead. Returns true when it was released.
function releaseStaleGC(chatId, db) {
  try {
    const gc = GKM.getDungeonGC(chatId); if (!gc || !gc.activeKeyId) return false;
    if (keyStillLive(gc.activeKeyId, db)) return false;
    gc.activeKeyId = null; try { if (db && db.dungeonGCs && db.dungeonGCs[chatId]) db.dungeonGCs[chatId].activeKeyId = null; } catch (e) {}
    try { GKM.saveGCsToDb(db); } catch (e) {}
    return true;
  } catch (e) { return false; }
}

function resolveCode(code, db = null) {
  const key = String(code || '').toUpperCase().replace(/^--/, '').trim();
  if (!key || key.length !== 8) return { ok: false, error: 'Invalid gate code. Format: 8 characters (e.g. 2K7SN2N8).' };
  const keyData = GKM.getKey(key, db) || null;
  if (!keyData) return { ok: false, error: '❌ Gate code not found. Check the code and try again.' };
  if (keyData.claimed || keyData.raidComplete) return { ok: false, error: '❌ This gate key has already been cleared or claimed!' };
  if (keyData.expired || Date.now() > keyData.expiresAt) return { ok: false, error: '⚠️ This gate code has expired. The gate has collapsed.' };
  let gate = GateManager.getGate(keyData.gateId);
  // Batch-47: revive the PERSISTED raid first (keeps floor, monsters, boss
  // HP, members, treasure) — fresh rebuild only when no snapshot exists.
  if (!gate && db && db.activeGates && db.activeGates[keyData.gateId]) {
    const snap = db.activeGates[keyData.gateId];
    if (snap && !snap.cleared && !(snap.raid && snap.raid.status === 'done')) {
      gate = snap;
      GateManager.activeGates[gate.id] = gate;
      const _chats = [gate.chatId, keyData.dungeonChatId].filter(Boolean);
      for (const _c of _chats) {
        if (!GateManager.gatesByChat[_c]) GateManager.gatesByChat[_c] = [];
        if (!GateManager.gatesByChat[_c].includes(gate.id)) GateManager.gatesByChat[_c].push(gate.id);
      }
    } else {
      try { delete db.activeGates[keyData.gateId]; } catch (e) {}
    }
  }
  // FIX: reconstruct gate if missing (e.g., after restart) or broken prematurely but key still valid — fixes "no longer active" for valid keys
  if (!gate) {
    const rank = keyData.gateRank || 'C';
    const rd = GATE_RANKS[rank] || GATE_RANKS['E'];
    const totalFloors = Number(keyData.totalFloors) || GateManager.rollFloors(); // Push #97: 7–40 floors (kept from the key when known)
    const _terrainId = keyData.terrain || null; // Push #97: restored below once the theme is known
    try {
      const { MONSTER_DROPS } = require('../data/MonsterDrops');
      const pool = (MONSTER_DROPS[rank] && MONSTER_DROPS[rank].monsters) || (rank === 'SS' && MONSTER_DROPS['S'] ? MONSTER_DROPS['S'].monsters : MONSTER_DROPS['E'].monsters);
      const bossPool = (MONSTER_DROPS[rank] && MONSTER_DROPS[rank].bosses) || (rank === 'SS' && MONSTER_DROPS['S'] ? MONSTER_DROPS['S'].bosses : MONSTER_DROPS['E'].bosses);
      const _themed = GateManager.pickGateTheme(rank, bossPool); // Push #88t
      const bossData = _themed.boss;
      // Push #71: same bestiary/strength builder as spawnGate.
      const strengthPct = keyData.strengthPct || GateManager.rollGateStrength();
      const monsters = GateManager.buildGateMonsters(rank, totalFloors, strengthPct, bossData && bossData.name); // Push #88t: themed
      const bossHp = Math.floor(rd.bossHp * Math.max(0.6, strengthPct / 100));
      gate = {
        strengthPct, strengthLabel: GateManager.strengthLabel(strengthPct),
        id: keyData.gateId,
        chatId: keyData.spawnChatId || keyData.dungeonChatId || 'unknown@g.us',
        rank, rankData: rd,
        spawnTime: keyData.purchasedAt || Date.now(),
        breakTime: keyData.expiresAt || (Date.now()+ 7*24*60*60*1000),
        currency: rd.currency || 'nexus',
        isFree: false, isDisaster:false,
        owned: true, ownedBy: keyData.guildName || null,
        purchasedAt: keyData.purchasedAt,
        purchasePrice: Number(keyData.purchasePrice) || 0, manaPrice: Number(keyData.manaPrice) || 0,
        // z28: a rebuilt gate used to carry nexusLoot:0 / crystalLoot:0 → the whole raid paid NOTHING after a restart.
        ...(() => { const n = Number(keyData.nexusLoot) || 0, c = Number(keyData.crystalLoot) || 0; return (n > 0 || c > 0) ? { nexusLoot: n, crystalLoot: c } : GateManager.guaranteedLoot(rank); })(),
        cleared:false, broken:false, active:true,
        raiders: [], guildRaiders:[], externalRaiders:[], pendingApplicants:[],
        raidStarted:false, raidStartTime:null,
        currentFloor:0, totalFloors, terrain: _terrainId || (() => { try { return require('../data/Terrains').pickFor((bossData && GateManager.monsterFamily(bossData.name)) || null).id; } catch (e) { return null; } })(),
        monsters,
        boss: (() => { const _b = { name: bossData.name, baseName: bossData.baseName || bossData.name, family: _themed.theme || null, hp: bossHp, maxHp: bossHp, defeated:false, isBoss: true }; try { require('../utils/BeastClassKit').assign(_b, rank, { boss: true }); } catch (e) {} return _b; })(), theme: _themed.theme || null, // Push #103k: every boss has a class kit
        bossLoot: [],
        lootDistributed:false,
        monstersKilled:0, damageDealt:{},
        raid: null
      };
      GateManager.activeGates[gate.id] = gate;
      if (gate.chatId && gate.chatId.endsWith('@g.us')) {
        if (!GateManager.gatesByChat[gate.chatId]) GateManager.gatesByChat[gate.chatId]=[];
        if (!GateManager.gatesByChat[gate.chatId].includes(gate.id)) GateManager.gatesByChat[gate.chatId].push(gate.id);
      }
      if (keyData.dungeonChatId && keyData.dungeonChatId !== gate.chatId) {
        if (!GateManager.gatesByChat[keyData.dungeonChatId]) GateManager.gatesByChat[keyData.dungeonChatId]=[];
        if (!GateManager.gatesByChat[keyData.dungeonChatId].includes(gate.id)) GateManager.gatesByChat[keyData.dungeonChatId].push(gate.id);
      }
    } catch (e) {
      return { ok:false, error:'❌ This gate is no longer active. (Gate data lost — please contact admin)' };
    }
  }
  // FIX: if gate was marked broken but key still valid, revive it (fixes premature break)
  if (gate.broken && !gate.wiped && !gate.cleared && keyData && !keyData.expired && Date.now() < keyData.expiresAt && !keyData.raidComplete) {
    gate.broken = false;
    gate.active = true;
    gate.breakTime = keyData.expiresAt;
  }
  if (!gate || gate.cleared || gate.broken) return { ok: false, error: '❌ This gate is no longer active.' };
  return { ok: true, key, keyData, gate };
}

// ── Relationship of a sender to an owning guild ─────────────────
// Returns 'member' | 'affiliate' | 'outsider'. Outsiders raid solo.
function relationOf(sender, keyData, db) {
  const guildName = keyData ? keyData.guildName : null;
  if (keyData && keyData.isAffiliate) {
    if (GKM.normaliseJid(sender) === GKM.normaliseJid(keyData.ownedBy)) return 'affiliate';
    return 'outsider';
  }
  if (guildName) {
    if (GKM.isGuildMember(sender, guildName, db)) return 'member';
    const aff = GKM.getAffiliateData(sender, db);
    if (aff && aff.guildName === guildName) return 'affiliate';
    if (keyData && keyData.contracts && keyData.contracts[sender]) return 'affiliate';
    return 'outsider';
  }
  return 'outsider';
}

// ── Get / create the raid object on a gate ──────────────────────
// Crimson Empress: Authority / Imperial Conquest live for ONE raid instance —
// every stage of the same raid shares the id; a new raid (or a wipe/clear) starts fresh.
function raidInstanceId(gate) {
  if (!gate) return 'raid';
  const started = gate.raid && gate.raid.startedAt ? gate.raid.startedAt : (gate.raid && gate.raid.createdAt ? gate.raid.createdAt : '');
  return `${gate.id || gate.code || 'gate'}:${started}`;
}
function resetCrimsonRaid(db, gate) {
  try {
    const CE = require('../utils/CrimsonEmpressSystem');
    for (const m of (gate && gate.raid && gate.raid.members) || []) {
      const u = db?.users?.[m.id] || (typeof findUserByBare === 'function' ? findUserByBare(db, m.id) : null);
      if (u) CE.clearRaid(u);
    }
  } catch (e) {}
}
function raidOf(gate, key, keyData) {
  try { if (gate.raid && gate.raid.status === 'recruiting' && !gate.raid.startedAt && raidIsGhost(gate)) { expireGhostRaid(gate, null); gate.raid = null; } } catch (e) {} // Push #103a (BUG-093): a 6h-old party that never started is rebuilt fresh
  if (!gate.raid) {
    gate.raid = {
      key,
      mode: null,
      leader: null,
      status: 'recruiting', // recruiting | active | done
      members: [],          // [{ id, name, hp, maxHp, energy, maxEnergy, ready }]
      guildName: keyData ? keyData.guildName : null,
      isAffiliate: keyData ? !!keyData.isAffiliate : false,
      ownedBy: keyData ? keyData.ownedBy : null,
      startedAt: null,
      clearedAt: null,
      loot: null,
      createdAt: Date.now(), // Push #103a (BUG-093): recruiting raids that never start expire after RECRUIT_TTL_MS
    };
  }
  try { require('../utils/BotLane').claim(gate.raid); } catch (e) {} // Push #97: the raid belongs to the bot lane that opened it
  return gate.raid;
}

// ── Push #29: per-gate combat lock ───────────────────────────────────
// Serialises the multi-message battle flow: while one hunter's attack/skill/
// boss turn is playing out, every other attacking command waits instead of
// interleaving (which double-spent kills and scrambled HP). In-memory is
// correct here — single process, and a restart clears all locks anyway.
const _combatLocks = new Map(); // gateId -> { holder, name, ts }
const COMBAT_LOCK_MS = 90_000;  // stale-lock auto-expiry (belt + braces)
// Push #102: CHOOSE LOCK — a Pro hunter picking a move from the tap menu holds the floor (≤60s or "nil").
const _chooseLocks = new Map(); // gateId -> { holder, name, until }
const CHOOSE_LOCK_MS = 60e3;
function setChooseLock(gateId, holder, name, ms = CHOOSE_LOCK_MS) { _chooseLocks.set(gateId, { holder, name, until: Date.now() + ms }); }
function getChooseLock(gateId) { const c = _chooseLocks.get(gateId); if (!c) return null; if (c.until < Date.now()) { _chooseLocks.delete(gateId); return null; } return c; }
function clearChooseLock(gateId, holder = null) { const c = _chooseLocks.get(gateId); if (!c) return false; if (holder && GKM.normaliseJid(c.holder) !== GKM.normaliseJid(holder)) return false; _chooseLocks.delete(gateId); return true; }
function tryCombatLock(gateId, holder, name) {
  const now = Date.now();
  const _ch = getChooseLock(gateId);
  if (_ch && GKM.normaliseJid(_ch.holder) !== GKM.normaliseJid(holder)) return { ok: false, holderName: _ch.name || 'Another hunter', self: false, choosing: true, secondsLeft: Math.ceil((_ch.until - now) / 1000) };
  const cur = _combatLocks.get(gateId);
  // Push #68: the holder is blocked as well. The old self-exempt check let
  // the SAME hunter re-enter /attack (or /party boss) while their own
  // multi-message flow was still resolving — other hunters were locked out
  // but the actor could double-move.
  if (cur && now - cur.ts < COMBAT_LOCK_MS) {
    return { ok: false, holderName: cur.name || 'Another hunter', self: cur.holder === holder };
  }
  _combatLocks.set(gateId, { holder, name, ts: now });
  return { ok: true };
}
function releaseCombatLock(gateId) {
  try { _combatLocks.delete(gateId); } catch (e) {}
}

// ── Push #29: party wipe — collapse the gate, free the dungeon GC ────
// Push #30: the key stays consumed (single-use) — no retry on the same key.
// The party regroups with a fresh key; the GC itself is usable immediately.
function wipeGate(gate, key, keyData, chatId, db) {
  try { require('../utils/CombatReset').clearParty(db, [...(gate.raiders || []), ...((gate.raid && gate.raid.members) || [])]); } catch (e) {} // Push #92
  // Push #88: a WIPE salvages 10% (Push #88q, was half) of the accumulated floor treasure — and it
  // goes to the owning GUILD's treasury, never to any single hunter. (A single
  // death used to pay 50% to the fallen hunter; that is gone.)
  let salvage = null;
  try {
    const tr = gate.accumulatedTreasure || { nexus: 0, crystals: 0 };
    const half = { nexus: Math.floor((tr.nexus || 0) * 0.1), crystals: Math.floor((tr.crystals || 0) * 0.1) };
    if ((half.nexus > 0 || half.crystals > 0) && !gate._wipeSalvaged) {
      const guild = keyData?.guildName ? GKM.findGuild(db, keyData.guildName) : null;
      if (guild) {
        guild.totalRaids = (guild.totalRaids || 0) + 1; // Push #88: a wipe is still a raid attempted
        guild.raidsWiped = (guild.raidsWiped || 0) + 1;
        guild.treasury = (guild.treasury || 0) + half.nexus;
        guild.manaTreasury = (guild.manaTreasury || 0) + half.crystals;
        salvage = { ...half, dest: guild.name || keyData.guildName };
      }
      gate._wipeSalvaged = true;
    }
  } catch (e) {}
  try { for (const m of (gate.raid && gate.raid.members) || []) { const u = db?.users?.[m.id] || findUserByBare(db, m.id); if (u) { u.stats_history = u.stats_history || {}; u.stats_history.raidsWiped = (u.stats_history.raidsWiped || 0) + 1; } } } catch (e) {} // Push #96h-u
  try {
    if (gate.raid) { gate.raid.status = 'wiped'; gate.raid.clearedAt = Date.now(); gate.raid.endedAt = Date.now(); }
    resetCrimsonRaid(db, gate);
    gate.active = false; gate.broken = true; gate.wiped = true; gate.brokenAt = Date.now(); gate.doublePending = false; // Push #96h-z20: a wiped gate is DONE wherever a reference lingers
    if (db?.activeGates) delete db.activeGates[gate.id];
    try { delete GateManager.activeGates[gate.id]; } catch (e) {}
    try {
      const chats = [chatId, keyData?.dungeonChatId].filter(Boolean);
      for (const c of chats) {
        const arr = GateManager.gatesByChat?.[c];
        if (Array.isArray(arr)) GateManager.gatesByChat[c] = arr.filter(id => id !== gate.id);
      }
    } catch (e) {}
    const gc = GKM.getDungeonGC(chatId)
      || (keyData?.dungeonChatId ? GKM.getDungeonGC(keyData.dungeonChatId) : null);
    if (gc) { gc.activeKeyId = null; try { GKM.saveGCsToDb(db); } catch (e) {} }
    if (keyData) {
      keyData.raidStarted = false; keyData.raidComplete = true; keyData.wiped = true; // Push #96h-z20: single-use — a wiped key can't revive the gate
      try { if (db?.gateKeys?.[key]) { db.gateKeys[key].raidStarted = false; db.gateKeys[key].raidComplete = true; db.gateKeys[key].wiped = true; } } catch (e) {}
    }
  } catch (e) { console.error('wipeGate error:', e.message); }
  return [
    ``,
    `💀 *ALL HUNTERS WIPED!*`,
    `🚪 The gate collapses and the dungeon closes...`,
    ...(salvage ? [`🏰 *10% TREASURE SALVAGED → ${salvage.dest} Treasury:* +${salvage.nexus.toLocaleString()} 💠 | +${salvage.crystals.toLocaleString()} 💎`] : []),
    `✅ This dungeon GC is usable again — grab a fresh key for the next run!`,
  ];
}

// Push #82: one hunter, one raid. Scans every live gate for a raid that is
// still recruiting/active and already lists this sender (JID-tolerant).
// Push #103a (BUG-093): a party that was formed but never started (or an active raid nobody touched for a day)
// is a ghost — it must not hold its members hostage ("already in a gate raid") for ever. Live DB had a
// 'recruiting' raid from 8 Oct still blocking 6 hunters nine days later.
const RECRUIT_TTL_MS = 6 * 3600e3, IDLE_RAID_TTL_MS = 24 * 3600e3;
function raidIsGhost(g, now = Date.now()) {
  const r = g && g.raid; if (!r) return false;
  if (g.cleared || g.broken) return true;
  if (r.status === 'recruiting' && !r.startedAt) { const t = r.createdAt || g.purchasedAt || g.spawnTime || 0; return !!t && now - t > RECRUIT_TTL_MS; }
  if (r.status === 'active') { const t = r.lastTurnAt || r.startedAt || r.createdAt || 0; return !!t && now - t > IDLE_RAID_TTL_MS; }
  return false;
}
function expireGhostRaid(g, db) {
  const r = g && g.raid; if (!r) return false;
  r.status = 'expired'; r.endedAt = Date.now(); r.members = []; g.raiders = []; g.raidStarted = false;
  try { releaseCombatLock(g.id); } catch (e) {}
  try { saveGateState(db, g); } catch (e) {}
  return true;
}
function findOtherRaid(sender, gate) {
  const sNum = GKM.normaliseJid(sender);
  let all = {};
  try { all = GateManager.activeGates || {}; } catch (e) {}
  for (const g of Object.values(all)) {
    if (!g || g === gate || (gate && g.id === gate.id)) continue;
    const r = g.raid;
    if (!r || !Array.isArray(r.members) || r.status === 'done') continue;
    if (r.status !== 'recruiting' && r.status !== 'active') continue;
    if (raidIsGhost(g)) continue; // Push #103a (BUG-093)
    // Push #103k (BUG-151): a raid whose dungeon GC was suspended / unregistered (or whose key is no longer live) cannot hold anyone.
    try { if (r.chatId && !GKM.isDungeonGC(r.chatId)) continue; } catch (e) {}
    try { if ((g.code || g.keyCode) && !keyStillLive(g.code || g.keyCode)) continue; } catch (e) {}
    const hit = r.members.find(x => x.id === sender || (sNum && GKM.normaliseJid(x.id) === sNum));
    if (hit && (hit.hp === undefined || hit.hp > 0)) return g;
  }
  return null;
}
/** Push #103a (BUG-093): pull a hunter out of EVERY raid roster (used by /forceclear). Returns count. */
function evictFromAllRaids(sender, db) {
  const sNum = GKM.normaliseJid(sender); let n = 0;
  const all = new Map();
  // Include both live objects and persisted snapshots: after a restart, a red gate may exist only in db.activeGates.
  try { for (const [id, g] of Object.entries(GateManager.activeGates || {})) if (g) all.set(id, g); } catch (e) {}
  try { for (const [id, g] of Object.entries(db?.activeGates || {})) if (g && !all.has(id)) all.set(id, g); } catch (e) {}
  const same = (a) => a === sender || (!!sNum && GKM.normaliseJid(a) === sNum);
  for (const g of all.values()) {
    try {
      const r = g && g.raid; if (!r) continue;
      const before = (r.members || []).length + (g.raiders || []).length + (g.guildRaiders || []).length + (g.externalRaiders || []).length + (g.pendingApplicants || []).length + (r.pendingApplicants || []).length;
      if (Array.isArray(r.members)) r.members = r.members.filter(x => !same(x?.id));
      for (const k of ['raiders', 'guildRaiders', 'externalRaiders', 'pendingApplicants']) if (Array.isArray(g[k])) g[k] = g[k].filter(x => !same(typeof x === 'object' ? (x.id || x.jid) : x));
      if (Array.isArray(r.fallen)) r.fallen = r.fallen.filter(x => !same(x));
      if (Array.isArray(r.pendingApplicants)) r.pendingApplicants = r.pendingApplicants.filter(x => !same(typeof x === 'object' ? (x.id || x.jid) : x));
      const after = (r.members || []).length + (g.raiders || []).length + (g.guildRaiders || []).length + (g.externalRaiders || []).length + (g.pendingApplicants || []).length + (r.pendingApplicants || []).length;
      if (after !== before) {
        n++;
        if (same(r.leader)) r.leader = r.members?.[0]?.id || null;
        saveGateState(db, g);
      }
    } catch (e) {}
  }
  return n;
}
function otherRaidError(g) {
  const code = g.code || g.keyCode || g.id || '?';
  return `🚫 *You are already in another raid!*\n\n🚪 Gate: *${g.rank || '?'}-Rank* (${code})\nFinish it, die in it, or wait for it to end before joining a new one.`;
}

// ── Push #84: /guard ─────────────────────────────────────────────
// A living party member can declare a guard for a teammate. The NEXT
// monster/boss hit aimed at that teammate is redirected to the guardian and
// resolved normally against the GUARDIAN's stats — no damage reduction, no
// mitigation. If the guardian can't survive it, the guardian dies.
const GUARD_TTL_MS = 3 * 60 * 1000;
function setGuard(gate, guardianJid, targetJid) {
  const raid = gate && gate.raid;
  if (!raid) return { ok: false, error: 'No raid in progress here.' };
  if (raid.status !== 'active') return { ok: false, error: 'The raid has not started yet.' };
  const same = (a, b) => a === b || GKM.normaliseJid(a) === GKM.normaliseJid(b);
  const g = raid.members.find(m => same(m.id, guardianJid));
  if (!g) return { ok: false, error: 'You are not in this raid.' };
  if ((g.hp ?? 1) <= 0) return { ok: false, error: 'You are down — you cannot guard anyone.' };
  let target = null;
  if (targetJid) {
    target = raid.members.find(m => same(m.id, targetJid));
    if (!target) return { ok: false, error: 'That hunter is not in this raid.' };
    if (same(target.id, g.id)) return { ok: false, error: 'You cannot guard yourself.' };
  }
  raid.guards = raid.guards || {};
  // one active guard per guardian; clear any previous one
  for (const k of Object.keys(raid.guards)) if (same(raid.guards[k].by, g.id)) delete raid.guards[k];
  const key = target ? GKM.normaliseJid(target.id) : '*';
  raid.guards[key] = { by: g.id, byName: g.name, target: target ? target.id : null, at: Date.now(), expiresAt: Date.now() + GUARD_TTL_MS };
  return { ok: true, guardian: g, target };
}
// Returns { guardianJid, guardianName } if someone is guarding `victimJid`
// right now (specific guard wins over wildcard). Consumes the guard.
function takeGuard(gate, victimJid, db) {
  const raid = gate && gate.raid;
  if (!raid || !raid.guards) return null;
  const now = Date.now();
  const vk = GKM.normaliseJid(victimJid);
  for (const k of Object.keys(raid.guards)) if ((raid.guards[k].expiresAt || 0) < now) delete raid.guards[k];
  const pick = raid.guards[vk] || raid.guards['*'];
  if (!pick) return null;
  if (GKM.normaliseJid(pick.by) === vk) return null; // never redirect onto yourself
  const guardian = db && db.users && (db.users[pick.by] || Object.values(db.users).find(u => u && u.jid && GKM.normaliseJid(u.jid) === GKM.normaliseJid(pick.by)));
  const gm = raid.members.find(m => GKM.normaliseJid(m.id) === GKM.normaliseJid(pick.by));
  if (!guardian || !gm || (guardian.stats?.hp ?? 0) <= 0) { for (const k of Object.keys(raid.guards)) if (raid.guards[k] === pick) delete raid.guards[k]; return null; }
  // consume
  for (const k of Object.keys(raid.guards)) if (raid.guards[k] === pick) delete raid.guards[k];
  return { guardianJid: pick.by, guardianName: gm.name || guardian.name, guardian, member: gm };
}

// ── Push #88w: FALLEN HUNTERS ─────────────────────────────────────────
// A hunter cut down in a raid is recorded on the raid; they cannot walk back
// in through /gateraid <key> (guild affiliation) or /party join — only a
// Revive Token (/party revive) or a Healer's revive skill brings them back.
function markFallen(gate, jid) {
  try {
    if (!gate || !gate.raid || !jid) return;
    const n = GKM.normaliseJid(jid) || String(jid);
    if (!Array.isArray(gate.raid.fallen)) gate.raid.fallen = [];
    if (!gate.raid.fallen.includes(n)) gate.raid.fallen.push(n);
    succeedLeader(gate, jid); // Push #96d: next on the list leads
  } catch (e) {}
}
function isFallen(gate, jid) {
  try { const n = GKM.normaliseJid(jid) || String(jid); return !!(gate && gate.raid && Array.isArray(gate.raid.fallen) && gate.raid.fallen.includes(n)); } catch (e) { return false; }
}
function clearFallen(gate, jid) {
  try { const n = GKM.normaliseJid(jid) || String(jid); if (gate && gate.raid && Array.isArray(gate.raid.fallen)) gate.raid.fallen = gate.raid.fallen.filter(x => x !== n); } catch (e) {}
}
const FALLEN_TEXT = 'You FELL in this raid. Only a Revive Token (/party revive) or a Healer\'s revive can bring you back.';
// Bring a fallen hunter back into the party (revive token / healer revive).
function reviveFallen(gate, jid, db, hpPct = 50) {
  const u = db && db.users ? (db.users[jid] || Object.values(db.users).find(x => x && x.jid && GKM.normaliseJid(x.jid) === GKM.normaliseJid(jid))) : null;
  if (!u || !u.stats) return null;
  let max = u.stats.maxHp || 100; try { max = require('../utils/GearSystem').effectiveMaxHp(u); } catch (e) {}
  u.stats.hp = Math.max(1, Math.floor(max * hpPct / 100));
  u.statusEffects = [];
  clearFallen(gate, jid);
  const m = ensureMember(gate, jid, db);
  if (m) { m.hp = u.stats.hp; m.ready = true; }
  gate.raiders = gate.raiders || []; if (!gate.raiders.includes(jid)) gate.raiders.push(jid);
  return { player: u, member: m, hp: u.stats.hp, max };
}
function ensureMember(gate, sender, db) {
  const player = db.users?.[sender];
  const raid = gate.raid;
  // Push #92: a FALLEN hunter can never be re-seated by any path (affiliate
  // hire, key re-use, roster self-heal). Only reviveFallen() clears the flag first.
  if (isFallen(gate, sender)) return null;
  // Push #29: JID-tolerant match (LID/PN/device flips) + self-heal stored id.
  const sNum = GKM.normaliseJid(sender);
  let m = raid.members.find(x => x.id === sender)
    || raid.members.find(x => sNum && GKM.normaliseJid(x.id) === sNum);
  if (m && m.id !== sender) { m.id = sender; if (player?.name) m.name = player.name; }
  if (!m) {
    m = {
      id: sender,
      name: (player && player.name) || sender.split('@')[0],
      maxHp: (() => { try { return require('../utils/GearSystem').effectiveMaxHp(player); } catch (e) { return player?.stats?.maxHp || 100; } })(), // Push #87: gear HP shows in the raid roster
      hp: (player?.stats?.hp ?? (player?.stats?.maxHp || 100)),
      energy: (player?.stats?.energy ?? (player?.stats?.maxEnergy || 100)),
      maxEnergy: (player?.stats?.maxEnergy || 100),
      ready: false,
    };
    raid.members.push(m);
    try { if (player) { player.stats_history = player.stats_history || {}; player.stats_history.raidsEntered = (player.stats_history.raidsEntered || 0) + 1; } } catch (e) {} // Push #96h-u: profile raid record
  }
  return m;
}

// ── ENTRY ───────────────────────────────────────────────────────
function enter(sender, name, key, keyData, gate, db) {
  { try { const _eb = require('../utils/EventSystem').blocksRaids(db, db?.users?.[sender]); if (_eb) return { ok: false, error: _eb }; } catch (e) {} } // Push #96h-h
  const raid = raidOf(gate, key, keyData);
  { const sr = sealedReason(gate); const _in = (raid.members || []).some(m => m.id === sender || GKM.normaliseJid(m.id) === GKM.normaliseJid(sender)); if (sr && !_in) return { ok: false, error: sr }; } // Push #96d
  { const other = findOtherRaid(sender, gate); if (other) return { ok: false, error: otherRaidError(other) }; }
  { try { const _b = require('../utils/Engagement').whereBusy(db, sender, db?.users?.[sender], { ignore: ['gate'] }); if (_b) return { ok: false, error: _b.text }; } catch (e) {} } // Push #97: no instance/labyrinth/duel hunters in raids
  // Push #30: single-use keys — fresh entry on a consumed key is refused.
  // (Members re-running enter on their own live raid pass straight through.)
  const _alreadyIn = (raid.members || []).some(m =>
    m.id === sender || GKM.normaliseJid(m.id) === GKM.normaliseJid(sender));
  const rel = relationOf(sender, keyData, db);
  // Push #96h-f: a guild MEMBER or AFFILIATE (incl. one hired AFTER the raid began) walks
  // straight into the guild's live party — the consumed-key rule only stops outsiders
  // from re-opening a spent key.
  const _liveGuildRaid = rel !== 'outsider' && raid.leader && raid.status !== 'done';
  if (!_alreadyIn && keyData?.consumed && !_liveGuildRaid) {
    return { ok: false, error: '🔥 *This key is already consumed!*\n\nSingle-use: each key opens exactly one party. Buy a fresh gate for another run.' };
  }
  // Burn it now — committed from this point on (covers solo + /gateraid enter).
  const _firstUse=!keyData.consumed;
  try { keyData.consumed = true; if (db?.gateKeys?.[key]) db.gateKeys[key].consumed = true; } catch (e) {}
  if(_firstUse){try{require('../utils/GuildKeys').recordUse(db,keyData,sender,gate,gate?.raid?.chatId||gate?.chatId||keyData.dungeonChatId);}catch(e){}}

  // No-guild hunter (not a member of the owning guild, not an affiliate) → instant SOLO raid.
  if (rel === 'outsider') {
    raid.mode = 'solo';
    raid.leader = sender;
    raid.status = 'active'; raid.lastTurnAt = Date.now(); // Push #88q
    var _ssSolo = maybeWarpToSSGate(gate, keyData, db); // 12-02: weekly SS warp
    try { ensureMonsters(gate); } catch (e) {} // Push #103k-d
    gate.raidStarted = true;
    raid.startedAt = Date.now();
    try { require('../utils/CombatReset').clearParty(db, [sender]); } catch (e) {} // Push #92: fresh battle state
    // Single-use: solo raids launch instantly, so the key is consumed here
    try {
      keyData.used = true; keyData.raidStarted = true;
      if (db?.gateKeys?.[key]) { db.gateKeys[key].used = true; db.gateKeys[key].raidStarted = true; }
    } catch(e){}
    raid.members = [];
    ensureMember(gate, sender, db);
    gate.raiders = gate.raiders || [];
    if (!gate.raiders.includes(sender)) gate.raiders.push(sender);
    // Push #80: solo raids are calibrated too (they never were → monsters
    // ignored the hunter's strength and the severity label was a stale roll).
    try { calibrateToParty(gate, raid, db); } catch (e) { console.error('calibrateToParty(solo):', e.message); }
    return { ok: true, mode: 'solo', raid, rel, ssNote: _ssSolo || null };
  }

  // Push #88w: a fallen hunter cannot re-enter an ACTIVE raid via affiliation.
  if (raid.status === 'active' && isFallen(gate, sender)) return { ok: false, error: FALLEN_TEXT };
  // member / affiliate → open a party (creator = leader)
  if (!raid.leader || raid.status === 'done') {
    raid.mode = 'party';
    raid.status = 'recruiting';
    raid.leader = sender;
    raid.members = [];
    raid.fallen = [];
  }
  const _wasIn = (raid.members || []).some(m => m.id === sender || GKM.normaliseJid(m.id) === GKM.normaliseJid(sender));
  const m = ensureMember(gate, sender, db);
  gate.raiders = gate.raiders || [];
  if (!gate.raiders.includes(sender)) gate.raiders.push(sender);
  // Push #96h-f: joined a raid that is ALREADY running (late member / freshly hired affiliate):
  // seated as ready, raid is re-calibrated to the new party, and the caller is told.
  let lateJoin = false;
  if (!_wasIn && raid.status === 'active' && m) {
    m.ready = true; lateJoin = true;
    try { require('../utils/CombatReset').clearParty(db, [sender]); } catch (e) {}
    try { gate.calibrated = null; calibrateToParty(gate, raid, db); applyMonsterScaling(gate); } catch (e) {}
  }
  return { ok: true, mode: 'party', raid, rel, lateJoin };
}

function join(sender, name, gate, db) {
  { try { const _eb = require('../utils/EventSystem').blocksRaids(db, db?.users?.[sender]); if (_eb) return { ok: false, error: _eb }; } catch (e) {} } // Push #96h-h
  const raid = gate.raid;
  if (!raid) return { ok: false, error: 'No gate raid in progress.' };
  { const sr = sealedReason(gate); if (sr) return { ok: false, error: sr }; } // Push #96d
  if (isFallen(gate, sender)) return { ok: false, error: FALLEN_TEXT }; // Push #88w
  if (raid.status !== 'recruiting') return { ok: false, error: 'The raid has already started.' };
  if (raid.members.length >= MAX_PARTY) return { ok: false, error: `Party is full! (${MAX_PARTY} max)` };
  { const other = findOtherRaid(sender, gate); if (other) return { ok: false, error: otherRaidError(other) }; }
  { try { const _b = require('../utils/Engagement').whereBusy(db, sender, db?.users?.[sender], { ignore: ['gate'] }); if (_b) return { ok: false, error: _b.text }; } catch (e) {} } // Push #97: no instance/labyrinth/duel hunters in raids

  ensureMember(gate, sender, db);
  return { ok: true, raid };
}

function ready(sender, gate) {
  const raid = gate.raid;
  if (!raid) return { ok: false, error: 'No gate raid in progress.' };
  const m = raid.members.find(x => x.id === sender);
  if (!m) return { ok: false, error: 'You are not in this raid.' };
  m.ready = true;
  const allReadied = raid.members.length > 0 && raid.members.every(x => x.ready);
  return { ok: true, allReadied };
}

function start(sender, keyData, gate, db) {
  const raid = gate.raid;
  if (!raid) return { ok: false, error: 'No gate raid in progress.' };
  if (raid.status !== 'recruiting') return { ok: false, error: 'The raid has already started.' };
  if (raid.leader !== sender) return { ok: false, error: 'Only the party leader can start the raid.' };
  if (raid.members.length === 0) return { ok: false, error: 'The party is empty.' };
  if (!raid.members.every(x => x.ready)) return { ok: false, error: 'All members must run /party ready before you can start.' };

  raid.status = 'active'; raid.lastTurnAt = Date.now(); // Push #88q
  raid.startedAt = Date.now();
  gate.raidStarted = true;
  const _ssParty = maybeWarpToSSGate(gate, keyData, db); // 12-02: weekly SS warp — monsters built for SS
  try { ensureMonsters(gate); } catch (e) { console.error('ensureMonsters:', e.message); } // Push #103k-d: roll the beasts now
  try { require('../utils/CombatReset').clearParty(db, raid.members); } catch (e) {} // Push #92: no statuses/buffs/recoil carry in
  // Push #74: monster SEVERITY is calibrated to the party, not random.
  try { calibrateToParty(gate, raid, db); } catch (e) { console.error('calibrateToParty:', e.message); }
  // Single-use: launching the raid consumes the key (no second runs)
  try {
    keyData.used = true; keyData.raidStarted = true;
    if (db?.gateKeys?.[keyData.key]) { db.gateKeys[keyData.key].used = true; db.gateKeys[keyData.key].raidStarted = true; }
  } catch(e){}
  gate.raidStartTime = Date.now();
  gate.currentFloor = 1;
  gate.raiders = gate.raiders || [];
  raid.members.forEach(m => { if (!gate.raiders.includes(m.id)) gate.raiders.push(m.id); });
  // Push #96d: hidden rolls — the gate may EVOLVE into a Red Gate (sealed: nobody enters or
  // leaves), may hide a second dungeon behind its boss, and a stronger beast may leak in.
  const notes = [];
  if (typeof _ssParty !== 'undefined' && _ssParty) notes.push(_ssParty); // SS tear-open first
  try { const T = require('../data/Terrains'); if (!gate.terrain) gate.terrain = T.pickFor(gate.theme || null).id; const _tt = T.entryText(gate.terrain, gate.monsters, GateManager.monsterFamily); if (_tt) notes.push(_tt); } catch (e) {} // Push #97: terrain stated at entry
  // 10-30 (owner): UNDERSTAFFED PARTY (<3 raiders) — 90%: the gate turns RED, hides a DOUBLE dungeon, THREE
  // leaks are planted and every beast is silently ×4 (+300%). Nothing in chat says why; the System warned them.
  const _crew = (raid.members || []).length;
  if (_crew < UNDERSTAFF_MIN && !gate.isDouble && Math.random() < UNDERSTAFF_CHANCE) { gate.understaffed = true; gate.silentBuff = UNDERSTAFF_MULT; }
  if (!gate.isDouble) {
    if (gate.understaffed || Math.random() < RED_GATE_CHANCE) {
      gate.redGate = true; notes.push(RED_GATE_TEXT);
      // Push #96h: a Red Gate runs 10 floors DEEPER — extra floors are built from the same pool/theme.
      try {
        const _redExtra = rollRedExtra(); // Push #97: 1–30 extra floors
        const extra = GateManager.buildGateMonsters(gate.rank, (gate.totalFloors || 5) + _redExtra, gate.preRollStrengthPct || gate.strengthPct || 100, gate.boss && gate.boss.name) || [];
        const oldTop = gate.totalFloors || 5; const newTop = oldTop + _redExtra;
        gate.monsters = (gate.monsters || []).filter(m => m && !m.elite);               // old elite guards go
        for (const m of extra) if (m.floor > oldTop) gate.monsters.push(m);           // new floors + new elite guards on the new boss floor
        gate.totalFloors = newTop;
        gate.monsters = GateManager.orderFloors(gate.monsters);
        notes.push(`🟥 The red light stretches the gate — *${_redExtra} extra floor${_redExtra === 1 ? '' : 's'}* (${newTop} in total).`);
      } catch (e) {}
    }
    if (gate.understaffed || Math.random() < DOUBLE_DUNGEON_CHANCE) gate.doubleRoll = true; // revealed only when the boss falls
  }
  try { const leak = leakMonster(gate, gate.understaffed ? { force: true, count: UNDERSTAFF_LEAKS } : {}); if (leak) notes.push(leak); } catch (e) {}
  if (gate.understaffed) { try { applyMonsterScaling(gate); } catch (e) {} } // re-scale now that silentBuff is set
  return { ok: true, raid, notes };
}

// ── Push #96d: RED GATES · DOUBLE DUNGEONS · LEAKS · LEADER SUCCESSION ──────
const RED_GATE_EXTRA_FLOORS = 10; // Push #96h (legacy constant) · Push #97: a Red Gate now adds 1–30 extra floors (rollRedExtra)
function rollRedExtra() { const r = Math.random(); return r < 0.5 ? 1 + Math.floor(Math.random() * 10) : r < 0.85 ? 11 + Math.floor(Math.random() * 10) : 21 + Math.floor(Math.random() * 10); }
const RED_GATE_CHANCE = 0.06; // Push #96h-m: −60% (was 0.15)
// 10-30 (owner): understaffed-party penalty.
const UNDERSTAFF_MIN = 3, UNDERSTAFF_CHANCE = 0.90, UNDERSTAFF_LEAKS = 3, UNDERSTAFF_MULT = 4; // ×4 = +300%
// Varied System-style warnings shown on the FIRST /party start with fewer than 3 raiders (the second start goes ahead).
const UNDERSTAFF_WARNINGS = [
  (n) => `⚠️ *[SYSTEM]* Scan complete. Party size: *${n}*. Recommended: *3+*.\nThe gate's pressure is not tuned for so few hunters. Are you sure you wish to proceed?\n\nRun */party start* again to enter anyway.`,
  (n) => `🩸 *[SYSTEM]* Your party is not fully prepared — only *${n}* hunter${n === 1 ? '' : 's'} stand${n === 1 ? 's' : ''} before the gate.\nHunters have gone missing in understaffed breaches. Proceed?\n\n*/party start* once more to confirm.`,
  (n) => `📡 *[SYSTEM]* Notice: entering a gate with fewer than *3* hunters is… *inadvisable*.\nThe Association will not be held responsible for what the gate does to a party of *${n}*.\n\nType */party start* again if you insist.`,
  (n) => `🕯️ *[SYSTEM]* Readiness check failed: *${n}/3* minimum crew.\nSomething on the other side has noticed how few of you there are. Still going in?\n\n*/party start* again to confirm.`,
  (n) => `☠️ *[SYSTEM]* Hunter, your party of *${n}* is thin. Gates feed on thin parties.\nAre you certain this is a fight you want? *3 or more* is the safe number.\n\nRepeat */party start* to proceed regardless.`,
];
function understaffWarning(n) { return UNDERSTAFF_WARNINGS[Math.floor(Math.random() * UNDERSTAFF_WARNINGS.length)](Number(n) || 0); }
// Returns a warning text when the leader must confirm first (and arms the confirmation for 3 minutes); null = go ahead.
function understaffGate(raid) {
  if (!raid || (raid.members || []).length >= UNDERSTAFF_MIN) return null;
  const now = Date.now();
  if (raid.understaffWarnedAt && now - raid.understaffWarnedAt < 3 * 60 * 1000) return null;
  raid.understaffWarnedAt = now;
  return understaffWarning((raid.members || []).length);
}
const DOUBLE_DUNGEON_CHANCE = 0.05;
const LEAK_CHANCE = 0.05; // Push #97: much rarer (was 0.17)
const RED_GATE_TEXT = '🟥 *THE GATE TURNS RED!* The entrance seals behind you — *nobody can enter or leave* this raid until the gate is cleared or the party falls.';
const RANK_ORDER = ['E', 'D', 'C', 'B', 'A', 'S'];
// Null when the raid is open; otherwise the reason entry/exit is refused.
function sealedReason(gate) {
  if (!gate || !gate.raid || gate.raid.status !== 'active') return null;
  if (gate.isDouble) return '🚫 *DOUBLE DUNGEON* — the second gate is sealed: nobody can join, leave or flee until it is cleared.';
  if (gate.redGate) return '🟥 *RED GATE* — the entrance is sealed: nobody can enter or leave until the gate is cleared.';
  return null;
}
// ── Owner (12-02): SS GATES — the sealed rift. ─────────────────────────────
// One ordinary S-rank gate per dungeon GC per ISO week WARPS into a full SS
// gate the moment its party/solo raid launches. SS monsters are exactly 50%
// stronger than the S beasts they replace (stats ×1.5, and the SS gate rank in
// GateManager doubles the monsterRange / boss pool). The roll is per party
// launch — at most ONE S gate per GC per week tears open. Not on the spawn
// table, not buyable, not predictable.
const SS_WARP_X = 1.5;
const SS_WARP_TEXT = '🟣 *THE GATE TEARS OPEN.*\nThe air splits — the dungeon rewrites itself mid-launch. What sat sealed behind the S-rank light breaks loose as an *SS-RANK GATE*.\nMonsters are exactly *50% stronger*. The Association will hear of this.';
function isoWeekKey(ts = Date.now()) {
  const d = new Date(ts); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); // nearest Thursday
  const week1 = new Date(d.getFullYear(), 0, 4);
  return `${d.getFullYear()}-W${String(1 + Math.round(((d - week1) / 86400000 - 3 + ((week1.getDay() + 6) % 7)) / 7)).padStart(2, '0')}`;
}
function ssWarpMeta(db, chatId) {
  if (!db || !chatId) return null;
  try { db.gateSpawnMeta = db.gateSpawnMeta || {}; const m = db.gateSpawnMeta[chatId] = db.gateSpawnMeta[chatId] || {}; return m; } catch (e) { return null; }
}
// Warps an S gate into SS exactly once per GC per ISO week. Returns the announce
// text, or null when no warp happens. Safe to call in solo & party launches —
// gate.ssWarped makes it idempotent per gate, the meta map caps it weekly.
function maybeWarpToSSGate(gate, keyData, db) {
  if (!gate || gate.ssWarped || String(gate.rank || '').toUpperCase() !== 'S') return null;
  const chatId = (keyData && (keyData.dungeonChatId || keyData.spawnChatId)) || gate.chatId || null;
  const meta = ssWarpMeta(db, chatId);
  const week = isoWeekKey();
  if (meta && meta.ssWarpWeek === week) return null; // already tore open one S gate this week in this GC
  // The weekly roll — an S gate that gets launched this week in a GC with no SS break yet tears open.
  if (meta) meta.ssWarpWeek = week;
  gate.rank = 'SS'; gate.ssWarped = true;
  gate.rankData = GATE_RANKS['SS'] || gate.rankData;
  const x = SS_WARP_X;
  try {
    for (const m of gate.monsters || []) {
      if (m._base) { m._base.hp = Math.max(1, Math.floor(m._base.hp * x)); m._base.atk = Math.max(1, Math.floor(m._base.atk * x)); m._base.def = Math.max(0, Math.floor(m._base.def * x)); if (m._base.speed) m._base.speed = Math.max(1, Math.round(m._base.speed * x)); }
      if (Number.isFinite(m.maxHp)) m.maxHp = Math.floor(m.maxHp * x);
      if (Number.isFinite(m.hp)) m.hp = m.maxHp || m.hp * x | 0;
      if (Number.isFinite(m.atk)) m.atk = Math.floor(m.atk * x);
      if (Number.isFinite(m.def)) m.def = Math.floor(m.def * x);
      if (Number.isFinite(m.speed)) m.speed = Math.max(1, Math.round(m.speed * x));
    }
    if (gate.boss) {
      if (gate.boss._base) { gate.boss._base.hp = Math.floor(gate.boss._base.hp * x); gate.boss._base.atk = Math.max(1, Math.floor((gate.boss._base.atk || 1) * x)); gate.boss._base.def = Math.max(0, Math.floor((gate.boss._base.def || 0) * x)); if (gate.boss._base.speed) gate.boss._base.speed = Math.round(gate.boss._base.speed * x); }
      if (Number.isFinite(gate.boss.maxHp)) { gate.boss.maxHp = Math.floor(gate.boss.maxHp * x); gate.boss.hp = gate.boss.maxHp; }
      if (Number.isFinite(gate.boss.hp) && Number.isFinite(gate.boss.maxHp)) gate.boss.hp = gate.boss.maxHp;
      if (Number.isFinite(gate.boss.atk)) gate.boss.atk = Math.floor(gate.boss.atk * x);
      if (Number.isFinite(gate.boss.def)) gate.boss.def = Math.floor(gate.boss.def * x);
    }
    // If monsters haven't been built yet (monstersPending) ensureMonsters() will build
    // them from the SS tables — nothing more to do.
    if (!gate.monstersPending && Array.isArray(gate.monsters) && gate.monsters.length) { try { applyMonsterScaling(gate); } catch (e) {} }
  } catch (e) { console.error('maybeWarpToSSGate scale:', e.message); }
  return SS_WARP_TEXT;
}

// Push #97: LEAKS are SILENT. A leaked beast walks the floor wearing the body of a native monster (its real
// name, its real HP) — nothing in chat says "leak". The moment it SURVIVES or EVADES a hunter's strike it
// MORPHS: "the beast morphs into an A-Rank leak" — new name, full leak HP/ATK/DEF. Most leaks (85%) slip the
// first strike; a strike that would kill the disguised body outright still kills it (truly overwhelming
// damage ends a leak before it wakes). Leaks are rare (5% · a second 30% of those · a third 10%); a RED GATE
// always carries at least one.
const LEAK_EVADE = 0.85;
const LEAK_MORE = [0.30, 0.10];
function leakMonster(gate, opts = {}) {
  if (!gate || !Array.isArray(gate.monsters) || !gate.monsters.length) return null;
  const idx = RANK_ORDER.indexOf(String(gate.rank || 'E').toUpperCase());
  if (idx < 0 || idx >= RANK_ORDER.length - 1) return null; // S has nothing above it
  const force = !!(opts.force || gate.redGate);
  if (!force && Math.random() >= LEAK_CHANCE) return null;
  let planted = 0;
  const plantOne = () => {
    const fromRank = RANK_ORDER[idx + 1 + Math.floor(Math.random() * (RANK_ORDER.length - 1 - idx))];
    const pool = GateManager.buildGateMonsters(fromRank, 1, gate.strengthPct || 100, null) || [];
    const leaked = pool.find(m => m && !m.elite) || pool[0];
    if (!leaked) return false;
    const slots = gate.monsters.map((m, i) => (m && !m.defeated && !m.elite && !m.leakSleeper && !m.leaked && m.floor !== gate.totalFloors ? i : -1)).filter(i => i >= 0);
    if (!slots.length) return false;
    const i = slots[Math.floor(Math.random() * slots.length)];
    const host = gate.monsters[i];
    host.leakSleeper = true;
    host.leakForm = { name: leaked.name, role: leaked.role, tier: leaked.tier, skills: leaked.skills || [], family: leaked.family, maxHp: leaked.maxHp, atk: leaked.atk, def: leaked.def, speed: leaked.speed, fromRank };
    gate.leakedMonsters = gate.leakedMonsters || [];
    gate.leakedMonsters.push({ host: host.name, floor: host.floor, fromRank, revealed: false });
    planted++; return true;
  };
  plantOne();
  if (opts.count > 1) { for (let k = 1; k < opts.count; k++) plantOne(); } // 10-30: understaffed parties get a fixed number of leaks
  else for (const p of LEAK_MORE) { if (Math.random() < p) plantOne(); else break; }
  return planted ? null : null; // silent — nothing is announced at raid start
}
// Called with the hunter's strike result BEFORE damage is applied. Returns null (not a sleeper / nothing
// happens), { evaded: true } (strike whiffs, beast morphs now), { killed: true } (overwhelming — dies as the
// native beast) or { morphAfter: true } (takes the hit, then morphs).
function leakReveal(gate, mon, result) {
  if (!mon || !mon.leakSleeper || mon.leaked || mon.defeated) return null;
  if (result && (result.missed || result.blocked)) return null;
  if (Math.random() < LEAK_EVADE) return { evaded: true };
  const dmg = Number(result && result.damage) || 0;
  if (dmg >= (Number(mon.hp) || 0)) return { killed: true };
  return { morphAfter: true };
}
// The disguised beast becomes the leak: new name, leak base stats, full HP, scaled like every other beast.
function morphLeak(gate, mon) {
  if (!mon || !mon.leakForm || mon.leaked) return null;
  const f = mon.leakForm; const was = mon.name;
  mon.leaked = true; mon.leakedFrom = f.fromRank; mon.leakSleeper = false;
  mon.name = `${f.name} (${f.fromRank}-Rank leak)`; mon.role = f.role || mon.role; mon.tier = f.tier || mon.tier; mon.family = f.family || mon.family;
  mon.skills = Array.isArray(f.skills) && f.skills.length ? f.skills : mon.skills;
  mon._base = { hp: f.maxHp || mon.maxHp || 10, atk: f.atk || mon.atk || 5, def: f.def || 0, speed: f.speed || 10 };
  mon.maxHp = mon.hp = mon._base.hp; // full → applyMonsterScaling keeps it full
  try { applyMonsterScaling(gate); } catch (e) {}
  try { const r = (gate.leakedMonsters || []).find(x => x && x.host === was && x.floor === mon.floor && !x.revealed); if (r) { r.revealed = true; r.name = mon.name; } } catch (e) {}
  gate.leakedMonster = { name: mon.name, floor: mon.floor, fromRank: f.fromRank };
  return `🩸 *${was}* shudders… its body tears open — *the beast morphs into a ${f.fromRank}-Rank LEAK!*\n👹 *${mon.name}* — ❤️ ${mon.hp.toLocaleString()} HP · far stronger than anything native to this gate.`;
}
// When the leader falls, the next hunter on the party list takes the crown.
function succeedLeader(gate, fallenJid) {
  try {
    const raid = gate && gate.raid; if (!raid || !raid.leader) return null;
    const n = GKM.normaliseJid(fallenJid) || String(fallenJid);
    if (raid.leader !== fallenJid && GKM.normaliseJid(raid.leader) !== n) return null;
    const next = (raid.members || []).find(m => m && m.id !== fallenJid && GKM.normaliseJid(m.id) !== n && (m.hp == null || m.hp > 0));
    if (!next) return null;
    raid.leader = next.id; raid.leaderSucceededAt = Date.now();
    raid._leaderNotice = `👑 *${next.name}* takes command of the party — the leader has fallen.`;
    return next;
  } catch (e) { return null; }
}
function takeLeaderNotice(gate) { const n = gate && gate.raid && gate.raid._leaderNotice; if (n) gate.raid._leaderNotice = null; return n || null; }
// The boss fell on a gate that rolled a double dungeon → the raid is paused for the leader's choice.
function doublePending(gate) { return !!(gate && gate.doubleRoll && !gate.isDouble && gate.doublePending); }
// Evolve the cleared gate IN PLACE into a hidden-rank B/A/S second dungeon.
function evolveDouble(gate, db) {
  if (!gate || !gate.raid) return { ok: false, error: 'No raid.' };
  if (!gate.doublePending) return { ok: false, error: 'No second gate is waiting.' };
  const rank = ['B', 'A', 'S'][Math.floor(Math.random() * 3)];
  const rd = GATE_RANKS[rank];
  const floors = GateManager.rollFloors(); // Push #97
  let bossName = 'Gate Warden', bossData = null, themed = null;
  try {
    const { MONSTER_DROPS } = require('../data/MonsterDrops');
    const bossPool = (MONSTER_DROPS[rank] && MONSTER_DROPS[rank].bosses) || (rank === 'SS' && MONSTER_DROPS['S'] ? MONSTER_DROPS['S'].bosses : []);
    themed = GateManager.pickGateTheme(rank, bossPool); bossData = themed.boss; bossName = bossData.name;
  } catch (e) {}
  const strengthPct = GateManager.rollGateStrength();
  const monsters = GateManager.buildGateMonsters(rank, floors, strengthPct, bossName);
  const bossHp = Math.floor(rd.bossHp * Math.max(0.6, strengthPct / 100));
  const prevRank = gate.rank;
  // Mining is already included in crystalLoot AND paid with the first gate.
  // Doubling that total here re-awards the first gate's mined stones in the
  // second dungeon. Only the unmined base reward carries over.
  const unminedCrystals = Math.max(0, (Number(gate.crystalLoot) || 100) - Math.max(0, Number(gate.minedCrystals) || 0));
  Object.assign(gate, {
    rank, rankData: rd, hiddenRank: true, isDouble: true, doublePending: false, doubleFrom: prevRank,
    strengthPct, strengthLabel: GateManager.strengthLabel(strengthPct),
    currentFloor: 1, totalFloors: floors, monsters, terrain: (() => { try { return require('../data/Terrains').pickFor((themed && themed.theme) || null).id; } catch (e) { return null; } })(),
    boss: (() => { const _b = { name: bossName, baseName: (bossData && bossData.baseName) || bossName, family: (themed && themed.theme) || null, hp: bossHp, maxHp: bossHp, defeated: false, isBoss: true }; try { require('../utils/BeastClassKit').assign(_b, rank, { boss: true }); } catch (e) {} return _b; })(), // Push #103k
    theme: (themed && themed.theme) || null,
    nexusLoot: Math.floor((gate.nexusLoot || 1000) * 2), crystalLoot: Math.floor(unminedCrystals * 2),
    minedCrystals: 0, mining: {}, // fresh floor attempts and mining accounting for the second dungeon
    accumulatedTreasure: { nexus: 0, crystals: 0 }, damageDealt: {}, monstersKilled: 0, calibrated: null, floorClearedAt: null, _wipeSalvaged: false,
    cleared: false, active: true, lootDistributed: false,
  });
  // Only the survivors go on — fallen hunters stay fallen; the sealed gate admits nobody.
  gate.raid.members = (gate.raid.members || []).filter(m => { const u = db && db.users && db.users[m.id]; return u ? (u.stats && u.stats.hp > 0) : (m.hp == null || m.hp > 0); });
  gate.raid.status = 'active'; gate.raid.lastTurnAt = Date.now(); gate.raid.doubleStartedAt = Date.now();
  try { require('../utils/CombatReset').clearParty(db, gate.raid.members); } catch (e) {}
  try { calibrateToParty(gate, gate.raid, db); } catch (e) {}
  try { applyMonsterScaling(gate); } catch (e) {}
  return { ok: true, rank, floors, survivors: gate.raid.members.length };
}
// Survivors of a cleared double dungeon each choose a Blessed or Cursed box (/box, any tier).
function grantDoubleBoxes(gate, db) {
  const out = [];
  for (const m of (gate.raid && gate.raid.members) || []) {
    const u = db && db.users && db.users[m.id]; if (!u || !(u.stats && u.stats.hp > 0)) continue;
    u.pendingBoxes = (Number(u.pendingBoxes) || 0) + 1; u.freeBoxes = (Number(u.freeBoxes) || 0) + 1;
    out.push(m.id);
  }
  return out;
}

// ── Push #74: party-calibrated severity ─────────────────────────
// The gate spawned with a random 60–100% strength before anyone joined. At
// raid start we know the party: total power vs the rank's expected power per
// hunter decides how hard the monsters hit and how much HP they carry.
//   ratio = partyPower / (expectedPowerForRank × members)
//   severity = clamp(0.70 … 1.60, 0.55 + ratio × 0.55)  → stronger parties
//   face stronger monsters, weak parties get a fair fight.
// LUCK: each member with an active Luck Potion / luck stat shaves severity
// (max −15% total). The result is shown on the raid-start card.
const RANK_EXPECTED_POWER = { E: 1500, D: 3500, C: 7000, B: 14000, A: 28000, S: 55000, SS: 82500 };
function partyLuck(raid, db) {
  let luck = 0;
  for (const m of raid.members || []) {
    const u = db && db.users ? db.users[m.id] : null;
    if (!u) continue;
    const lp = u.activeEffects && u.activeEffects.luckPotion;
    if (lp && lp.active && (!lp.expiresAt || lp.expiresAt > Date.now())) luck += 5;
    luck += Math.min(5, Number(u.stats && u.stats.luck || 0) / 10);
  }
  return Math.min(15, luck);
}
// Push #85: a hunter's REAL total stats (base + gear + weapon + title + pet
// + Last Gift), exactly what /stats displays. Used for calibration instead of
// the abstract "power" score, which under-counted gear and made monsters weak.
function totalStatsOf(u, jid) {
  const st = u.stats || {};
  let g = { hp: 0, atk: 0, def: 0, speed: 0 };
  try { g = require('../utils/GearSystem').getEquippedBonuses(u) || g; } catch (e) {}
  let tb = {};
  try { tb = require('../utils/TitleSystem').getEquippedBoost(u) || {}; } catch (e) {}
  let pm = { atk: 0 };
  try { pm = require('../utils/ClassPower').passiveMultipliers(u) || pm; } catch (e) {}
  let petA = 0, petD = 0;
  try { const PC = require('../utils/PetCombat'); petA = PC.atkBonus(jid || u.jid) || 0; petD = PC.defBonus(jid || u.jid) || 0; } catch (e) {}
  let gift = 1;
  try { gift = require('../utils/PetManager').lastGiftMultiplier(u) || 1; } catch (e) {}
  let auraA = 1; try { auraA = require('../utils/AuraSystem').AuraSystem.atkMult(u); } catch (e) {} // Push #96f
  const atk = Math.floor(((st.atk || 10) + (g.atk || 0) + (u.weapon?.attack || u.weapon?.bonus || 0) + (tb.atk || 0) + petA) * (1 + (pm.atk || 0) / 100) * gift * auraA);
  const def = Math.floor(((st.def || 5) + (g.def || 0) + (u.weapon?.defense || 0) + (tb.def || 0) + petD) * gift);
  const maxHp = Math.floor(((st.maxHp || 100) + (g.hp || 0) + (tb.maxHp || 0) + (u.weapon?.hp || 0)) * gift);
  const speed = Math.floor(((st.speed || 10) + (g.speed || 0) + (tb.speed || 0)) * gift);
  return { atk, def: Math.floor(def * (1 + (pm.def || 0) / 100)), maxHp, speed: Math.floor(speed * (1 + (pm.speed || 0) / 100)), hp: Math.min(st.hp || maxHp, maxHp), level: Number(u.level) || 1 };
}

/** Push #103k-d: beasts are rolled the moment a raid actually starts (spawn/purchase keep the gate light). */
function ensureMonsters(gate) {
  if (!gate) return false;
  if (Array.isArray(gate.monsters) && gate.monsters.length && !gate.monstersPending) return false;
  const floors = gate.totalFloors || 5;
  const built = GateManager.buildGateMonsters(gate.rank, floors, gate.preRollStrengthPct || gate.strengthPct || 100, gate.boss && gate.boss.name) || [];
  gate.monsters = built; gate.monstersPending = false; gate.calibrated = null;
  return true;
}
function calibrateToParty(gate, raid, db) {
  if (!gate || !raid || !Array.isArray(raid.members) || !raid.members.length) return null;
  try { ensureMonsters(gate); } catch (e) {} // Push #103k-d
  if (gate.calibrated) return gate.calibrated;
  // Push #88: monsters are calibrated to the party's TOTAL accumulated stats
  // (ATK + DEF + HP + SPD across every hunter, with gear/titles/pets/passives)
  // AND the hunters' levels — not just a "power" figure. Severity runs up to
  // 10× the rank's base monster so a maxed party still meets a real threat,
  // while a fresh party at the right rank sees ~1×. Every floor is stronger
  // than the last (see floorMultiplier).
  let sumAtk = 0, sumDef = 0, sumHp = 0, sumSpd = 0, sumLvl = 0, n = 0;
  const _perTotal = [], _perLvl = []; // Push #103j (BUG-138): severity follows the party's MEDIAN hunter, not its strongest
  for (const m of raid.members) {
    const u = db && db.users ? db.users[m.id] : null;
    if (!u) continue;
    n++;
    const ts = totalStatsOf(u, m.id);
    sumAtk += ts.atk; sumDef += ts.def; sumHp += ts.maxHp; sumSpd += ts.speed; sumLvl += ts.level;
    _perTotal.push(ts.atk + ts.def + ts.maxHp / 8 + ts.speed); _perLvl.push(ts.level);
  }
  if (!n) return null;
  const _median = (arr) => { const a = arr.slice().sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a.length === 2 ? a[0] * 0.6 + a[1] * 0.4 : (a[m - 1] + a[m]) / 2); };
  const rd = GATE_RANKS[gate.rank] || GATE_RANKS.E;
  const [lo, hi] = rd.monsterRange || [15, 45];
  const rankAtk = (lo + hi) / 2;                      // what the rank table assumes a monster hits for
  // Expected TOTAL for a party that "belongs" at this rank: each hunter ≈
  // 2.5× rank ATK offence, 6× rank ATK worth of DEF+HP/8, 20 speed, and the
  // rank's typical level.
  const rankLevel = { E: 8, D: 18, C: 30, B: 45, A: 65, S: 85 }[gate.rank] || 8;
  const expectedPer = rankAtk * 2.5 + rankAtk * 6 + 20;
  const total = sumAtk + sumDef + sumHp / 8 + sumSpd;
  // Push #103k (owner call): the gate scales to the STRONGEST hunter in the party — an E and an A standing side by side meet
  // the same beast and take the same hit (the median rule of #103j is retired).
  const statRatio = Math.max(..._perTotal) / Math.max(1, expectedPer);
  const avgLvl = sumLvl / n;
  const lvlRatio = Math.max(..._perLvl) / rankLevel;
  // Blend: stats carry most of the weight, level keeps high-rank hunters honest
  // even if they walk in under-geared. sqrt(n): more hunters → tougher gate.
  // Push #103k (owner call): party SIZE no longer inflates the beasts' hits. Instead every gate silently needs a CREW
  // (S: 4 easy … 7 tough; see CREW_NEED) — the beasts' HP is budgeted for that many hunters of the gate's rank, so a short
  // crew fights a long, punishing raid and a full crew clears it. Never announced.
  const ratio = (statRatio * 0.7 + lvlRatio * 0.3) * 1.35;
  const luck = partyLuck(raid, db);
  let severity = 0.3 + ratio * 0.8; // Push #97: a lone Lv.1 lands on the E floor (0.6); a right-rank party ≈1.1; strong parties climb to the cap
  // Push #97: every rank has a strength BAND (min…max). The party's stats decide where inside the band the
  // gate lands — never a push-over, never a wall: a fresh Lv.1 meets E at its floor, a Lv.50+ hunter walking
  // into E meets the E ceiling (still an easy solo). A daily flex (±12%, same for everyone that day) keeps
  // the same rank feeling different from one day to the next.
  const _band = SEVERITY_BAND[String(gate.rank || 'E').toUpperCase()] || SEVERITY_BAND.E;
  severity = Math.max(_band[0], Math.min(_band[1], severity));
  severity = severity * dayFlex(gate.rank);
  severity = severity * (1 - luck / 100);
  severity = Math.round(severity * 100) / 100;
  const expected = Math.round(expectedPer * n);
  gate.calibrated = { severity, label: null, partyPower: Math.floor(total), expected, luck, members: n, avgLevel: Math.round(avgLvl), avgSpeed: Math.round(sumSpd / n), avgAtk: Math.round(sumAtk / n), at: Date.now() };
  applyMonsterScaling(gate);
  const label = severityLabel(severity);
  gate.calibrated.label = label;
  // The strength shown everywhere IS the applied severity from now on.
  gate.preRollStrengthPct = gate.preRollStrengthPct || gate.strengthPct || null;
  gate.strengthPct = Math.round(severity * 100);
  gate.strengthLabel = label;
  gate.severityNote = `party total stats ${Math.floor(total).toLocaleString()} · avg Lv.${Math.round(avgLvl)} vs rank baseline ${expected.toLocaleString()} (${n} hunter${n === 1 ? '' : 's'})${luck ? ` · 🍀 luck −${luck}%` : ''}`;
  return gate.calibrated;
}

const SEVERITY_BAND = { E: [0.6, 2.0], D: [0.8, 3.0], C: [1.0, 4.0], B: [1.2, 6.0], A: [1.5, 8.0], S: [2.0, 10.0], SS: [2.5, 10.0] }; // Push #97
// Push #103k: silent crew requirement per rank [min, max] — rolled once per gate; HP budget = crewNeed hunters of that rank.
const CREW_NEED = { E: [1, 2], D: [1, 3], C: [2, 4], B: [3, 5], A: [3, 6], S: [4, 7], SS: [5, 7] };
function crewNeedFor(gate) {
  if (!gate) return 1;
  if (gate.crewNeed > 0) return gate.crewNeed;
  const [lo, hi] = CREW_NEED[String(gate.rank || 'E').toUpperCase()] || CREW_NEED.E;
  gate.crewNeed = lo + Math.floor(Math.random() * (hi - lo + 1));
  return gate.crewNeed;
}
// HP budget multiplier for a crew of `need` hunters: 1 → ×1, 4 → ×3.2, 7 → ×5.1 (sub-linear so one hunter's hits still show).
function crewHpMult(need) { return Math.pow(Math.max(1, Number(need) || 1), 0.84); }
function dayFlex(rank) {
  const key = `${new Date().toISOString().slice(0, 10)}|${String(rank || 'E').toUpperCase()}`;
  let h = 2166136261; for (const ch of key) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return 0.88 + (h % 25) / 100; // 0.88 … 1.12
}
function severityLabel(severity) {
  return severity >= 7 ? '💀 CATACLYSM' : severity >= 4.5 ? '☠️ NIGHTMARE' : severity >= 2.5 ? '🔴 Severe' : severity >= 1.6 ? '🟠 Hard' : severity >= 1.15 ? '🟡 Standard' : '🟢 Mild';
}

// Push #88: every floor is stronger than the one before — +18% per floor on
// top of the party severity, boss floor gets the full stack plus 25%.
function floorMultiplier(gate, floor) {
  const f = Math.max(1, Number(floor) || 1);
  // Push #97: gates run 7–40 floors — the climb is spread over the gate's real depth: the last floor is
  // always ≈1.9× the first (+25% more for the boss), however deep the gate rolled.
  const tf = Math.max(2, Number(gate && gate.totalFloors) || 5);
  return 1 + 1.2 * (Math.min(f, tf) - 1) / (tf - 1); // Push #103j (owner): last floor 2.2× the first (was 1.9×) — every floor strictly stronger
}

// Scale every live monster + the boss from their BASE stats using severity ×
// floor multiplier. Idempotent — safe to call on every calibrate/advance.
// Push #88n: global monster buff — ATK +70%, DEF +40% — applied on top of the
// level/floor/severity scaling (which stays exactly as it was).
const MON_ATK_BUFF = 1.7 * RAID_X2, MON_DEF_BUFF = 1.4 * RAID_X2 * 1.75 * 2.2, MON_HP_BUFF = 1.5, MON_SPD_BUFF = 1.75 * 2 * 1.4 /* Push #96h-c: +40% */; // Push #96d: DEF ×2.2, SPD ×2 // Push #88o: +50% HP · Push #88q: raid ATK/DEF ×2 again · Push #88z: DEF +75%, SPD +75%
// Push #89: A–E gates are 25% softer (monsters AND boss); S+ untouched.
const RANK_SOFTEN = { A: 0.75, B: 0.75, C: 0.75, D: 0.75, E: 0.75 };
function rankSoften(rank) { return RANK_SOFTEN[String(rank || '').toUpperCase()] || 1; }
const GATE_TUNE = 0.85, RED_GATE_TUNE = 1.15, LEAK_TUNE = 1.15; // Push #96h-z9
const RAID_NEXUS_BOOST = 1.5; // Push #103i (owner): raid Nexus +50% (Mana Stones unchanged)
// Push #103i: the treasure one floor banks — shown on the floor-clear card AND paid at the end (same number).
function floorTreasure(gate, player, floor = null) {
  const floors = Math.max(1, Number(gate.totalFloors) || 1);
  // Push #103j (owner): +30% raid treasure, weighted by depth — floor 1 banks 0.6× the average share, the last floor 1.4×.
  const f = Math.max(1, Math.min(floors, Number(floor) || Number(gate.currentFloor) || 1));
  const fw = 1.3 * (floors === 1 ? 1 : 0.6 + 0.8 * (f - 1) / (floors - 1));
  let lm = 1; if (gate.isDouble) lm = 1.5; else if (gate.redGate) lm = 1.5;
  let jm = 1; try { jm = 1 + (require('../utils/JobSystem').mod(player, 'nexusMult') || 0) / 100; } catch (e) {}
  return { nexus: Math.floor((gate.nexusLoot || 1000) * RAID_NEXUS_BOOST * lm * jm * fw / floors), crystals: Math.floor(Math.max(0, (gate.crystalLoot || 100) - (gate.minedCrystals || 0)) * lm * fw / floors) }; // mined stones are banked separately by Mining.resolve
}
function _rankPow(rank) { try { return require('../utils/RankPower').monsterMult(rank); } catch (e) { return 1; } } // Push #103i · 10-30: full ladder for B+
function _rankHpPow(rank) { try { return require('../utils/RankPower').monsterHpMult(rank); } catch (e) { return 1; } } // 10-30 (owner): B+ beast HP ×2 on top
const BEAST_HP_BUFF = 1.40, BEAST_ATK_BUFF = 1.20; // Push #102d: every raid monster & boss +40% HP, +20% ATK
const LEAK_MULT = 5; // Push #96h-m: 5× (silent — never stated in text)
const LEAK_ATK_CUT = 0.30; // Push #96h-n: leaked ATK −70% (5× × 0.3 = 1.5× habitat ATK)
const SPEED_RANK_FACTOR = { E: 0.55, D: 0.65, C: 0.75, B: 0.85, A: 0.95, S: 1.10, SS: 1.25 };
function _types() { try { return require('../utils/MonsterTypes'); } catch (e) { return null; } }
// Push #96h-n: SPEED RECOMPUTED — anchored to the party's average speed with a per-beast spread
// (deterministic per monster), so on every floor SOME beasts out-pace the hunters and some don't.
const SPEED_RANK_BASE = { E: 0.75, D: 0.80, C: 0.85, B: 0.90, A: 0.95, S: 1.05, SS: 1.15 }; // Push #103j (BUG-138): −10% — about half the beasts now move AFTER the party
const SPEED_PARTY_CAP = 1.25; // Push #103j: no regular beast faster than 1.25× the party's average speed (boss 1.35×)
function _speedJitter(seed) { let h = 2166136261; for (const ch of String(seed || '')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return 0.60 + (h % 1000) / 1000 * 0.60; } // Push #103j: 0.60 … 1.20 (was 0.70 … 1.35)
function _anchorSpeed(gate, roleFactor = 1, boss = false, seed = '') {
  const avg = (gate && gate.calibrated && gate.calibrated.avgSpeed) || 0;
  if (!avg) return 0;
  const rb = SPEED_RANK_BASE[String(gate.rank || 'E').toUpperCase()] || 0.85;
  const role = 0.85 + Math.max(0.5, Math.min(1.8, roleFactor)) * 0.15; // role nudges (±), never dominates
  return avg * rb * role * (boss ? 1.2 : _speedJitter(seed));
}
function applyMonsterScaling(gate) {
  const severity = ((gate.calibrated && gate.calibrated.severity) || 1) * rankSoften(gate.rank) * (Number(gate.silentBuff) > 1 ? Number(gate.silentBuff) : 1); // 10-30: silent understaffed ×4
  for (const mon of gate.monsters || []) {
    if (!mon || mon.defeated) continue;
    if (!mon._base) mon._base = { hp: mon.maxHp || mon.hp || 10, atk: mon.atk || 5, def: mon.def || 0, speed: mon.speed || 10 };
    const mult = severity * floorMultiplier(gate, mon.floor);
    const wasFull = !(typeof mon.hp === 'number' && typeof mon.maxHp === 'number' && mon.hp < mon.maxHp);
    const hpPct = wasFull ? 1 : Math.max(0, mon.hp / Math.max(1, mon.maxHp));
    mon.maxHp = Math.max(5, Math.floor(mon._base.hp * mult * MON_HP_BUFF * crewHpMult(crewNeedFor(gate)))); // Push #103k: crew HP budget
    mon.hp = Math.max(1, Math.floor(mon.maxHp * hpPct));
    mon.atk = Math.max(1, Math.floor(mon._base.atk * mult * MON_ATK_BUFF));
    mon.def = Math.floor(mon._base.def * mult * 0.8 * MON_DEF_BUFF);
    try { const mm = require('../utils/MagicResist').monsterMagic(mon, mon.rank || gate.rank); mon.magicPower = mm.mp; mon.magicResist = mm.mr; } catch (e) {} // Push #103f
    mon.speed = Math.max(1, Math.round(mon._base.speed * (0.8 + Math.min(severity, 6) * 0.2) * MON_SPD_BUFF));
    // Push #96h: SPEED anchored to the party. Base roll was ~10 → ×3.5 = 35 while
    // hunters run 150–300, so beasts never out-paced anyone. Now a beast's speed
    // is at least (party avg speed × rank factor × role profile).
    { const _as = Math.round(_anchorSpeed(gate, mon._base.speed / 10, false, `${mon.name}|${mon.floor}|${gate.id}`)); if (_as > 0) mon.speed = _as; } // Push #96h-n: anchor REPLACES (spread above and below the party)
    // Push #96h: family body types (armour → DEF, sleek → SPD/crit, hive → HP…). Buff only.
    { const TM = _types(); if (TM) { const tm = TM.mults(mon); mon.maxHp = Math.floor(mon.maxHp * tm.hp); mon.hp = Math.max(1, Math.floor(mon.maxHp * hpPct)); mon.atk = Math.floor(mon.atk * tm.atk); mon.def = Math.floor(mon.def * tm.def); mon.speed = Math.round(mon.speed * tm.speed); mon.critBonus = tm.crit; mon.typeLabel = tm.label; } }
    // Push #96h-m: a LEAKED beast is 5× what it would be in its own habitat (kept silent in-chat).
    if (mon.leaked) { mon.maxHp = Math.floor(mon.maxHp * LEAK_MULT); mon.hp = Math.max(1, Math.floor(mon.maxHp * hpPct)); mon.atk = Math.floor(mon.atk * LEAK_MULT * LEAK_ATK_CUT); mon.def = Math.floor(mon.def * LEAK_MULT); mon.speed = Math.round(mon.speed * 1.5); } // Push #96h-n: ATK cut 70%
    // Push #96h-z9: tuning — regular gates −15%; RED gates +15%; a leaked beast a further +15% (HP/ATK/DEF).
    { const _gt = (gate.redGate ? RED_GATE_TUNE : GATE_TUNE) * (mon.leaked ? LEAK_TUNE : 1) * _rankPow(mon.rank || gate.rank); const _gtHp = (gate.redGate ? RED_GATE_TUNE : GATE_TUNE) * (mon.leaked ? LEAK_TUNE : 1) * _rankHpPow(mon.rank || gate.rank); mon.maxHp = Math.max(5, Math.floor(mon.maxHp * _gtHp * BEAST_HP_BUFF)); mon.hp = Math.max(1, Math.floor(mon.maxHp * hpPct)); mon.atk = Math.max(1, Math.floor(mon.atk * _gt * BEAST_ATK_BUFF)); mon.def = Math.floor(mon.def * _gt); } // Push #103i: rank power ladder (×0.75 of the hunters')
    // Push #97: TERRAIN — a beast standing on home ground gets the terrain's boost (stated at raid start).
    try { const T = require('../data/Terrains'); const _t = T.get(gate.terrain); if (_t && T.isHome(_t, mon, GateManager.monsterFamily)) { const hb = _t.homeBoost || {}; if (hb.atk) mon.atk = Math.max(1, Math.floor(mon.atk * (1 + hb.atk / 100))); if (hb.def) mon.def = Math.floor(mon.def * (1 + hb.def / 100)); mon.homeGround = true; } else mon.homeGround = false; } catch (e) {}
    // Push #97: DEF is anchored to the party — no beast may shrug off a hunter's hit entirely (cap 55% of the party's average ATK).
    { const _pa = gate.calibrated && gate.calibrated.avgAtk; if (_pa > 0) mon.def = Math.min(mon.def, Math.floor(_pa * 0.55)); }
    { const _ps = gate.calibrated && gate.calibrated.avgSpeed; if (_ps > 0 && !mon.leaked) mon.speed = Math.min(mon.speed, Math.round(_ps * SPEED_PARTY_CAP)); } // Push #103j (BUG-138): speed cap vs the party
    mon._raid = true; mon.rank = mon.rank || gate.rank; // Push #88q: raid ×2 package + initiative
  }
  // Push #88z: elites are ALWAYS exactly 2× the (scaled) monsters of the floor before them.
  try {
    const bossFloor = gate.totalFloors || 1;
    const prev = (gate.monsters || []).filter(m => m && m.floor === Math.max(1, bossFloor - 1) && !m.elite);
    if (prev.length) {
      const avg = (k) => prev.reduce((a, m) => a + (Number(m[k]) || 0) / (k === 'maxHp' ? (m.packScale || 1) : 1), 0) / prev.length; // Push #103k: elites ignore the pack HP budget
      for (const e of (gate.monsters || []).filter(m => m && m.elite && !m.defeated && !m.revived)) {
        const pct = (typeof e.hp === 'number' && typeof e.maxHp === 'number' && e.hp < e.maxHp) ? Math.max(0, e.hp / Math.max(1, e.maxHp)) : 1;
        e.maxHp = Math.max(5, Math.floor(avg('maxHp') * 2)); e.hp = Math.max(1, Math.floor(e.maxHp * pct));
        e.atk = Math.max(1, Math.floor(avg('atk') * 2)); e.def = Math.floor(avg('def') * 2); e.speed = Math.max(1, Math.round(avg('speed') * 2));
        e.skills = []; e.noStatus = true;
      }
    }
  } catch (e) {}
  if (gate.boss && !gate.boss.defeated) {
    if (!gate.boss._base) {
      const _rd = GATE_RANKS[gate.rank] || GATE_RANKS.E;
      const _baseAtk = gate.boss.atk || Math.floor(((_rd.monsterRange || [15, 45])[1]) * 0.20);
      gate.boss._base = { hp: gate.boss.maxHp || gate.boss.hp || 400, atk: _baseAtk, def: gate.boss.def || Math.floor(_baseAtk * 0.25) };
    }
    const mult = severity * floorMultiplier(gate, gate.totalFloors) * 1.25;
    const wasFull = !(typeof gate.boss.hp === 'number' && typeof gate.boss.maxHp === 'number' && gate.boss.hp < gate.boss.maxHp);
    const hpPct = wasFull ? 1 : Math.max(0, gate.boss.hp / Math.max(1, gate.boss.maxHp));
    gate.boss.maxHp = Math.max(50, Math.floor(gate.boss._base.hp * mult * MON_HP_BUFF * crewHpMult(crewNeedFor(gate)))); // Push #103k: crew HP budget
    gate.boss.hp = Math.max(1, Math.floor(gate.boss.maxHp * hpPct));
    if (gate.boss._base.atk) gate.boss.atk = Math.max(1, Math.floor(gate.boss._base.atk * mult * MON_ATK_BUFF * Math.pow(Math.min(1, severity), 1.5))); // Push #97: below-par parties (band floor) meet a boss that hits softer, not a wall
    gate.boss.def = Math.floor((gate.boss._base.def || 0) * mult * 0.8 * MON_DEF_BUFF);
    gate.boss._raid = true; gate.boss.isBoss = true; gate.boss.rank = gate.boss.rank || gate.rank;
    if (!gate.boss.speed) gate.boss.speed = 14 + (({ E: 0, D: 2, C: 4, B: 6, A: 9, S: 12 })[gate.rank] || 0) * 2;
    if (gate.boss._base.speed == null) gate.boss._base.speed = gate.boss.speed; else gate.boss.speed = gate.boss._base.speed; // Push #96h: recompute from base (no compounding)
    // Push #96h: boss speed anchored to the party too (it was a flat 14–38, never scaled).
    gate.boss.speed = Math.max(gate.boss.speed, Math.round(_anchorSpeed(gate, 1, true)));
    { const TM = _types(); if (TM && !gate.boss._typedBoss) { const tm = TM.mults(gate.boss); gate.boss._typedBoss = true; gate.boss.typeLabel = tm.label; gate.boss.critBonus = tm.crit; gate.boss._typeMult = tm; }
      const tm = gate.boss._typeMult; if (tm) { gate.boss.maxHp = Math.floor(gate.boss.maxHp * tm.hp); gate.boss.hp = Math.max(1, Math.floor(gate.boss.maxHp * hpPct)); gate.boss.atk = Math.floor(gate.boss.atk * tm.atk); gate.boss.def = Math.floor(gate.boss.def * tm.def); gate.boss.speed = Math.round(gate.boss.speed * tm.speed); } }
      { const _gt = (gate.redGate ? RED_GATE_TUNE : GATE_TUNE) * _rankPow(gate.boss.rank || gate.rank); const _gtHp = (gate.redGate ? RED_GATE_TUNE : GATE_TUNE) * _rankHpPow(gate.boss.rank || gate.rank); gate.boss.maxHp = Math.max(50, Math.floor(gate.boss.maxHp * _gtHp * BEAST_HP_BUFF)); gate.boss.hp = Math.max(1, Math.floor(gate.boss.maxHp * hpPct)); gate.boss.atk = Math.max(1, Math.floor(gate.boss.atk * _gt * BEAST_ATK_BUFF)); gate.boss.def = Math.floor(gate.boss.def * _gt); } // Push #96h-z9 · #102d buff
    { const _ps = gate.calibrated && gate.calibrated.avgSpeed; if (_ps > 0) gate.boss.speed = Math.min(gate.boss.speed, Math.round(_ps * (SPEED_PARTY_CAP + 0.10))); } // Push #103j: boss speed cap 1.35× party
    { const _pa = gate.calibrated && gate.calibrated.avgAtk; if (_pa > 0) gate.boss.def = Math.min(gate.boss.def, Math.floor(_pa * 0.55)); } // Push #97: boss DEF anchored to the party (never a 0-damage wall)
  }
}

// ── Push #88: HEALER AGGRO ─────────────────────────────────────────
// After a hunter casts a heal/buff on a teammate, high-rank monsters (B+ and
// every boss) remember them and may retarget their counter-attack onto the
// healer instead of the attacker. Aggro lasts 3 monster turns.
function markHealerAggro(gate, healerJid, healerName) {
  if (!gate || !gate.raid) return;
  gate.raid.healerAggro = { jid: healerJid, name: healerName, turns: 3, at: Date.now() };
}
function pickAggroTarget(gate, attackerJid, db, isBoss) {
  const raid = gate && gate.raid;
  const ag = raid && raid.healerAggro;
  if (!ag || (ag.turns || 0) <= 0) return null;
  try { const _hu = db && db.users && db.users[ag.jid]; if (_hu && require('../utils/ClassSnippets').aggroImmune(_hu)) { ag.turns = 0; return null; } } catch (e) {} // Push #103b: Monk — Pacifying Presence
  const rankHigh = ['B', 'A', 'S', 'SS', 'DISASTER'].includes(String(gate.rank || '').toUpperCase());
  if (!rankHigh && !isBoss) return null;
  if (GKM.normaliseJid(ag.jid) === GKM.normaliseJid(attackerJid)) { ag.turns -= 1; return null; } // healer struck — normal counter
  const chance = isBoss ? 70 : 55;
  ag.turns -= 1;
  if (ag.turns <= 0) delete raid.healerAggro;
  if (Math.random() * 100 > chance) return null;
  const healer = db && db.users && (db.users[ag.jid] || Object.values(db.users).find(u => u && u.jid && GKM.normaliseJid(u.jid) === GKM.normaliseJid(ag.jid)));
  const gm = raid.members.find(m => GKM.normaliseJid(m.id) === GKM.normaliseJid(ag.jid));
  if (!healer || !gm || (healer.stats?.hp ?? 0) <= 0) { delete raid.healerAggro; return null; }
  // Push #88f: never aggro a non-Healer (stale entries from older builds).
  try { const CPa = require('../utils/ClassPower'); if (!/^healer$/i.test(String(CPa.baseClassName(healer) || ''))) { delete raid.healerAggro; return null; } } catch (e) {}
  return { jid: ag.jid, name: gm.name || healer.name || ag.name, player: healer, member: gm };
}

// ── Push #88: SUPPORT CAST (heal / buff a teammate) — no turn spent ──────
// Resolves a heal- or buff-type skill from `caster` onto `target` (a party
// member, may be the caster). Returns { ok, lines, healed, error }.
function supportCast(caster, casterJid, target, targetJid, skillName, gate, db, opts = null) {
  const SC = require('../utils/SkillCatalog');
  const res = SC.resolveCastSkill(caster, skillName, { allowLibrary: true });
  if (!res.ok) return { ok: false, error: res.error };
  const skill = res.skill; let entry = res.entry || skill;
  try { const _SS = require('../utils/SaiyanSystem'); if (_SS.isSaiyan(caster) && entry) entry = _SS.prepareSkillEntry(entry, caster); } catch (e) {} // 12-02: Zenkai Surge etc. keep their dynamic contract in raid support casts
  const type = String(entry.type || skill.type || '').toLowerCase();
  const isHeal = type === 'heal' || Number(entry.healingPct) > 0;
  const isBuff = type === 'buff' || (entry.buffs || []).length > 0;
  if (!isHeal && !isBuff) return { ok: false, error: `*${skill.name}* is not a heal or buff — cast it on the monster with /skill ${skill.name}.`, notSupport: true };
  const cd = SC.onCooldown(caster, entry);
  if (!cd.ready) return { ok: false, error: `*${skill.name}* is on cooldown! (${Math.ceil(cd.msLeft / 1000)}s)` };
  { const _hg = require('../utils/ClassSnippets').healGate(caster, entry); if (!_hg.ok) return { ok: false, error: _hg.error }; } // Push #103b: heal budget per fight
  // ── Push #88d: HEALING RULES ─────────────────────────────────────────────
  //  • Only the HEALER class may heal a TEAMMATE or the PARTY. Every other
  //    class's heal is SELF-ONLY and costs 2× energy (a big mana commitment).
  //  • Party-wide heals exist only for HIGH-QUALITY Healers (quality ≥ 70) and
  //    cost the caster HP: 8% + 0.4% per heal% — the stronger the heal, the
  //    more of the caster's own life it burns (never below 1 HP).
  //  • Buff skills keep working on self / @teammate as before.
  const CPq = (() => { try { return require('../utils/ClassPower'); } catch (e) { return null; } })();
  const casterBase = CPq && CPq.baseClassName ? String(CPq.baseClassName(caster) || '') : String(caster.classBase || caster.class || '');
  const isHealerClass = /^healer$/i.test(casterBase);
  const casterQuality = CPq && CPq.quality ? Number(CPq.quality(caster)) || 0 : Number(caster.classQuality) || 0;
  const text = `${entry.effect || ''} ${entry.description || ''} ${skill.desc || ''}`.toLowerCase();
  // "removes ALL buffs" / "all debuffs" is not a party heal — only ally/party wording counts.
  const textForScope = text.replace(/(?:all|every)\s+(?:your\s+)?(?:de)?buffs?/g, ' ').replace(/all\s+(?:status\s+)?(?:effects|ailments)/g, ' ');
  const partyWorded = /\b(all\s+(?:allies|party|members|alive\s+allies|ko'd\s+allies)|entire\s+party|every\s+ally|party(?:\s+members)?|allies|team(?:mates)?)\b/.test(textForScope);
  let cost = SC.effectiveCost(entry, caster);
  let party = false;
  // Push #94: a BUFF that says "party / all allies / AOE buff" buffs the whole
  // party for ANY class (heals stay Healer-gated below).
  // Push #103j (BUG-125/127): TAGGING a teammate makes any party buff SINGLE-target (one recipient, one cost).
  // Untagged party-worded buffs still reach everyone (cost × hunters). A Monster-class self buff is never a party buff.
  const _tagged = !!(target && target !== caster && targetJid && casterJid && GKM.normaliseJid(targetJid) !== GKM.normaliseJid(casterJid));
  // Push #103k (BUG-143/155/161/163/146): SCOPE IS DECIDED BY TAGS, never by the skill text alone —
  //   no tag → yourself · one tag → that hunter · tag everyone (or 2+ hunters) → the whole party (party-worded skills only).
  const _tagAll = !!(opts && (opts.tagAll || (Number(opts.tagCount) || 0) >= 2));
  const _canParty = partyWorded || !!entry.party;
  if (_tagAll && !_canParty) return { ok: false, error: `*${skill.name}* is not a party skill — cast it on yourself (/skill ${skill.name}) or on one hunter (@tag).` };
  if (_tagAll && isBuff && !isHeal) party = true;
  if (isHeal) {
    if (!isHealerClass) {
      // Non-healers: self only, double energy.
      if (target && target !== caster && targetJid && casterJid && GKM.normaliseJid(targetJid) !== GKM.normaliseJid(casterJid)) {
        return { ok: false, error: `Only a *Healer* can heal a teammate. *${skill.name}* can only heal yourself: /skill ${skill.name}` };
      }
      target = caster; targetJid = casterJid;
      // Push #101 (BUG-017): effectiveCost() ALREADY doubles heals for non-Healers — doubling again here charged 4× base (52 for a 13-energy Last Breath).
    } else if (partyWorded && _tagAll) { // Push #103k: party heal ONLY when the Healer tags everyone
      if (casterQuality < 70) return { ok: false, error: `*${skill.name}* is a party-wide heal — it needs a high-quality Healer (class quality ≥ 70%, yours is ${casterQuality}%). Heal one teammate instead: /skill ${skill.name} @teammate` };
      party = true;
    }
  }
  if ((caster.stats?.energy || 0) < cost) return { ok: false, error: `${_regenHint(caster)} Not enough energy for *${skill.name}*! Need ${cost}${!isHealerClass && isHeal ? ' (self-heals cost double for non-Healers)' : ''}.` };
  // Push #91: HEALER BACKLASH — healing ANOTHER hunter costs the Healer HP
  // (single 12% · party 8%+0.4%/heal%), cut by skill level (Lv5 = −80%).
  // Self-heals are free. Checked before the heal so the caster feels it.
  const HB = require('../utils/HealerBacklash');
  let hpToll = 0, tollPct = 0, _hLv = 1;
  const _healsOther = isHeal && isHealerClass && (party || (target && target !== caster && targetJid && casterJid && GKM.normaliseJid(targetJid) !== GKM.normaliseJid(casterJid)));
  if (_healsOther) {
    const hpPct = Number(entry.healingPct) || 20;
    _hLv = Number(skill.level || entry.level || 1) || 1;
    tollPct = HB.tollPct({ party, healPct: hpPct, level: _hLv, others: 1 });
    const cmax = (() => { try { return require('../utils/GearSystem').effectiveMaxHp(caster); } catch (e) { return caster.stats.maxHp || 100; } })();
    hpToll = Math.floor(cmax * tollPct / 100);
    if ((caster.stats.hp || 0) <= hpToll) return { ok: false, error: `*${skill.name}* would cost *${hpToll} HP* (${tollPct.toFixed(1)}% of your max — healer backlash) — you only have ${caster.stats.hp}. Heal yourself first.` };
    // (deducted AFTER the heal loop — on a party heal the caster is a target
    //  too, so paying first would just be healed back by their own cast.)
  }
  let severeHealed = null;
  caster.stats.energy = Math.max(0, (caster.stats.energy || 0) - cost);
  SC.setCooldown(caster, entry);
  let healPower = 1;
  try { const CP = require('../utils/ClassPower'); healPower = 1 + ((CP.passiveMultipliers(caster).healPower || 0) / 100); } catch (e) {}
  const lines = [];
  try { const _hn = require('../utils/ClassSnippets').noteHeal(caster, entry); if (_hn) lines.push(_hn); } catch (e) {} // Push #103b
  const targets = [];
  if (party && gate && gate.raid && gate.raid.members) {
    // Every living party member (including the caster).
    for (const m of gate.raid.members) {
      const u = db && db.users ? (db.users[m.id] || Object.values(db.users).find(x => x && x.jid && GKM.normaliseJid(x.jid) === GKM.normaliseJid(m.id))) : null;
      if (u && (u.stats?.hp ?? 0) > 0) targets.push({ u, name: m.name || u.name });
    }
  }
  if (!targets.length) targets.push({ u: target, name: target.name });
  // Push #103g: BUFF RULES — (1) a buff that is still running on a hunter cannot be re-cast on them (no stacking, no
  // refresh-spam — the card says so); (2) a PARTY buff costs the skill's energy PER HUNTER it lands on.
  if (isBuff && !isHeal && (entry.buffs || []).length) {
    const still = (u) => { try { const tb = u.tempBuffs || {}; let left = 0; for (const b of entry.buffs) { const v = tb[`${skill.name}:${b.stat}`]; if (v && (v.duration || 0) > 1) left = Math.max(left, v.duration - 1); } return left; } catch (e) { return 0; } };
    const fresh = [], skipped = [];
    for (const t of targets) { const l = still(t.u); if (l > 0) skipped.push(`${t.name} (${l}t left)`); else fresh.push(t); }
    if (!fresh.length) {
      caster.stats.energy = Math.min(caster.stats.maxEnergy || 100, (caster.stats.energy || 0) + cost); try { SC.clearCooldown && SC.clearCooldown(caster, entry); } catch (e) {}
      return { ok: false, error: `*${skill.name}* is still active on ${skipped.join(', ')} — buffs don't stack. Wait for it to fade, then cast again.` };
    }
    targets.length = 0; targets.push(...fresh);
    if (party && targets.length > 1) {
      const total = cost * targets.length, extra = total - cost;
      if ((caster.stats.energy || 0) < extra) {
        caster.stats.energy = Math.min(caster.stats.maxEnergy || 100, (caster.stats.energy || 0) + cost); try { SC.clearCooldown && SC.clearCooldown(caster, entry); } catch (e) {}
        return { ok: false, error: `*${skill.name}* on ${targets.length} hunters costs ${cost} × ${targets.length} = *${total}* energy — you have ${(caster.stats.energy || 0)}. Buff one teammate instead: /skill ${skill.name} @name` };
      }
      caster.stats.energy = Math.max(0, (caster.stats.energy || 0) - extra); cost = total;
      lines.push(`${caster.energyColor || '💙'} Party buff — ${targets.length} hunters × ${cost / targets.length} = *${total}* energy`);
    }
    if (skipped.length) lines.push(`⏳ Already active on ${skipped.join(', ')} — skipped (no charge).`);
  }
  let healedTotal = 0;
  const effMax = (pl) => { try { return require('../utils/GearSystem').effectiveMaxHp(pl); } catch (e) { return (pl.stats && pl.stats.maxHp) || 100; } };
  for (const t of targets) {
    const u = t.u;
    if (isHeal) {
      let pct = Number(entry.healingPct) || 20;
      let recvBoost = 1;
      try { const CP = require('../utils/ClassPower'); recvBoost = 1 + ((CP.passiveMultipliers(u).healReceived || 0) / 100); } catch (e) {}
      // Crimson Blood Throne: healing received is suppressed (domain −25% scaled,
      // Royal Blood Suppression, plus the −25% Bloodline Supremacy cut on bleeding
      // targets). Without this the debuff was display-only.
      try { recvBoost *= require('../utils/CrimsonEmpressSystem').healReceivedMult(u); } catch (e) {}
      const max = effMax(u);
      const before = u.stats.hp || 0;
      if (_healsOther && u !== caster && before > 0 && before / max < HB.SEVERE_HP_PCT / 100) severeHealed = t.name;
      const amt = Math.max(1, Math.floor(max * pct / 100 * healPower * recvBoost));
      u.stats.hp = Math.min(max, before + amt);
      const got = u.stats.hp - before;
      healedTotal += got;
      lines.push(`💚 *${t.name}* +${got} HP → ${u.stats.hp}/${max}`);
      // energy component ("and X% max energy")
      // Push #91: Renew/Mass Renewal really restore their stated energy ("15% of max energy").
      if (!entry.energyPct) { const em = text.match(/(\d+)%\s*(?:of\s+)?(?:their\s+)?(?:max(?:imum)?\s*)?energy/); if (em && u.stats.maxEnergy) { const e = Math.floor(u.stats.maxEnergy * parseInt(em[1], 10) / 100); u.stats.energy = Math.min(u.stats.maxEnergy, (u.stats.energy || 0) + e); lines.push(`⚡ *${t.name}* +${e} energy`); } }
      if (!entry.cleanse && /remov|clear|cleanse|purif/.test(text) && Array.isArray(u.statusEffects) && u.statusEffects.length) { const n = u.statusEffects.length; u.statusEffects = []; lines.push(`✨ *${t.name}* cleansed (${n} effect${n === 1 ? '' : 's'})`); }
    }
    if (isBuff) {
      const UC = require('../utils/UnifiedCombat');
      // Push #88w: Monster-class transformations — self only, ×N all stats for N turns.
      try {
        const TF = require('../utils/Transformation');
        if (TF.isTransformSkill(entry)) {
          if (u !== caster) { lines.push(`❌ Transformations can only be cast on yourself.`); continue; }
          const _tr = TF.cast(u, entry);
          if (!_tr.ok) { caster.stats.energy = Math.min(caster.stats.maxEnergy || 100, (caster.stats.energy || 0) + cost); lines.push(`❌ ${_tr.error}`); continue; }
          lines.push(..._tr.lines);
          try { const rm = (gate.raid?.members || []).find(x => x.id === casterJid || GKM.normaliseJid(x.id) === GKM.normaliseJid(casterJid)); if (rm) { rm.hp = u.stats.hp; rm.maxHp = u.stats.maxHp; } } catch (e) {}
          continue;
        }
      } catch (e) {}
      const buffs = (entry.buffs || []).length ? entry.buffs : [];
      if (buffs.length) {
        const notes = UC.applyMoveBuffs({ name: skill.name, buffs, debuffs: [], selfDebuffs: [] }, u, u);
        for (const b of buffs) lines.push(`⬆️ *${t.name}* ${String(b.stat).toUpperCase()} +${Math.abs(Number(b.amount) || 0)}% (${b.duration || 2}t)`);
        void notes;
      }
    }
    // Push #94: the explicit support contract — shield / immunity / energy /
    // regen / damage-taken / reflect / cleanse — exactly as the description says.
    try { const _sf = SC.applySupportFields(entry, caster, u, { name: t.name, healPower, effMaxOf: effMax }); lines.push(..._sf.lines); } catch (e) {}
  }
  // Push #88f: aggro ONLY for the Healer class and ONLY on an actual heal.
  if (gate && isHeal && isHealerClass) markHealerAggro(gate, casterJid, caster.name);
  let stunned = false;
  if (hpToll > 0) { caster.stats.hp = Math.max(1, (caster.stats.hp || 0) - hpToll); lines.push(`🩸 *${caster.name}* pays ${hpToll} HP of backlash (${tollPct.toFixed(1)}%${_hLv > 1 ? `, Lv${_hLv} −${HB.reductionPct(_hLv)}%` : ''}) → ${caster.stats.hp}`); }
  if (severeHealed) { HB.stunHealer(caster); stunned = true; lines.push(`💫 *${caster.name}* is STUNNED — pulling *${severeHealed}* back from under ${HB.SEVERE_HP_PCT}% HP was a shock (${HB.STUN_TURNS} turn).`); }
  try { const SMb = require('../utils/Summons'); lines.push(...SMb.applySummonBuff(caster, entry)); } catch (e) {} // Push #103b
  try { lines.push(...require('../utils/ClassSnippets').onSupportCast(caster, entry)); } catch (e) {} // Push #103b: stealth / rewind / barrier / formation
  return { ok: true, skill, lines, healed: healedTotal, party: targets.length > 1, isHeal, isBuff, energyCost: cost, hpToll, stunned };
}

// ── Status ──────────────────────────────────────────────────────
function statusOf(gate, db) {
  const raid = gate.raid;
  const rd = GATE_RANKS[gate.rank] || GATE_RANKS['E'];
  const floor = gate.currentFloor;
  const floorMonsters = (gate.monsters || []).filter(m => m.floor === floor && !m.defeated);
  const totalMonsters = (gate.monsters || []).filter(m => m.floor === floor).length;
  // Push #89: elites are the boss's party — they never block the boss fight.
  const bossReady = floor >= gate.totalFloors && floorMonsters.filter(m => !m.elite).length === 0 && !gate.boss.defeated;

  const lines = [
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `${rd.emoji} *${rd.label}* [${gate.id}]`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
  ];
  if (raid) {
    const solo = raid.members.length <= 1;
    lines.push(solo ? `🎮 *SOLO RAID* (you opened it)` : `👥 *PARTY RAID*`);
    if (!solo && raid.status === 'recruiting') {
      lines.push(`📌 Status: *Recruiting* — leader: *${raid.leader}*`);
      lines.push(raid.isAffiliate
        ? `🔓 *Affiliate key — open to non-guild hunters*`
        : `🏰 *Guild key — open to owning-guild members only*`);
      lines.push(`👥 *READY (${raid.members.filter(m=>m.ready).length}/${raid.members.length})*:`);
      raid.members.forEach(m => lines.push(`  ${m.id === raid.leader ? '👑' : '⚔️'} ${m.name} ${m.ready ? '✅' : '⏳'}`));
      lines.push(``, `📌 Next: leader uses */party raid* when all are ready.`);
      return lines.join('\n');
    }
  }
  lines.push(`🗺️ Floor: *${floor}/${gate.totalFloors}*`);
  try { const T = require('../data/Terrains'); const _t = T.get(gate.terrain); if (_t) lines.push(`${_t.emoji} Terrain: *${_t.name}* · ${T.compatibility(_t, gate.monsters, GateManager.monsterFamily)}% native beasts`); } catch (e) {} // Push #97
  lines.push(`👾 Monsters: ${totalMonsters - floorMonsters.length}/${totalMonsters} cleared`);
  if (bossReady) { lines.push(`🏆 *BOSS READY — /gateraid boss*`); const _bp = floorMonsters.filter(m => m.elite); if (_bp.length) lines.push(`⚜️ Boss party: ${_bp.map(m => `${m.name} (${m.hp} HP)`).join(' · ')} — they strike beside the boss`); }
  lines.push(``);
  lines.push(raid && raid.members.length > 1 ? `*Party members (${raid.members.length}):*` : `*Your status:*`);
  (raid ? raid.members : [])
    .slice(0, 12)
    .forEach(m => lines.push(`  ${m.id === raid.leader ? '👑' : '⚔️'} *${m.name}* ${m.hp}/${m.maxHp}❤️ ${m.energy}/${m.maxEnergy}💙`));
  lines.push(``);
  lines.push(`💀 Floor ${floor} monsters:`);
  floorMonsters.slice(0, 6).forEach(m => lines.push(`  ${m.name} — HP ${m.hp}/${m.maxHp}`));
  if (floorMonsters.length > 6) lines.push(`  ...and ${floorMonsters.length - 6} more`);
  lines.push(``, `━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  lines.push(`⚔️ /gateraid attack | 🔮 /gateraid skill <name>`);
  if (floorMonsters.length === 0 && !bossReady) lines.push(`➡️ /gateraid advance`);
  if (bossReady) lines.push(`🏆 /gateraid boss`);
  lines.push(`━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  return lines.join('\n');
}

// ── Final-blow monster drops ─────────────────────────────────────
function monsterKilledBy(gate, monster, sender, db) {
  const lines = [];
  const player = db.users?.[sender];
  try { require('../utils/Corpses').recordMonster(gate, { ...monster, level: monster.level || gate.level || ({ E: 5, D: 15, C: 25, B: 40, A: 55, S: 70 }[String(gate.rank || 'E').toUpperCase()] || 5) }, player && player.name); } catch (e) {} // Push #103b: corpse ledger
  if (!player) return lines;

  if (!player.inventory) player.inventory = { materials: [], items: [], petFood: {} };
  if (!player.inventory.materials) player.inventory.materials = [];
  if (!player.inventory.items) player.inventory.items = [];

  // Material drop from monster — single commit to items (no more double-push
  // into the legacy bucket, which also duplicated the /inv display).
  let drop = GateManager.rollMonsterKillDrop(gate.rank, monster.name, player);
  if (drop && Math.random() < 0.10) drop = { ...drop, name: `${gate.rank || 'E'}-Rank Mana Essence`, rarity: 'common' }; // SL recipe binder lives INSIDE the 40% roll
  if (drop) {
    RI.grantItem(player, { name: drop.name, type: 'material', rarity: drop.rarity || (gate.rank === 'S' || gate.rank === 'A' ? 'rare' : 'common'), fromGate: gate.id }, 'gate');
    lines.push(`🎁 *DROP → ${player.name}* (final blow): *${drop.name}*`);
  }
  // Fix (10-26, owner): NO consolation drop on a miss. A kill drops loot 40% of the time (60% Pro) — the rest is
  // silent. (The old Push #71 fallback handed out a base material / Mana Essence on EVERY miss, so every kill dropped something.)

  // Push #88e: Pet Food and Health Potions are NO LONGER raid drops (shop-only).
  // Push #97: Essence Stones — the crafting binder of this gate's rank (small chance per final blow).
  try { const ES = require('../utils/EssenceStones'); if (ES.rollBeastDrop(gate.rank)) { ES.grant(player, gate.rank, 1); lines.push(`${ES.emojiFor(gate.rank)} *ESSENCE → ${player.name}*: *${ES.nameFor(gate.rank)}* ×1 _(crafting binder)_`); } } catch (e) {}

  return lines;
}

// Cap bonus-adjusted affiliate/contract shares at the actual loot pool; aura bonuses must not mint loot.
function _boundedPayouts(payouts, scale, nexus, crystals, auraFor = () => 1) {
  const poolNexus = Math.max(0, Math.floor(Number(nexus) || 0));
  const poolCrystals = Math.max(0, Math.floor(Number(crystals) || 0));
  const safeScale = Number.isFinite(Number(scale)) ? Math.max(0, Number(scale)) : 1;
  const parts = Object.entries(payouts || {}).map(([jid, p]) => {
    let aura = 1; try { aura = Number(auraFor(jid)); } catch (e) {}
    if (!Number.isFinite(aura) || aura <= 0) aura = 1;
    return {
      jid,
      gold: Math.max(0, Math.floor((Number(p?.gold) || 0) * safeScale * aura)),
      crystals: Math.max(0, Math.floor((Number(p?.crystals) || 0) * safeScale * aura)),
    };
  });
  const wantedNexus = parts.reduce((s, p) => s + p.gold, 0);
  const wantedCrystals = parts.reduce((s, p) => s + p.crystals, 0);
  const capNexus = wantedNexus > poolNexus && wantedNexus > 0 ? poolNexus / wantedNexus : 1;
  const capCrystals = wantedCrystals > poolCrystals && wantedCrystals > 0 ? poolCrystals / wantedCrystals : 1;
  let paidNexus = 0, paidCrystals = 0;
  const cuts = {};
  for (const part of parts) {
    const gold = Math.min(poolNexus - paidNexus, Math.floor(part.gold * capNexus));
    const mana = Math.min(poolCrystals - paidCrystals, Math.floor(part.crystals * capCrystals));
    cuts[part.jid] = {
      gold, crystals: mana,
      percent: poolNexus > 0 ? Number((gold / poolNexus * 100).toFixed(1)) : (poolCrystals > 0 ? Number((mana / poolCrystals * 100).toFixed(1)) : 0),
    };
    paidNexus += gold; paidCrystals += mana;
  }
  return { cuts, nexus: poolNexus - paidNexus, crystals: poolCrystals - paidCrystals };
}

// ── On full clear (boss defeated) — distribute loot ─────────────
function clearGate(gate, key, keyData, db, saveDatabase, opts = {}) {
  const keepOpen = !!opts.keepOpen; // Push #96d: double dungeon — pay out floor 1 rewards but keep the gate alive
  const raid = gate.raid || {};
  const raiders = raid.members?.length ? raid.members : [];
  try { const BM = require('../utils/BuffManager'); for (const m of raiders) { const u = db.users?.[m.id]; if (u) for (const k of ['gvcGold', 'gvcSilver', 'gvcBronze', 'xpBooster']) if (BM.hasBuff(u, k)) { BM.consumeBuff(u, k); break; } } } catch (e) {} // Push #103k (BUG-145): one XP-buff use per gate clear
  try { require('../utils/CombatReset').clearParty(db, raiders); } catch (e) {} // Push #92: battle over → clean slate

  // Push #96h-z20: LOOT MULTIPLIERS — Double Dungeon / Red Gate pay +50%. (Jackpot removed in z26.)
  let _lootMult = 1; const _lootNotes = [];
  if (gate.isDouble) { _lootMult *= 1.5; _lootNotes.push('🚫 Double Dungeon +50%'); }
  else if (gate.redGate) { _lootMult *= 1.5; _lootNotes.push('🟥 Red Gate +50%'); }
  // z26: the 0.01% JACKPOT was removed on owner order — raids pay their normal range (+50% Double/Red only).
  gate.lootMult = _lootMult; gate.lootNotes = _lootNotes;
  // z28: Nexus + Mana Stones are GUARANTEED on every clear — only drop items are luck. If this gate somehow
  // reached payout with no money attached (rebuilt / free / legacy), roll the rank's standard payout now.
  if (!(Number(gate.nexusLoot) > 0) && !(Number(gate.crystalLoot) > 0)) { const g = GateManager.guaranteedLoot(gate.rank); gate.nexusLoot = g.nexusLoot; gate.crystalLoot = g.crystalLoot; _lootNotes.push('🛡️ guaranteed payout'); }
  // Push #103i (owner): what every floor SHOWED is what the raid PAYS — the pool is the banked floor treasure
  // (floorTreasure already carries the +50% raid Nexus boost and the Double/Red +50%). Legacy gates with nothing
  // banked fall back to the old whole-gate roll.
  const _acc = gate.accumulatedTreasure || { nexus: 0, crystals: 0 };
  const nexus   = (_acc.nexus > 0 || _acc.crystals > 0) ? Math.floor(_acc.nexus) : Math.floor((gate.nexusLoot || 0) * RAID_NEXUS_BOOST * _lootMult);
  const crystals = (_acc.nexus > 0 || _acc.crystals > 0) ? Math.floor(_acc.crystals) : Math.floor((gate.crystalLoot || 0) * _lootMult);

  const guild = keyData?.guildName ? GKM.findGuild(db, keyData.guildName) : null;
  const participantIds = new Set(raiders.map(m => m.id));
  const guildName = keyData?.guildName;

  const _safePct = value => { const n = Number(value); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0; };
  const affPool = Object.values(db.affiliates || {}).filter(a =>
    a.guildName === guildName && participantIds.has(a.jid) && _safePct(a.pct || a.affiliatePct) > 0
  );

  let affPoolPct = 0;
  if (affPool.length) affPoolPct = Math.max(...affPool.map(a => _safePct(a.pct || a.affiliatePct)));

  const payouts = {};
  let allocatedPct = 0;

  if (affPoolPct > 0 && affPool.length) {
    const perAff = affPoolPct / affPool.length;
    for (const aff of affPool) {
      payouts[aff.jid] = payouts[aff.jid] || { gold: 0, crystals: 0, kind: 'affiliate', percent: 0 };
      payouts[aff.jid].gold   += Math.floor(nexus * (perAff / 100));
      payouts[aff.jid].crystals += Math.floor(crystals * (perAff / 100));
      payouts[aff.jid].percent += perAff;
    }
    allocatedPct += affPoolPct;
  }

  const contractPayouts = {};
  if (keyData?.contracts) {
    for (const [jid, rawPct] of Object.entries(keyData.contracts)) {
      const pct = _safePct(rawPct);
      if (!participantIds.has(jid) || pct <= 0) continue;
      payouts[jid] = payouts[jid] || { gold: 0, crystals: 0, kind: 'contract', percent: 0 };
      payouts[jid].gold   += Math.floor(nexus * (pct / 100));
      payouts[jid].crystals += Math.floor(crystals * (pct / 100));
      payouts[jid].percent += pct;
      allocatedPct += pct;
    }
  }

  const totalPct = Number.isFinite(allocatedPct) ? Math.max(allocatedPct, 0) : 0;
  const scale = totalPct > 100 ? 100 / totalPct : 1;
  // Apply Gate Loot aura to intended shares, then cap the combined payout per currency at the actual pool.
  // Without the cap a 100% affiliate with a 5% loot aura was credited 105%, while the treasury display still showed gross.
  const livePayouts = Object.fromEntries(Object.entries(payouts).filter(([jid]) => db.users?.[jid]));
  const bounded = _boundedPayouts(livePayouts, scale, nexus, crystals, jid => {
    try { return require('../utils/AuraSystem').AuraSystem.lootMult(db.users[jid]); } catch (e) { return 1; }
  });
  const guildNexus = bounded.nexus;
  const guildCrystals = bounded.crystals;
  const affiliatePayouts = {};
  for (const [jid, p] of Object.entries(livePayouts)) {
    const hunter = db.users[jid];
    const cut = bounded.cuts[jid] || { gold: 0, crystals: 0, percent: 0 };
    const goldCut = cut.gold;
    const crystalCut = cut.crystals;
    hunter.gold = (Number(hunter.gold) || 0) + goldCut;
    hunter.manaCrystals = (Number(hunter.manaCrystals) || 0) + crystalCut;
    if (goldCut > 0) {
      try { require('../utils/DailyQuestSystem').trackQuestProgress(hunter, 'goldEarn', goldCut); } catch(e){}
    }
    affiliatePayouts[jid] = { gold: goldCut, crystals: crystalCut, kind: p.kind, percent: cut.percent };
    if (p.kind === 'contract') contractPayouts[jid] = { gold: goldCut, crystals: crystalCut, percent: cut.percent };
  }

  let dest, destinationText;
  if (guild) {
    guild.treasury = (guild.treasury || 0) + guildNexus;
    guild.manaTreasury = (guild.manaTreasury || 0) + guildCrystals;
    // Push #88: guild raid counters were never incremented → /guild info showed 0 forever.
    guild.totalRaids = (guild.totalRaids || 0) + 1;
    guild.raidsCleared = (guild.raidsCleared || 0) + 1;
    guild.lastRaidClearedAt = Date.now();
    guild.raidsByRank = guild.raidsByRank || {};
    guild.raidsByRank[gate.rank || '?'] = (guild.raidsByRank[gate.rank || '?'] || 0) + 1;
    dest = guild.name || 'Guild';
    destinationText = `🏰 *${dest}* Treasury`;
  } else {
    // If solo hunter or no guild, remainder goes to party leader
    const leader = db.users?.[raid.leader || keyData?.ownedBy];
    if (leader) {
      leader.gold = (leader.gold || 0) + guildNexus;
      leader.manaCrystals = (leader.manaCrystals || 0) + guildCrystals;
      if (guildNexus > 0) {
        try { require('../utils/DailyQuestSystem').trackQuestProgress(leader, 'goldEarn', guildNexus); } catch(e){}
      }
      dest = leader.name;
      destinationText = `👤 *${leader.name}* Personal Balance`;
    } else {
      dest = 'Solo Hunter';
      destinationText = `👤 Personal Balance`;
    }
  }

  if (_lootNotes.length && destinationText) destinationText += ` · ${_lootNotes.join(' · ')}`;
  const wildPet = spawnWildPet(gate);
  let wildToken = null;
  if (wildPet && db) {
    wildToken = `WP-${Date.now()}-${Math.floor(Math.random() * 999)}`;
    if (!db.wildPets) db.wildPets = [];
    db.wildPets.push({
      token: wildToken,
      petId: wildPet.petId,
      name: wildPet.name,
      emoji: wildPet.emoji,
      rarity: wildPet.rarity,
      gate: gate.id,
      spawnedAt: Date.now(),
      expiresAt: Date.now() + 60 * 1000,
      caughtBy: null,
      attemptsUsed: 0, attemptLog: [], // Push #87: 3 shared /catch attempts
      forJids: raiders.map(m => m.id),
    });
    wildPet.token = wildToken;
  }

  // ── End-of-raid: recovery + XP for EVERY survivor ───────────────────
  //   • HP/energy: 50% of MAX is ADDED to whatever they have left. The old
  //     line SET hp to 50% of max, which healed a dying hunter and damaged a
  //     healthy one at the same time.
  //   • Everyone alive at the end gets XP, and LevelUpManager then runs so the
  //     level-up (UP, stats, skill unlocks) fires on the spot, plus Astra Pass
  //     and Battle Pass XP. Previously only the final-blow hunter was awarded
  //     via the boss handler.
  //   • Regen is locked briefly (RegenManager.endCombat) so the raid does not
  //     cascade into a full instant recovery the second it ends.
  let recovered = 0;
  const survivorIds = [];
  const WeeklyGuildWar = require('../utils/WeeklyGuildWar');
  let RegenMgr = null;
  try { RegenMgr = require('../utils/RegenManager'); } catch (e) {}
  let QD = null;
  try { QD = require('../utils/QuestDispatcher'); } catch (e) {}

  for (const m of raiders) {
    const p = db.users?.[m.id] || findUserByBare(db, m.id);
    // Was this hunter standing when the gate closed? Must be read BEFORE the
    // +50% recovery runs — otherwise a 0-HP corpse is "alive" after being
    // healed and gets rewarded for a raid they did not survive.
    const _wasAlive = p ? ((p.stats?.hp || 0) > 0 || (m.hp || 0) > 0) : false;
    if (p) {
      if (!p.stats_history) p.stats_history = {};
      p.stats_history.gatesCleared = (p.stats_history.gatesCleared || 0) + 1;

      // Down hunters get nothing at all: no recovery, no XP, no pass XP.
      if (_wasAlive) {
        // Owner (12-02): Saiyan ZENKAI is credited on the HP the hunter ACTUALLY survived with —
        // endCombat must run BEFORE the +50% raid recovery tops them up, or a Saiyan at 10% HP
        // ends the raid at 60% and Zenkai never ticks.
        if (RegenMgr) RegenMgr.endCombat(p);
        let maxHp = p.stats.maxHp || 100; try { maxHp = require('../utils/GearSystem').effectiveMaxHp(p); } catch (e) {} // Push #102h (BUG-077): cap at EFFECTIVE max — base max was slashing geared hunters to ~15%
        p.stats.hp = Math.min(maxHp, Math.max(0, p.stats.hp || 0) + Math.floor(maxHp * 0.5));
        if (p.stats.maxEnergy) {
          p.stats.energy = Math.min(p.stats.maxEnergy, Math.max(0, p.stats.energy || 0) + Math.floor(p.stats.maxEnergy * 0.5));
        }
        if (p.dungeonCooldown) p.dungeonCooldown = 0;
        try { require('../utils/Summons').clear(p); } catch (e) {} // Push #103b
        recovered++;

        // Everyone standing is paid: XP → (LevelUpManager → level-up stats,
        // upgrade points, skill unlocks) plus Astra Pass and Battle Pass XP,
        // all inside awardXP(). The final-blow hunter additionally keeps their
        // boss drop + kill rewards (handled by the caller).
        survivorIds.push(p.id || m.id);
        try {
          const { awardXP } = require('../utils/SilentXP');
          awardXP(p, 'gate_complete', saveDatabase, null, null);
        } catch (e) {}
        if (QD) { try { QD.trackAndNotify(p, 'clear', 1, opts.sock || null, p.jid || p.id || m.id, gate.chatId); } catch (e) {} } // Fix (10-30, BUG-243): sock passed → quest reward is announced
      }
    }
    const pm = raid.members?.find(x => x.id === m.id);
    if (pm && p) { pm.hp = p.stats.hp; pm.energy = p.stats.energy; }
  }

  // Weekly GP: leader if alive, otherwise split among survivors. This block
  // used to sit INSIDE the member loop, so a 5-man party paid the 300 GP five
  // times over to the same leader.
  const leaderId = raid.leader || raiders[0]?.id;
  const leaderUser = db.users?.[leaderId] || findUserByBare(db, leaderId);
  const leaderMember = raid.members?.find(m => m.id === leaderId);
  const leaderAlive = (leaderUser?.stats?.hp || 0) > 0 || (leaderMember?.hp || 0) > 0;
  const totalGP = 300;

  // Fix (10-30, BUG-219): EVERY surviving raider earns GP — leader 300, each other survivor 150 (members used to get
  // nothing unless the leader died, so non-leaders saw their GP frozen across dozens of raids).
  const _gpDone = new Set();
  const _bareGP = (j) => String(j || '').split(':')[0].split('@')[0];
  if (leaderAlive && leaderId) { try { WeeklyGuildWar.addGP(db, leaderId, totalGP, saveDatabase); _gpDone.add(_bareGP(leaderId)); } catch(e) {} }
  for (const sid of survivorIds) {
    if (_gpDone.has(_bareGP(sid))) continue;
    try { WeeklyGuildWar.addGP(db, sid, Math.floor(totalGP / 2), saveDatabase); _gpDone.add(_bareGP(sid)); } catch(e) {}
  }

  if (keepOpen) {
    gate.doublePending = true; gate.doublePendingAt = Date.now();
    gate.raid.firstLoot = { nexus: guildNexus, crystals: guildCrystals, grossNexus: nexus, grossCrystals: crystals, destinationText };
    if (saveDatabase) saveDatabase();
    return { nexus: guildNexus, crystals: guildCrystals, grossNexus: nexus, grossCrystals: crystals, destinationText, dest, guild, contractPayouts, affiliatePayouts, wildPet, recovered, raiders, wildToken, doublePending: true };
  }
  try { if (db && db.activeGates) delete db.activeGates[gate.id]; } catch (e) {}
  GateManager.clearGate(gate.id, db);
  if (keyData) {
    keyData.raidComplete = true;
    keyData.used = true;
    if (db.gateKeys?.[key]) { db.gateKeys[key].raidComplete = true; db.gateKeys[key].used = true; }
    const gc = GKM.getDungeonGC(keyData.dungeonChatId);
    if (gc) gc.activeKeyId = null;
  }
  if (!gate.raid) gate.raid = { members: [], mode: 'solo', leader: null, status: 'done' };
  gate.raid.status = 'done';
  gate.raid.clearedAt = Date.now();
  resetCrimsonRaid(db, gate);
  gate.raid.loot = { nexus: guildNexus, crystals: guildCrystals, grossNexus: nexus, grossCrystals: crystals, destinationText, dest, contractPayouts, affiliatePayouts, wildPet, recovered };
  let doubleBoxes = [];
  if (gate.isDouble) { try { doubleBoxes = grantDoubleBoxes(gate, db); } catch (e) {} } // Push #96d: survivors pick a box
  if (saveDatabase) saveDatabase();

  return {
    nexus: guildNexus, crystals: guildCrystals, grossNexus: nexus, grossCrystals: crystals, destinationText, dest, guild,
    contractPayouts, affiliatePayouts, wildPet, recovered, raiders, wildToken, doubleBoxes,
  };
}

// Raid members can be keyed under a different JID domain than db.users
// (@lid vs @s.whatsapp.net). Matching only on the exact string silently
// skipped recovery + XP for those hunters.
// ── Push #88q: S-RANK IDLE PRESSURE ──────────────────────────────
// In an S-rank PARTY raid the monsters do not wait: if 30 s pass after the
// last hunter action with nobody attacking, the current monster (or boss)
// strikes the WEAKEST living member (lowest HP). Repeats every 30 s of
// idleness. The caller (index.js ticker) sends the returned messages.
const IDLE_STRIKE_MS = 90 * 1000;
const IDLE_STRIKE_OTHER_MS = 135 * 1000;
// Push #89: idle auto-attack window scales with gate rank.
// Push #98: tripled (owner request) — beasts give the party 3× longer before striking idle hunters.
const IDLE_STRIKE_BY_RANK = { S: 90, SS: 90, SSS: 90, DISASTER: 90, A: 135, B: 180, C: 270, D: 360, E: 450 };
function idleStrikeMsFor(rank) { const sec = IDLE_STRIKE_BY_RANK[String(rank || '').toUpperCase()]; return (sec || 450) * 1000; }
function noteRaidTurn(gate, chatId) {
  if (!gate || !gate.raid) return;
  gate.raid.lastTurnAt = Date.now();
  if (chatId) gate.raid.chatId = chatId;
}
function _currentRaidTarget(gate) {
  const floor = gate.currentFloor || 1;
  const alive = (gate.monsters || []).filter(m => m && !m.defeated && (m.hp || 0) > 0 && m.floor === floor);
  if (alive.length) return alive[0];
  const bossAlive = gate.boss && !gate.boss.defeated && (gate.boss.hp || 0) > 0;
  if (floor >= (gate.totalFloors || 1) && bossAlive) return gate.boss;
  return null;
}
// ── Push #88w: FLOOR REVIVE ───────────────────────────────────────────
// A cleared floor that nobody advances from within 60 s revives: every
// monster on it returns at +30% (HP/ATK/DEF/SPD, stacking on each revive),
// flagged `revived` so kills give NO rewards. The party must re-clear it.
const FLOOR_REVIVE_MS = 60 * 1000;
const FLOOR_REVIVE_MULT = 1.3;
function reviveFloor(gate, floor) {
  const mons = (gate.monsters || []).filter(m => m && m.floor === floor);
  for (const m of mons) {
    m.revived = true;
    m.revivals = (m.revivals || 0) + 1;
    m.maxHp = Math.max(1, Math.floor((m.maxHp || m.hp || 1) * FLOOR_REVIVE_MULT));
    m.hp = m.maxHp;
    m.atk = Math.max(1, Math.floor((m.atk || 1) * FLOOR_REVIVE_MULT));
    m.def = Math.max(0, Math.floor((m.def || 0) * FLOOR_REVIVE_MULT));
    if (m.speed != null) m.speed = Math.max(1, Math.floor((m.speed || 1) * FLOOR_REVIVE_MULT));
    m.defeated = false;
    m.statusEffects = [];
  }
  return mons;
}
function reviveStaleFloors(db, now = Date.now(), canAct = null) {
  const out = [];
  for (const gate of Object.values(GateManager.activeGates || {})) {
    try {
      const raid = gate && gate.raid;
      if (!raid || raid.status !== 'active' || gate.cleared || gate.broken || gate.doublePending) continue;
      if (typeof canAct === 'function' && !canAct(raid.chatId || gate.chatId)) { gate.floorClearedAt = now; continue; } // 10-30: paused group (/stop) — clock restarts
      if (!gate.floorClearedAt || now - gate.floorClearedAt < FLOOR_REVIVE_MS) continue;
      const floor = gate.currentFloor || 1;
      const alive = (gate.monsters || []).some(m => m && m.floor === floor && !m.defeated && (m.hp || 0) > 0);
      if (alive) { gate.floorClearedAt = null; continue; }
      // Push #96h-n: the LAST floor never revives — once its monsters fall, the boss is the only thing left.
      if (floor >= (gate.totalFloors || 1)) { gate.floorClearedAt = null; continue; }
      const mons = reviveFloor(gate, floor);
      if (!mons.length) { gate.floorClearedAt = null; continue; }
      gate.floorClearedAt = null;
      raid.lastTurnAt = now; // give the party a fresh idle window
      try { saveGateState(db, gate); } catch (e) {}
      const pct = Math.round((Math.pow(FLOOR_REVIVE_MULT, mons[0].revivals || 1) - 1) * 100);
      out.push({
        chatId: raid.chatId || gate.chatId || null,
        gateId: gate.id,
        text: [
          `☠️ *FLOOR ${floor} REVIVES!* Nobody advanced for 60s...`,
          `👾 *${mons.length}* monsters return *+${pct}% stronger* — and they give *NO rewards*.`,
          ...mons.slice(0, 6).map(m => `  💀 ${m.name} — HP ${m.hp}`),
          mons.length > 6 ? `  ...and ${mons.length - 6} more` : '',
          ``, `⚔️ /party attack — clear it again, then /party advance *quickly*.`,
        ].filter(Boolean).join('\n'),
        mentions: (raid.members || []).map(m => m.id),
      });
    } catch (e) { console.error('reviveStaleFloors:', e.message); }
  }
  return out;
}

// Push #93: a hunter drops to 0 HP outside the normal strike flow (Dark
// Sacrifice) — same bookkeeping as a monster kill: 15% crystals, removed from
// the party, marked fallen, wipe if nobody is left. Returns lines.
function hunterFalls(gate, memberId, u, db) {
  const lines = []; const raid = gate && gate.raid; if (!raid || !u) return lines;
  const _n = GKM.normaliseJid(memberId);
  const m = (raid.members || []).find(x => x.id === memberId || GKM.normaliseJid(x.id) === _n);
  try { require('../utils/Corpses').recordHunter(gate, u); } catch (e) {} // Push #103b: a fallen hunter is a corpse the dead can use
  try { const _lf = require('../utils/Summons').onOwnerDown(u); if (_lf) lines.push(_lf); } catch (e) {} // Push #103b: linked fate
  u.stats.hp = 1;
  try { require('../utils/CombatReset').clearForBattle(u); } catch (e) {} // Push #96h-z20
  u.stats_history = u.stats_history || {}; u.stats_history.gateDeaths = (u.stats_history.gateDeaths || 0) + 1;
  const loss = Math.floor((u.manaCrystals || 0) * 0.15); u.manaCrystals = Math.max(0, (u.manaCrystals || 0) - loss);
  raid.members = (raid.members || []).filter(x => x !== m && (!_n || GKM.normaliseJid(x.id) !== _n));
  markFallen(gate, memberId);
  gate.raiders = (gate.raiders || []).filter(id => id !== memberId && (!_n || GKM.normaliseJid(id) !== _n));
  lines.push(`💀 *${u.name} HAS FALLEN!* Lost ${loss.toLocaleString()} 💎 · fled with 1 HP.`);
  { const _ln = takeLeaderNotice(gate); if (_ln) lines.push(_ln); }
  if (raid.members.length === 0) {
    let key = null, keyData = null;
    for (const [k, kd] of Object.entries((db && db.gateKeys) || {})) if (kd && kd.gateId === gate.id) { key = k; keyData = kd; break; }
    lines.push(...wipeGate(gate, key, keyData, raid.chatId || gate.chatId, db));
  }
  return lines;
}

// ── Push #88x: BERSERK auto-turns ─────────────────────────────────────
// Every raid member currently in a BERSERK surge gets one automatic move per
// tick (index.js). Returns { chatId, gateId, jid, name, pick } entries.
function berserkHunters(db) {
  const out = [];
  let TF; try { TF = require('../utils/Transformation'); } catch (e) { return out; }
  for (const gate of Object.values(GateManager.activeGates || {})) {
    try {
      const raid = gate && gate.raid;
      if (!raid || raid.status !== 'active' || gate.cleared || gate.broken) continue;
      const hasTarget = !!_currentRaidTarget(gate);
      // Push #103b: Monk — Pacifying Presence: no Monster in a party with a living Monk falls into BERSERK.
      let _monkCalm = false;
      try { const CSn = require('../utils/ClassSnippets'); _monkCalm = (raid.members || []).some(mm => { const mu = db && db.users && db.users[mm.id]; return mu && (mu.stats?.hp || 0) > 0 && CSn.preventsBerserk(mu); }); } catch (e) {}
      for (const m of raid.members || []) {
        const u = db && db.users ? (db.users[m.id] || Object.values(db.users).find(x => x && x.jid && GKM.normaliseJid(x.jid) === GKM.normaliseJid(m.id))) : null;
        if (!u || !TF.isBerserk(u)) continue;
        if (_monkCalm) { try { if (u.transform) u.transform.berserk = false; } catch (e) {} continue; }
        if ((u.stats?.hp || 0) <= 0) continue;
        if (!hasTarget) {
          // Nothing left to maul on this floor: the rage burns down one turn per tick.
          const lines = TF.tick(u);
          out.push({ chatId: raid.chatId || gate.chatId || null, gateId: gate.id, jid: m.id, name: u.name || m.name, notice: `😈 *${u.name || m.name}* thrashes at nothing...\n${lines.join('\n')}` });
          continue;
        }
        let key = null; try { for (const [k, kd] of Object.entries((db && db.gateKeys) || {})) if (kd && kd.gateId === gate.id) { key = k; break; } } catch (e) {}
        out.push({ chatId: raid.chatId || gate.chatId || null, gateId: gate.id, key, jid: m.id, name: u.name || m.name, pick: TF.berserkPick(u) });
      }
    } catch (e) {}
  }
  return out;
}

function autoStrikeIdleRaids(db, now = Date.now(), canStrike = null) {
  const out = [];
  const gates = Object.values(GateManager.activeGates || {});
  for (const gate of gates) {
    try {
      const raid = gate && gate.raid;
      if (!raid || raid.status !== 'active' || gate.cleared || gate.doublePending) continue;
      if (!(raid.mode === 'party' || (raid.members || []).length > 1)) continue;
      const last = raid.lastTurnAt || raid.startedAt || 0;
      if (!last || now - last < idleStrikeMsFor(gate.rank)) continue; // Push #88t: 30 s in S gates, 45 s in every other rank
      // Push #88u: a bot that cannot HEAR this chat must not strike — restart the clock instead.
      // Push #92c: …nor a bot that cannot DECRYPT one of the raiders (Bad MAC) — their commands are invisible to it.
      if (typeof canStrike === 'function' && !canStrike(raid.chatId || gate.chatId, (raid.members || []).map(m => m && m.id).filter(Boolean))) { raid.lastTurnAt = now; continue; }
      const target = _currentRaidTarget(gate);
      if (!target) continue;
      const _HELD = ['stun', 'freeze', 'paralyze'];
      const heldFx = (target.statusEffects || []).filter(e => _HELD.includes(String(e.type || '').toLowerCase()));
      raid.lastTurnAt = now; // one strike per idle window, even if held
      if (heldFx.length) {
        // Push #92: a held monster still "tries" — the attack is thwarted and
        // its holding status burns down one turn (removed at 0).
        const word = { stun: 'STUNNED 💫', freeze: 'FROZEN 🧊', paralyze: 'PARALYZED 🔱' }[String(heldFx[0].type).toLowerCase()] || 'HELD';
        const worn = [];
        for (const e of heldFx) { e.duration = (Number(e.duration) || 1) - 1; if (e.duration <= 0) worn.push(String(e.type)); }
        target.statusEffects = (target.statusEffects || []).filter(e => !(_HELD.includes(String(e.type || '').toLowerCase()) && (Number(e.duration) || 0) <= 0));
        const hl = [`⏱️ *NO ONE MOVED FOR ${Math.round(idleStrikeMsFor(gate.rank) / 1000)}s — THE GATE TRIES TO STRIKE!*`, `👹 *${target.name}* is ${word} — *attack thwarted!*`, `⏳ Status effects −1 turn${worn.length ? ` · ${worn.join(', ')} wore off` : ''}`, `⚔️ Attack now — it strikes again in ${Math.round(idleStrikeMsFor(gate.rank) / 1000)} s of silence.`];
        try { saveGateState(db, gate); } catch (e) {}
        out.push({ chatId: raid.chatId || gate.chatId, text: hl.join('\n'), mentions: [] });
        continue;
      }
      const living = (raid.members || []).map(m => ({ m, u: findUserByBare(db, m.id) })).filter(x => x.u && (x.u.stats?.hp || 0) > 0);
      if (!living.length) continue;
      living.sort((a, b) => (a.u.stats.hp || 0) - (b.u.stats.hp || 0));
      let { m, u } = living[0];
      const victimName = u.name;
      // Push #92: a standing /guard (for the weakest hunter or for everyone) takes the idle strike instead.
      let guardHit = null; try { guardHit = takeGuard(gate, m.id, db); } catch (e) { guardHit = null; }
      if (guardHit && guardHit.guardian && guardHit.member) { u = guardHit.guardian; m = guardHit.member; }
      const def = effectiveDef(u, m.id); // Push #89: gear + title + pet
      const dmg = monsterDamage(target, def, u);
      const crit = !!(monsterDamage.last && monsterDamage.last.crit);
      let maxHp = u.stats?.maxHp || 100; try { maxHp = require('../utils/GearSystem').effectiveMaxHp(u); } catch (e) {}
      const lines = [`⏱️ *NO ONE MOVED FOR ${Math.round(idleStrikeMsFor(gate.rank) / 1000)}s — THE GATE STRIKES!*`, `👹 *${target.name}* lunges at the weakest hunter, *${victimName}*!`];
      if (guardHit) lines.push(`🛡️ *${guardHit.guardianName}* steps in front of *${victimName}* and takes the blow!`);
      if (monsterDamage.last && monsterDamage.last.shieldLine) lines.push(monsterDamage.last.shieldLine);
      if (dmg <= 0 && !(monsterDamage.last && monsterDamage.last.absorbed)) lines.push(monsterDamage.last && monsterDamage.last.blindMiss ? `🌫️ *${target.name}* is BLIND — it swings wide of *${u.name}*!` : `💨 *${u.name}* dodged it!`);
      else if (dmg <= 0) lines.push(monsterDamage.last && monsterDamage.last.shieldScroll ? `🛡️ *${u.name}'s Shield Scroll* absorbed the whole hit (${monsterDamage.last.shieldScroll} dmg → 0) and crumbled to dust.` : `🦴 The wall took it all — *${u.name}* is untouched!`);
      else {
        u.stats.hp = Math.max(0, (u.stats.hp || 0) - dmg);
        lines.push(`${crit ? '💥 CRITICAL HIT — ' : ''}💢 *${u.name}* takes *${dmg}* damage → ❤️ ${u.stats.hp}/${maxHp}`);
        try { lines.push(...afterMonsterHit(u, target, dmg)); } catch (e) {}
        m.hp = u.stats.hp;
        if (u.stats.hp <= 0) {
          u.stats.hp = 1;
          u.stats_history = u.stats_history || {};
          u.stats_history.gateDeaths = (u.stats_history.gateDeaths || 0) + 1;
          const loss = Math.floor((u.manaCrystals || 0) * 0.15);
          u.manaCrystals = Math.max(0, (u.manaCrystals || 0) - loss);
          const _n = GKM.normaliseJid(m.id);
          raid.members = raid.members.filter(x => x !== m && (!_n || GKM.normaliseJid(x.id) !== _n));
          markFallen(gate, m.id); // Push #88w
          gate.raiders = (gate.raiders || []).filter(id => id !== m.id && (!_n || GKM.normaliseJid(id) !== _n));
          lines.push(`💀 *${u.name} WAS CUT DOWN!* Lost ${loss.toLocaleString()} 💎 · fled with 1 HP.`);
          { const _ln = takeLeaderNotice(gate); if (_ln) lines.push(_ln); }
          if (raid.members.length === 0) {
            let key = null, keyData = null;
            for (const [k, kd] of Object.entries(db.gateKeys || {})) if (kd && kd.gateId === gate.id) { key = k; keyData = kd; break; }
            lines.push(...wipeGate(gate, key, keyData, raid.chatId || gate.chatId, db));
          }
        }
      }
      if ((raid.members || []).length > 0 && raid.status === 'active') lines.push(`⚔️ Attack now — the gate strikes again in ${Math.round(idleStrikeMsFor(gate.rank) / 1000)} s of silence.`); // Push #102h (BUG-063): not after a wipe
      try { saveGateState(db, gate); } catch (e) {}
      out.push({ chatId: raid.chatId || gate.chatId, text: lines.join('\n'), mentions: [m.id].filter(Boolean) });
    } catch (e) { console.error('[GateRaid] idle strike error:', e.message); }
  }
  return out;
}

// Push #95: living hunters of a gate's raid (for party-wide domain effects).
function livingMembers(gate, db) {
  try {
    const raid = gate && gate.raid;
    return (raid && raid.members || []).map(m => findUserByBare(db, m.id)).filter(u => u && (u.stats?.hp || 0) > 0);
  } catch (e) { return []; }
}
function findUserByBare(db, jid) {
  if (!db?.users || !jid) return null;
  if (db.users[jid]) return db.users[jid];
  const bare = String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  if (!bare) return null;
  return Object.values(db.users).find(u => u && String(u.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '') === bare) || null;
}

function spawnWildPet(gate) {
  const chance = 0.45;
  if (Math.random() > chance) return null;
  const { PET_DATABASE } = require('../utils/PetDatabase');
  const pool = Object.values(PET_DATABASE);
  const weights = pool.map((p, i) => ({ p, w: 2 + Math.random() * (gate.rank === 'S' || gate.rank === 'DISASTER' ? 5 : 1) }));
  const total = weights.reduce((s, w) => s + w.w, 0);
  let r = Math.random() * total;
  let chosen = pool[0];
  for (const { p, w } of weights) { r -= w; if (r <= 0) { chosen = p; break; } }
  return { petId: chosen.id, name: chosen.name, emoji: chosen.emoji, rarity: chosen.rarity };
}

// Push #97: BOT LANES — "last result" slots live in the current lane's scratch, never on the module.
// Two fights resolving at the same time (two bots, two groups) can no longer read each other's crit/dodge/miss.
try {
  const _BL = require('../utils/BotLane');
  const _laneSlot = (fn, prop, key) => Object.defineProperty(fn, prop, { configurable: true, get() { return _BL.scratch()[key]; }, set(v) { _BL.scratch()[key] = v; } });
  _laneSlot(monsterDamage, 'last', 'gr_mdLast'); _laneSlot(monsterDodges, 'last', 'gr_mdodgeLast');
  _laneSlot(playerDamage, 'lastMiss', 'gr_pdLastMiss'); _laneSlot(playerDamage, 'partyAllies', 'gr_pdAllies');
} catch (e) {}
module.exports = {
  raidInstanceId, resetCrimsonRaid, __test: { boundedPayouts: _boundedPayouts }, understaffGate, understaffWarning, UNDERSTAFF_MIN, UNDERSTAFF_MULT, CREW_NEED, crewNeedFor, crewHpMult, _currentRaidTarget, currentTarget: _currentRaidTarget, raidIsGhost, expireGhostRaid, evictFromAllRaids, RECRUIT_TTL_MS, LEAK_MULT, LEAK_ATK_CUT, LEAK_REGEN_CHANCE: 0.90, LEAK_DOMAIN_CHANCE: 0.80,
  findOtherRaid,
  SEVERITY_BAND, dayFlex, rollRedExtra,
  floorTreasure, RAID_NEXUS_BOOST, GATE_TUNE, RED_GATE_TUNE, LEAK_TUNE, BEAST_HP_BUFF, BEAST_ATK_BUFF, RED_GATE_CHANCE, DOUBLE_DUNGEON_CHANCE, LEAK_CHANCE, RED_GATE_TEXT, sealedReason, leakMonster, leakReveal, morphLeak, LEAK_EVADE, succeedLeader, takeLeaderNotice, doublePending, evolveDouble, grantDoubleBoxes, // Push #96d
  livingMembers,
  calibrateToParty, ensureMonsters, partyLuck, RANK_EXPECTED_POWER, totalStatsOf,
  MAX_PARTY,
  playerDamage,
  monsterDamage,
  afterMonsterHit,
  lifeSteal,
  resolveCode,
  relationOf,
  raidOf,
  ensureMember,
  findOtherRaid,
  setGuard,
  takeGuard,
  enter,
  join,
  ready,
  start,
  statusOf,
  monsterKilledBy,
  clearGate,
  saveGateState,
  spawnWildPet,
  tryCombatLock,
  hunterFalls, markFallen, isFallen, clearFallen, reviveFallen, FALLEN_TEXT, effectiveDef,
  liveSpeed, raidInitiativeChance, monsterCard, setChooseLock, getChooseLock, clearChooseLock, CHOOSE_LOCK_MS, /* Push #102 */ IDLE_STRIKE_BY_RANK, rankSoften, reviveFloor, reviveStaleFloors, FLOOR_REVIVE_MS, FLOOR_REVIVE_MULT, berserkHunters, monsterCritChance, monsterDodgeChance, monsterDodges, critMultFor, noteRaidTurn, autoStrikeIdleRaids, IDLE_STRIKE_MS, IDLE_STRIKE_OTHER_MS, idleStrikeMsFor, raidInitiativeChance, raidMonsterGoesFirst, RAID_X2,
  releaseCombatLock,
  wipeGate, keyStillLive, releaseStaleGC,
  applyMonsterScaling, floorMultiplier, severityLabel, markHealerAggro, pickAggroTarget, supportCast,
  GKM,
  GateManager,
  GATE_RANKS,
};
