'use strict';
// ═══════════════════════════════════════════════════════════════════════════
// Push #95 — DOMAIN SYSTEM
//   • Every hunter unlocks a Domain at Lv.20: ONE of the 10 effects of their
//     class, rolled at random, PERMANENT. Announced in DM (Pro) or the GC.
//   • Domain Lv.1 → 100 with Upgrade Points: 10 to Lv.2, 15 to Lv.3, +5 each
//     level after. Magnitude and duration scale with level.
//   • /domain expand — 350 energy at Lv.1, −5% every 2 levels (floor 30%); lasts 2 turns at Lv.1,
//     +1 turn every 2 levels (Lv.10 → 6, Lv.20 → 11). Buffs the whole party, debuffs every enemy.
//   • ONE domain per arena. Clash rules:
//       monster ↔ hunter : stronger entity (domain power) wins
//       hunter  ↔ hunter : class quality first, then domain power
//   • Every BOSS, and dungeon / raid monsters of rank B and above, may expand
//     their own domain: hunters are crushed (ATK/DEF down, damage taken up)
//     and take a devastating burst.
//   Effects are delivered as `tempBuffs` prefixed `domain:` — the same rails
//   the skills use, so raids, dungeons, instances and PvP all honour them.
// ═══════════════════════════════════════════════════════════════════════════

const CAST_ENERGY = 350;
const CASTER_REGEN_PCT = 10; // Push #96h-q
const MAX_LEVEL = 100;
const UP_SHARE_CAP = 20;

// 10 archetypes. Numbers are the Lv.1 base; scale ×(1 + (lv−1)·0.02) → ~3× at Lv.100.
// ally = tempBuffs on the caster's party; enemy = tempBuffs on every foe.
const ARCHETYPES = [
  // Push #96h-o: REVAMPED — roughly 2.5× the old numbers; every archetype now also shapes damage.
  { key: 'onslaught',  ally: { atk: 45, crit: 15, armorPen: 10 },                 enemy: { def: -30 } },
  { key: 'bastion',    ally: { def: 50, damageTaken: -30, atk: 15 },              enemy: { atk: -25 } },
  { key: 'tempo',      ally: { speed: 45, dodge: 20, atk: 15 },                   enemy: { speed: -35 } },
  { key: 'vampiric',   ally: { lifesteal: 25, atk: 25 },                          enemy: { damageTaken: 25 } },
  { key: 'execution',  ally: { crit: 30, armorPen: 35, atk: 20 },                 enemy: { def: -25, dodge: -20 } },
  { key: 'suppression',ally: { damageTaken: -20, atk: 15 },                       enemy: { atk: -40, speed: -25 } },
  { key: 'sanctuary',  ally: { regen: 10, def: 25, damageTaken: -15, atk: 10 },   enemy: { atk: -10 } },
  { key: 'mirror',     ally: { reflect: 40, def: 20, atk: 10 },                   enemy: { damageTaken: 15 } },
  { key: 'overload',   ally: { atk: 60, crit: 10, damageTaken: 10 },              enemy: { damageTaken: 20 } },
  { key: 'sovereign',  ally: { atk: 25, def: 25, speed: 20, crit: 10 },           enemy: { atk: -15, def: -15 } },
];

// Push #96h-o: CLASS KITS — every class stamps its identity on top of the archetype:
// extra ally boosts, extra enemy debuffs, STATUS EFFECTS forced on every enemy, and an
// opening BURST (% of the caster's ATK) the moment the domain closes over the field.
const CLASS_KITS = {
  Berserker:    { ally: { atk: 40, crit: 10, lifesteal: 10 }, enemy: { speed: -20 }, statuses: [{ type: 'stun', chance: 50, duration: 1 }, { type: 'bleed', chance: 100, duration: 3 }, { type: 'trueslow', chance: 100, duration: 3 }], burst: 250 },
  Warrior:      { ally: { atk: 30, def: 20 }, enemy: { def: -15 }, statuses: [{ type: 'stun', chance: 45, duration: 1 }, { type: 'weaken', chance: 100, duration: 3 }], burst: 200 },
  Knight:       { ally: { def: 40, damageTaken: -15 }, enemy: { atk: -15 }, statuses: [{ type: 'stun', chance: 40, duration: 1 }, { type: 'trueslow', chance: 80, duration: 2 }], burst: 150 },
  Paladin:      { ally: { def: 25, regen: 6, atk: 15 }, enemy: { atk: -15 }, statuses: [{ type: 'blind', chance: 80, duration: 2 }, { type: 'weaken', chance: 100, duration: 3 }], burst: 180 },
  Warlord:      { ally: { atk: 30, def: 15, speed: 10 }, enemy: { atk: -15, def: -15 }, statuses: [{ type: 'fear', chance: 100, duration: 3 }, { type: 'trueslow', chance: 70, duration: 2 }], burst: 200 },
  BloodKnight:  { ally: { lifesteal: 25, atk: 25 }, enemy: { damageTaken: 15 }, statuses: [{ type: 'bleed', chance: 100, duration: 4 }, { type: 'weaken', chance: 80, duration: 3 }], burst: 220 },
  DragonKnight: { ally: { atk: 35, def: 15 }, enemy: { def: -15 }, statuses: [{ type: 'burn', chance: 100, duration: 3 }, { type: 'fear', chance: 70, duration: 2 }], burst: 260 },
  Archer:       { ally: { crit: 25, armorPen: 20, atk: 25 }, enemy: { dodge: -25 }, statuses: [{ type: 'stun', chance: 75, duration: 1 }, { type: 'bleed', chance: 100, duration: 3 }], burst: 240 },
  Ranger:       { ally: { crit: 15, speed: 20, atk: 20 }, enemy: { speed: -20 }, statuses: [{ type: 'poison', chance: 100, duration: 4 }, { type: 'trueslow', chance: 100, duration: 3 }], burst: 200 },
  Rogue:        { ally: { crit: 25, dodge: 15, atk: 20 }, enemy: { def: -20 }, statuses: [{ type: 'bleed', chance: 100, duration: 3 }, { type: 'blind', chance: 80, duration: 2 }], burst: 220 },
  Assassin:     { ally: { crit: 35, armorPen: 25, atk: 20 }, enemy: { def: -20 }, statuses: [{ type: 'poison', chance: 100, duration: 4 }, { type: 'silence', chance: 70, duration: 2 }], burst: 300 },
  ShadowDancer: { ally: { dodge: 25, speed: 25, atk: 20 }, enemy: { dodge: -20 }, statuses: [{ type: 'blind', chance: 100, duration: 3 }, { type: 'bleed', chance: 80, duration: 3 }], burst: 220 },
  Phantom:      { ally: { dodge: 25, atk: 20 }, enemy: { atk: -15 }, statuses: [{ type: 'fear', chance: 100, duration: 3 }, { type: 'blind', chance: 70, duration: 2 }], burst: 200 },
  Bard:         { ally: { dodge: 20, atk: 15, crit: 10 }, enemy: { atk: -20, dodge: -15 }, statuses: [{ type: 'silence', chance: 80, duration: 2 }, { type: 'blind', chance: 100, duration: 3 }], burst: 180 },
  Druid:        { ally: { def: 25, regen: 6, atk: 10 }, enemy: { speed: -20 }, statuses: [{ type: 'poison', chance: 100, duration: 4 }, { type: 'trueslow', chance: 100, duration: 3 }], burst: 170 },
  Monk:         { ally: { speed: 25, def: 20, atk: 20 }, enemy: { speed: -15 }, statuses: [{ type: 'paralyze', chance: 60, duration: 1 }, { type: 'weaken', chance: 100, duration: 3 }], burst: 220 },
  Mage:         { ally: { atk: 40, crit: 10 }, enemy: { def: -20 }, statuses: [{ type: 'burn', chance: 100, duration: 3 }, { type: 'freeze', chance: 50, duration: 1 }], burst: 300 },
  Elementalist: { ally: { atk: 35 }, enemy: { def: -15, speed: -15 }, statuses: [{ type: 'burn', chance: 100, duration: 3 }, { type: 'freeze', chance: 60, duration: 1 }, { type: 'paralyze', chance: 40, duration: 1 }], burst: 280 },
  SpellBlade:   { ally: { atk: 30, crit: 15, armorPen: 15 }, enemy: { def: -15 }, statuses: [{ type: 'silence', chance: 80, duration: 2 }, { type: 'burn', chance: 80, duration: 2 }], burst: 240 },
  Chronomancer: { ally: { speed: 40, dodge: 15, atk: 15 }, enemy: { speed: -40 }, statuses: [{ type: 'trueslow', chance: 100, duration: 4 }, { type: 'freeze', chance: 60, duration: 1 }], burst: 180 },
  Necromancer:  { ally: { lifesteal: 20, atk: 25 }, enemy: { atk: -15, def: -10 }, statuses: [{ type: 'curse', chance: 100, duration: 3 }, { type: 'fear', chance: 80, duration: 2 }, { type: 'poison', chance: 80, duration: 3 }], burst: 220 },
  Shaman:       { ally: { regen: 6, atk: 20, def: 15 }, enemy: { atk: -15 }, statuses: [{ type: 'weaken', chance: 100, duration: 3 }, { type: 'paralyze', chance: 50, duration: 1 }], burst: 180 },
  Healer:       { ally: { regen: 15, def: 25, damageTaken: -20, atk: 10 }, enemy: { atk: -20 }, statuses: [{ type: 'blind', chance: 80, duration: 2 }, { type: 'weaken', chance: 80, duration: 3 }], burst: 120 },
  Summoner:     { ally: { atk: 25, def: 15 }, enemy: { speed: -15 }, statuses: [{ type: 'bleed', chance: 80, duration: 3 }, { type: 'fear', chance: 70, duration: 2 }], burst: 200 },
  Devourer:     { ally: { lifesteal: 30, atk: 30 }, enemy: { def: -15, atk: -10 }, statuses: [{ type: 'weaken', chance: 100, duration: 3 }, { type: 'bleed', chance: 100, duration: 3 }], burst: 250 },
  Senku:        { ally: { crit: 20, armorPen: 25, atk: 20 }, enemy: { def: -25, dodge: -15 }, statuses: [{ type: 'paralyze', chance: 60, duration: 1 }, { type: 'poison', chance: 100, duration: 3 }], burst: 220 },
  'Crimson Empress': { ally: { atk: 40, def: 30, speed: 15, critDamage: 25, lifesteal: 25, damageTaken: -45 }, enemy: { atk: -20, def: -20, speed: -15, healingReceived: -25 }, statuses: [{ type: 'bleed', chance: 100, duration: 3 }, { type: 'burn', chance: 100, duration: 3 }], burst: 0 },
  Monster:      { ally: { atk: 40, def: 20 }, enemy: { atk: -15 }, statuses: [{ type: 'fear', chance: 100, duration: 3 }, { type: 'bleed', chance: 100, duration: 3 }], burst: 260 },
};
const GENERIC_KIT = { ally: { atk: 20, def: 10 }, enemy: { atk: -10 }, statuses: [{ type: 'weaken', chance: 100, duration: 2 }], burst: 150 };
function kitFor(cls) { return CLASS_KITS[cls] || GENERIC_KIT; }
const STATUS_LABEL = { stun: 'STUN', bleed: 'BLEED', trueslow: 'SLOW', weaken: 'WEAKEN', blind: 'BLIND', fear: 'FEAR', burn: 'BURN', poison: 'POISON', freeze: 'FREEZE', paralyze: 'PARALYZE', silence: 'SILENCE', curse: 'CURSE' };

// 10 names per class, mapped to archetypes in order.
const CLASS_DOMAINS = {
  Archer:       ['Rain of Arrows', 'Thornwood Palisade', 'Windrunner Range', 'Bloodhawk Hunt', 'Deadeye Killzone', 'Pinning Volley', 'Ranger\'s Clearing', 'Ricochet Grove', 'Meteor Barrage', 'Sovereign Sky'],
  Knight:       ['Crusader\'s March', 'Unbreakable Bulwark', 'Vanguard Stride', 'Crimson Oath', 'Judgement Line', 'Shieldwall Lock', 'Hallowed Keep', 'Mirror Plate', 'Overwhelming Charge', 'Sovereign Banner'],
  Mage:         ['Arcane Torrent', 'Runic Sanctum', 'Chrono Weave', 'Soulfire Circle', 'Nullpoint Focus', 'Gravity Well', 'Meditation Field', 'Reflective Ward', 'Mana Overload', 'Archmage\'s Court'],
  Monk:         ['Thousand Fists', 'Iron Body Temple', 'Flowing River Stance', 'Chi Siphon', 'Pressure Point Field', 'Stillness Mandala', 'Lotus Sanctuary', 'Rebounding Palm', 'Burning Spirit', 'Enlightened Realm'],
  Rogue:        ['Blade Storm', 'Shadow Cover', 'Phantom Streets', 'Bleeding Alley', 'Assassin\'s Killroom', 'Trap Maze', 'Thieves\' Den', 'Smoke Mirror', 'Reckless Gambit', 'Underworld Throne'],
  Shaman:       ['Spirit Storm', 'Totem Circle', 'Wind Spirit Dance', 'Soul Leech Grounds', 'Hexed Earth', 'Ancestral Silence', 'Healing Springs', 'Spirit Mirror', 'Primal Frenzy', 'Great Spirit\'s Court'],
  Warlord:      ['War Drums', 'Iron Phalanx', 'Forced March', 'Bloodied Banner', 'Siege Breaker', 'Commander\'s Suppression', 'Rally Camp', 'Shield Reflection', 'Total War', 'Warlord\'s Dominion'],
  Warrior:      ['Battle Fury', 'Stone Wall Stance', 'Charging Ground', 'Bloodrage Field', 'Cleaving Arena', 'Intimidation Zone', 'Veteran\'s Rest', 'Counter Plate', 'Berserker\'s Edge', 'Champion\'s Ring'],
  Assassin:     ['Death Waltz', 'Veiled Shroud', 'Ghost Steps', 'Bloodletting Field', 'Execution Ground', 'Poisoned Fog', 'Hidden Refuge', 'Blade Mirror', 'All-In Strike', 'Night Lord\'s Domain'],
  BloodKnight:  ['Crimson Onslaught', 'Blood Bastion', 'Hemorrhage Rush', 'Sanguine Feast', 'Heartseeker Field', 'Blood Curse', 'Crimson Chapel', 'Blood Mirror', 'Blood Frenzy', 'Blood Sovereign'],
  Elementalist: ['Elemental Fury', 'Earthen Bulwark', 'Gale Domain', 'Tidal Drain', 'Lightning Focus', 'Frost Suppression', 'Verdant Sanctuary', 'Prism Mirror', 'Elemental Overload', 'Primordial Court'],
  Necromancer:  ['Legion of Bone', 'Ossuary Wall', 'Wraith March', 'Soul Harvest', 'Grave Judgement', 'Dread Miasma', 'Crypt of Rest', 'Bone Mirror', 'Death Surge', 'Lich King\'s Realm'],
  Paladin:      ['Holy Charge', 'Divine Aegis', 'Righteous Stride', 'Consecrated Vigor', 'Smiting Ground', 'Holy Suppression', 'Sanctuary of Light', 'Radiant Mirror', 'Zealot\'s Fury', 'Kingdom of Light'],
  Ranger:       ['Hunter\'s Volley', 'Thicket Wall', 'Trailblazer\'s Pace', 'Predator\'s Feast', 'Marked Prey Field', 'Snare Woods', 'Forest Sanctuary', 'Deflecting Canopy', 'Wild Barrage', 'Warden of the Wilds'],
  SpellBlade:   ['Runeblade Tempest', 'Warded Steel', 'Blink Step Arena', 'Mana Leech Edge', 'Arcane Execution', 'Sigil Lockdown', 'Enchanted Refuge', 'Spell Mirror', 'Overcharged Blade', 'Spellsword Sovereign'],
  DragonKnight: ['Dragon\'s Roar', 'Scale Fortress', 'Wyvern Rush', 'Drake\'s Hunger', 'Talon Execution', 'Dragonfear', 'Dragon\'s Hoard', 'Scale Mirror', 'Dragonfire Overload', 'Dragon Sovereign'],
  Healer:       ['Radiant Pulse', 'Guardian Blessing', 'Swift Grace', 'Life Exchange', 'Purging Light', 'Pacifying Field', 'Grand Sanctuary', 'Blessing Mirror', 'Overflowing Grace', 'Saint\'s Realm'],
  ShadowDancer: ['Dance of Blades', 'Shadow Veil', 'Twilight Waltz', 'Shadow Feast', 'Silent Execution', 'Dusk Suppression', 'Umbral Refuge', 'Shadow Mirror', 'Reckless Dance', 'Shadow Court'],
  Summoner:     ['Beast Rush', 'Familiar Wall', 'Spirit Pace', 'Summoner\'s Tithe', 'Pack Execution', 'Binding Circle', 'Familiar\'s Rest', 'Warding Familiars', 'Horde Overload', 'Grand Summoner\'s Court'],
  Berserker:    ['Blood Frenzy', 'Rage Armor', 'Unstoppable Rush', 'Savage Feast', 'Skullsplitter Ground', 'Terror Roar', 'Warrior\'s Second Wind', 'Pain Mirror', 'Deathwish', 'Berserker King'],
  Chronomancer: ['Accelerated Assault', 'Stasis Field', 'Time Dilation', 'Borrowed Time', 'Fated Strike', 'Slowed Hourglass', 'Rewind Sanctuary', 'Echo Mirror', 'Temporal Overload', 'Master of Hours'],
  Devourer:     ['Endless Hunger', 'Devoured Shell', 'Ravenous Sprint', 'Consuming Maw', 'Gnashing Execution', 'Starving Field', 'Gorged Rest', 'Regurgitation', 'Gluttony Overload', 'Apex Devourer'],
  Phantom:      ['Spectral Barrage', 'Ethereal Wall', 'Phase Shift', 'Soul Siphon', 'Haunting Execution', 'Chilling Presence', 'Ghostly Refuge', 'Phantasm Mirror', 'Wraith Overload', 'Phantom Sovereign'],
  Senku:        ['Scientific Assault', 'Reinforced Lab', 'Kinetic Momentum', 'Chemical Siphon', 'Precision Analysis', 'Nerve Gas Field', 'Medical Tent', 'Optical Mirror', 'Overclocked Reactor', 'Kingdom of Science'],
  Bard:         ['Crescendo Volley', 'Chorus of Shields', 'Allegro Steps', 'Siphoning Serenade', 'Final Note', 'Dirge of Dread', 'Quiet Refrain', 'Mirror Melody', 'Reckless Fortissimo', 'Grand Overture'],
  Druid:        ['Thorn Barrage', 'Bark of the Elder', 'Stampede Grove', 'Rootdrink', 'Predator\'s Pounce', 'Spore Dread', 'Sanctuary Glade', 'Still Pond Mirror', 'Wildfire Heart', 'Worldtree Court'],
  Monster:      ['Feral Rampage', 'Chitin Fortress', 'Predator Sprint', 'Devouring Ground', 'Apex Kill Zone', 'Primal Terror', 'Den of the Beast', 'Hide Reflection', 'Rampage Overload', 'Monarch of Beasts'],
};
CLASS_DOMAINS['Crimson Empress'] = Array(10).fill('Crimson Territory');

const GENERIC = ['Awakened Will', 'Iron Resolve', 'Quick Instinct', 'Hungry Spirit', 'Sharpened Focus', 'Cold Presence', 'Quiet Ground', 'Stubborn Mirror', 'Reckless Heart', 'Hunter\'s Authority'];

const STAT_LABEL = { atk: 'ATK', def: 'DEF', speed: 'SPD', crit: 'Crit', critDamage: 'Crit DMG', dodge: 'Dodge', damageTaken: 'Damage taken', healingReceived: 'Healing received', lifesteal: 'Lifesteal', armorPen: 'Armor pierce', reflect: 'Reflect', regen: 'HP regen/turn' };

function _cls(player) { try { const CS=require('./ClassSystem'); const raw=require('./ClassPower').baseClassName(player)||player?.class; return (CS.resolveClassName&&CS.resolveClassName(raw))||raw||null; } catch (e) { return (player && player.class) || null; } }
function _quality(player) { try { return require('./ClassPower').quality(player); } catch (e) { return 100; } }
function _isPro(p) { try { return require('./UI').isPro(p); } catch (e) { return false; } }
function _max(p) { try { return require('./GearSystem').effectiveMaxHp(p) || p.stats.maxHp || 100; } catch (e) { return (p && p.stats && p.stats.maxHp) || 100; } }

function effectFor(cls, idx) {
  const names = CLASS_DOMAINS[cls] || GENERIC;
  const i = Math.max(0, Math.min(9, idx | 0));
  return { idx: i, name: names[i], arch: ARCHETYPES[i] };
}
// Domain magnitude growth per level. Every class shares +2%/level EXCEPT Crimson
// Empress, whose kit is deliberately kit-only (it never receives the archetype
// ally block that other classes merge in), so at the same Domain level it used to
// read LOWER than the class the hunter came from (ATK +58.4% at Lv.24 vs a
// Berserker's 73–124% depending on the rolled archetype). Her Level-1 values are
// fixed by the class guide, so the only thing that may move is the growth.
// Crimson uses a catch-up curve rather than a flat faster rate: +5.46%/level up
// to Domain Lv.24 (ATK +40% → +90.2%, inside the Berserker archetype range and
// above its weakest roll), then the standard +2%/level so endgame domains do
// not balloon.
const CATCHUP_GROWTH = 0.0546, CATCHUP_LEVELS = 23;
function scale(lv, cls) {
  const L = Math.max(1, Math.min(MAX_LEVEL, lv)) - 1;
  let canonical=cls; try { canonical=require('./ClassSystem').resolveClassName(cls)||cls; } catch(e) {}
  if (canonical === 'Crimson Empress') {
    const early = Math.min(L, CATCHUP_LEVELS) * CATCHUP_GROWTH;
    const late = Math.max(0, L - CATCHUP_LEVELS) * 0.02;
    return 1 + early + late;
  }
  return 1 + L * 0.02;
}
// Push #96h-p: +1 turn every 2 domain levels (Lv.1 → 2 turns, Lv.10 → 6, Lv.20 → 11, Lv.100 → 51) and
// −5% energy cost every 2 levels (floor 30% of base).
function turnsFor(lv) { return 2 + Math.floor((Math.max(1, Math.min(MAX_LEVEL, lv)) - 1) / 2); }
function costFor(lv) { return Math.max(Math.floor(CAST_ENERGY * 0.30), Math.floor(CAST_ENERGY * (1 - 0.05 * Math.floor((Math.max(1, Math.min(MAX_LEVEL, lv)) - 1) / 2)))); }
function costToNext(lv) { return lv >= MAX_LEVEL ? null : 10 + 5 * (lv - 1); }
function ensure(player) {
  if (!player) return null;
  if (!player.domain || typeof player.domain !== 'object') player.domain = null;
  return player.domain;
}
function has(player) { return !!(player && player.domain && player.domain.unlocked); }
// Push #103g: SELF-HEAL — a domain whose class no longer matches the hunter (recon before #103a, e.g. Necromancer →
// Monster still carrying "Realm of the Undead King") is reshaped on first touch; the hunter is re-prompted for a name.
function syncClass(player) {
  try {
    const d = player && player.domain; if (!d || !d.unlocked) return null;
    const cls = _cls(player) || 'Hunter'; const prior=(()=>{try{return require('./ClassSystem').resolveClassName(d.class)||d.class;}catch(e){return d.class;}})(); if (!d.class || cls === prior) { if (d.class && cls===prior) d.class=cls; return null; }
    const r = reconDomain(player); if (r) { d._reconNotice = r.awakening; } return r;
  } catch (e) { return null; }
}

// Roll + assign the permanent domain (Lv.20+). Returns the domain if newly unlocked.
function unlock(player) {
  if (!player || (player.level || 1) < 20 || has(player)) return null;
  const cls = _cls(player) || 'Hunter';
  const idx = Math.floor(Math.random() * 10);
  const eff = effectFor(cls, idx);
  const pending = Math.max(0, Math.floor(Number(player._pendingDomainLevelGains) || 0));
  player.domain = { unlocked: true, class: cls, idx, level: Math.min(MAX_LEVEL, 1 + pending), name: eff.name, desc: '', spentUP: 0, unlockedAt: Date.now(), casts: 0, setup: 'name' };
  delete player._pendingDomainLevelGains;
  return player.domain;
}
// ── Push #96d: DM setup prompts (name → description) — no command needed ──
const _clean = (t) => String(t || '').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
function setupStep(player) { return (player && player.domain && player.domain.unlocked && player.domain.setup) || null; }
function setupPrompt(player) {
  const d = player && player.domain; if (!d || !d.setup) return null;
  // Push #103a (BUG-100): replies must be EXPLICIT — quote this prompt, or start with "name:" / "desc:". A plain DM is
  // never taken as a domain name any more (it swallowed a bot-link reply and named someone's domain "Astra2026").
  if (d.setup === 'name') return [`🌌 *NAME YOUR DOMAIN*`, `Fate gave it the working name *${d.name}*.`, `✏️ To name it yourself, *reply to this message* with the name (3–40 characters), or send: *name: Your Domain Name*`, `Reply *name: keep* to keep *${d.name}*.`, `🛡️ Names and descriptions are checked by an owner before they go live.`].join('\n');
  if (d.setup === 'desc') return [`📜 *DESCRIBE YOUR DOMAIN*`, `*Reply to this message* with a short description of *${d.name}* (up to 2000 characters) — what does a hunter see when it expands? Or send: *desc: Your description*`, `Send *desc: skip* for none. It can be changed later with /domain desc <text> (owner-approved).`].join('\n');
  return null;
}
const SETUP_MARKERS = ['NAME YOUR DOMAIN', 'DESCRIBE YOUR DOMAIN'];
// Returns null if this text was not a setup reply; otherwise { reply, done, submit? }.
// opts.quoted = text of the message being replied to (if any). A reply counts only when it quotes a setup prompt
// or carries a "name:" / "desc:" prefix.
function handleSetupReply(player, text, opts = {}) {
  const d = player && player.domain; if (!d || !d.unlocked || !d.setup) return null;
  let t = _clean(text); if (!t || t.startsWith('/') || t.startsWith('!') || t.startsWith('.')) return null;
  const quoted = String(opts.quoted || '');
  const quotedPrompt = SETUP_MARKERS.some(m => quoted.toUpperCase().includes(m));
  const m = t.match(/^(name|desc|description)\s*[:：-]\s*(.*)$/i);
  if (m) { const kind = m[1].toLowerCase().startsWith('name') ? 'name' : 'desc'; if (kind !== d.setup) return { reply: d.setup === 'name' ? `✏️ First the NAME — send *name: Your Domain Name* (or *name: keep*).` : `📜 The name is set — now send *desc: your description* (or *desc: skip*).`, done: false }; t = _clean(m[2]); }
  else if (!quotedPrompt && !opts.explicit) return null; // plain chatter / link codes / anything else → not ours
  if (d.setup === 'name') {
    if (t.toLowerCase() === 'keep') { d.setup = 'desc'; return { reply: `✨ *${d.name}* it stays.\n\n${setupPrompt(player)}`, done: false }; }
    if (t.length < 3 || t.length > 40) return { reply: '❌ 3–40 characters please. Reply again with *name: …*, or *name: keep*.', done: false };
    d.setupName = t; d.setup = 'desc';
    return { reply: `✨ *${t}* — noted.\n\n${setupPrompt(player)}`, done: false };
  }
  if (d.setup === 'desc') {
    let desc = null;
    if (t.toLowerCase() !== 'skip') { if (t.length > 2000) return { reply: '❌ Up to 2000 characters please. Reply again with *desc: …*, or *desc: skip*.', done: false }; desc = t; }
    const name = d.setupName || null; delete d.setupName; delete d.setup;
    if (name == null && desc == null) return { reply: [`🌌 *${d.name}*`, `Your domain is sealed in the records. See it any time with /domain.`].join('\n'), done: true };
    // Push #103k (owner call): the first name + description are FREE and go live at once — no owner approval.
    if (name != null) d.name = name;
    if (desc != null) { d.desc = desc; d.descEdited = true; d.descCount = (Number(d.descCount) || 0) + 1; }
    return { reply: [`🌌 *${d.name}*${d.desc ? ` — _${d.desc}_` : ''}`, `✅ Sealed in the records — see it any time with /domain.`, desc != null ? `📜 A description is written once; changing it later needs the owner's blessing.` : `📜 You can still write its description once, free: /domain desc <text>.`].join('\n'), done: true, applied: true };
  }
  return null;
}
/** Push #103a: /domain name <x> — costs a Rename Card (charged now, refunded on reject) and goes to approval. */
function rename(player, name) {
  const d = player && player.domain; if (!d || !d.unlocked) return { ok: false, error: 'No domain yet.' };
  const n = _clean(name); if (n.length < 3 || n.length > 40) return { ok: false, error: 'Give a name of 3–40 characters.' };
  if (!player.cards || (Number(player.cards.namechange) || 0) < 1) return { ok: false, error: 'Renaming a domain costs 1 🃏 Rename Card — /prostore buy namechange' };
  player.cards.namechange -= 1; const old = d.name;
  d.name = n; // Push #103k (owner call): a Rename Card renames on the spot — no owner approval.
  return { ok: true, old, name: n, left: player.cards.namechange, needsApproval: false };
}
/** Push #103a (BUG-100): after /recon the domain follows the NEW class — new effect of that class, same level/UP,
 *  and the hunter is prompted again (DM) for a name + description (owner-approved). Returns the prompt text or null. */
function reconDomain(player) {
  const d = player && player.domain; if (!d || !d.unlocked) return null;
  const cls = _cls(player) || 'Hunter'; if (cls === d.class) return null;
  const idx = Math.floor(Math.random() * 10); const eff = effectFor(cls, idx);
  d.class = cls; d.idx = idx; d.name = eff.name; d.desc = ''; delete d.descEdited; delete d.setupName; delete d.pendingApproval; d.setup = 'name'; d.reconAt = Date.now();
  return { domain: d, prompt: setupPrompt(player), awakening: [`🌌 *YOUR DOMAIN HAS CHANGED WITH YOUR CLASS*`, `The ${cls} within you reshapes it: *${d.name}*`, ...describe(player)].join('\n') };
}
function scaledEffect(player) {
  const d = player.domain; if (!d) return null;
  syncClass(player);
  const cls = d.class || _cls(player); const eff = effectFor(cls, d.idx); const k = scale(d.level || 1, cls); const kit = kitFor(cls);
  const merge = (a, b) => { const o = { ...a }; for (const [s, v] of Object.entries(b || {})) o[s] = (o[s] || 0) + v; return o; };
  const sc = (o) => Object.fromEntries(Object.entries(o).map(([s, v]) => [s, Math.round(v * k * 10) / 10]));
  const statuses = (kit.statuses || []).map(st => ({ ...st, chance: Math.min(100, Math.round(st.chance * (1 + (k - 1) * 0.5))), duration: cls==='Crimson Empress'?st.duration:st.duration + Math.floor((d.level || 1) / 25) }));
  const crimson = cls === 'Crimson Empress';
  const ally = crimson ? sc(kit.ally || {}) : sc(merge(eff.arch.ally, kit.ally));
  const enemy = crimson ? sc(kit.enemy || {}) : sc(merge(eff.arch.enemy, kit.enemy));
  // Percentages are CLAMPED: without this a high-level domain pushed damage
  // reduction past -100% (healing the target) and enemy ATK below zero.
  if (ally.damageTaken != null) ally.damageTaken = Math.max(-80, ally.damageTaken);
  if (ally.regen != null) ally.regen = Math.min(50, ally.regen);
  for (const st of ['atk', 'def', 'speed']) if (enemy[st] != null) enemy[st] = Math.max(-80, enemy[st]);
  if (enemy.healingReceived != null) enemy.healingReceived = Math.max(-90, enemy.healingReceived);
  return { ...eff, ally, enemy, statuses, burst: crimson ? 0 : Math.round((kit.burst || 150) * k), turns: turnsFor(d.level || 1), level: d.level || 1, shown: d.name || eff.name };
}
function describe(player) {
  const e = scaledEffect(player); if (!e) return [];
  const fmt = (o, who) => Object.entries(o).filter(([, v]) => v).map(([s, v]) => `• ${who} ${STAT_LABEL[s] || s} ${v > 0 ? '+' : ''}${v}%`);
  const st = (e.statuses || []).map(x => `• Enemies: ${x.chance}% ${STATUS_LABEL[x.type] || x.type.toUpperCase()} (${x.duration}t)`);
  const crimson = (player && player.domain && player.domain.class) === 'Crimson Empress';
  if (crimson) {
    // Live display mirrors the written Blood Throne guide, line for line.
    const lv = e.level;
    const lv1 = (stat) => Math.round((kitFor('Crimson Empress').ally || {})[stat] || 0);
    const pct = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 10) / 10}%`;
    return [
      `🩸 *BLOOD THRONE* — Domain Lv.${lv}`,
      ``,
      `👑 *EMPRESS ENHANCEMENTS*`,
      `• ATK ${pct(e.ally.atk || 0)} (Lv.1: ${pct(lv1('atk'))}) — every Empress hit starts from a stronger attack stat`,
      `• DEF ${pct(e.ally.def || 0)} (Lv.1: ${pct(lv1('def'))}) — reduces the force of incoming strikes`,
      `• SPD ${pct(e.ally.speed || 0)} (Lv.1: ${pct(lv1('speed'))}) — improves turn order and movement`,
      `• Crit DMG ${pct(e.ally.critDamage || 0)} (Lv.1: ${pct(lv1('critDamage'))}) — critical hits deal more damage`,
      `• Lifesteal ${pct(e.ally.lifesteal || 0)} (Lv.1: ${pct(lv1('lifesteal'))}) — returns a share of damage as HP`,
      `• Damage Reduction ${Math.abs(Math.round((e.ally.damageTaken || 0) * 10) / 10)}% (Lv.1: ${Math.abs(lv1('damageTaken'))}%) — trims damage from every incoming hit`,
      ``,
      `🩸 *ENEMY SUPPRESSION*`,
      `• ATK ${pct(e.enemy.atk || 0)} — weaker enemy attacks · DEF ${pct(e.enemy.def || 0)} — easier to wound · SPD ${pct(e.enemy.speed || 0)} — slower turns · Healing received ${pct(e.enemy.healingReceived || 0)} — less HP restored by heals`,
      `• *Bleed* — 100% domain affliction; drains 4% target max HP per turn for 3 turns`,
      `• *Burn* — 100% domain affliction; drains 4% target max HP per turn for 3 turns`,
      ``,
      `🩸 *UNIQUE MECHANICS*`,
      `• *Blood Extraction* — each landed hit returns 5% of its damage as Blood, feeding the Empress’s resource pool instead of ordinary energy`,
      `• *Crimson Execution* — every kill inside the domain heals 15% max HP and permanently adds +2% ATK for this domain (cap +30% after 15 kills; both effects reset when it ends)`,
      `• *Bloodline Supremacy* — the Empress’s Bleeds tick for 35% more damage; anyone carrying her domain Bleed receives 25% less healing`,
      `• *Eternal Blood Reservoir* — raises the Blood capacity to 150% of its normal maximum while the domain is active; excess Blood is clipped when it closes`,
      `• *Crimson Affliction* — each attack attempts to apply both Bleed and Burn; each deals 4% of target max HP per turn for 3 turns, and an already-active copy is not refreshed`,
      `• *Sovereign Recovery* — the caster regenerates ${CASTER_REGEN_PCT}% max HP at each domain turn and her attacks cannot miss while it remains active`,
    ];
  }
  return [...fmt(e.ally, 'Allies'), ...fmt(e.enemy, 'Enemies'), ...st, ...(e.burst ? [`• Opening burst: ${e.burst}% ATK to every enemy`] : []), `• Caster regenerates ${CASTER_REGEN_PCT}% max HP every turn`, `• Your moves cannot miss while your domain stands`];
}
const DOMAIN_LEVEL_POWER = 10;
function powerBreakdown(player) {
  const d = player?.domain || {};
  const level = Math.max(1, Number(d.level) || 1) * DOMAIN_LEVEL_POWER;
  const hunterLevel = Math.floor((Number(player?.level) || 1) / 2);
  const quality = Math.floor(_quality(player) / 4);
  let _mp=Number(player?.stats?.magicPower)||0;try{_mp=require('./GearSystem').effectiveMagicPower(player);}catch(e){}try{_mp=Math.floor(_mp*(1+require('./UnifiedCombat').tempBuffPct(player,'magicPower')/100));}catch(e){}const magicPower = Math.floor(Math.log10(1 + Math.max(0, _mp)) * 20);
  let transformation = 0;
  try { const T = require('./Transformation'); if (T.isActive && T.isActive(player)) transformation = 25; } catch (e) {}
  return { level, hunterLevel, quality, magicPower, transformation, total: Math.max(1, level + hunterLevel + quality + magicPower + transformation) };
}
function power(player) { return powerBreakdown(player).total; }
function powerBreakdownText(parts) {
  if (!parts) return 'source details unavailable for the active legacy domain';
  return `domain level +${parts.level} · hunter level +${parts.hunterLevel} · stats quality +${parts.quality} · magic power +${parts.magicPower}${parts.transformation ? ` · transformation +${parts.transformation}` : ''}`;
}

// Upgrade with UP: spends as many levels as `want` allows. Returns {levels, spent, level}.
function upgrade(player, want = 1) {
  if (!has(player)) return { ok: false, error: 'Your domain has not awakened yet (Lv.20).' };
  const d = player.domain; let spent = 0, levels = 0;
  want = Math.max(1, Math.min(MAX_LEVEL, Number(want) || 1));
  while (levels < want && d.level < MAX_LEVEL) {
    const c = costToNext(d.level);
    if ((player.upgradePoints || 0) < c) break;
    player.upgradePoints -= c; spent += c; d.level++; levels++; d.spentUP = (d.spentUP || 0) + c;
  }
  if (!levels) return { ok: false, error: `Need *${costToNext(d.level)} UP* for Domain Lv.${d.level + 1} — you have ${player.upgradePoints || 0}.` };
  return { ok: true, levels, spent, level: d.level, next: costToNext(d.level) };
}

// ── Arena state ─────────────────────────────────────────────────────────────
// arenaOf(x): any battle container (gate, dungeon, pvp battle, instance) — we
// store `domain` on it. Returns the container itself.
function arenaOf(x) { return x && typeof x === 'object' ? x : null; }
const DOMAIN_TTL_MS = 20 * 60e3; // Push #96h-r: a domain nobody ticks (battle ended / left) cannot haunt the next fight
const _domainOwnerRefs=new WeakMap(), _domainEntityRefs=new WeakMap();
function cleanupDomain(arena,d){if(!d)return;const owner=_domainOwnerRefs.get(d);if(d.className==='Crimson Empress'&&owner)try{require('./CrimsonEmpressSystem').endDomain(owner);}catch(e){}for(const entity of(_domainEntityRefs.get(d)||[]))_clearTag(entity,'domain');if(arena&&arena.domain===d)arena.domain=null;}
function active(arena) { const d = arena && arena.domain; if (!d) return null; if (!(d.turnsLeft>0)||(d.expiresAt && Date.now()>d.expiresAt)) { cleanupDomain(arena,d); return null; } return d; }

// ── Push #96g: the owner of an ACTIVE domain is immune to NEW status effects
// cast inside it (effects already on them keep ticking). Registry: owner key → arena.
const _shield = new Map();
function _ownerKeys(entity) {
  if (!entity) return [];
  return [entity.jid, entity.id, entity.name].filter(Boolean).map(String);
}
function _register(arena, ownerKey) { if (arena && ownerKey) _shield.set(String(ownerKey), arena); }
function isShielded(entity) {
  // Push #96h-q: match on ANY owner key (jid / id / name) — raid player objects often carry no
  // `.jid`, so the old ownerId-only compare never matched and the owner was NOT immune.
  for (const k of _ownerKeys(entity)) {
    const arena = _shield.get(k); if (!arena) continue;
    const d = active(arena);
    if (!d) { _shield.delete(k); continue; }
    const keys = Array.isArray(d.ownerKeys) && d.ownerKeys.length ? d.ownerKeys : [String(d.ownerId)];
    if (keys.includes(k)) return d;
  }
  return null;
}
// Push #96h-z19: drop an owner's domain shield (called by CombatReset) — a domain cast in one fight
// must not keep its owner status-immune / unmissable in the next one.
function releaseShield(entity) { let n = 0; for (const k of _ownerKeys(entity)) { if (_shield.delete(k)) n++; } return n; }
function shieldLine(entity) { const d = isShielded(entity); return d ? `🌌 *${entity.name}* stands inside *${d.name}* — the status cannot take hold.` : null; }

function _applyBuffs(entity, buffs, turns, tag, source) {
  if (!entity) return;
  if (!entity.tempBuffs) entity.tempBuffs = {};
  for (const [stat, amt] of Object.entries(buffs)) {
    if (!amt) continue;
    if (stat === 'regen') { entity.tempBuffs.regen = { pct: Math.abs(amt), duration: turns + 1, source }; continue; }
    if (stat === 'reflect') { entity.tempBuffs.reflect = { pct: Math.abs(amt), duration: turns + 1, source }; continue; }
    entity.tempBuffs[`${tag}:${stat}`] = { stat, amount: amt, duration: turns + 1, source };
  }
}
function _clearTag(entity, tag) {
  if (!entity || !entity.tempBuffs) return;
  for (const k of Object.keys(entity.tempBuffs)) if (k.startsWith(tag + ':')) delete entity.tempBuffs[k];
  if (entity.tempBuffs.regen && String(entity.tempBuffs.regen.source || '').startsWith('Domain')) delete entity.tempBuffs.regen;
  if (entity.tempBuffs.reflect && String(entity.tempBuffs.reflect.source || '').startsWith('Domain')) delete entity.tempBuffs.reflect;
}
function shatter(arena, allies = [], enemies = []) {
  const d = active(arena); if (!d) return null;
  const refs=_domainEntityRefs.get(d)||[]; const entities=[...new Set([...allies,...enemies,...refs])];
  if (d.className === 'Crimson Empress') { const owner=_domainOwnerRefs.get(d)||entities.find(e=>_ownerKeys(e).some(k=>(d.ownerKeys||[]).includes(k)||String(k)===String(d.ownerId))); if(owner) try { require('./CrimsonEmpressSystem').endDomain(owner); } catch(e) {} }
  for (const e of entities) _clearTag(e, 'domain');
  arena.domain = null;
  return d;
}
// Push #96h-z20: a domain dies with its owner. Call at every kill site with the fallen entity; if the arena's
// active domain belongs to it, the field collapses at once (buffs tagged 'domain' are stripped from everyone).
function ownerFell(arena, entity, allies = [], enemies = []) {
  const d = active(arena); if (!d || !entity) return null;
  const keys = new Set([entity.id, entity.jid, entity.name].filter(Boolean).map(String));
  if (!keys.has(String(d.ownerId)) && !(d.ownerName && keys.has(String(d.ownerName)))) return null;
  shatter(arena, allies, [...enemies, entity]);
  releaseShield(entity);
  return `🌫️ *${d.name}* collapses with its master — the field returns to normal.`;
}
// Per-round bookkeeping: call once per combat round from every engine.
// Push #96h-t: in a PARTY raid a "turn" is one full ROUND (every living hunter
// acted once), not every single attack — a 6-turn domain used to vanish after
// six swings from a six-man party. Pass { actor, roster } to count rounds.
function tick(arena, opts) {
  const d = active(arena); if (!d) return null;
  // Push #103g: a HUNTER domain counts turns by its OWNER's actions — "6 turns" = six of the caster's own moves, exactly
  // as the card says — no matter how many teammates swing in between. (Falls back to round counting only if the owner
  // is no longer in the living roster; monster domains keep counting party rounds.)
  if (opts && opts.actor && d.side !== 'monster' && Array.isArray(d.ownerKeys) && d.ownerKeys.length) {
    const key = String(opts.actor); const bare = key.split(':')[0].split('@')[0];
    const isOwner = d.ownerKeys.some(k => String(k) === key || String(k).split(':')[0].split('@')[0] === bare);
    const ownerAlive = !Array.isArray(opts.roster) || opts.roster.some(r => { const rb = String(r).split(':')[0].split('@')[0]; return d.ownerKeys.some(k => String(k) === String(r) || String(k).split(':')[0].split('@')[0] === rb); });
    if (ownerAlive) {
      if (!isOwner) return null;
      d.turnsLeft -= 1;
      if (d.turnsLeft <= 0) { cleanupDomain(arena,d); return `🌫️ *${d.name}* fades — the field returns to normal.`; }
      return `🌌 *${d.name}* — ${d.turnsLeft} turn${d.turnsLeft === 1 ? '' : 's'} left`;
    }
  }
  if (opts && opts.actor && Array.isArray(opts.roster) && opts.roster.length > 1) {
    const key = String(opts.actor); d._acted = Array.isArray(d._acted) ? d._acted : [];
    const repeat = d._acted.includes(key);
    d._acted.push(key);
    const everyone = opts.roster.every(r => d._acted.includes(String(r)));
    if (!repeat && !everyone) return null;      // round still in progress
    d._acted = repeat ? [key] : [];              // new round starts (with this actor if they opened it)
  }
  d.turnsLeft -= 1;
  if (d.turnsLeft <= 0) { cleanupDomain(arena,d); return `🌫️ *${d.name}* fades — the field returns to normal.`; }
  return null;
}

// Hunter expands. allies = party (players), enemies = monsters or the PvP foe.
function expand(arena, player, allies = [player], enemies = [], ctx = {}) {
  if (!has(player)) return { ok: false, error: 'Your domain has not awakened yet — it awakens at Lv.20.' };
  if (!arena) return { ok: false, error: 'You can only expand a domain inside a raid, dungeon, instance or PvP battle.' };
  const e = scaledEffect(player);
  const energy = player.stats.energy || 0;
  let _cost = costFor(player.domain.level || 1); try { if (require('./AuraSystem').AuraSystem.perks(player).sovereign) _cost = Math.floor(_cost / 2); } catch (e) {} // Push #96f: Sovereign aura tier
  if (energy < _cost) return { ok: false, error: `Domain Expansion costs *${_cost} ${player.energyType || 'energy'}* — you have ${energy}.` };
  const cur = active(arena); const lines = [];
  const myId = player.jid || player.id || player.name;
  if (cur && (cur.ownerId === myId || (Array.isArray(cur.ownerKeys) && _ownerKeys(player).some(k => cur.ownerKeys.includes(k))))) return { ok: false, error: `*${cur.name}* is already active (${cur.turnsLeft} turn${cur.turnsLeft === 1 ? '' : 's'} left).` };
  player.stats.energy = energy - _cost;
  player._battleEnergyPauseUntil = Date.now() + 10 * 1000; // Push #103j (owner): energy regen pauses 10 s after a domain
  const myPowerParts = powerBreakdown(player);
  const myPow = myPowerParts.total;
  if (cur) {
    // Recompute a hunter owner's live power when available so a domain persisted across a deploy
    // cannot keep its old, pre-fix level weighting for the rest of the battle.
    const curOwner = cur.side === 'hunter' ? [...allies, ...enemies].find(a =>
      a && (_ownerKeys(a).some(k => k === String(cur.ownerId) || (cur.ownerKeys || []).includes(k)) ||
      [a.jid, a.id, a.name].filter(Boolean).map(String).includes(String(cur.ownerId)))) : null;
    const curParts = curOwner ? powerBreakdown(curOwner) : (cur.powerBreakdown || null);
    const curPower = curParts ? curParts.total : (Number(cur.power) || 0);
    // Strict comparison: the higher composite score always wins; exact ties keep the already-open field.
    const win = myPow > curPower;
    const _isAlly = cur.side === 'hunter' && allies.some(a => _ownerKeys(a).some(k => k === String(cur.ownerId) || (cur.ownerKeys || []).includes(k)));
    if (!win) {
      const gap = Math.max(0, curPower - myPow);
      const outcome = gap ? `Your domain is short by *${gap} power*.` : `The scores are tied, so the already-open domain keeps the field.`;
      return { ok: false, clashed: true, error: `💥 *DOMAIN CLASH — LOST.* Your *${e.shown}*: *${myPow}* (${powerBreakdownText(myPowerParts)}). *${cur.name}*: *${curPower}* (${powerBreakdownText(curParts)}). ${outcome} ${_cost} energy lost.` };
    }
    lines.push(`💥 *DOMAIN CLASH — WON!* *${e.shown}* ${myPow} (${powerBreakdownText(myPowerParts)}) overpowers *${cur.name}* ${curPower} (${powerBreakdownText(curParts)}) — the rival domain shatters!`);
    shatter(arena, [...allies, ...enemies], []);
  }
  const src = `Domain: ${e.shown}`;
  for (const a of allies) _applyBuffs(a, e.ally, e.turns, 'domain', src);
  for (const f of enemies) _applyBuffs(f, e.enemy, e.turns, 'domain', src);
  // Push #96h-q: every domain regenerates its CASTER 10% max HP per turn while it stands.
  try { if (!player.tempBuffs) player.tempBuffs = {}; const cr = player.tempBuffs.regen; const want = Math.max(CASTER_REGEN_PCT, (cr && cr.pct) || 0); player.tempBuffs.regen = { pct: want, duration: e.turns + 1, source: src }; } catch (e4) {}
  // Push #96h-o: class statuses + opening burst on every enemy.
  const cls = (player.domain && player.domain.class) || _cls(player); // status affliction rules keyed by the caster's class
  const _fxLines = [];
  try {
    const atk = Number(player.stats.atk || 10); let _gb = 0; try { _gb = require('./GearSystem').getEquippedBonuses(player).atk || 0; } catch (e2) {}
    const burstBase = Math.max(1, Math.floor((atk + _gb) * (e.burst / 100)));
    for (const f of enemies) {
      if (!f) continue;
      const hit = [];
      if (!Array.isArray(f.statusEffects)) f.statusEffects = [];
      for (const st of (e.statuses || [])) { if (Math.random() * 100 < st.chance) { const ex = f.statusEffects.find(x => x && String(x.type).toLowerCase() === st.type && Number(x.duration)>0); if (ex) { if(cls!=='Crimson Empress') ex.duration = Math.max(ex.duration || 0, st.duration); } else { const se={type:st.type,duration:st.duration,source:src}; if(cls==='Crimson Empress'&&(st.type==='bleed'||st.type==='burn')){se.pctPerTurn=.04;se.crimsonDomain=true;} f.statusEffects.push(se); } hit.push(STATUS_LABEL[st.type] || st.type.toUpperCase()); } }
      let dealt = 0;
      if (arena.kind === 'pvp') {
        // PvP domain burst is lethal and cannot be prevented by skill shields/immunity.
        // DEF is still real: base + gear, weapon, titles, pets, and active DEF buffs.
        let gd = 0, td = 0, pd = 0;
        try { gd = require('./GearSystem').getEquippedBonuses(f).def || 0; } catch (e2) {}
        try { td = require('./TitleSystem').getEquippedBoost(f).def || 0; } catch (e2) {}
        try { pd = require('./PetCombat').defBonus(f.jid || f.id) || 0; } catch (e2) {}
        let dstat = Number(f.stats?.def || f.stats?.defense || 0) + gd + Number(f.weapon?.defense || 0) + td + pd;
        try { for (const v of Object.values(f.tempBuffs || {})) if (v && v.stat === 'def' && (v.duration || 0) > 0) dstat *= Math.max(0, 1 + Number(v.amount || 0) / 100); } catch (e2) {}
        const mitigation = Math.min(0.70, Math.max(0, dstat) / (Math.max(1, atk + _gb) + Math.max(0, dstat)));
        const burst = Math.max(1, Math.floor(burstBase * (1 - mitigation)));
        if (f.stats && typeof f.stats.hp === 'number') { dealt = Math.min(burst, Math.max(0, f.stats.hp)); f.stats.hp = Math.max(0, f.stats.hp - dealt); }
        else if (typeof f.hp === 'number') { dealt = Math.min(burst, Math.max(0, f.hp)); f.hp = Math.max(0, f.hp - dealt); }
      } else {
        const burst = burstBase;
        if (f.stats && typeof f.stats.hp === 'number') { dealt = Math.min(burst, Math.max(0, f.stats.hp - 1)); f.stats.hp -= dealt; }
        else if (typeof f.hp === 'number') { dealt = Math.min(burst, Math.max(0, f.hp - 1)); f.hp -= dealt; }
      }
      _fxLines.push(`💥 *${f.name || 'Enemy'}* — ${dealt.toLocaleString()} burst${arena.kind === 'pvp' && (f.stats?.hp || f.hp || 0) <= 0 ? ' · ☠️ KNOCKOUT' : ''}${hit.length ? ` · ${hit.join(' + ')}` : ''}`);
    }
  } catch (e3) {}
  arena.domain = { ownerId: myId, ownerKeys: _ownerKeys(player), ownerName: player.name, side: 'hunter', name: e.shown, expiresAt: Date.now() + DOMAIN_TTL_MS, effectName: e.name, level: e.level, turnsLeft: e.turns, power: myPow, powerBreakdown: myPowerParts, quality: _quality(player), magicPower: Number(player.stats?.magicPower) || 0, className: player.domain.class };
  _domainOwnerRefs.set(arena.domain,player); _domainEntityRefs.set(arena.domain,new Set([...allies,...enemies]));
  _register(arena, myId); for (const k of _ownerKeys(player)) _register(arena, k);
  player.domain.casts = (player.domain.casts || 0) + 1;
  const d = player.domain;
  const _head = [`🌌 *DOMAIN EXPANSION — ${e.shown.toUpperCase()}*`]; if (d.desc) _head.push(`_${d.desc}_`); // Push #96h-c: separate messages · #96h-o: the name YOU gave it
  lines.unshift(..._head.map((t, i) => t + (i === _head.length - 1 ? '\u2063' : '\u2063')));
  lines.push(`👤 ${player.name} · Domain Lv.${e.level} · ${e.turns} turns · power ${myPow}`, `🛡️ Inside your domain you are immune to new status effects and *your moves cannot miss*.`);
  lines.push(...describe(player));
  if (_fxLines.length) lines.push(``, `⚡ *THE FIELD CLOSES:*`, ..._fxLines);
  if (allies.length > 1) lines.push(`🤝 Party covered: ${allies.map(a => a.name).join(', ')}`);
  return { ok: true, text: lines.join('\n'), effect: e };
}

// ── Monster / boss domains ─────────────────────────────────────────────────
// Push #96g: monster domains — one per rank tier, each with a real identity.
// Numbers scale hard with rank: an S-rank domain is a different world from a B.
const MONSTER_DOMAINS = {
  E:  { name: 'Crushing Presence',  emoji: '🌫️', desc: 'The air thickens; even a weak beast feels heavier here.' },
  D:  { name: 'Field of Despair',   emoji: '🥀', desc: 'Hope drains out of the ground beneath your feet.' },
  C:  { name: "Predator's Ground",  emoji: '🐾', desc: 'Every shadow is a hunting lane — you are the prey.' },
  B:  { name: 'Abyssal Pressure',   emoji: '🌊', desc: 'Pressure like the deep sea. Armour groans, lungs burn.' },
  A:  { name: "Tyrant's Territory", emoji: '👁️', desc: 'The beast rules here. Your strikes slide off its law.' },
  S:  { name: 'Realm of Ruin',      emoji: '☄️', desc: 'Reality bends to the monarch. Steel rusts, mana curdles, courage dies.' },
  SS: { name: 'Nightmare Expanse',  emoji: '🕳️', desc: 'There is no ground, no sky — only the thing that wants you dead.' },
};
const MONSTER_DOMAIN_NAMES = Object.values(MONSTER_DOMAINS).map(d => d.name); // kept for callers/tests
// Push #96h: DEPTH — each beast FAMILY shapes the domain (name, lore, and a LAW that
// only that family imposes), on top of the rank numbers. Laws:
//   drain  → hunters lose energy on expansion       slow   → hunters lose SPEED for the duration
//   regen  → the beast heals every turn inside      pierce → hunters' DEF counts for less (extra −DEF)
const FAMILY_DOMAINS = {
  beast:     { name: 'Hunting Grounds',   emoji: '🐺', desc: 'The scent of blood fills the air — the pack already knows where you will run.',        law: 'slow',   lawText: 'Hunters are SLOWED' },
  goblinoid: { name: 'Warren of Knives',  emoji: '🗡️', desc: 'Tunnels close in; a blade waits behind every stone.',                                 law: 'pierce', lawText: 'Armour counts for less' },
  undead:    { name: 'Grave Dominion',    emoji: '⚰️', desc: 'The dead do not tire. Every wound you deal is quietly undone.',                        law: 'regen',  lawText: 'The beast regenerates' },
  reptile:   { name: 'Scalebound Marsh',  emoji: '🐊', desc: 'Mud swallows your boots; cold eyes watch from the still water.',                        law: 'slow',   lawText: 'Hunters are SLOWED' },
  construct: { name: 'Iron Sanctum',      emoji: '🪨', desc: 'The walls themselves are the beast. Stone answers to it, not to you.',                   law: 'pierce', lawText: 'Armour counts for less' },
  demon:     { name: 'Infernal Covenant', emoji: '😈', desc: 'Your mana is siphoned into the flame the moment it leaves your hands.',                  law: 'drain',  lawText: 'One hunter loses energy' },
  elf:       { name: 'Whispering Glade',  emoji: '🧝', desc: 'Every rune on the trees is aimed at you. Spells unravel before they land.',             law: 'drain',  lawText: 'One hunter loses energy' },
  slime:     { name: 'Dissolving Pool',   emoji: '🟢', desc: 'Acid mist eats at steel and skin alike — and feeds the thing beneath.',                  law: 'regen',  lawText: 'The beast regenerates' },
  insect:    { name: 'Hive Mind Field',   emoji: '🐜', desc: 'A thousand eyes share one hunger. Nowhere you stand is unseen.',                         law: 'slow',   lawText: 'Hunters are SLOWED' },
};
// Push #96h-c: EVERY domain expansion goes out as separate messages — name, then
// description, then the effect. Blocks are joined with an invisible break; callers
// use sendDomain()/splitMessages(). Unsplit output just shows a blank line.
const BREAK = '\n\u2063\n';
function splitMessages(text) { return String(text || '').split('\u2063').map(s => s.replace(/^\n+|\n+$/g, '')).filter(Boolean); }
async function sendDomain(sock, chatId, text, opts = {}) { for (const part of splitMessages(text)) { try { await sock.sendMessage(chatId, { text: part, ...(opts.extra || {}) }, opts.quoted ? { quoted: opts.quoted } : undefined); } catch (e) {} } }
// Push #96h-j: a beast's SKILLS shape its domain. The strongest theme across its
// abilities (what they burn, freeze, blind, drain, heal …) names the domain, writes
// its lore, picks the LAW and the status it inflicts. Family is the fallback.
const SKILL_DOMAINS = {
  burn:     { name: 'Sea of Flames',       emoji: '🔥', desc: 'Everything the beast touches has already burned. The ground glows; the air cooks.',           law: 'pierce', lawText: 'Armour counts for less (heat warps steel)', status: 'burn' },
  freeze:   { name: 'Frozen Tomb',         emoji: '🧊', desc: 'Breath turns to frost mid-air. Joints lock; blades drag through ice.',                          law: 'slow',   lawText: 'Hunters are SLOWED', status: 'freeze' },
  poison:   { name: 'Venomous Mire',       emoji: '☠️', desc: 'The marsh itself is toxin. Every breath is a dose.',                                            law: 'regen',  lawText: 'The beast regenerates (it feeds on the rot)', status: 'poison' },
  bleed:    { name: 'Field of Blades',     emoji: '🩸', desc: 'Every edge in the world points at you. The grass cuts.',                                        law: 'pierce', lawText: 'Armour counts for less', status: 'bleed' },
  blind:    { name: 'Veil of Blindness',   emoji: '🌫️', desc: 'Light dies here. You swing at sounds and shadows.',                                            law: 'blind',  lawText: 'Hunters are BLINDED (accuracy halved)', status: 'blind' },
  paralyze: { name: 'Thunder Cage',        emoji: '⚡', desc: 'Static crawls over your skin; your muscles answer to the storm, not to you.',                   law: 'slow',   lawText: 'Hunters are SLOWED', status: 'paralyze' },
  stun:     { name: 'Crushing Quake',      emoji: '🪨', desc: 'The ground heaves with every step the beast takes. Standing is a skill.',                      law: 'pierce', lawText: 'Armour counts for less', status: 'stun' },
  curse:    { name: 'Cursed Expanse',      emoji: '🌑', desc: 'Old hexes hang in the air like smoke. Your luck is the first thing to die.',                    law: 'drain',  lawText: 'One hunter loses energy', status: 'curse' },
  fear:     { name: 'Terror Dominion',     emoji: '😱', desc: 'The roar never ends. Your own heartbeat betrays you.',                                          law: 'slow',   lawText: 'Hunters are SLOWED (frozen by fear)', status: 'fear' },
  drain:    { name: 'Siphon Field',        emoji: '🌀', desc: 'Mana bleeds out of you the moment you gather it — and flows to the beast.',                      law: 'drain',  lawText: 'One hunter loses energy', status: 'weaken' },
  regen:    { name: 'Undying Ground',      emoji: '💚', desc: 'Wounds close as fast as you open them. The beast is rooted in something that will not die.',  law: 'regen',  lawText: 'The beast regenerates', status: 'weaken' },
  pierce:   { name: 'Armour-Breaking Zone',emoji: '🗡️', desc: 'Plate splits like bark. Nothing you wear means anything here.',                                law: 'pierce', lawText: 'Armour counts for less', status: 'bleed' },
  weaken:   { name: 'Field of Despair',    emoji: '🥀', desc: 'Strength drains out through your boots into the ground.',                                      law: 'drain',  lawText: 'One hunter loses energy', status: 'weaken' },
  trueslow: { name: 'Binding Web',         emoji: '🕸️', desc: 'Threads you cannot see hold every limb a half-second too long.',                             law: 'slow',   lawText: 'Hunters are SLOWED', status: 'trueslow' },
};
function _skillList(monster) { const l = []; for (const k of ['abilities', 'skills']) if (Array.isArray(monster && monster[k])) l.push(...monster[k]); return l; }
function _skillDomain(monster) {
  try {
    const MSFX = require('./MonsterSkillFX'); const score = {}; const by = {};
    for (const ab of _skillList(monster)) {
      const nm = typeof ab === 'string' ? ab : (ab && ab.name) || ''; if (!nm || /regenerate$/i.test(nm.replace(/^[^\w]+/, ''))) continue;
      const c = MSFX.resolve(ab); const add = (k, w) => { if (!SKILL_DOMAINS[k]) return; score[k] = (score[k] || 0) + w; if (!by[k]) by[k] = nm.replace(/^[^\w]+/, '').trim(); };
      if (c.status && c.status.type) add(c.status.type, 2 + (c.status.chance || 50) / 100);
      if (c.drainPct) add('drain', 2); if (c.healPct || c.selfHealPct) add('regen', 1.5); if (c.pierce) add('pierce', 1.5);
    }
    const best = Object.keys(score).sort((a, b) => score[b] - score[a])[0];
    if (!best) return null;
    return { ...SKILL_DOMAINS[best], theme: best, fromSkill: by[best] };
  } catch (e) { return null; }
}
function _familyDomain(monster) {
  try { const f = require('./MonsterTypes').familyOf(monster); return FAMILY_DOMAINS[f] || null; } catch (e) { return null; }
}
const RANK_IDX = { E: 0, D: 1, C: 2, B: 3, A: 4, S: 5, SS: 6, F: 0 };
// Per-rank domain numbers (monster side buffs itself; hunter side is debuffed).
//  ri        0    1    2    3    4    5    6
const MD_DEBUFF = [12, 16, 20, 26, 32, 40, 48];   // hunters: −ATK% −DEF% +damage taken%
const MD_SELF   = [10, 14, 18, 24, 30, 38, 46];   // monster: +ATK% +DEF%
const MD_BURST  = [6, 8, 10, 13, 16, 20, 24];     // % max HP burst on expansion
const MD_TURNS  = [2, 2, 2, 3, 3, 4, 4];
const MD_STATUS = ['weaken', 'weaken', 'bleed', 'burn', 'poison', 'curse', 'curse'];
const MD_STATUS_CHANCE = [0.40, 0.45, 0.50, 0.60, 0.70, 0.85, 1.0];
// Push #96h-r: NERFED for low ranks (effects untouched) + a per-beast variance (0.70–1.30, rolled once)
// so every monster's domain can come out weaker or stronger. A Lv.2 hunter domain (power ~78 at
// Lv.20) now beats any E-rank beast (E boss Lv.20 ≈ 50 × ≤1.30 = 65).
function domainVariance(monster) {
  if (!monster) return 1;
  if (!(monster._domainVar > 0)) monster._domainVar = Math.round((0.70 + Math.random() * 0.60) * 100) / 100;
  return monster._domainVar;
}
function monsterPower(monster, ctx = {}) {
  const rank = String(ctx.rank || monster.rank || 'E').toUpperCase();
  const base = (RANK_IDX[rank] || 0) * 45 + Math.floor((Number(monster.level) || 1) * 0.5) + (ctx.boss || monster.isBoss ? 40 : 0) + (monster.elite || monster.isElite ? 15 : 0);
  return Math.max(1, Math.round(base * domainVariance(monster)));
}
function monsterEligible(monster, ctx = {}) {
  if (ctx.boss || monster.isBoss || monster.leaked) return true; // Push #96h-m: leaked beasts always eligible
  const rank = String(ctx.rank || monster.rank || 'E').toUpperCase();
  return (RANK_IDX[rank] || 0) >= 3;
}
function monsterDomainInfo(rank, boss = false) {
  const r = String(rank || 'E').toUpperCase(); const ri = RANK_IDX[r] || 0; const md = MONSTER_DOMAINS[r] || MONSTER_DOMAINS.E;
  const b = boss ? 1.25 : 1;
  return { rank: r, ri, name: md.name, emoji: md.emoji, desc: md.desc,
    debuff: Math.round(MD_DEBUFF[ri] * b), self: Math.round(MD_SELF[ri] * b), burst: Math.min(30, Math.round(MD_BURST[ri] * b)),
    turns: MD_TURNS[ri] + (boss ? 1 : 0), status: MD_STATUS[ri], statusChance: Math.min(1, MD_STATUS_CHANCE[ri] * (boss ? 1.15 : 1)) };
}
// Called on the monster's turn. Returns a text block or null.
// Push #103b: TWO-STAGE monster domain — the beast first GATHERS its domain (a warning the hunters
// can answer with /domain expand within 10 s), then it unfolds. monsterWarn() rolls + arms;
// monsterTry({ armed: true }) resolves without rolling again.
const DOMAIN_WARN_MS = 10 * 1000;
function monsterWarn(arena, monster, hunters = [], ctx = {}) {
  if (!arena || !monster || !hunters.length || !monsterEligible(monster, ctx)) return null;
  const cur = active(arena);
  if (cur && cur.side === 'monster') return null;
  const isBoss = !!(ctx.boss || monster.isBoss);
  const chance = monster.leaked ? 0.80 : isBoss ? 0.70 : 0.40;
  if (Math.random() > (ctx.forceChance != null ? ctx.forceChance : chance)) return null;
  monster._domainArmedAt = Date.now();
  const ready = hunters.filter(h => h && has(h) && (h.stats?.hp || 0) > 0 && (h.stats?.energy || 0) >= costFor(h.domain.level || 1)).map(h => h.name);
  return [`⚠️ *${monster.name} GATHERS ITS DOMAIN!* The air thickens — the space is about to be claimed.`,
    `⏳ Hunters have *10 seconds* to open their own: */domain expand*${ready.length ? ` (ready: ${ready.join(', ')})` : ''}. A standing hunter domain forces a CLASH instead of a free hit.`].join('\n');
}
function monsterTry(arena, monster, hunters = [], ctx = {}) {
  if (!arena || !monster || !hunters.length || !monsterEligible(monster, ctx)) return null;
  const cur = active(arena);
  if (cur && cur.side === 'monster') return null;
  const isBoss = !!(ctx.boss || monster.isBoss);
  const chance = monster.leaked ? 0.80 : isBoss ? 0.70 : 0.40; // Push #96d: bosses 70%, B/A/S 40% · Push #96h-m: leaked 80%
  if (ctx.armed) delete monster._domainArmedAt;
  else if (Math.random() > (ctx.forceChance != null ? ctx.forceChance : chance)) return null;
  const pow = monsterPower(monster, ctx);
  const lines = [];
  if (cur) {
    if (pow <= cur.power) return `🌌 *${monster.name}* tries to expand a domain — but *${cur.name}* holds (${cur.power} vs ${pow})!`;
    lines.push(`💥 *DOMAIN CLASH!* *${monster.name}* (power ${pow}) crushes *${cur.name}* (${cur.power}) — ${cur.ownerName}'s domain shatters!`);
    shatter(arena, hunters, [monster]);
  }
  const info = monsterDomainInfo(ctx.rank || monster.rank || 'E', isBoss);
  const fam = _familyDomain(monster); if (fam) { info.name = fam.name; info.emoji = fam.emoji; info.desc = fam.desc; info.law = fam.law; info.lawText = fam.lawText; } // Push #96h: family depth
  const sk = _skillDomain(monster); if (sk) { info.name = sk.name; info.emoji = sk.emoji; info.desc = `${sk.desc} Born of *${sk.fromSkill}*.`; info.law = sk.law; info.lawText = sk.lawText; info.status = sk.status; info.fromSkill = sk.fromSkill; } // Push #96h-j: the beast's skills decide
  const mag = info.debuff, turns = info.turns;
  const name = `${monster.name}'s ${info.name}`;
  const lawLines = [];
  const src = `Domain: ${name}`;
  const hurt = []; const afflicted = [];
  // Push #96h-t: mana drain is SINGLE-TARGET — the law siphons one hunter (the one in the beast's sights), never the whole party.
  const _alive = hunters.filter(h => h && h.stats && (h.stats.hp || 0) > 0);
  const _drainTarget = _alive.length ? _alive[Math.floor(Math.random() * _alive.length)] : null;
  for (const h of hunters) {
    if (!h || !h.stats || (h.stats.hp || 0) <= 0) continue;
    _applyBuffs(h, { atk: -mag, def: -mag, damageTaken: mag }, turns, 'domain', src);
    // Push #96h: the family's LAW
    if (info.law === 'slow') _applyBuffs(h, { speed: -Math.round(mag * 0.75) }, turns, 'domain', src);
    if (info.law === 'pierce') { const k = h.tempBuffs && h.tempBuffs['domain:def']; if (k) k.amount -= Math.round(mag * 0.5); }
    if (info.law === 'blind') { try { const l = require('./MonsterSkillFX').applyStatus(h, 'blind', turns, undefined, src); if (l) lawLines.push(l); } catch (e) {} } // Push #96h-j
    if (info.law === 'drain' && h === _drainTarget && h.stats && typeof h.stats.energy === 'number') { const lost = Math.floor(h.stats.energy * Math.min(0.35, 0.10 + info.ri * 0.04) * (() => { try { return require('./MagicResist').drainMult(h, monster); } catch (e) { return 0.5; } })()); /* Push #103f: halved + MR */ h.stats.energy = Math.max(0, h.stats.energy - lost); if (lost) lawLines.push(`${h.name} −${lost} energy`); }
    const burst = Math.max(1, Math.floor(_max(h) * info.burst / 100));
    h.stats.hp = Math.max(1, h.stats.hp - burst); // devastating, never a kill on its own
    hurt.push(`${h.name} −${burst}`);
    try { const MSFX = require('./MonsterSkillFX'); if (Math.random() < info.statusChance) { const l = MSFX.applyStatus(h, info.status, 2, undefined, src); if (l) afflicted.push(l); } } catch (e) {}
  }
  _applyBuffs(monster, { atk: info.self, def: info.self }, turns, 'domain', src);
  if (info.law === 'regen') _applyBuffs(monster, { regen: 3 + info.ri }, turns, 'domain', src); // Push #96h
  arena.domain = { expiresAt: Date.now() + DOMAIN_TTL_MS, variance: domainVariance(monster), ownerId: monster.id || monster.name, ownerName: monster.name, side: 'monster', name, level: 0, turnsLeft: turns, power: pow, rank: info.rank };
  _register(arena, monster.id || monster.name); for (const k of _ownerKeys(monster)) _register(arena, k);
  lines.unshift(
    `${info.emoji} *DOMAIN EXPANSION — ${name.toUpperCase()}* [${info.rank}${isBoss ? ' BOSS' : ''}]\u2063`,
    `_${info.desc}_\u2063`,
    `${monster.emoji || '👹'} ${turns} turns · power ${pow} · 🛡️ immune to new status effects inside`,
    `⬇️ Hunters: ATK −${mag}% · DEF −${mag}% · damage taken +${mag}% · 💥 ${info.burst}% max HP burst (${hurt.join(', ')})`,
    `⬆️ ${monster.name}: ATK +${info.self}% · DEF +${info.self}%`,
  );
  if (info.law) lines.push(`⚖️ *Law of the domain:* ${info.lawText}${info.law === 'slow' ? ` (SPD −${Math.round(mag * 0.75)}%)` : info.law === 'pierce' ? ` (extra DEF −${Math.round(mag * 0.5)}%)` : info.law === 'blind' ? ` (${turns}t: ${lawLines.join(', ') || 'no one was caught'})` : info.law === 'regen' ? ` (+${3 + info.ri}% HP per turn)` : lawLines.length ? ` (${lawLines.join(', ')})` : ''}`);
  if (afflicted.length) lines.push(...afflicted);
  return lines.join('\n');
}

// Lv.20 announcement helper (LevelUpManager hook).
function onLevelUp(player, sock, chatId) {
  try {
    const d = unlock(player); if (!d) return null;
    const text = [`🌌 *DOMAIN AWAKENED!*`, `👤 *${player.name}* (Lv.${player.level}) — the ${d.class} within you takes form.`, `✨ Your permanent domain: *${d.name}* · Domain Lv.${d.level}`, ...describe(player), ``, `⚡ /domain expand (${costFor(d.level)} energy, ${turnsFor(d.level)} turns) · 📈 /domain upgrade`, `✏️ /domain name <name> · /domain desc <text>`].join('\n');
    if (sock) {
      // Push #96d: the awakening + name/description prompts always go to the hunter's DM.
      const dm = player.jid || player.id || null;
      const to = dm || chatId;
      if (to) sock.sendMessage(to, { text }).then(() => { const p = setupPrompt(player); if (p) return sock.sendMessage(to, { text: p }); }).catch(() => {});
      if (chatId && chatId !== to) sock.sendMessage(chatId, { text: `🌌 *${player.name}*'s domain has awakened — check your DM to name it.` }).catch(() => {});
    }
    return d;
  } catch (e) { return null; }
}

// ── UP sharing (/giveup) ───────────────────────────────────────────────────
const UP_SHARE_MIN_LEVEL = 7; // Push #103k: only Lv.7+ hunters may share UP (alt-account farming)
function shareUP(from, to, amount) {
  const n = Math.floor(Number(amount) || 0);
  if (!from || !to) return { ok: false, error: 'Hunter not found.' };
  if (n < 1) return { ok: false, error: 'Send at least 1 UP.' };
  if ((from.jid || from.id) === (to.jid || to.id)) return { ok: false, error: 'You cannot send UP to yourself.' };
  if ((Number(from.level) || 1) < UP_SHARE_MIN_LEVEL) return { ok: false, error: `Sharing UP unlocks at *Level ${UP_SHARE_MIN_LEVEL}* (you are Lv.${from.level || 1}).` }; // Push #103k (owner call)
  const day = new Date().toISOString().slice(0, 10);
  if (!from.upShare || from.upShare.day !== day) from.upShare = { day, sent: 0 };
  const left = UP_SHARE_CAP - from.upShare.sent;
  if (left <= 0) return { ok: false, error: `Daily limit reached — you can share *${UP_SHARE_CAP} UP* per day.` };
  if (n > left) return { ok: false, error: `You can still share *${left} UP* today (cap ${UP_SHARE_CAP}/day).` };
  if ((from.upgradePoints || 0) < n) return { ok: false, error: `You only have *${from.upgradePoints || 0} UP*.` };
  from.upgradePoints -= n; to.upgradePoints = (to.upgradePoints || 0) + n; from.upShare.sent += n;
  return { ok: true, sent: n, left: left - n };
}

// PvP arenas: one shared record per pair of hunters (battles live on two player objects).
const _pvpArenas = new Map();
function pvpArena(a, b) {
  const k = [String(a || ''), String(b || '')].sort().join('|');
  if (!_pvpArenas.has(k)) _pvpArenas.set(k, { kind: 'pvp', key: k, domain: null });
  const ar = _pvpArenas.get(k); active(ar); // Push #96h-r: drops an expired domain from an old duel
  return ar;
}
function endPvpArena(a, b) { _pvpArenas.delete([String(a || ''), String(b || '')].sort().join('|')); }

// Find the caller's live battle: { kind, arena, allies, enemies } or null.
function findBattle(player, sender, db, chatId) {
  try {
    if (require('./PvpScope').inPvpHere(player, chatId)) {
      const opp = db.users[player.pvpBattle.opponentId];
      if (opp) return { kind: 'pvp', arena: pvpArena(sender, player.pvpBattle.opponentId), allies: [player], enemies: [opp] };
    }
  } catch (e) {}
  try {
    const GM = require('../dungeons/GateManager');
    const bare = (j) => String(j || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    for (const g of Object.values(GM.GateManager.activeGates || {})) {
      if (!g.raid || g.raid.status !== 'active') continue;
      if (!(g.raid.members || []).some(m => bare(m.id) === bare(sender))) continue;
      const GR = require('../dungeons/GateRaid');
      const allies = GR.livingMembers(g, db); if (!allies.some(a => a === player)) allies.push(player);
      const floor = g.currentFloor;
      let enemies = (g.monsters || []).filter(mm => mm.floor === floor && !mm.defeated && (mm.hp || 0) > 0);
      if (!enemies.length && g.boss && !g.boss.defeated && (g.boss.hp || 0) > 0) enemies = [g.boss];
      if (enemies.length > 1) enemies = [enemies[0]]; // Push #96h-w: ONE monster is fought at a time — the domain's burst/statuses land on the current target only
      return { kind: 'gate', arena: g, allies, enemies, gate: g };
    }
  } catch (e) {}
  try {
    if (player.instance && player.instance.active && player.instance.monster) return { kind: 'instance', arena: player.instance, allies: [player], enemies: [player.instance.monster] };
  } catch (e) {}
  try {
    const sd = db.soloDungeons && db.soloDungeons[sender];
    if (sd && sd.currentMonster) return { kind: 'dungeon', arena: sd, allies: [player], enemies: [sd.currentMonster] };
    const DPM = require('../dungeons/DungeonPartyManager');
    const party = DPM.getPartyByPlayer(sender);
    if (party && party.status === 'active' && party.dungeon && party.dungeon.currentMonster) {
      const allies = (party.members || []).map(m => db.users[m.id || m.jid || m]).filter(u => u && (u.stats?.hp || 0) > 0);
      if (!allies.includes(player)) allies.push(player);
      return { kind: 'dungeon', arena: party.dungeon, allies, enemies: [party.dungeon.currentMonster] };
    }
  } catch (e) {}
  return null;
}

module.exports = { UP_SHARE_MIN_LEVEL, syncClass, monsterWarn, DOMAIN_WARN_MS, reconDomain, SETUP_MARKERS, releaseShield, ownerFell, domainVariance, DOMAIN_TTL_MS, CASTER_REGEN_PCT, costFor, CLASS_KITS, kitFor, SKILL_DOMAINS, BREAK, splitMessages, sendDomain, FAMILY_DOMAINS, isShielded, shieldLine, monsterDomainInfo, MONSTER_DOMAINS, setupStep, setupPrompt, handleSetupReply, rename, pvpArena, endPvpArena, findBattle, CAST_ENERGY, MAX_LEVEL, UP_SHARE_CAP, ARCHETYPES, CLASS_DOMAINS, STAT_LABEL, effectFor, scale, turnsFor, costToNext, ensure, has, unlock, scaledEffect, describe, power, upgrade, arenaOf, active, shatter, tick, expand, monsterPower, monsterEligible, monsterTry, onLevelUp, shareUP, powerBreakdown, powerBreakdownText };
