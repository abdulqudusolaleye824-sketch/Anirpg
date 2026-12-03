const SkillDescriptions = require('../../rpg/utils/SkillDescriptions');
const SkillManager = require('../../rpg/utils/SkillManager');

// ═══════════════════════════════════════════════════════════════
// SKILL SLOT SYSTEM
// - Up to 5 equipped (7 for Scholars)
// - All unlocked skills stored in "library" (player.availableSkills)
// - /skills swap [equipped#] [library#] — instant hotswap
// - /skills upgrade [#] — spend Nexus to level a skill (max Lv 5)
// - /skills info [name or #] — full details
// - Skill level visually shown: ⬜⬜⬜⬜⬜ → 🟦🟦🟦⬜⬜ etc
// ═══════════════════════════════════════════════════════════════

const SLOT_FILLS = ['⬜','🟦','🟩','🟨','🟧','🟥'];

function skillLevelBar(level, maxLevel=5) {
  const filled = SLOT_FILLS[Math.min(level, 5)];
  return filled.repeat(level) + '⬜'.repeat(Math.max(0, maxLevel-level));
}

function skillUpgradeCost(currentLevel) {
  // Push #97: +70% per level, compounding (45,000 → 76,500 → 130,050 → 221,085). null = already max.
  try { return require('../../rpg/utils/SkillCatalog').skillUpgradeCost(currentLevel); } catch (e) {}
  const lv = Number(currentLevel) || 1; if (lv < 1 || lv >= 5) return null; return Math.round(45000 * Math.pow(1.7, lv - 1));
}

// Push #96h-k: the listed cost IS the charged cost (level discount, job discount, non-Healer heal ×2).
let _SCk = null; try { _SCk = require('../../rpg/utils/SkillCatalog'); } catch (e) {}
// Push #103c: kind tag — passives, buffs, debuffs, heals, summons and damage read differently at a glance.
function kindTagOf(sk) { try { return require('../../rpg/data/SkillLore').TAG[require('../../rpg/data/SkillLore').kindOf(sk)]; } catch (e) { return '💥 DAMAGE'; } }
function realCost(skill, player) { try { if (_SCk && player) return _SCk.effectiveCost(skill, player); } catch (e) {} return Math.max(5, (skill.energyCost || 20) - ((skill.level || 1) - 1) * 3); }
function applySkillLevelBonus(skill, player = null) {
  // Each level: +8% flat damage, -3 energy cost, -1 cooldown (floored)
  const lv = skill.level || 1;
  // Push #103c: single source of truth = SkillCatalog.levelBonus (+12% DMG/lv, cost ×1.75/lv, −1 cd per 2 lv).
  let dmgMult = 1 + (lv - 1) * 0.12, cdReduction = Math.floor((lv - 1) * 0.5), costMult = Math.pow(1.75, lv - 1);
  try { const b = _SCk.levelBonus(skill); dmgMult = b.dmgMult; cdReduction = b.cdReduction; costMult = b.costMult || costMult; } catch (e) {}
  const costReduction = 0;
  return {
    damage: (() => { try { if (player && _SCk.previewDamage) { const d = _SCk.previewDamage(player, skill); if (d > 0) return d; } } catch (e) {} return Math.floor((skill.damage || 0) * dmgMult); })(), // Push #103g (BUG-112): one preview number everywhere
    energyCost: Math.max(5, (skill.energyCost || 20) - costReduction),
    cooldown: Math.max(0, (skill.cooldown || 0) - cdReduction),
    dmgMult, costReduction, cdReduction, costMult
  };
}

// Push #91: Healer heal-skills deal no damage — their upgrades cut the HP
// backlash paid when healing other hunters instead of raising DMG.
function isHealerHealSkill(player, skill) {
  try {
    const base = String(require('../../rpg/utils/ClassPower').baseClassName(player) || '');
    if (!/^healer$/i.test(base)) return false;
    const t = String(skill.type || skill.effect?.type || '').toLowerCase();
    return t.startsWith('heal') || /heal|renew|sanctuary|grace|purify|rebirth/i.test(String(skill.name || ''));
  } catch (e) { return false; }
}
function healerUpgradeLine(skill) {
  const HB = require('../../rpg/utils/HealerBacklash');
  const lv = skill.level || 1;
  return `🩸 Backlash: −${HB.reductionPct(lv)}% (heal an ally for ${HB.tollPct({ level: lv }).toFixed(1)}% of your max HP)`;
}

function getMaxSlots(player) {
  return player.maxSkillSlots || 5;
}

// Push #96h-z21: job skills live in the loadout too (view-only slots; cast with /skill <name> or /skillcmd <name>).
function jobSkillBlock(player, FRAME) {
  try {
    const JSK = require('../../rpg/utils/JobSkills');
    const r = JSK.listFor(player); if (!r.job) return '';
    const open = r.skills.filter(x => x.tier > 0); const locked = r.skills.filter(x => !(x.tier > 0));
    let t = `${FRAME}\n🧭 JOB SKILLS — ${r.job.emoji} ${r.job.name} Lv.${r.level}\n${FRAME}\n`;
    if (!open.length) t += `(none yet — first job skill at Job Lv.1)\n`;
    for (const x of open) { const e = JSK.toEntry(x.def, x.tier); t += `${JSK.KIND_ICON[x.def.kind] || '✨'} *${x.def.name}* T${x.tier} — ${String(e.effect || '').split('\n')[0]}\n`; }
    for (const x of locked) t += `🔒 ${x.def.name} — Job Lv.${x.def.unlock}\n`;
    t += `_Use in battle: /skill <name> · /skillcmd <name> — only while this job is active._\n`;
    return t;
  } catch (e) { return ''; }
}
function fmtSkillLine(skill, idx, player, compact=false) {
  const lv = skill.level || 1;
  const max = skill.maxLevel || 5;
  const bonuses = applySkillLevelBonus(skill, player);
  const bar = skillLevelBar(lv, max);
  const prefix = idx !== undefined ? `${idx+1}. ` : '';
  let _sup = null; try { _sup = _SCk.supportLabel(player, skill); } catch (e) {} // Fix (10-30, BUG-235): buffs/heals show their effect, not "dmg"
  let _trn = null; try { _trn = require('../../rpg/utils/SaiyanSystem').transformSkillNote(skill, player); } catch (e) {} // 12-02: transformation skills show form ATK / Max HP / upkeep-discount, not "dmg"
  if (_trn) _sup = `✨ ${_trn}`;
  if (compact) {
    return `${prefix}*${skill.name}* [Lv${lv}/${max}] ${bar} · ${kindTagOf(skill)}\n   ${_trn ? `✨ ${_trn}` : `${_sup ? _sup : `💥${bonuses.damage}`}`} | ${player.energyColor||'💙'}${realCost(skill, player)} | ⏰${bonuses.cooldown}t\n`;
  }
  return `${prefix}*${skill.name}*\nLv ${lv}/${max}: ${bar}\n${_sup ? _sup : `💥 DMG: ${bonuses.damage}`} | ${player.energyColor||'💙'} ${realCost(skill, player)} | ⏰ ${bonuses.cooldown}t\n`;
}

module.exports = {
  name: 'skills',
  description: '⚔️ Manage your skill loadout — view, swap, upgrade, and level skills',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const player = db.users[sender];
    if (!player) return sock.sendMessage(chatId, { text: '❌ Not registered!' }, { quoted: msg });
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    const action = args[0]?.toLowerCase();
    const className = (player.class && typeof player.class==='object') ? player.class.name : (player.class || 'Classless');
    const maxSlots = getMaxSlots(player);

    // SkillCatalog re-derives the loadout BEFORE anything reads it: locked
    // skills are pushed out of the equipped list and the library, stale copies
    // are refreshed with current numbers, and skills unlocked by a level gained
    // anywhere (even mid-raid) appear instantly.
    try {
      const SC = require('../../rpg/utils/SkillCatalog');
      SC.syncPlayerSkills(player);
      if (!player._skillCatalogSeen && player.skills?.locked?.length) player._skillCatalogSeen = true;
    } catch (e) { console.warn('[SkillCatalog] /skills sync failed:', e.message); }

    const equipped = player.skills?.active || [];
    const library  = player.availableSkills || [];

    // ── MAIN MENU ─────────────────────────────────────────────
    if (!action) {
      let txt = pro ? `${UI.PRO_BAR}\n⚔️ SKILL LOADOUT 💎\n${UI.PRO_BAR}\n👤 ${player.name} [${className} Lv.${player.level}]\n${player.energyColor||'💙'} ${player.stats.energy}/${player.stats.maxEnergy} ${player.energyType||'Energy'}\n🎯 Slots: ${equipped.length}/${maxSlots}${player.origin==='scholar'?' (Scholar +2)':''}\n${UI.PRO_BAR}\n🔮 EQUIPPED SKILLS\n${UI.PRO_BAR}\n` : `⚔️ SKILL LOADOUT\n${UI.FREE_BAR}\n👤 ${player.name} [${className} Lv.${player.level}]\n${player.energyColor||'💙'} ${player.stats.energy}/${player.stats.maxEnergy} ${player.energyType||'Energy'}\n🎯 Slots: ${equipped.length}/${maxSlots}${player.origin==='scholar'?' (Scholar +2)':''}\n${UI.FREE_BAR}\n🔮 EQUIPPED SKILLS\n${UI.FREE_BAR}\n`;
      if ((Number(player.skillUpgradeCredits) || 0) > 0) txt += `🎟️ Skill Upgrade Credits: *${player.skillUpgradeCredits}* — /skills upgrade [slot#] spends them before Nexus\n`; // Push #103c
      if (!equipped.length) {
        txt += '(None equipped)\n';
        try { const _n = require('../../rpg/utils/SkillRunes').stonesOf(player).length; if (_n) txt += `🪨 *${_n} unread rune stone(s)* in your bag — */rune use all* learns them now!\n`; } catch (e) {} // Push #103h (BUG-116)
      } else {
        equipped.forEach((s, i) => { txt += fmtSkillLine(s, i, player, false) + '\n'; });
      }

      if (library.length) {
        txt += `${FRAME}\n📚 SKILL LIBRARY (${library.length})\n${FRAME}\n`;
        library.forEach((s, i) => { txt += fmtSkillLine(s, i, player, true); });
      }

      { // Push #103g (BUG-104/110): PASSIVES are part of the kit — show them on the main card (they never take a slot).
        const passives = (player.skills && player.skills.passive) || [];
        if (passives.length) {
          txt += `${FRAME}\n🛡️ PASSIVES (${passives.length}) — always on, no slot needed\n${FRAME}\n`;
          passives.forEach(p => { txt += `${p.isOrigin ? '🌟' : '⚡'} *${p.name}*${(p.level || 1) > 1 ? ` [Lv${p.level}]` : ''} — ${String(p.effect || p.description || '').split('\n')[0].replace(/^• Passive: /, '').slice(0, 90)}\n`; });
        }
      }
      txt += jobSkillBlock(player, FRAME);
      const nextUnlock = Math.ceil((player.level + 1) / 5) * 5;
      txt += `\n${FRAME}\n📌 COMMANDS\n${FRAME}\n/skills swap [slot#] [library#] — Hotswap skill\n/skills equip [library#] — Add to empty slot\n/skills remove [slot#] — Unequip to library\n/skills upgrade [slot#] — Level up a skill (gold)\n/skills info [slot# or name] — Full skill details\n/skills passives — View passive abilities\n${FRAME}\n${nextUnlock<=90?`💡 Next skill unlocks at Lv *${nextUnlock}*`:''}\n${player.pendingSkillChoice?'🌟 SKILL CHOICE PENDING! Use /choose':''}\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — ${equipped.length}/${maxSlots} slots` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── LOCKED SKILLS ─────────────────────────────────────────
    if (action === 'locked') {
      const locked = (player.skills?.locked || []).slice().sort((a, b) => (a.unlocksAtLevel || 0) - (b.unlocksAtLevel || 0));
      if (locked.length === 0) {
        return sock.sendMessage(chatId, { text: '✅ You have unlocked all available skills!' }, { quoted: msg });
      }
      let txt = pro ? `${UI.PRO_BAR}\n🔒 *LOCKED SKILLS* 💎\n${UI.PRO_BAR}\n\n` : `🔒 *LOCKED SKILLS*\n${UI.FREE_BAR}\n\n`;
      // Push #103c: tag every locked skill by KIND so hunters can tell passives, buffs and damage apart at a glance.
      const kindTag = kindTagOf;
      const counts = {}; locked.forEach(sk => { const k = kindTag(sk); counts[k] = (counts[k] || 0) + 1; });
      txt += Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ') + '\n\n';
      locked.forEach(s => {
        txt += `🔒 [${kindTag(s)}] *${s.name}* — ${(() => { try { const SC = require('../../rpg/utils/SkillCatalog'); return SC.lockReason(player, SC.getRoster(player).find(e => e.name === s.name) || s).replace(/\*/g, '').replace(/`/g, ''); } catch (e) { return s.rankReq ? `${s.rankReq}-Rank skill` : `rune at Lv.${s.unlocksAtLevel || '?'}`; } })()}\n`;
        txt += (s.isPassive || String(s.type || '').toLowerCase() === 'passive') ? `   ${String(s.effect || s.description || '').split('\n')[0].replace(/^• Passive: /, '')}${(s.level || 1) > 1 ? ` | ⬆️ Lv.${s.level}` : ''}\n\n` : `   💥 DMG: ${s.damage} | ⚡ Cost: ${realCost(s, player)} | ⏰ CD: ${s.cooldown}t${(s.level || 1) > 1 ? ` | ⬆️ Lv.${s.level}` : ''}\n\n`;
      });
      txt += `${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — ${locked.length} locked` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── PASSIVES ──────────────────────────────────────────────
    if (action === 'passives') {
      const passives = player.skills?.passive || [];
      let txt = pro ? `${UI.PRO_BAR}\n⚡ PASSIVE ABILITIES 💎\n${UI.PRO_BAR}\n\n` : `⚡ PASSIVE ABILITIES\n${UI.FREE_BAR}\n\n`;
      if (!passives.length) txt += '(None yet)\n';
      else passives.forEach(p => { txt += `${p.isOrigin?'🌟':'⚡'} *${p.name}*\n   ${p.effect}\n\n`; });
      txt += `${FRAME}\nPassives are ALWAYS active.` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — ${passives.length} active` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── INFO ──────────────────────────────────────────────────
    if (action === 'info') {
      const query = args.slice(1).join(' ');
      const idx = parseInt(query) - 1;
      let skill = null;
      if (!isNaN(idx) && idx >= 0) {
        skill = equipped[idx] || library[idx - equipped.length];
      } else {
        skill = [...equipped, ...library].find(s => s.name.toLowerCase().includes(query.toLowerCase()));
      }
      if (!skill) return sock.sendMessage(chatId, { text: `❌ Skill not found!\nUse /skills to see your skills.` }, { quoted: msg });
      let info = (skill.description && !/A powerful combat ability/.test(skill.description)) ? skill : (SkillDescriptions.describeSkill ? SkillDescriptions.describeSkill(className, skill.name) : SkillDescriptions.getSkillDescription(className, skill.name));
      try { const _r0 = _SCk && _SCk.resolveSkill ? _SCk.resolveSkill(player, skill.name, { allowLibrary: true }) : null; if (_r0 && _r0.ok && _r0.entry && _r0.entry.description) info = { ...info, description: _r0.entry.description, effect: _r0.entry.displayEffect || _r0.entry.effect || info.effect, animation: _r0.entry.animation || (info && info.animation) }; } catch (e) {} // Push #103g: words scale with the level
      const bonuses = applySkillLevelBonus(skill, player);
      const lv = skill.level || 1;
      const max = skill.maxLevel || 5;
      const bar = skillLevelBar(lv, max);
      const upgradeCost = lv < max ? skillUpgradeCost(lv) : null;
      let txt = pro ? `${UI.PRO_BAR}\n🔮 *${skill.name}* 💎\n${UI.PRO_BAR}\n` : `🔮 *${skill.name}*\n${UI.FREE_BAR}\n`;
      txt += `🏷️ ${kindTagOf(skill)}${skill.rankReq ? ` · ${skill.rankReq}-Rank` : ''}\n${info?.description || 'A powerful skill.'}\n\n`;
      txt += `📊 STATS (Level ${lv}/${max})\n${bar}\n`;
      { let _trn2 = null; try { _trn2 = require('../../rpg/utils/SaiyanSystem').transformSkillNote(skill, player); } catch (e) {} if (_trn2) txt += `🔁 ${_trn2}\n`; }
      if (isHealerHealSkill(player, skill)) txt += `${healerUpgradeLine(skill)}\n`; else { let _sup2 = null; try { _sup2 = _SCk.supportLabel(player, skill); } catch (e) {} txt += _sup2 ? `✨ Effect: ${_sup2}\n` : `💥 Damage: ${bonuses.damage}\n`; }
      txt += `${player.energyColor||'💙'} Cost: ${realCost(skill, player)} ${player.energyType||'Energy'}\n`;
      txt += `⏰ Cooldown: ${bonuses.cooldown}t\n`;
      { const _trn3 = (() => { try { return require('../../rpg/utils/SaiyanSystem').transformSkillNote(skill, player); } catch (e) { return null; } })();
        if (_trn3) { try { const _f = require('../../rpg/utils/SaiyanSystem').findForm(skill.formName || skill.name); const _up = _f ? require('../../rpg/utils/SaiyanSystem').upkeepFor(_f, lv) : null; txt += `⬆️ Level bonus: form ATK +25%/Lv (×${(1 + 0.25 * (lv - 1)).toFixed(2)} total) · upkeep −20%/Lv (now ${_up != null ? _up : '?'} Ki/action)\n`; } catch (e) {} }
        else if (lv > 1) txt += isHealerHealSkill(player, skill) ? `⬆️ Level bonus: −${require('../../rpg/utils/HealerBacklash').reductionPct(lv)}% backlash · cost ×${bonuses.costMult.toFixed(2)}\n` : `⬆️ Level bonus: +${Math.round((bonuses.dmgMult-1)*100)}% DMG · cost ×${bonuses.costMult.toFixed(2)} (stronger casts drain more)\n`; }
      if (info?.effect) txt += `\n💡 EFFECTS:\n${info.effect}\n`;
      // Push #97: what the skill REALLY does at its current level (support numbers grow with every upgrade).
      try { const _r = _SCk && _SCk.resolveSkill ? _SCk.resolveSkill(player, skill.name) : null; const _e = _r && _r.ok ? _r.entry : null; const _L = _e ? (_e.effectScaled || _SCk.scaledSummary(_e)) : []; if (_L.length) txt += `\n📐 AT LEVEL ${lv}${lv > 1 ? ` (×${(_SCk.supportMult(lv)).toFixed(2)} support · +${Math.round((lv - 1) * 12)}% damage)` : ''}:\n${_L.join('\n')}\n`; } catch (e) {}
      if (info?.animation) txt += `\n🎬 ANIMATION:\n${info.animation.split('\n')[0]}\n`;
      if (upgradeCost) txt += `\n${FRAME}\n⬆️ Upgrade to Lv ${lv+1}: 💠 ${upgradeCost.toLocaleString()} Nexus\n/skills upgrade [slot#]\n`;
      if (lv > 1) { try { const _fee = require('./upgrade-r').resetFee(player); txt += `♻️ Upgrade reset (mod/owner, /upgrade-r): refunds what you paid · fee 💠 ${_fee.toLocaleString()} (reset #${(Number(player.upgradeResetsUsed) || 0) + 1}, ×1.5 each time)\n`; } catch (e) {} } // 10-26
      txt += `${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — Lv.${lv} ${skill.name}` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── UPGRADE (Level up a skill) ─────────────────────────────
    if (action === 'upgrade') {
      const idx = parseInt(args[1]) - 1;
      if (isNaN(idx) || idx < 0) return sock.sendMessage(chatId, { text: `❌ Specify slot number!\n/skills upgrade [#]` }, { quoted: msg });
      const skill = equipped[idx];
      if (!skill) return sock.sendMessage(chatId, { text: `❌ No skill in slot ${idx+1}!` }, { quoted: msg });
      const lv = skill.level || 1;
      const max = skill.maxLevel || 5;
      if (lv >= max) return sock.sendMessage(chatId, { text: `❌ *${skill.name}* is already max level (${max})!` }, { quoted: msg });
      let cost = skillUpgradeCost(lv); let _usedCredit = false;
      // Push #103c: SKILL UPGRADE CREDITS (levels refunded by the revamp) are spent before Nexus.
      if ((Number(player.skillUpgradeCredits) || 0) > 0) { player.skillUpgradeCredits = Number(player.skillUpgradeCredits) - 1; _usedCredit = true; cost = 0; }
      else {
        if ((player.gold||0) < cost) return sock.sendMessage(chatId, { text: `❌ Not enough Nexus!\nNeed: 💠 ${cost.toLocaleString()}\nHave: 💠 ${(player.gold||0).toLocaleString()}` }, { quoted: msg });
        player.gold -= cost;
        try { require('../../rpg/utils/TransactionLog').logSpend(player, 'skill_upgrade', cost, 0); } catch (e) {}
      }
      skill.level = lv + 1;
      if (!Array.isArray(skill.upgradePaid)) skill.upgradePaid = []; skill.upgradePaid.push(_usedCredit ? { from: lv, to: lv + 1, credit: true } : { from: lv, to: lv + 1, nexus: cost }); // 10-26: /upgrade-r refunds exactly what was paid
      const newBonuses = applySkillLevelBonus(skill, player);
      const bar = skillLevelBar(skill.level, max);
      saveDatabase();
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n⬆️ SKILL UPGRADED! 💎\n${UI.PRO_BAR}\n\n🔮 *${skill.name}*` : `⬆️ SKILL UPGRADED!\n${UI.FREE_BAR}\n\n🔮 *${skill.name}*`)+`\nLevel ${lv} → *${skill.level}/${max}*\n${bar}\n\n${isHealerHealSkill(player, skill) ? `🩸 Backlash: −${require('../../rpg/utils/HealerBacklash').reductionPct(skill.level)}% (was −${require('../../rpg/utils/HealerBacklash').reductionPct(lv)}%)` : `💥 DMG: +${Math.round((newBonuses.dmgMult-1)*100)}% boost`}\n${player.energyColor||'💙'} Cost: ${realCost({ ...skill, level: lv }, player)} → *${realCost(skill, player)}* per cast\n${_usedCredit ? `🎟️ Paid with a Skill Upgrade Credit (${player.skillUpgradeCredits} left)` : `💠 Spent: ${cost.toLocaleString()} Nexus`}\n💠 Remaining: ${player.gold.toLocaleString()}\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — Lv.${skill.level}/${max} ${skill.name}` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── SWAP (Equipped ↔ Library hotswap) ─────────────────────
    if (action === 'swap') {
      const slotIdx = parseInt(args[1]) - 1;
      const libIdx  = parseInt(args[2]) - 1;
      if (isNaN(slotIdx) || isNaN(libIdx)) {
        return sock.sendMessage(chatId, { text: `❌ Usage: /skills swap [equipped#] [library#]\nExample: /skills swap 1 3` }, { quoted: msg });
      }
      if (slotIdx < 0 || slotIdx >= equipped.length) return sock.sendMessage(chatId, { text: `❌ Invalid equipped slot! You have ${equipped.length} skills.` }, { quoted: msg });
      if (libIdx < 0 || libIdx >= library.length) return sock.sendMessage(chatId, { text: `❌ Invalid library slot! You have ${library.length} skills in library.` }, { quoted: msg });
      const oldSkill = equipped[slotIdx];
      const newSkill = library[libIdx];
      if (equipped.some((s, i) => i !== slotIdx && String(s.name).toLowerCase() === String(newSkill.name).toLowerCase())) return sock.sendMessage(chatId, { text: `❌ *${newSkill.name}* is already equipped — a skill can only be in your bar once.` }, { quoted: msg });
      equipped[slotIdx] = newSkill;
      library[libIdx] = oldSkill;
      player.skills.active = equipped;
      player.availableSkills = library;
      saveDatabase();
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n🔄 SKILL SWAPPED! 💎\n${UI.PRO_BAR}\n\n❌ Unequipped: *${oldSkill.name}*` : `🔄 SKILL SWAPPED!\n${UI.FREE_BAR}\n\n❌ Unequipped: *${oldSkill.name}*`)+` → library\n✅ Equipped: *${newSkill.name}* (slot ${slotIdx+1})\n\nUse /skills to view your loadout.\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — ${newSkill.name} in slot ${slotIdx+1}` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── EQUIP (Library → Empty slot) ──────────────────────────
    if (action === 'equip' || action === 'learn') {
      const libIdx = parseInt(args[1]) - 1;
      if (isNaN(libIdx) || libIdx < 0) return sock.sendMessage(chatId, { text: `❌ Usage: /skills equip [library#]` }, { quoted: msg });
      if (libIdx >= library.length) return sock.sendMessage(chatId, { text: `❌ Invalid library slot! You have ${library.length} skills.` }, { quoted: msg });
      if (equipped.length >= maxSlots) {
        return sock.sendMessage(chatId, { text: `❌ All ${maxSlots} slots full!\nUse /skills swap [slot#] [library#] to swap.\nOr /skills remove [slot#] to unequip one first.` }, { quoted: msg });
      }
      if (equipped.some(s => String(s.name).toLowerCase() === String(library[libIdx].name).toLowerCase())) return sock.sendMessage(chatId, { text: `❌ *${library[libIdx].name}* is already equipped — a skill can only be in your bar once.` }, { quoted: msg });
      const skill = library.splice(libIdx, 1)[0];
      equipped.push(skill);
      player.skills.active = equipped;
      player.availableSkills = library;
      saveDatabase();
      const bonuses = applySkillLevelBonus(skill, player);
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n✅ SKILL EQUIPPED! 💎\n${UI.PRO_BAR}\n\n🔮 *${skill.name}*` : `✅ SKILL EQUIPPED!\n${UI.FREE_BAR}\n\n🔮 *${skill.name}*`)+` → Slot ${equipped.length}/${maxSlots}\n💥 DMG: ${bonuses.damage} | ${player.energyColor||'💙'} ${bonuses.energyCost} | ⏰ ${bonuses.cooldown}t\n\nUse /skills to view your loadout.\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — ${equipped.length}/${maxSlots} slots` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── REMOVE (Equipped → Library) ───────────────────────────
    if (action === 'remove' || action === 'forget' || action === 'unequip') {
      const idx = parseInt(args[1]) - 1;
      if (isNaN(idx) || idx < 0) return sock.sendMessage(chatId, { text: `❌ Usage: /skills remove [slot#]\nExample: /skills remove 2` }, { quoted: msg });
      if (idx >= equipped.length) return sock.sendMessage(chatId, { text: `❌ No skill in slot ${idx+1}!` }, { quoted: msg });
      const skill = equipped.splice(idx, 1)[0];
      library.push(skill);
      player.skills.active = equipped;
      player.availableSkills = library;
      saveDatabase();
      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n📚 MOVED TO LIBRARY 💎\n${UI.PRO_BAR}\n\n*${skill.name}*` : `📚 MOVED TO LIBRARY\n${UI.FREE_BAR}\n\n*${skill.name}*`)+` → Library slot ${library.length}\n\nSlots: ${equipped.length}/${maxSlots} used\nUse /skills to view your loadout.\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — ${equipped.length}/${maxSlots} slots` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── LIBRARY SHORTHAND ─────────────────────────────────────
    if (action === 'library') {
      if (!library.length) return sock.sendMessage(chatId, { text: `📚 Your skill library is empty!\nUnlock skills by leveling up.` }, { quoted: msg });
      let txt = pro ? `${UI.PRO_BAR}\n📚 SKILL LIBRARY (${library.length}) 💎\n${UI.PRO_BAR}\n\n` : `📚 SKILL LIBRARY (${library.length})\n${UI.FREE_BAR}\n\n`;
      library.forEach((s, i) => { txt += fmtSkillLine(s, i, player, false) + '\n'; });
      txt += `${FRAME}\n/skills equip [#] — Add to loadout\n/skills swap [slot#] [lib#] — Swap` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — ${library.length} banked` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── LOADOUT SHORTHAND ─────────────────────────────────────
    if (action === 'loadout') {
      if (!equipped.length) return sock.sendMessage(chatId, { text: `No skills equipped!\nUse /skills equip [#] to add them.` }, { quoted: msg });
      let txt = pro ? `${UI.PRO_BAR}\n🔮 ACTIVE LOADOUT (${equipped.length}/${maxSlots}) 💎\n${UI.PRO_BAR}\n\n` : `🔮 ACTIVE LOADOUT (${equipped.length}/${maxSlots})\n${UI.FREE_BAR}\n\n`;
      equipped.forEach((s, i) => { txt += fmtSkillLine(s, i, player, false) + '\n'; });
      txt += jobSkillBlock(player, FRAME);
      txt += `${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO LOADOUT* — ${equipped.length}/${maxSlots} equipped` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    return sock.sendMessage(chatId, {
      text: `❌ Unknown command!\n\n/skills — View loadout\n/skills swap [slot#] [lib#]\n/skills equip [lib#]\n/skills remove [slot#]\n/skills upgrade [slot#]\n/skills info [# or name]\n/skills library\n/skills passives`
    }, { quoted: msg });
  }
};