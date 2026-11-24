'use strict';
// Owner-assigned only. Guide source: Crimson Empress class guide supplied by user.
// Hand-written combat animations (class guide mockup). Shown in chat when the skill fires.
const EFFECT_DESCRIPTIONS = {
  'Throne of Absolute Supremacy': 'The Empress turns damage dealt into Authority, unlocking three escalating stages and a raid-long conquest bonus.',
  "The Empress's Last Stand": 'Once per raid, a lethal hit leaves the Empress at 1 HP; in other combat modes the safeguard is available once per battle. It applies across all combat modes.',
  'Imperial Tenacity': 'Her blood-conditioned defenses change with her remaining HP: high-health control immunity gives way to low-health resistance and damage reduction.',
  "Empress's Judgment": 'Issued skills execute low-health non-boss prey; bosses resist execution but take extra damage near defeat.',
  'Royal Blood': 'A share of physical damage becomes healing, and healing beyond full HP is retained as a capped shield.',
  "Empress's Dominion": 'A permanent defensive stance cuts incoming damage and further blunts one oversized hit each turn.',
  'Crown of Ruin': 'The Crown converts a fixed slice of the original DEF stat into ATK once, so defense fuels offense without recursive growth.',
  'Empress Pursuit': 'The Empress keeps her pace through enemy Slow, resisting most of its force while preserving a minimum movement-speed floor.',
  "Crown's Reprisal": 'Once per turn, a direct attacker is answered with a physical counter based on the Empress’s DEF; counters cannot chain.',
  'Crimson Consumption': 'This single-target strike cashes out remaining Bleed damage: the wound is removed and its unprocessed damage detonates immediately.',
  'Crimson Bloodstorm': 'Six area slashes deal cumulative damage and leave a max-HP-based Bleed that ticks for three turns.',
  "Empress's Hand of Onslaught": 'Three single-target hits resolve separately, allowing independent critical rolls and a stronger final strike.',
  "Empress's Final Decree": 'The Empress steals up to 2 or 4 eligible temporary buffs from the target and party allies, preserving each remaining duration; duplicate effects refresh rather than stack.',
  "Sanguine Cataclysm": 'A field-wide blood wave pierces damage immunity without dispelling it; the healthiest enemy is singled out for extra damage.',
  'Imperial Mark': 'A target-bound sigil makes subsequent damage—including the Empress’s Bleed—hit harder; reapplication refreshes rather than stacks.',
  'Crimson Shackles': 'A field-wide impact deals damage while reducing enemy ATK and DEF for a level-scaled duration.',
  'Sanguine Harvest': 'The Empress wounds one target, drains a portion of its maximum HP, recovers a share of that drain, restores Blood, and slows it.',
  'Blood Miasma': 'A wide curse reduces how much healing affected enemies receive; it suppresses recovery rather than blocking actions.',
  "Crown of Diminished Fate": 'The scarlet field lowers enemy critical rate and critical damage, weakening both the frequency and force of critical hits.',
  'Decree of Eternal Subjugation': 'A damaging command lowers target ATK and locks active skills; bosses resist the lock but still take the hit and debuff.',
  'Blood Overdrive': 'A Blood-fueled Monster-style transformation doubles ATK, DEF, SPD, and maximum HP for six turns, grants three turns of damage immunity, then applies four turns of Blood Exhaustion after the form ends.',
  'Crown of Ascension': 'The Empress enters an armored ascendant state, raising ATK/DEF/SPD and greatly reducing incoming damage for five turns.',
  'Crimson Covenant': 'A party-wide blood pact boosts three combat stats and converts each ally’s first incoming damage each turn into healing.',
  'Crown of Carnage': 'A five-turn focus sharpens both critical-hit frequency and critical-hit damage.',
  'Absolute Imperial Authority': 'The throne sustains the party’s resource economy with faster energy recovery and reduced skill costs.',
  'Imperial Blood Rebirth': 'The Empress reverses her own wounds, restores max-HP-based health, cleanses negative statuses, and does not consume the action.',
};

const ANIMS = {
  'Crimson Consumption': "YOUR SUFFERING... SHALL BE YOUR END!\n🩸 The target's existing Bleed effects ignite in burning red flames. Their accumulated damage gathers into a massive blood-red sphere above them. The Empress raises her hand and crushes the sphere; it collapses into a devastating explosion.",
  'Crimson Bloodstorm': "LET THE BLOOD RAIN!\n🌪️ Multiple enormous crimson blades materialize behind the Empress. They launch toward the battlefield one after another, striking every enemy in rapid succession. Each impact releases a burst of blood-red energy, leaving the battlefield engulfed in a violent storm.",
  "Empress's Hand of Onslaught": "BOW BEFORE YOUR EMPRESS!\n👑 A colossal hand made entirely of blood manifests behind the Empress. It mirrors her movements as she lunges toward her target, delivering three devastating strikes. On the final strike, the enormous blood hand closes into a fist and crashes into the enemy, releasing a powerful shockwave.",
  "Empress's Final Decree": "WHAT IS YOURS, IS NOW MINE!\n⚖️ The Empress extends her hand as glowing symbols emerge from the buffs surrounding enemies and allies. The symbols spiral toward her palm and are absorbed into her aura. She closes her fist, releasing a powerful wave of energy toward her target.",
  'Sanguine Cataclysm': "LET THE CATACLYSM BEGIN!\n🌋 The battlefield fractures as enormous pillars of destructive energy erupt beneath every enemy. The ground collapses beneath the highest-HP enemy, releasing a colossal eruption that engulfs their position.",
  'Imperial Mark': "YOU HAVE BEEN CHOSEN!\n🎯 The Empress traces a symbol through the air with one finger. A glowing crimson eye opens beneath the target before an imperial insignia appears above their body, marking them for execution.",
  'Crimson Shackles': "YOUR STRENGTH ENDS HERE!\n⛓️ Enormous iron chains burst from beneath the battlefield and rapidly coil around every enemy. They tighten, forcing their targets downward as their weapons and armor lose their former strength. The chains sink into the ground, leaving the enemies weakened.",
  'Sanguine Harvest': "YOUR BLOOD IS MINE TO CLAIM!\n🩸 The Empress opens her palm, causing the target's blood to rise from their body as floating droplets. The droplets spiral into a blood-red stream and are absorbed into her hand. Her aura intensifies as the target's movements become increasingly sluggish.",
  'Blood Miasma': "LET YOUR WOUNDS REMAIN UNHEALED!\n🌫️ The Empress releases a dense, dark mist that spreads across the battlefield and surrounds every enemy. Whenever restorative energy approaches an affected enemy, the mist draws it inward and consumes it before it can restore them.",
  "Crown of Diminished Fate": "YOUR PRECISION SHALL FAIL YOU!\n👑 A colossal crown materializes above the battlefield. Its jewels fracture as a wave of oppressive energy spreads toward every enemy. Their weapons and attacks visibly lose precision as the crown diminishes their critical striking potential.",
  'Decree of Eternal Subjugation': "YOUR POWER IS MINE TO COMMAND. YOU CANNOT USE IT WITHOUT MY PERMISSION!\n⛓️ The Empress extends her hand toward a single enemy as spectral royal subjects emerge behind her. They converge around the target, restraining their arms and weapons with enormous spectral bindings. She closes her fist; an imperial symbol appears over the enemy. The bindings flash and disappear, leaving the target unable to activate their skills.",
  'Crown of Carnage': "LET EVERY STRIKE BECOME CARNAGE!\n👑 A magnificent crown descends and settles onto the Empress's head. Her eyes illuminate as her weapon transforms, developing an exceptionally sharp and refined appearance. Spectral blades orbit her in perfect synchronization with her movements. The crown releases a final pulse, empowering her critical striking potential.",
};
const skills = [
  ['Throne of Absolute Supremacy','passive',0,'Unlock Level 10. Generates Authority from damage dealt: 1 Authority per 1% of enemy maximum HP, up to 15 per enemy and 90 total. Stage I is always active: ATK +30%, DEF +5%, SPD +5%, Lifesteal +5%. At 50 Authority, Stage II adds ATK +50%, DEF +12%, SPD +10%, Lifesteal +12%. At 90, Stage III adds ATK +70%, DEF +20%, SPD +20%, Lifesteal +20%. Stage bonuses are cumulative. At Stage III, Imperial Conquest grants +1% ATK per enemy defeated, maximum +50%; direct and damage-over-time defeats count. Authority and Conquest reset when the raid ends.'],
  ["The Empress's Last Stand",'passive',0,'Unlock Level 15. Once per raid, survive fatal damage with 1 HP. In other combat modes, the safeguard is once per battle; it applies in every combat mode.'],
  ['Imperial Tenacity','passive',0,'Unlock Level 20. Above 75% HP: immune to Stun, Root and Slow. From 50% through 75% HP: no extra effect. Below 50% HP: 50% chance to resist Stun, 50% chance to resist Root, 25% damage reduction and 60% Slow resistance.'],
  ["Empress's Judgment",'passive',0,'Unlock Level 25. When a skill is issued, execute non-boss enemies below 30% HP. Bosses are not executed; bosses at 15% HP or less take 20% additional damage from the Empress.'],
  ['Royal Blood','passive',0,'Unlock Level 30. Restore HP equal to 20% of physical damage dealt. Excess healing becomes a shield capped at 20% of maximum HP.'],
  ["Empress's Dominion",'passive',0,'Unlock Level 50. Reduce incoming damage by 35%. Once per turn, an attack that would deal more than 10% maximum HP receives an additional 15% damage reduction.'],
  ['Crown of Ruin','passive',0,'Unlock Level 65. Convert 25% of DEF into ATK, using DEF before conversion; never recursively convert.'],
  ['Empress Pursuit','passive',0,'Unlock Level 80. SPD +20%; reduce enemy Slow effectiveness by 40%; retain at least 60% of original SPD while Slowed.'],
  ["Crown's Reprisal",'passive',0,'Unlock Level 100. Once per turn, automatically counter a direct attacker for physical damage equal to 100% of DEF. Counterattacks cannot trigger further counterattacks.'],
  ['Crimson Consumption','damage',590,'Unlock Level 20. Single target; 590% ATK at skill Lv.1, 840% at Lv.5. Consume remaining unprocessed Bleed damage: 100% at Lv.1, 125% at Lv.5; remove consumed Bleed. Works on bosses. Blood cost 60→540; cooldown 5 turns; S-Rank.'],
  ['Crimson Bloodstorm','damage',250,'Unlock Level 10. Six-hit AoE; cumulative 250% ATK at Lv.1, 450% at Lv.5. Bleed 4% target max HP/turn at Lv.1, 8% at Lv.5, lasts 3 turns. Blood cost 45→630; cooldown 4; S-Rank.'],
  ["Empress's Hand of Onslaught",'damage',300,'Unlock Level 45. Three consecutive single-target strikes; cumulative 300% ATK at Lv.1, 480% at Lv.5; final strike +50% / +100% damage respectively. Each hit can crit independently. Blood cost 80→180; cooldown 4; S-Rank.'],
  ["Empress's Final Decree",'damage',350,'Unlock Level 75. Single target, 350% ATK at Lv.1, 650% at Lv.5. Steal up to 2 buffs at Lv.1 (4 at Lv.5) from the target and eligible party allies, removing them from their owners and transferring them to the Empress with their remaining durations; duplicates refresh but never stack; passive and permanent effects cannot be stolen. Cost 100→200; cooldown 5; S-Rank.'],
  ["Sanguine Cataclysm",'damage',250,'Unlock Level 65. AoE physical, 250% ATK at Lv.1, 425% at Lv.5; all enemies hit, highest-HP enemy receives additional damage. Bypasses damage immunity only; does not remove/disable immunity or bypass status immunity. Does not inflict Bleed. Cost 100→200; cooldown 5; S-Rank.'],
  ['Imperial Mark','debuff',150,'Unlock Level 25. Single target, 150% ATK at Lv.1, 250% at Lv.5. Damage amplification +15% / +30% for 3 / 5 turns; reapplication refreshes duration, does not stack. Amplifies Empress direct and Bleed damage. Cost 25→150; cooldown 3; S-Rank.'],
  ['Crimson Shackles','debuff',50,'Unlock Level 55. AoE physical, 50% ATK at Lv.1, 420% at Lv.5. ATK -10% at Lv.1 (-50% at Lv.5) and DEF -7% at Lv.1 (-35% at Lv.5), for 1 turn at Lv.1 (3 turns at Lv.5). Cost 35→300; cooldown 5; S-Rank.'],
  ['Sanguine Harvest','debuff',180,'Unlock Level 25. Single target, 180% ATK at Lv.1, 320% at Lv.5. Drain 10% / 25% target max HP; heal 30% / 62% of drained amount; restore 10% / 40% max Blood; SPD -15% / -30% for 2 turns. Cost 30→100; cooldown 0.'],
  ['Blood Miasma','debuff',0,'Unlock Level 60. AoE Healing Received -25% at Lv.1, -50% at Lv.5; duration 2 / 3 turns. Cost 70→150; cooldown 5; S-Rank.'],
  ["Crown of Diminished Fate",'debuff',0,'Unlock Level 70. CRIT Rate -10% / -20%, CRIT DMG -15% / -30% at skill Lv.1 / Lv.5; duration 2 / 3 turns. Cost 80→160; cooldown 5; S-Rank.'],
  ['Decree of Eternal Subjugation','debuff',300,'Unlock Level 90. Single target, 300% ATK at Lv.1, 550% at Lv.5; ATK -20% / -40%. Skill Lock prevents active skill activation but leaves passives and existing buffs untouched. Lasts 2 / 3 turns. Bosses immune to lock but receive damage and ATK reduction. Cost 100→180; cooldown 5; S-Rank.'],
  ['Blood Overdrive','buff',0,'Unlock Level 20. Doubles ATK, DEF, SPD and maximum HP for 6 turns; immunity to incoming damage for the first 3 turns. Requires and consumes 50% max Blood. Afterwards, Blood Exhaustion for 4 turns: ATK -75%, DEF -25%, SPD -30% and Lifesteal -50% applied as direct stat reductions (active buffs and passives are not removed or disabled). Cooldown 5; S-Rank.'],
  ['Crown of Ascension','buff',0,'Unlock Level 15. For 5 turns: Lv.1 ATK +35%, DEF +20%, SPD +20%, damage reduction 60%; Lv.5 ATK +65%, DEF +40%, SPD +35%, damage reduction 85%. Cost 20→120; cooldown 6; S-Rank.'],
  ['Crimson Covenant','buff',0,'Unlock Level 25. Party ATK +20% / +45%, DEF +15% / +25%, SPD +10% / +20% at skill Lv.1 / Lv.5 for 5 turns. Allies heal 5% / 10% max HP on damage, once per ally per turn. Cost 45→120; cooldown 7; S-Rank.'],
  ['Crown of Carnage','buff',0,'Unlock Level 45. CRIT Rate +10% / +30%, CRIT DMG +15% / +35% at skill Lv.1 / Lv.5 for 5 turns. Cost 80→160; cooldown 5; S-Rank.'],
  ['Absolute Imperial Authority','buff',0,'Unlock Level 35. Party Energy regeneration +15% / +30%, Energy consumption -5% / -15% at skill Lv.1 / Lv.5 for 5 turns. Cost 100→200; cooldown 6; S-Rank.'],
  ['Imperial Blood Rebirth','heal',0,'Unlock Level 85. Restore 20% / 35% max HP and remove 1 / 2 negative status effects at skill Lv.1 / Lv.5. Does not consume a turn or interrupt current action; cannot revive defeated characters. Cost 120→220; cooldown 5; S-Rank.'],
];
module.exports = {
 name:'Crimson Empress', aliases:['CrimsonEmpress','Crimson','Empress','CrimsonEmpressClass'], displayName:'Crimson Empress', emoji:'👑', cmdName:'reign', rarity:'mythic',
 lore:'A class born from the awakening of a child descended from a Berserker and a BloodKnight, inheriting the ferocity of one bloodline and the bloodbound power of the other. An Empress whose authority is written in blood, whose wounds become instruments of power, and whose dominion turns every blessing into an extension of her will.',
 guide: `👑 *CRIMSON EMPRESS — CLASS GUIDE* (100% Mythic, owner-granted only)
A class born from the awakening of a child descended from a Berserker and a BloodKnight, inheriting the ferocity of one bloodline and the bloodbound power of the other. An Empress whose authority is written in blood, whose wounds become instruments of power, and whose dominion turns every blessing into an extension of her will. Every drop of blood strengthens her reign.
🩸 Energy: Blood. Every drop she spills answers her.

*BASE STATS (fixed by the guide)*
• Flat additions: Max HP +75,000 · ATK +21,500 · DEF +17,500 · SPD +100 · Max Blood/Energy +200
• Percentage-point additions: Crit DMG +9% · Lifesteal +9%
• The listed combat-stat amounts are flat; sub-30 values for percentage stats (Crit DMG and Lifesteal) are percentage points.

*DOMAIN — CRIMSON TERRITORY / BLOOD THRONE*
• Empress Enhancements (Lv.1): ATK +40% · DEF +30% · SPD +15% · Crit DMG +25% · Lifesteal +25% · Damage Reduction 45%
• Enemy Suppression (Lv.1): ATK −20% · DEF −20% · SPD −15% · Healing received −25%
• Blood Extraction — every successful attack converts 5% of damage dealt into Blood
• Crimson Execution — each kill restores 15% max HP and grants +2% ATK (max +30% at 15 kills; resets when the Domain ends)
• Bloodline Supremacy — Bleed damage +35%; bleeding enemies heal 25% less
• Eternal Blood Reservoir — Blood capacity ×1.5 while the Domain stands
• Crimson Affliction — attacks and skills inflict Bleed + Burn (4% max HP per turn, 3 turns; no refresh while active)
• Caster regenerates 10% max HP every turn; her moves cannot miss while the Domain stands

*PASSIVES*
• Throne of Absolute Supremacy (Lv.10) — Authority: 1 per 1% of enemy max HP dealt (max 15 per enemy, 90 total). Stage I always: ATK +30% · DEF +5% · SPD +5% · Lifesteal +5%. Stage II (50): +50% / +12% / +10% / +12%. Stage III (90): +70% / +20% / +20% / +20%. Stage III grants Imperial Conquest: +1% ATK per enemy defeated (max +50%). Resets when the raid ends.
• The Empress's Last Stand (Lv.15) — once per raid, survive fatal damage with 1 HP. In other combat modes, it is once per battle; it works in every combat mode.
• Imperial Tenacity (Lv.20) — above 75% HP: immune to Stun, Root and Slow. Below 50% HP: 50% Stun resist, 50% Root resist, 25% damage reduction, 60% Slow resistance.
• Empress's Judgment (Lv.25) — skills execute non-boss enemies below 30% HP; bosses below 15% HP take +20% damage.
• Royal Blood (Lv.30) — heal 20% of physical damage dealt; excess becomes a shield (max 20% max HP).
• Empress's Dominion (Lv.50) — incoming damage −35%; once per turn, hits above 10% max HP take an extra 15% reduction.
• Crown of Ruin (Lv.65) — 25% of DEF becomes ATK (no recursive conversion).
• Empress Pursuit (Lv.80) — SPD +20%; enemy Slow −40%; never below 60% SPD while Slowed.
• Crown's Reprisal (Lv.100) — once per turn, counter a direct attacker for 100% of DEF. Counters cannot trigger counters.

*ACTIVE SKILLS (S-Rank unless noted; values Lv.1 → Lv.5)*
• Crimson Bloodstorm (Lv.10) — six-hit AoE, 250% → 450% ATK; Bleed 4% → 8% max HP/turn for 3 turns. Blood 45→630 · CD 4
• Crown of Ascension (Lv.15) — 5 turns: ATK +35% → +65%, DEF +20% → +40%, SPD +20% → +35%, damage reduction 60% → 85%. Blood 20→120 · CD 6
• Blood Overdrive (Lv.20) — doubles ATK/DEF/SPD and maximum HP for 6 turns, immune for the first 3; consumes 50% max Blood; then Blood Exhaustion 4 turns (ATK −75%, DEF −25%, SPD −30%, Lifesteal −50%). CD 5
• Crimson Consumption (Lv.20) — 590% → 840% ATK, consumes remaining Bleed (100% → 125%). Works on bosses. Blood 60→540 · CD 5
• Imperial Mark (Lv.25) — 150% → 250% ATK; damage taken +15% → +30% for 3 → 5 turns (refresh, no stack). Blood 25→150 · CD 3
• Sanguine Harvest (Lv.25) — 180% → 320% ATK; drains 10% → 25% target max HP, heals 30% → 62% of the drain, restores 10% → 40% max Blood, SPD −15% → −30% for 2 turns. Blood 30→100 · CD 0
• Crimson Covenant (Lv.25) — party ATK +20% → +45%, DEF +15% → +25%, SPD +10% → +20% for 5 turns; allies heal 5% → 10% max HP when damaged (once per ally per turn). Blood 45→120 · CD 7
• Absolute Imperial Authority (Lv.35) — party Energy regen +15% → +30%, skill cost −5% → −15% for 5 turns. Blood 100→200 · CD 6
• Empress's Hand of Onslaught (Lv.45) — three strikes, 300% → 480% ATK; final strike +50% → +100%. Blood 80→180 · CD 4
• Crown of Carnage (Lv.45) — Crit Rate +10% → +30%, Crit DMG +15% → +35% for 5 turns. Blood 80→160 · CD 5
• Crimson Shackles (Lv.55) — AoE 50% → 420% ATK; ATK −10% → −50%, DEF −7% → −35% for 1 → 3 turns. Blood 35→300 · CD 5
• Blood Miasma (Lv.60) — AoE healing received −25% → −50% for 2 → 3 turns. Blood 70→150 · CD 5
• Sanguine Cataclysm (Lv.65) — AoE 250% → 425% ATK, pierces damage immunity (does not remove it), no Bleed. Blood 100→200 · CD 5
• Crown of Diminished Fate (Lv.70) — Crit Rate −10% → −20%, Crit DMG −15% → −30% for 2 → 3 turns. Blood 80→160 · CD 5
• Empress's Final Decree (Lv.75) — 350% → 650% ATK; steals 2 → 4 eligible temporary buffs from the target and party allies (duration kept; duplicates refresh, never stack; passives/permanent effects cannot be stolen). Blood 100→200 · CD 5
• Imperial Blood Rebirth (Lv.85) — restores 20% → 35% max HP, removes 1 → 2 negative statuses; costs no turn; cannot revive. Blood 120→220 · CD 5
• Decree of Eternal Subjugation (Lv.90) — 300% → 550% ATK, ATK −20% → −40%, active skills locked 2 → 3 turns (bosses immune to the lock). Blood 100→180 · CD 5`,
 customOnly:true, ownerOnly:true, rarity:'mythic', qualityFixed:100, energyType:'Blood', energyColor:'🩸',
 maxBonuses:{hp:75000,atk:21500,def:17500,speed:100,maxEnergy:200,critDamage:9,lifesteal:9},
 domain:{name:'Crimson Territory',effect:'Blood Throne',desc:'🩸 *BLOOD THRONE* — the Empress domain. Empress Enhancements (Lv.1): ATK +40%, DEF +30%, SPD +15%, Crit DMG +25%, Lifesteal +25%, Damage Reduction 45%. Enemy Suppression (Lv.1): ATK −20%, DEF −20%, SPD −15%, Healing received −25%. Blood Extraction: every successful attack converts 5% of damage dealt into Blood. Crimson Execution: each kill restores 15% max HP and grants +2% ATK (max +30% at 15 kills; resets when the Domain ends). Bloodline Supremacy: Bleed damage +35%; bleeding enemies heal 25% less. Eternal Blood Reservoir: Blood capacity ×1.5 while the Domain stands. Crimson Affliction: attacks and skills inflict Bleed + Burn (4% max HP per turn, 3 turns; no refresh while active). Caster regenerates 10% max HP every turn; her moves cannot miss while the Domain stands.'}, skills:skills.map(([name,type,maxPotency,desc],i)=>({name,type,maxPotency,desc,singleTarget:['Crimson Consumption','Sanguine Harvest'].includes(name),description:`${EFFECT_DESCRIPTIONS[name]||name} ${desc}`,animation:ANIMS[name]||null,crimsonTransformation:name==='Blood Overdrive',formName:name==='Blood Overdrive'?'Blood Overdrive':null,energyCost:[0,0,0,0,0,0,0,0,0,60,45,80,100,100,25,35,30,70,80,100,0,20,45,80,100,120][i],damagePctLv5:[0,0,0,0,0,0,0,0,0,840,450,480,650,425,250,420,320,0,0,550,0,0,0,0,0,0][i],energyCostLv5:[0,0,0,0,0,0,0,0,0,540,630,180,200,200,150,300,100,150,160,180,0,120,120,160,200,220][i],cooldown:[0,0,0,0,0,0,0,0,0,5,4,4,5,5,3,5,0,5,5,5,5,6,7,5,6,5][i],unlockLevel:[10,15,20,25,30,50,65,80,100,20,10,45,75,65,25,55,25,60,70,90,20,15,25,45,35,85][i],guideIndex:i+1}))
};
