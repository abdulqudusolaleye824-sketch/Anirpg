'use strict';
// Custom-only Saiyan roster. Numeric effects/costs scale by 1.75^(level-1);
// chance, duration, and unlock-level contracts stay fixed.
const skills = [
 {animation: "👊 Ki flares at both palms — five shots, one breath.\n⚡ 60% ATK per hit, five hits: 300% total.\n💨 25% chance each volley leaves the target WEAKENED (2 turns).",
  name:'Saiyan Ki Barrage',emoji:'👹',type:'damage',damagePct:300,energyCost:15,text:'Rapid ki volley: five hits, 60% ATK each (300% total). 25% chance to inflict WEAKEN for 2 turns.',saiyanEffect:'kiBarrage',hits:5,statuses:[{type:'weaken',chance:25,duration:2}],levelScaling:'compound'},
 {animation: "🌊 Both hands cup at the hip. The air bends inward.\n⚡ \"KA-ME-HA-ME-HA!\" — 400% ATK in one white-hot beam.\n🔥 60% chance to leave the target BURNING (3 turns).",
  name:'Saiyan Kamehameha',emoji:'👹',type:'damage',damagePct:400,rank:'B',energyCost:35,text:'Charged beam dealing 400% ATK. 60% chance to inflict BURN for 3 turns.',saiyanEffect:'kamehameha',statuses:[{type:'burn',chance:60,duration:3}],levelScaling:'compound'},
 {animation: "💨 The ground where he stood is suddenly empty.\n⚡ Every incoming attack this turn passes through nothing.\n👊 He reappears behind the attacker — counter for 200% ATK.",
  name:'Saiyan Instant Step',emoji:'👺',type:'buff',damagePct:0,rank:'B',energyCost:30,text:'Evade all incoming damage for 1 turn, then counter the attacker for 200% ATK.',saiyanEffect:'instantStep',immuneTurns:1,counterPct:200,levelScaling:'compound'},
 {animation: "🧬 Blood in the mouth. The Saiyan grins around it.\n⚡ ATK +10% for every 10% HP missing — up to +50% — for 3 turns.\n✨ Every debuff is burned away by the surge — even through stuns.",
  name:'Saiyan Zenkai Surge',emoji:'🧬',type:'buff',damagePct:0,rank:'B',energyCost:40,text:'ATK +10% per 10% HP missing, maximum +50%, for 3 turns. Cleanses ALL debuffs. Can be cast while stunned, frozen or incapacitated (the Saiyan willpower).',saiyanEffect:'zenkaiSurge',dynamicHpAtk:true,cleanse:1,levelScaling:'compound'},
 {animation: "🔴 A crimson shell snaps shut around the body.\n⚡ ATK +60% and SPD +40% for 3 turns.\n💢 The body pays 8% max HP every turn it burns.",
  name:'Saiyan Kaio-Aura Overdrive',emoji:'👺',type:'buff',damagePct:0,rank:'A',energyCost:45,text:'ATK +60% and SPEED +40% for 3 turns. Lose 8% max HP each turn.',saiyanEffect:'kaioAura',buffs:[{stat:'atk',amount:60,duration:3},{stat:'speed',amount:40,duration:3}],selfHpCostPct:8,duration:3,levelScaling:'compound'},
 {animation: "📡 The scouter shrieks — then cracks.\n⚡ 330% ATK straight through 40% of the target's DEF.\n🩸 WEAKEN, guaranteed, for 3 turns.",
  name:'Saiyan Scouter Break',emoji:'🌌',type:'damage',damagePct:330,rank:'A',energyCost:50,text:'330% ATK, ignores 40% DEF, and always inflicts WEAKEN for 3 turns.',saiyanEffect:'scouterBreak',statuses:[{type:'weaken',chance:100,duration:3}],levelScaling:'compound'},
 {animation: "⚡ Both arms extend. The air goes white at the edges.\n💥 480% ATK across the whole enemy line.\n🌀 30% chance each enemy is STUNNED for 1 turn.",
  name:'Saiyan Final Flash',emoji:'👹',type:'damage',damagePct:480,rank:'A',energyCost:65,text:'480% ATK to all enemies. 30% chance to STUN for 1 turn.',saiyanEffect:'finalFlash',statuses:[{type:'stun',chance:30,duration:1}],areaTarget:true,levelScaling:'compound'},
 {animation: "👑 The prince does not shout. He simply decides.\n🩸 Every enemy: ATK −30% and SPD −30% for 2 turns.\n🛡️ His own damage taken falls 30% for 2 turns.",
  name:'Saiyan Royal Presence',emoji:'🌌',type:'debuff',damagePct:0,rank:'S',energyCost:60,text:'All enemies ATK -30% and SPEED -30% for 2 turns; self damage taken -30% for 2 turns.',saiyanEffect:'royalPresence',debuffs:[{stat:'atk',amount:30,duration:2},{stat:'speed',amount:30,duration:2}],selfDamageTakenPct:30,duration:2,areaTarget:true,levelScaling:'compound'},
 {animation: "🌌 Hands rise. Every living thing in the arena is asked for a share.\n⏳ One turn of charging — immune to crowd control while the sphere builds.\n💥 600% ATK to every enemy when it lands.",
  name:'Saiyan Genki Bomb',emoji:'🌌',type:'damage',damagePct:600,rank:'S',energyCost:80,text:'Charge for 1 turn while immune to crowd control, then deal 600% ATK to all enemies.',saiyanEffect:'genkiBomb',chargeTurns:1,chargeCCImmune:true,areaTarget:true,levelScaling:'compound'},
 {animation: "👊 The stance drops low; the whole body becomes a single line.\n⚡ 620% ATK into the opening.\n💀 Non-boss targets below 25% HP are executed outright.",
  name:'Saiyan Pride Finisher',emoji:'👹',type:'damage',damagePct:620,rank:'S',energyCost:80,text:'620% ATK; execute non-boss targets below 25% HP.',saiyanEffect:'prideFinisher',executeBelowPct:25,nonBossOnly:true,levelScaling:'compound'},
 {animation: "🧬 A beaten body remembers.\n📈 Every fight survived below 30% HP adds ATK +1%, up to +15%.\n👑 The Saiyan race has never needed to win the first fight.",
  name:'Saiyan Zenkai Boost',emoji:'🧬',type:'passive',energyCost:0,text:'After each fight survived below 30% HP, permanently gain ATK +1%, up to +15% while Saiyan.',saiyanEffect:'zenkaiBoost',levelScaling:'compound'},
 {animation: "👁️ The eyes stop tracking the fists and start tracking the intent.\n💥 Crit chance +15%.\n🔥 Crit damage +25%.",
  name:'Saiyan Battle Instinct',emoji:'👺',type:'passive',energyCost:0,text:'Critical chance +15%; critical damage +25%.',saiyanEffect:'battleInstinct',levelScaling:'compound'},
 {animation: "💥 The fatal blow lands — and the body refuses the verdict.\n❤️ One per fight: survives at 35% HP instead of dying.\n⚡ ATK +50% for 2 turns, paid for in blood.",
  name:'Saiyan Never Yield',emoji:'🧬',type:'passive',energyCost:0,text:'Once per fight, fatal damage leaves you at 35% HP and grants ATK +50% for 2 turns.',saiyanEffect:'neverYield',levelScaling:'compound'},
 {animation: "🩸 The fight gets easier the stronger the prey.\n⚔️ +20% damage against bosses and higher-rank enemies.\n🛡️ Crowd-control resistance +40%.",
  name:"Saiyan Warrior's Hunger",emoji:'🧬',type:'passive',energyCost:0,text:'+20% damage against bosses and higher-rank enemies; crowd-control resistance +40%.',saiyanEffect:'warriorsHunger',levelScaling:'compound'},
 {animation: "🧬 Royal blood answers its own call.\n❤️ Max HP +20%.\n⚡ Energy regeneration +10%.",
  name:'Saiyan Elite Bloodline',emoji:'🧬',type:'passive',energyCost:0,text:'Max HP +20%; energy regeneration +10%.',saiyanEffect:'eliteBloodline',levelScaling:'compound'},
 {animation: "⚡ The air cracks gold without warning.\n🔥 ATK +50%, crowd-control immunity and +20% lifesteal for 2 turns — 50% chance every turn.\n👑 Eligible forms only — SS, SS2, SS3, SS4, Ultimate Gohan, Majin Vegeta, SSB, Blue Evolved.",
  name:'Saiyan Legendary Surge',emoji:'👹',type:'passive',energyCost:0,text:'Eligible forms: 50% chance each turn to trigger ATK +50%, CC immunity and +20% lifesteal for 2 turns; once per form cast, cannot stack. Eligible: Super Saiyan, SS2, SS3, SS4, Ultimate Gohan, Majin Vegeta, Super Saiyan Blue, Blue Evolved. Excluded: Ultra Instinct (both), Kaioken, Ultra Ego, Super Saiyan God, Super Saiyan Beast, Oozaru.',saiyanEffect:'legendarySurge',levelScaling:'compound'},
];
const SSYS = require('../utils/SaiyanSystem');
const TRANSFORMS = SSYS.FORMS.map(f=>({
 name:f.name,emoji:'✨',type:'buff',damagePct:0,energyCost:0,requiredLevel:f.level,formName:f.name,saiyanEffect:'transformForm',
 animation: SSYS.transformationLine(f,'Saiyan'),
 text:`Transformation skill — unlocks at level ${f.level}. Max HP ×${(SSYS.hpMultFor||(()=>1))(f)}. ${f.name==='Great Ape'?'ATK ×3, SPEED ×0.7.':f.name==='Kaioken'?'×2; stacks on any active form; costs 10% max HP per 5-second upkeep tick.':f.name==='Majin Vegeta'?'ATK ×5.5, DEF ×3.':f.name==='Ultra Ego'?'ATK ×8.5, plus ×0.25 per 10% HP missing (maximum ×10); attacks cost HP.':f.name==='Super Saiyan 4'?'×6.8; requires Great Ape earlier this fight; restores 15% max HP per 5-second upkeep tick; immune to BURN.':f.name==='Blue Evolved'?'×8; ignores 30% DEF.':f.name==='Super Saiyan Beast'?'×8.5; critical damage +50%.':f.name==='Ultra Instinct Sign'?'×9; 40% auto-dodge.':f.name==='Mastered Ultra Instinct'?'×10; 70% auto-dodge; once per fight.':`×${f.mult||1}.`} Upkeep: ${SSYS.upkeepFor(f)} Ki per combat action (${f.tier} tier; −20% per transformation skill level).`
}));
module.exports={name:'Saiyan Warrior',emoji:'🟡',snippet:'Owner-granted custom class; never appears in random awakenings.',skills:[...skills,...TRANSFORMS]};
