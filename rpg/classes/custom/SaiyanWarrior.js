'use strict';

const DOMAIN_DESCRIPTION = `Welcome to the Tournament of Power, Goku's Arena of Endless Fights™. The ground is cracked rock floating over a void of stars, and every punch sends a shockwave through the whole sky. The air hums with raw ki and somewhere in the dark, someone laughs like they're having the time of their life. No fear, no limits, no surrender. You don't walk in here, you POWER UP. A voice cuts through the chaos: “I am the hope of the universe. I am the answer to all living things that cry out for peace. I am protector of the innocent. I am the light that leads to salvation. I am Son Goku!” Time to fight.`;

module.exports = {
  name: 'Saiyan Warrior',
  aliases: ['Saiyan', 'SAIYAN'],
  displayName: 'Saiyan Warrior',
  emoji: '🟡',
  cmdName: 'ki',
  lore: 'A warrior race that grows stronger with every beating it survives. It has never lost a fight it was still alive to finish.',
  guide: `🟡 *SAIYAN WARRIOR — CLASS GUIDE* (100% Mythic, owner-granted only)
🟡 Energy: Ki. A Saiyan grows stronger with every beating it survives.

*PASSIVE BONUSES*
• ATK +75% · SPD +40% · Damage taken −35%
• Saiyan Zenkai Boost: +1% ATK for every fight survived below 30% HP (permanent, max +15%)

*ACTIVE SKILLS (values scale ×1.75 per skill level; chance, duration and unlock level are fixed)*
• Saiyan Ki Barrage — five hits, 60% ATK each (300% total); 25% chance WEAKEN for 2 turns. Ki 15
• Saiyan Kamehameha (B-Rank) — 400% ATK; 60% chance BURN for 3 turns. Ki 35
• Saiyan Instant Step (B-Rank) — evades all damage for 1 turn, then counters for 200% ATK. Ki 30
• Saiyan Zenkai Surge (B-Rank) — ATK +10% per 10% HP missing (max +50%) for 3 turns; cleanses ALL debuffs; castable while stunned/frozen/controlled. Ki 40
• Saiyan Kaio-Aura Overdrive (A-Rank) — ATK +60%, SPD +40% for 3 turns; costs 8% max HP per turn. Ki 45
• Saiyan Scouter Break (A-Rank) — 330% ATK, ignores 40% DEF, guaranteed WEAKEN for 3 turns. Ki 50
• Saiyan Final Flash (A-Rank) — 480% ATK to all enemies; 30% chance STUN for 1 turn. Ki 65
• Saiyan Royal Presence (S-Rank) — all enemies ATK −30%, SPD −30% for 2 turns; self damage taken −30% for 2 turns. Ki 60
• Saiyan Genki Bomb (S-Rank) — charges 1 turn (immune to crowd control), then 600% ATK to all enemies. Ki 80
• Saiyan Pride Finisher (S-Rank) — 620% ATK; executes non-boss targets below 25% HP. Ki 80

*PASSIVES*
• Saiyan Zenkai Boost — +1% ATK per fight survived below 30% HP (permanent, max +15%)
• Saiyan Battle Instinct — Crit chance +15%, Crit damage +25%
• Saiyan Never Yield — once per fight, fatal damage leaves you at 35% HP and grants ATK +50% for 2 turns
• Saiyan Warrior's Hunger — +20% damage against bosses and higher-rank enemies; crowd-control resistance +40%
• Saiyan Elite Bloodline — Max HP +20%, Energy regeneration +10%
• Saiyan Legendary Surge — in eligible forms, 50% chance each turn: ATK +50%, crowd-control immunity, +20% lifesteal for 2 turns (once per form cast, no stacking). Eligible: Super Saiyan, SS2, SS3, SS4, Ultimate Gohan, Majin Vegeta, Super Saiyan Blue, Blue Evolved. Excluded: Ultra Instinct (both), Kaioken, Ultra Ego, Super Saiyan God, Super Saiyan Beast, Oozaru.

*TRANSFORMATIONS (15 forms; Ki upkeep per combat action; each transformation skill level cuts upkeep by 20% and raises the form's ATK multiplier by +25%)*
• Great Ape (Lv.3) — ATK ×3 · DEF ×3 · SPD ×0.7 · Max HP ×3
• Super Saiyan (Lv.5) — ATK ×4 · DEF ×4 · SPD ×4
• Kaioken (Lv.6) — ×2 to ATK/DEF/SPD; can stack ×2 on the active form; 10% max HP cost per upkeep tick while stacked
• Super Saiyan 2 (Lv.8) — ATK/DEF/SPD ×5
• Ultimate Gohan (Lv.9) — ATK/DEF/SPD ×5; no post-form Weaken/Bleed
• Majin Vegeta (Lv.10) — ATK ×5.5 · DEF ×3 · SPD ×1
• Super Saiyan 3 (Lv.12) — ATK/DEF/SPD ×6
• Super Saiyan God (Lv.20) — ATK/DEF/SPD ×6.5
• Super Saiyan 4 (Lv.22) — ATK/DEF/SPD ×6.8; requires Great Ape earlier this fight; restores 15% max HP per upkeep tick; immune to BURN
• Super Saiyan Blue (Lv.25) — ATK/DEF/SPD ×7
• Blue Evolved (Lv.30) — ATK/DEF/SPD ×8; ignores 30% DEF
• Super Saiyan Beast (Lv.40) — ATK/DEF/SPD ×8.5; Crit DMG +50%
• Ultra Ego (Lv.45) — starts at ×8.5, +0.25 per 10% HP missing (max ×10); loses HP equal to 10% of damage dealt on each landed hit
• Ultra Instinct Sign (Lv.50) — ATK/DEF/SPD ×9; 40% auto-dodge
• Mastered Ultra Instinct (Lv.60) — ATK/DEF/SPD ×10; 70% auto-dodge; once per fight

*UPKEEP & AFTERMATH*
• Ki upkeep by tier (per combat action): base 10 · ascended 15 · God 5 · SS4 20 · transcendent 30. Kaioken stack adds its own 10 Ki.
• Ending a form applies Weaken and Bleed; duration grows by 1 turn per 5 turns held (max +3). Ultimate Gohan skips this aftermath; switching forms does not trigger it.
• Great Ape is Oozaru; Super Saiyan 4 requires Great Ape earlier in the same fight.
• Legendary Surge can trigger only in its eight listed eligible forms; the separate passive description above gives the full eligibility list.

*DOMAIN — HOPE OF THE UNIVERSE*
• Flavor only: the Tournament of Power arena. No stat effects.`,
  variant: 'Alien',
  customOnly: true,
  qualityFixed: 100,
  energyType: 'Ki',
  energyColor: '🟡',
  maxBonuses: { hp: 280, atk: 150, def: 60, speed: 60, maxEnergy: 60 },
  passiveBonuses: { atk: 75, speed: 40, dmgTaken: -35 },
  domain: { name: 'Hope of the Universe', description: DOMAIN_DESCRIPTION, flavorOnly: true },
  skills: [
    { name: 'Saiyan Ki Barrage', type: 'damage', maxPotency: 300, desc: 'Rapid ki volley: five hits, 60% ATK each (300% total); 25% chance to inflict WEAKEN for 2 turns.' },
    { name: 'Saiyan Kamehameha', type: 'damage', maxPotency: 400, desc: 'Charged beam: 400% ATK; 60% chance to inflict BURN for 3 turns.' },
    { name: 'Saiyan Instant Step', type: 'buff', maxPotency: 200, desc: 'Evade all damage for 1 turn, then counter for 200% ATK.' },
    { name: 'Saiyan Zenkai Surge', type: 'buff', maxPotency: 50, desc: 'ATK +10% per 10% HP missing (maximum +50%) for 3 turns; cleanses ALL debuffs; castable while stunned, frozen or incapacitated.' },
    { name: 'Saiyan Kaio-Aura Overdrive', type: 'buff', maxPotency: 60, desc: 'ATK +60% and SPEED +40% for 3 turns; lose 8% max HP each turn.' },
    { name: 'Saiyan Scouter Break', type: 'damage', maxPotency: 330, desc: '330% ATK; ignores 40% DEF; always inflicts WEAKEN for 3 turns.' },
    { name: 'Saiyan Final Flash', type: 'damage', maxPotency: 480, desc: '480% ATK damage to all enemies; 30% chance to STUN for 1 turn.' },
    { name: 'Saiyan Royal Presence', type: 'debuff', maxPotency: 30, desc: 'All enemies ATK -30% and SPEED -30% for 2 turns; self damage taken -30% for 2 turns.' },
    { name: 'Saiyan Genki Bomb', type: 'damage', maxPotency: 600, desc: 'Charge for 1 turn, immune to crowd control while charging, then deal 600% ATK to all enemies.' },
    { name: 'Saiyan Pride Finisher', type: 'damage', maxPotency: 620, desc: '620% ATK; executes non-boss targets below 25% HP.' },
    { name: 'Saiyan Zenkai Boost', type: 'passive', maxPotency: 15, desc: 'After each fight survived below 30% HP, permanently gain 1% ATK (maximum +15% while Saiyan).' },
    { name: 'Saiyan Battle Instinct', type: 'passive', maxPotency: 25, desc: 'Critical chance +15%; critical damage +25%.' },
    { name: 'Saiyan Never Yield', type: 'passive', maxPotency: 50, desc: 'Once per fight, fatal damage leaves you at 35% HP and grants ATK +50% for 2 turns.' },
    { name: "Saiyan Warrior's Hunger", type: 'passive', maxPotency: 40, desc: '+20% damage against bosses and higher-rank enemies; crowd-control resistance +40%.' },
    { name: 'Saiyan Elite Bloodline', type: 'passive', maxPotency: 20, desc: 'Max HP +20%; energy regeneration +10%.' },
    { name: 'Saiyan Legendary Surge', type: 'passive', maxPotency: 50, desc: 'While in an eligible form, each turn has a 50% chance to trigger a Legendary Surge: ATK +50%, crowd-control immunity, and +20% lifesteal for 2 turns; once per form cast, cannot stack. Eligible: Super Saiyan, SS2, SS3, SS4, Ultimate Gohan, Majin Vegeta, Super Saiyan Blue, Blue Evolved. Excluded: Ultra Instinct, Kaioken, Ultra Ego, Super Saiyan God, Super Saiyan Beast, Oozaru.' },
  ].map(sk => {
    // Hand-written animation from the structured Saiyan roster (same line the
    // revamp path uses) so both entry points show the same call-out.
    try { const spec = require('../../data/SaiyanSkillSpec'); const hit = spec.skills.find(x => x.name === sk.name); if (hit && hit.animation) sk.animation = hit.animation; } catch (e) {}
    return sk;
  }).concat(require('../../utils/SaiyanSystem').FORMS.map(f => ({
    name: f.name, type: 'buff', maxPotency: 0,
    desc: `Transformation skill — unlocks at level ${f.level}; requires /ki ${f.name}. ${f.name==='Great Ape'?'ATK ×3, DEF ×3, SPD ×0.7, max HP ×3.':f.name==='Kaioken'?'×2; stacks on any active form; costs 10% max HP per 5-second upkeep tick.':f.name==='Majin Vegeta'?'ATK ×5.5, DEF ×3.':f.name==='Ultra Ego'?'ATK ×8.5, plus ×0.25 per 10% HP missing (maximum ×10); loses HP equal to 10% of damage dealt on each landed hit.':f.name==='Super Saiyan 4'?'×6.8; requires Great Ape earlier this fight; restores 15% max HP per 5-second upkeep tick; immune to BURN.':f.name==='Blue Evolved'?'×8; ignores 30% DEF.':f.name==='Super Saiyan Beast'?'×8.5; critical damage +50%.':f.name==='Ultra Instinct Sign'?'×9; 40% auto-dodge.':f.name==='Mastered Ultra Instinct'?'×10; 70% auto-dodge; once per fight.':'×'+(f.mult||1)+'.'} Upkeep: ${require('../../utils/SaiyanSystem').upkeepFor(f)} Ki per combat action (${f.tier} tier; −20% per transformation skill level).`,
    animation: require('../../utils/SaiyanSystem').transformationLine(f, 'Saiyan'),
    unlockLevel: f.level,
  }))),
};
