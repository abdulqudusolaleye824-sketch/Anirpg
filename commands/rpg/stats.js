'use strict';
const PlayerMigration = require('../../rpg/utils/PlayerMigration');
const { getEquippedBonuses } = require('../../rpg/utils/GearSystem');
const { applyAllocationsToStats } = require('../../rpg/utils/StatAllocationSystem');
const { AWAKENING_RANKS, calculatePlayerPower, getPowerLabel } = require('../../rpg/utils/SoloLevelingCore');
const { getQualityLabel } = require('../../rpg/utils/ClassSystem');
const UI = require('../../rpg/utils/UI');
const Buttons = (()=>{ try { return require('../../utils/buttons'); } catch(e){ return null; } })();

module.exports = {
  name: 'stats',
  description: 'View your battle stats',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    let player = db.users[sender];

    if (!player) {
      return sock.sendMessage(chatId, { text: '❌ You are not registered! Use /register to start.' }, { quoted: msg });
    }
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    // ── COMPARE MODE: /stats @user ────────────────────────────
    const mentioned = require('../../utils/target').resolve(msg, []);
    if (mentioned && mentioned !== sender) {
      const other = db.users[mentioned];
      if (!other) return sock.sendMessage(chatId, { text: '❌ That player is not registered!' }, { quoted: msg });
      if (UI.lockedFrom(db, { ...other, jid: other.jid || mentioned }, sender)) return sock.sendMessage(chatId, { text: UI.lockedMsg(other) }, { quoted: msg });

      const getStats = (p) => {
        const g = getEquippedBonuses(p);
        const w = p.weapon?.bonus || 0;
        let t = {}; try { t = require('../../rpg/utils/TitleSystem').getEquippedBoost(p) || {}; } catch (e) {}
        let c = {}; try { c = require('../../rpg/utils/ConstellationSystem').getSponsorBonus(p) || {}; } catch (e) {}
        return {
          atk:  (p.stats.atk||0) + (g.atk||0) + w + (t.atk||0) + (c.atk||0),
          def:  (p.stats.def||0) + (g.def||0) + (t.def||0) + (c.def||0),
          hp:   (p.stats.maxHp||100) + (g.hp||0) + (t.maxHp||0) + (c.maxHp||0),
          spd:  (p.stats.speed||0) + (g.speed||0) + (t.speed||0) + (c.speed||0),
          crit: (p.stats.critChance||0) + (g.crit||0) + (t.crit||0),
        };
      };
      const ps = getStats(player);
      const os = getStats(other);
      const cmp = (a, b) => a > b ? '🟢' : a < b ? '🔴' : '🟡';
      const pClass = player.class?.name || player.class || '?';
      const oClass = other.class?.name || other.class || '?';
      const pRank  = AWAKENING_RANKS[player.awakenRank] || AWAKENING_RANKS['E'];
      const oRank  = AWAKENING_RANKS[other.awakenRank] || AWAKENING_RANKS['E'];
      const pElo   = player.pvpElo || 1000;
      const oElo   = other.pvpElo || 1000;
      const pPow   = calculatePlayerPower(player);
      const oPow   = calculatePlayerPower(other);

      return sock.sendMessage(chatId, {
        text: [
          `${FRAME}`,
          `⚔️ *STAT COMPARISON*`,
          `${FRAME}`,
          ``,
          `${pRank.emoji} *${player.name}*  vs  ${oRank.emoji} *${other.name}*`,
          `📖 ${pClass} Lv.${player.level}  ↔  ${oClass} Lv.${other.level}`,
          `⭐ ELO: ${pElo}  ↔  ${oElo}`,
          ``,
          `${FRAME}`,
          `❤️  HP:    ${cmp(ps.hp,os.hp)} *${ps.hp}*  ↔  *${os.hp}* ${cmp(os.hp,ps.hp)}`,
          `⚔️  ATK:   ${cmp(ps.atk,os.atk)} *${ps.atk}*  ↔  *${os.atk}* ${cmp(os.atk,ps.atk)}`,
          `🛡️  DEF:   ${cmp(ps.def,os.def)} *${ps.def}*  ↔  *${os.def}* ${cmp(os.def,ps.def)}`,
          `💨 SPD:   ${cmp(ps.spd,os.spd)} *${ps.spd}*  ↔  *${os.spd}* ${cmp(os.spd,ps.spd)}`,
          `💥 CRIT:  ${cmp(ps.crit,os.crit)} *${ps.crit}%*  ↔  *${os.crit}%* ${cmp(os.crit,ps.crit)}`,
          `💪 PWR:   ${cmp(pPow,oPow)} *${pPow}*  ↔  *${oPow}* ${cmp(oPow,pPow)}`,
          `${FRAME}`,
          `🟢 = Higher  🔴 = Lower  🟡 = Equal`,
          `${FRAME}`,
        ].join('\n'),
        mentions: [sender, mentioned],
      }, { quoted: msg });
    }

    player = PlayerMigration.migratePlayer(player);
    db.users[sender] = player;
    saveDatabase();

    try { applyAllocationsToStats(player); } catch(e) {}

    // ── Gear bonuses ──────────────────────────────────────────
    const gear       = getEquippedBonuses(player);
    const weaponBonus = player.weapon?.bonus || 0;

    // ── Title + Constellation bonuses ────────────────────────
    let titleBonus = { atk:0, def:0, speed:0, maxHp:0 };
    try { titleBonus = require('../../rpg/utils/TitleSystem').getEquippedBoost(player) || {}; } catch(e) {}
    let consBonus  = { atk:0, def:0, speed:0, maxHp:0 };
    try { consBonus = require('../../rpg/utils/ConstellationSystem').getSponsorBonus(player) || {}; } catch(e) {}

    const totalAtk  = (player.stats.atk   || 0) + (gear.atk  || 0) + weaponBonus + (titleBonus.atk||0) + (consBonus.atk||0);
    const totalDef  = (player.stats.def   || 0) + (gear.def  || 0) + (titleBonus.def||0) + (consBonus.def||0);
    const totalHp   = (player.stats.maxHp || 100) + (gear.hp || 0) + (titleBonus.maxHp||0) + (consBonus.maxHp||0);
    const totalSpd  = (player.stats.speed || 0) + (gear.speed || 0) + (titleBonus.speed||0) + (consBonus.speed||0);
    const totalCrit = (player.stats.critChance || 0) + (gear.crit || 0) + (titleBonus.crit || 0); // Push #87: title crit shown too

    const breakdown = (base, bonus) => bonus > 0 ? ` _(${base} + ${bonus})_` : '';

    // ── XP progress ───────────────────────────────────────────
    const { getXpRequired } = require('../../rpg/utils/SoloLevelingCore');
    const nextLevelXp  = getXpRequired(player.level || 1);
    const xpProgress   = Math.min(100, Math.floor(((player.xp || 0) / nextLevelXp) * 100));
    const xpBarFilled  = Math.floor(xpProgress / 10);
    const xpBar = UI.bar(player.xp || 0, nextLevelXp, 10, pro);

    // ── Awakening rank ────────────────────────────────────────
    const rankKey   = player.awakenRank || 'E';
    const rankData  = AWAKENING_RANKS[rankKey] || AWAKENING_RANKS['E'];
    const rankEmoji = rankData.emoji;
    const rankLabel = rankData.label;

    // ── Class + quality ───────────────────────────────────────
    try { require('../../rpg/utils/ClassSystem').ensureMonsterVariant(player); } catch (e) {} // Push #88y
    const className   = player.class?.name || player.class || null;
    const quality     = player.classQuality || 0;
    const qualLabel   = className ? getQualityLabel(quality) : null;

    // ── Power rating ──────────────────────────────────────────
    const powerRating = require('../../rpg/utils/SoloLevelingCore').calculatePlayerPower(player); // Push #71: shared with /profile
    const powerLabel  = getPowerLabel(powerRating);

    // ══ Build message ═════════════════════════════════════════
    let msg2 = [
      ...(pro ? [UI.PRO_BAR, `⚔️ *BATTLE STATS* 💎`, UI.PRO_BAR] : [`⚔️ *BATTLE STATS*`, UI.FREE_BAR]),
      `👤 *${player.name}*`,
      `${rankEmoji} Awakening: *${rankLabel}*`,
      `⭐ Level: *${player.level}*`,
      ``,
      pro ? `📊 ${xpBar}` : `📊 [${xpBar}] ${xpProgress}%`,
    ].join('\n');

    if (className) {
      const { CLASS_DATA } = require('../../rpg/utils/ClassSystem');
      const cData = CLASS_DATA[className];
      msg2 += player.monsterVariant && typeof player.monsterVariant === 'object' ? `\n${player.monsterVariant.emoji || '👹'} Variant: *${className}* _(Monster)_ ${qualLabel || ''}` : `\n${cData?.emoji || '🎭'} Class: *${className}* ${qualLabel || ''}`;
      if (quality > 0) msg2 += `\n   Quality: *${quality}%*`;
      try { // Push #74: show what the class actually adds to the numbers below
        const CP = require('../../rpg/utils/ClassPower');
        const b = player.classBonusApplied && player.classBonusApplied.bonuses;
        if (b) { const f = CP.formatBonuses(b); if (f) msg2 += `\n   Class bonus: ${f}`; }
        const pm = CP.passiveMultipliers(player);
        const pl = []; const _r1 = (v) => Math.round(Number(v) * 10) / 10; // Push #88q: no 15.399999999%
        if (pm.atk) pl.push(`ATK +${_r1(pm.atk)}%`); if (pm.def) pl.push(`DEF +${_r1(pm.def)}%`); if (pm.crit) pl.push(`CRIT +${_r1(pm.crit)}%`);
        if (pm.dodge) pl.push(`DODGE +${_r1(pm.dodge)}%`); if (pm.speed) pl.push(`SPD +${_r1(pm.speed)}%`); if (pm.lifesteal) pl.push(`LS +${_r1(pm.lifesteal)}%`);
        if (pl.length) msg2 += `\n   Passives: ${pl.join(' · ')}`;
      } catch (e) {}
    } else {
      msg2 += `\n🎭 Class: _Awaiting awakening..._`;
    }

    msg2 += `\n${powerLabel.emoji} Power: *${powerRating.toLocaleString()}* (${powerLabel.label})`;

    msg2 += `\n${FRAME}\n💪 *COMBAT STATS*\n${FRAME}`;
    msg2 += `\n❤️  HP:    *${Math.min(player.stats.hp || 0, totalHp)}/${totalHp}*${breakdown(player.stats.maxHp, (gear.hp||0)+(titleBonus.maxHp||0)+(consBonus.maxHp||0))}`;
    msg2 += `\n⚔️  ATK:   *${totalAtk}*${breakdown(player.stats.atk, (gear.atk||0)+weaponBonus+(titleBonus.atk||0)+(consBonus.atk||0))}`;
    msg2 += `\n🛡️  DEF:   *${totalDef}*${breakdown(player.stats.def, (gear.def||0)+(titleBonus.def||0)+(consBonus.def||0))}`;
    msg2 += `\n${player.energyColor || '💙'} ${player.energyType || 'Energy'}: *${player.stats.energy || 0}/${player.stats.maxEnergy || 100}*`;
    if (totalSpd > 0)  msg2 += `\n💨 SPD:   *${totalSpd}*${breakdown(player.stats.speed, (gear.speed||0)+(titleBonus.speed||0)+(consBonus.speed||0))}`;
    if (totalCrit > 0) msg2 += `\n💥 CRIT:  *${totalCrit}%*${breakdown(player.stats.critChance||0, (gear.crit||0) + (titleBonus.crit||0))}`;
    if ((player.stats.critDamage||0) > 0) msg2 += `\n🔥 CRIT DMG: *${player.stats.critDamage}%*`;
    if ((player.stats.lifesteal||0) > 0)  msg2 += `\n💚 LIFESTEAL: *${player.stats.lifesteal}%*`;
    { // Push #103f: Magic Power & Magic Resistance ALWAYS shown — the exact numbers the MP-vs-MR checks use.
      const MRs = require('../../rpg/utils/MagicResist');
      const baseMp = Number(player.stats.magicPower) || 0; let gearMp = baseMp; try { gearMp = require('../../rpg/utils/GearSystem').effectiveMagicPower(player); } catch (e) {}
      let mpBuff=0;try{mpBuff=require('../../rpg/utils/UnifiedCombat').tempBuffPct(player,'magicPower');}catch(e){}
      const useMp = Math.max(MRs.casterPower(player),Math.floor(gearMp*(1+mpBuff/100)));
      msg2 += `\n✨ MAGIC PWR: *${useMp}*${mpBuff?` _(base ${gearMp.toLocaleString()} + ${mpBuff}% active buff)_`:gearMp !== baseMp ? ` _(base ${baseMp} + gear ${gearMp - baseMp})_` : (useMp > gearMp ? ` _(force of ATK ${useMp} > trained ${gearMp})_` : '')}`;
      const baseMr = Number(player.stats.magicResist) || 0; const effMr = MRs.effective(player);
      msg2 += `\n🔰 MAGIC RES: *${effMr}*${effMr !== baseMr ? ` _(base ${baseMr} + buffs ${effMr - baseMr})_` : ''}`;
    }

    // ── Push #102d: WHERE THE EXTRAS COME FROM ───────────────────────
    try {
      const src = [];
      const _fmt = (o, keys) => keys.map(([k, lab]) => (Number(o && o[k]) ? `${lab} +${Math.round(Number(o[k]))}` : null)).filter(Boolean).join(' · ');
      const K = [['atk', 'ATK'], ['def', 'DEF'], ['hp', 'HP'], ['maxHp', 'HP'], ['speed', 'SPD'], ['crit', 'CRIT%']];
      try { for (const [slot, g] of Object.entries(player.equippedGear || {})) { if (!g || typeof g !== 'object') continue; const l = _fmt(g.stats || g, [['atk', 'ATK'], ['def', 'DEF'], ['hp', 'HP'], ['spd', 'SPD'], ['speed', 'SPD'], ['crit', 'CRIT%']]); if (l) src.push(`🧥 ${g.name || slot}: ${l}`); } } catch (e) {}
      if (weaponBonus) src.push(`🗡️ ${player.weapon?.name || 'Weapon'}: ATK +${weaponBonus}${player.weapon?.defense ? ` · DEF +${player.weapon.defense}` : ''}`);
      { const l = _fmt(titleBonus, K); if (l) src.push(`🏅 Title${player.equippedTitle ? ` (${player.equippedTitle.name || player.equippedTitle})` : ''}: ${l}`); }
      { const l = _fmt(consBonus, K); if (l) src.push(`🌌 Constellation: ${l}`); }
      try { const PC = require('../../rpg/utils/PetCombat'); const pa = PC.atkBonus(sender) || 0, pd = PC.defBonus(sender) || 0, ps = PC.spdBonus(sender) || 0; if (pa || pd || ps) src.push(`🐾 Pet: ${[pa && `ATK +${pa}`, pd && `DEF +${pd}`, ps && `SPD +${ps}`].filter(Boolean).join(' · ')}`); } catch (e) {}
      try { const UC = require('../../rpg/utils/UnifiedCombat'); const live = Object.values(player.tempBuffs || {}).filter(b => b && b.stat && (b.duration || 0) > 0); for (const b of live) src.push(`${Number(b.amount) >= 0 ? '⬆️' : '⬇️'} ${String(b.stat).toUpperCase()} ${Number(b.amount) >= 0 ? '+' : ''}${Math.round(Number(b.amount))}% (${b.duration}t)`); void UC; } catch (e) {}
      try { const JS = require('../../rpg/utils/JobSystem'); const jl = JS.activeBonusLines ? JS.activeBonusLines(player) : []; for (const l of jl || []) src.push(`💼 ${l}`); } catch (e) {}
      try { const SE = require('../../rpg/utils/StatusEffectManager'); const m = SE.getStatModifiers(player); const sl = []; if (m && m.atkMod !== 1) sl.push(`ATK ×${m.atkMod}`); if (m && m.defMod !== 1) sl.push(`DEF ×${m.defMod}`); if (m && m.speedMod !== 1) sl.push(`SPD ×${m.speedMod}`); if (sl.length) src.push(`🌀 Status: ${sl.join(' · ')}`); } catch (e) {}
      msg2 += `\n${FRAME}\n🔎 *WHERE THE EXTRAS COME FROM*\n${FRAME}`;
      msg2 += src.length ? `\n${src.join('\n')}` : `\n_No gear, title, pet, job or buff bonuses active — the numbers above are your base stats._`;
    } catch (e) {}

    // ── Attack Patterns ───────────────────────────────────────
    const ownedPatterns = player.attackPatterns?.owned || [];
    const equippedPat   = player.attackPatterns?.equipped || [];
    if (ownedPatterns.length > 0) {
      msg2 += `\n${FRAME}\n🥋 *ATTACK PATTERNS*`;
      msg2 += `\n📦 Owned: *${ownedPatterns.length}* | 🎯 Equipped: *${equippedPat.length}*`;
      if (equippedPat.length > 0) {
        const { generateAttack, RANK_EMOJI } = require('../../rpg/utils/AttackPatternDB');
        equippedPat.slice(0, 3).forEach(id => {
          const atk = generateAttack(id);
          if (atk) {
            const re = RANK_EMOJI[atk.rank] || '⬜';
            msg2 += `\n  ${re} *#${atk.id}* ${atk.name} [${atk.rank}] ×${atk.dmgMult}`;
            if (atk.effect) msg2 += ` ${atk.effect.emoji}`;
          }
        });
      }
      msg2 += `\n💡 /attacks — manage patterns`;
    }

    // ── Equipment ─────────────────────────────────────────────
    msg2 += `\n${FRAME}\n🗡️ *EQUIPMENT*\n${FRAME}`;
    if (player.weapon?.name) {
      msg2 += `\n🗡️ ${player.weapon.name} (+${weaponBonus} ATK)`;
      if (player.weapon.passive) msg2 += `\n   ⚡ *${player.weapon.passive.name}* — ${player.weapon.passive.desc}`;
    } else {
      msg2 += `\n🗡️ _No weapon_`;
    }
    if (player.equippedGear && Object.keys(player.equippedGear).length > 0) {
      for (const [slot, piece] of Object.entries(player.equippedGear)) {
        if (!piece) continue;
        const statStr = Object.entries(piece.stats || {})
          .filter(([k]) => k !== 'special')
          .map(([k, v]) => `+${v} ${k.toUpperCase()}`)
          .join(', ');
        const rarity = piece.rarity || 'common';
        const rarEmoji = { mythic:'🌌', legendary:'🟠', epic:'🟣', rare:'🔵', uncommon:'🟢', common:'⚪' }[rarity] || '📦';
        msg2 += `\n${rarEmoji} [${slot}] ${piece.name}${statStr ? ` — ${statStr}` : ''}`;
      }
    }

    // ── Class Skills ──────────────────────────────────────────
    // Push #74c: the class kit is shown as a LADDER (unlocked vs locked-at-Lv),
    // not as a second usable skill set — combat only reads SKILLS below.
    // Push #103d: the kit comes from the LIVE roster (revamp ladder) — never the stale awakening snapshot
    // (player.classSkills showed old names / wrong numbers like "Party ATK +1%").
    let _ladder = null; let _SCs = null, _SL = null;
    try {
      _SCs = require('../../rpg/utils/SkillCatalog'); try { _SL = require('../../rpg/data/SkillLore'); } catch (e) {}
      const roster = _SCs.getRoster(player);
      if (roster.length) _ladder = roster.map(e => ({ ...e, open: _SCs.isUnlockedFor(player, e) }));
    } catch (e) {}
    const _tag = (e) => { try { return _SL ? _SL.TAG[_SL.kindOf(e)] : ''; } catch (x) { return ''; } };
    const _spec = (e) => { const d = String(e.specText || e.description || ''); const m = d.match(/📝 ([^\n]*)/); return (m ? m[1] : d.replace(/^\S+\s+_[^_]*_\n?/, '')).replace(/\s*Mechanics:[\s\S]*$/, '').trim(); };
    if (_ladder && _ladder.length) {
      const openL = _ladder.filter(e => e.open), lockedL = _ladder.filter(e => !e.open);
      msg2 += `\n${FRAME}\n🎭 *CLASS KIT* (${className}) — ${openL.length}/${_ladder.length} learned`;
      openL.forEach(e => { msg2 += `\n  ✅ ${e.emoji || '🔮'} *${e.name}* · ${_tag(e)}\n     _${_spec(e).slice(0, 110)}_`; });
      if (lockedL.length) {
        const next = lockedL.slice(0, 3);
        msg2 += `\n  🔒 Next: ${next.map(e => `${e.name} _(${e.rankReq ? e.rankReq + '-Rank' : 'Lv.' + e.unlocksAtLevel})_`).join(' · ')}${lockedL.length > 3 ? ` · +${lockedL.length - 3} more` : ''}`;
      }
      msg2 += `\n  💡 /rune — stones in your bag · /skills locked — the full ladder`;
    }

    // ── Active skills ─────────────────────────────────────────
    const activeSkills = player.skills?.active || [];
    if (activeSkills.length > 0) {
      msg2 += `\n${FRAME}\n✨ *SKILLS* (${activeSkills.length})`;
      activeSkills.forEach(skill => {
        let cost = skill.energyCost || skill.manaCost || 10; try { cost = _SCs.effectiveCost(skill, player); } catch (e) {} // Push #103d: the real charged cost at this level
        let dmg = skill.damage; try { dmg = _SCs.previewDamage(player, skill) || dmg; } catch (e) {} // Push #103g (BUG-112): same number as /skills
        msg2 += `\n🔮 *${skill.name}* [Lv.${skill.level || 1}/${skill.maxLevel || 5}] · ${_tag(skill)}`;
        let _supS = null; try { _supS = _SCs.supportLabel(player, skill); } catch (e) {} // Fix (10-30, BUG-235)
        msg2 += `\n   ${_supS ? _supS : `💥 ${dmg} dmg`} | ${player.energyColor || '💙'} ${cost} | ⏰ ${(() => { try { return _SCs.effectiveCooldownTurns(skill); } catch (e) { return skill.cooldown || 0; } })()}t`;
      });
    }

    // ── Passives ──────────────────────────────────────────────
    const passives = player.skills?.passive || [];
    if (passives.length > 0) {
      msg2 += `\n${FRAME}\n🌟 *PASSIVE ABILITIES*`;
      passives.forEach(p => { msg2 += `\n⚡ ${p.name}: ${p.effect}`; });
    }

    // ── PvP record ────────────────────────────────────────────
    const elo = player.pvpElo || 1000;
    const PVP_TIERS = [
      {name:'Bronze',min:0,emoji:'🟫'},{name:'Silver',min:1100,emoji:'⬜'},
      {name:'Nexus',min:1300,emoji:'🟨'},{name:'Platinum',min:1500,emoji:'🩵'},
      {name:'Diamond',min:1700,emoji:'💎'},{name:'Master',min:1900,emoji:'🔴'},
      {name:'Grandmaster',min:2100,emoji:'🌟'},
    ];
    const tier = PVP_TIERS.slice().reverse().find(t => elo >= t.min) || PVP_TIERS[0];
    msg2 += `\n${FRAME}\n⚔️ *PVP RECORD*`;
    msg2 += `\n${tier.emoji} *${tier.name}* — ${elo} ELO`;
    msg2 += `\n📊 ${player.pvpWins||0}W / ${player.pvpLosses||0}L`;
    if ((player.pvpStreak||0) > 2) msg2 += ` | 🔥 ${player.pvpStreak} streak`;

    // ── Title ─────────────────────────────────────────────────
    try {
      const TS = require('../../rpg/utils/TitleSystem');
      TS.checkAndAwardTitles(player);
      const owned    = player.titles || [];
      const equipped = player.equippedTitle;
      if (owned.length) {
        msg2 += `\n${FRAME}\n🎖️ *TITLES* (${owned.length})`;
        if (equipped && TS.TITLES[equipped]) {
          const td = TS.TITLES[equipped];
          msg2 += `\n✅ *${td.display}* ← EQUIPPED\n   ⚡ ${TS.boostDesc(player.equippedTitle, player)}`;
        }
        const others = owned.filter(t => t !== equipped).slice(0, 3);
        if (others.length) msg2 += '\n' + others.map(t => `🎖️ ${TS.TITLES[t]?.display||t}`).join('\n');
        if (owned.length > 4) msg2 += `\n...and ${owned.length-4} more — /title to view all`;
      }
    } catch(e) {}

    // ── Battle Pass ───────────────────────────────────────────
    try {
      const BP = require('../../rpg/utils/BattlePass');
      const bp  = BP.getPassState(player);
      const _need = BP.xpForLevel ? BP.xpForLevel(bp.level || 0) : BP.XP_PER_LEVEL;
      const pct = Math.min(100, Math.floor((bp.xp / _need) * 100));
      const bar = UI.bar(bp.xp, _need, 10, pro);
      msg2 += `\n${FRAME}\n🎖️ *BATTLE PASS*`;
      msg2 += `\n${bp.premium?'💎 Premium':'🆓 Free'} | Level *${bp.level}/${BP.PASS_LEVELS}*`;
      msg2 += `\n${bar} ${bp.xp}/${_need}`;
    } catch(e) {}

    if (pro) {
      const pw = player.pvpWins || 0, pl = player.pvpLosses || 0;
      const wr = (pw + pl) > 0 ? Math.round((pw / (pw + pl)) * 100) : 0;
      const nextTier = PVP_TIERS.find(t => elo < t.min);
      msg2 += `\n${UI.PRO_MINI}\n💎 *PRO INSIGHT*`;
      msg2 += `\n📊 Win rate: *${wr}%* over ${pw + pl} battles`;
      if (nextTier) msg2 += `\n⏭️ Next: *${nextTier.name}* ${UI.bar(elo, nextTier.min, 8, true)}`;
    }
    msg2 += `\n${FRAME}\n💡 /profile — social card · /attacks · /gear · /skills`;
    msg2 += pro ? `\n${FRAME}` : `\n${FRAME}\n${UI.upsell()}`;

    // Profile cross-link button (menu/plain fallbacks underneath).
    try {
      if (Buttons?.sendButtons) {
        await Buttons.sendButtons(sock, chatId, {
          text: msg2,
          buttons: Buttons.quickReplies([[`📋 View Profile`, `/profile`]]),
        }, msg);
        return;
      }
    } catch (e) { console.error('stats buttons send failed:', e.message); }
    return sock.sendMessage(chatId, { text: msg2 }, { quoted: msg });
  }
};
