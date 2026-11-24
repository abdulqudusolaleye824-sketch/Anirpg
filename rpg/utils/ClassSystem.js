/**
 * ╔══════════════════════════════════════════════════════════════╗
 * ║         Astra — ClassSystem (auto-loader)                 ║
 * ║                                                            ║
 * ║  Class data lives in per-file modules under rpg/classes/,  ║
 * ║  organized by tier:                                        ║
 * ║    rpg/classes/common/    (Warrior, Mage, Knight, etc.)     ║
 * ║    rpg/classes/rare/                                       ║
 * ║    rpg/classes/epic/                                       ║
 * ║    rpg/classes/legendary/                                  ║
 * ║    rpg/classes/divine/    (Senku — owner only)             ║
 * ║    rpg/classes/monster/   (Monster class + 50 variants)    ║
 * ║                                                            ║
 * ║  To add a new class:                                       ║
 * ║    1. Create rpg/classes/<tier>/<Name>.js                 ║
 * ║    2. Export { name, emoji, lore, maxBonuses, skills }     ║
 * ║    3. Add tier mapping in scripts/split-classes.js        ║
 * ║       (or just put the file in the right tier dir)        ║
 * ║    4. Restart the bot (or call CS.reload())                ║
 * ║                                                            ║
 * ║  To re-extract from the legacy inline form, run:           ║
 * ║    node scripts/split-classes.js                          ║
 * ║                                                            ║
 * ║  ════════════════════════════════════════════════════════   ║
 * ║  CLASS QUALITY — see rpg/classes/QUALITY.md for spec       ║
 * ║  ════════════════════════════════════════════════════════   ║
 * ║                                                            ║
 * ║  Rules:                                                    ║
 * ║   - Rank defines STARTING STATS only, not class access    ║
 * ║   - All 24 classes + 50 Monster variants available         ║
 * ║   - Awakening triggers at a random XP point: 50,000-150,000║
 * ║   - Class quality: 1-100 (uniform roll, fixed at           ║
 * ║     awakening). Scales stat bonuses & skill potency         ║
 * ║     LINEARLY: floor(max × quality / 100)                   ║
 * ║   - Quality tier labels (display only, not mechanical):    ║
 * ║       Common 1-29  | Uncommon 30-49 | Rare 50-69            ║
 * ║       Epic 70-84  | Legendary 85-94 | Mythic 95-100        ║
 * ╚══════════════════════════════════════════════════════════════╝
 */

'use strict';

const fs = require('fs');
const path = require('path');

// Load ASSIGNED_CLASSES from SoloLevelingCore if available — defines which
// JIDs are owner/co-owner and which class they get. Used here to give
// privileged players a guaranteed 100% class quality.
let _ASSIGNED_CLASSES = {};
try {
  const SLC = require('./SoloLevelingCore');
  _ASSIGNED_CLASSES = SLC.ASSIGNED_CLASSES || {};
} catch (_) {
  // If SoloLevelingCore isn't reachable, fall back to the empty map.
  // (owner/co-owner checks will be no-ops, which is the safe default.)
}

/**
 * Returns true if the given (player, className) pair is a privileged
 * assignment — i.e. this class is in the hardcoded ASSIGNED_CLASSES map
 * for this JID. Such players always get 100% quality.
 */
function isPrivilegedAssignment(player, className) {
  if (!player || !player.id) return false;
  const { OWNER_JID, COOWNER_JID } = require('../../utils/constants');
  const bareId = player.id.split('@')[0].split(':')[0];
  const ownerBare = (OWNER_JID || '').split('@')[0].split(':')[0];
  const coownerBare = (COOWNER_JID || '').split('@')[0].split(':')[0];

  if (bareId === ownerBare) return true;
  if (bareId === coownerBare) return true;
  if (_ASSIGNED_CLASSES[player.id] === className) return true;
  if (_ASSIGNED_CLASSES[bareId] === className) return true;

  return false;
}

/**
 * Batch-41: hardcoded class for a player, if any (owner Senku, co-owner
 * Berserker, plus ASSIGNED_CLASSES map entries). Mirrors the hardcoded
 * branch of SoloLevelingCore.rollClassAssignment. Null for everyone else
 * (they roll normally — behavior preserved).
 */
function hardcodedClassFor(player) {
  try {
    if (!player || !player.id) return null;
    const { OWNER_JID, COOWNER_JID } = require('../../utils/constants');
    const bareId = String(player.id).split('@')[0].split(':')[0];
    if (OWNER_JID && bareId === String(OWNER_JID).split('@')[0].split(':')[0]) return 'Senku';
    if (COOWNER_JID && bareId === String(COOWNER_JID).split('@')[0].split(':')[0]) return 'Berserker';
    return _ASSIGNED_CLASSES[player.id] || _ASSIGNED_CLASSES[bareId] || null;
  } catch (_) { return null; }
}

// ── Auto-loader ──────────────────────────────────────────────────────────────
const CLASSES_DIR = path.join(__dirname, '..', 'classes');

const TIERS = ['common', 'rare', 'epic', 'legendary', 'divine', 'monster'];
const CUSTOM_DIR = path.join(CLASSES_DIR, 'custom');

/**
 * Load a single class file. Busts the require cache so updates
 * take effect on the next call to reload().
 */
function loadClassFile(tier, file) {
  const fullPath = path.join(CLASSES_DIR, tier, file);
  delete require.cache[require.resolve(fullPath)];
  return require(fullPath);
}

/**
 * Build the full class data map. Each key is a class name; value is
 * the exported object from the per-file module.
 *
 * Monster variant files (rpg/classes/monster/<id>.js) are intentionally
 * NOT included here — they live in MONSTER_VARIANTS instead. We detect
 * them by the presence of an `id` field (only variants have ids).
 */
function buildClassData() {
  const map = {};
  for (const tier of TIERS) {
    const dir = path.join(CLASSES_DIR, tier);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
    for (const file of files) {
      const mod = loadClassFile(tier, file);
      // Only classes (have `name` but no `id`); skip variants (have `id`)
      if (mod && mod.name && !mod.id) {
        mod.rarity = tier;
        map[mod.name] = mod;
      }
    }
  }
  // Curated classes are loadable for owner-authorized /recon pins, but remain
  // outside the regular rarity tiers and random-awakening pool.
  if (fs.existsSync(CUSTOM_DIR)) {
    for (const file of fs.readdirSync(CUSTOM_DIR).filter(f => f.endsWith('.js'))) {
      const full = path.join(CUSTOM_DIR, file);
      delete require.cache[require.resolve(full)];
      const mod = require(full);
      if (mod && mod.name && !mod.id) { mod.rarity = mod.rarity || 'custom'; mod.customOnly = true; map[mod.name] = mod; }
    }
  }
  return map;
}

/**
 * Build the monster variants array. Skips the wrapper Monster.js
 * (which IS a class definition, not a variant).
 */
function buildMonsterVariants() {
  const dir = path.join(CLASSES_DIR, 'monster');
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js') && f !== 'Monster.js');
  return files.map(f => loadClassFile('monster', f)).filter(Boolean);
}

// ── Build in-memory data on module load ─────────────────────────────────────
let _CLASS_DATA       = buildClassData();
let _MONSTER_VARIANTS  = buildMonsterVariants();

/**
 * Re-scan rpg/classes/ and rebuild the in-memory data. Useful after
 * editing a class file and want to see the change without restarting.
 */
function reload() {
  _CLASS_DATA      = buildClassData();
  _MONSTER_VARIANTS = buildMonsterVariants();
  // Recompute ALL_CLASSES (any class file may have been added/renamed).
  // Use splice so we mutate the existing array in place (the const-bound
  // reference is shared with everyone who already imported this module).
  ALL_CLASSES.length = 0;
  ALL_CLASSES.push(...Object.keys(_CLASS_DATA));
}

// ── List of all class names (recomputed on each reload) ─────────────────────
const ALL_CLASSES = Object.keys(_CLASS_DATA);

// ── Quality bounds & helpers ─────────────────────────────────────────────────
// Quality is an integer in [1, 100]. See rpg/classes/QUALITY.md for the full spec.
const MIN_AWAKEN_QUALITY = 1;
const MAX_AWAKEN_QUALITY = 100;

/**
 * Roll a class quality value. Uniform distribution over [MIN, MAX].
 * Returned as a 1-100 integer. This is the canonical way to roll quality —
 * other code should use this helper rather than inlining the random call.
 */
function rollQuality() {
  return MIN_AWAKEN_QUALITY + Math.floor(Math.random() * (MAX_AWAKEN_QUALITY - MIN_AWAKEN_QUALITY + 1));
}

/**
 * Apply quality as a linear multiplier to a max value.
 * Returns floor(max * quality / 100), clamped to ≥0.
 */
function applyQuality(maxValue, quality) {
  if (typeof maxValue !== 'number' || isNaN(maxValue)) return 0;
  if (typeof quality !== 'number' || isNaN(quality))   return 0;
  return Math.max(0, Math.floor(maxValue * quality / 100));
}

/**
 * Tier label for display (Common / Uncommon / Rare / Epic / Legendary / Mythic).
 * Purely cosmetic — no mechanical effect. Ranges are inclusive on the lower bound.
 */
function getQualityLabel(quality) {
  if (quality >= 95) return '✨ Mythic';
  if (quality >= 85) return '💎 Legendary';
  if (quality >= 70) return '🟣 Epic';
  if (quality >= 50) return '🔵 Rare';
  if (quality >= 30) return '🟢 Uncommon';
  return '⚪ Common';
}

/**
 * Compact 5-star display. Maps quality to a 0..5 star count:
 *   100 -> ★★★★★,  90 -> ★★★★☆,  75 -> ★★★★☆,  60 -> ★★★☆☆,
 *    45 -> ★★☆☆☆,  30 -> ★★☆☆☆,  15 -> ★☆☆☆☆,   1 -> ☆☆☆☆☆
 * Uses filled (★) and empty (☆) stars — WhatsApp-friendly.
 */
function formatQualityStars(quality) {
  if (typeof quality !== 'number' || isNaN(quality) || quality <= 0) return '☆☆☆☆☆';
  // Bucketed mapping: 5/4/3/2/1 stars at the listed thresholds.
  let stars = 0;
  if (quality >= 90) stars = 5;
  else if (quality >= 70) stars = 4;
  else if (quality >= 50) stars = 3;
  else if (quality >= 30) stars = 2;
  else if (quality >= 10) stars = 1;
  else                       stars = 0;
  return '★'.repeat(stars) + '☆'.repeat(5 - stars);
}

// ── Roll a class awakening ───────────────────────────────────────────────────
// Push #71: the divine tier (Senku) is OWNER-EXCLUSIVE — but ALL_CLASSES is
// built from every class file, divine included, so the random roll could
// (and did) hand Senku to a regular player. Roll only from non-divine classes.
function isExclusiveClass(name) {
  const d = _CLASS_DATA[name];
  return !!(d && (d.rarity === 'divine' || d.ownerOnly === true)) || name === 'Senku';
}
function rollableClasses() {
  return ALL_CLASSES.filter(n => !isExclusiveClass(n) && !(_CLASS_DATA[n] && _CLASS_DATA[n].customOnly));
}

function resolveClassName(name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return null;
  return ALL_CLASSES.find(n => n.toLowerCase() === q)
    || ALL_CLASSES.find(n => Array.isArray(_CLASS_DATA[n]?.aliases) && _CLASS_DATA[n].aliases.some(a => String(a).toLowerCase() === q))
    || null;
}
const MONSTER_AWAKEN_CHANCE = 0.02; // Push #96h-z8: Monster class is RARE — 2% of awakenings (was a flat 1-in-N share with every other class)
function rollClassAwakening() {
  const pool = rollableClasses();
  if (pool.includes('Monster')) {
    if (Math.random() < MONSTER_AWAKEN_CHANCE) return 'Monster';
    const rest = pool.filter(n => n !== 'Monster');
    return rest[Math.floor(Math.random() * rest.length)];
  }
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx];
}

// Push #71: /recon — strip a class (and its quality-scaled bonuses/skills)
// and re-roll a fresh one. Used to take Senku off a player who rolled it.
function stripClassFromPlayer(player) {
  if (!player) return false;
  const base = player.classBase || (typeof player.class === 'string' ? player.class : player.class?.name);
  const data = base ? _CLASS_DATA[base] : null;
  const quality = player.classQuality || 100;
  if (base === 'Saiyan Warrior') { try { require('./SaiyanSystem').removeClassState(player); } catch (e) {} }
  // Crimson Empress: raid state, Blood clamp-back and domain tags leave with the class.
  if (base === 'Crimson Empress') { try { delete player.crimsonEmpress; } catch (e) {} try { if (player.domain && player.domain.class === 'Crimson Empress') { player.domain.class = null; player.domain.name = null; } } catch (e) {} }
  if (data && player.stats) {
    for (const [stat, max] of Object.entries(data.maxBonuses || {})) {
      const bonus = applyQuality(max, quality);
      if (stat === 'hp' || stat === 'maxHp') {
        player.stats.maxHp = Math.max(50, (player.stats.maxHp || 100) - bonus);
        player.stats.hp = Math.min(player.stats.hp || 0, require('./GearSystem').effectiveMaxHp(player));
      } else if (stat === 'maxEnergy') {
        player.stats.maxEnergy = Math.max(50, (player.stats.maxEnergy || 100) - bonus);
        player.stats.energy = Math.min(player.stats.energy || 0, player.stats.maxEnergy);
      } else if (player.stats[stat] !== undefined) {
        player.stats[stat] = Math.max(0, (player.stats[stat] || 0) - bonus);
      }
    }
  }
  player.class = null;
  delete player.classBase;
  delete player.classSkills;
  delete player.classQuality;
  delete player.classBonusApplied;
  player.classPowerV74 = true;
  delete player.monsterVariant;
  delete player.evolvedClass;
  if (player.skills) { player.skills.active = []; player.skills.locked = []; }
  player.availableSkills = [];
  player.skillCooldowns = {};
  return true;
}

function reconClass(player, opts = {}) {
  if (!player) return { success: false, error: 'No player.' };
  const oldName = player.classBase || (typeof player.class === 'string' ? player.class : player.class?.name) || null;
  // Validate pinned options BEFORE stripping so a typo never leaves a classless player.
  if (opts.className) {
    const hit = resolveClassName(opts.className);
    if (!hit) return { success: false, error: `Unknown class "${opts.className}". Valid: ${rollableClasses().join(', ')}` };
    if (isExclusiveClass(hit) && !opts.allowExclusive) return { success: false, error: `${hit} is an exclusive class and cannot be assigned.` };
  }
  if (opts.quality != null) {
    const q = Math.round(Number(opts.quality));
    if (!(q >= MIN_AWAKEN_QUALITY && q <= MAX_AWAKEN_QUALITY)) return { success: false, error: `Quality must be ${MIN_AWAKEN_QUALITY}-${MAX_AWAKEN_QUALITY}.` };
  }
  // Push #94: /recon @p monster — needs no quality; assigns a variant nobody
  // else holds. All 50 taken → refuse (before stripping anything).
  if (opts.className && /^monster$/i.test(String(opts.className))) {
    const free = freeMonsterVariants(opts.db, opts.jid);
    if (!free.length) return { success: false, error: `All ${_MONSTER_VARIANTS.length} Monster variants are already held by hunters — no unique Monster left to assign.` };
    stripClassFromPlayer(player);
    delete player.monsterVariant;
    const variant = free[Math.floor(Math.random() * free.length)];
    player.classQuality = 100; // Push #96h-d: Monster class is always 100% quality
    player.monsterVariant = variant;
    applyClassToPlayer(player, 'Monster');
    player.monsterVariant = variant;
    player.class = variant.name;
    player.classBase = 'Monster';
    player.classAssignedAt = Date.now();
    player.classReconAt = Date.now();
    try { require('./SkillCatalog').resetPlayerSkills(player); } catch (e) {}
    try { require('./ClassPower').ensureClassWeapon(player, true); } catch (e) {}
    return { success: true, oldName, className: 'Monster', variant: variant.name, quality: player.classQuality, weapon: player.weapon, uniqueLeft: free.length - 1 };
  }
  stripClassFromPlayer(player);
  let pool = rollableClasses();
  if (oldName) pool = pool.filter(n => n !== oldName);
  if (opts.exclude) pool = pool.filter(n => !opts.exclude.includes(n));
  if (!pool.length) pool = rollableClasses();
  // Push #87: mods may pin the class and/or quality (/recon @p <class>|<quality>).
  let className = pool[Math.floor(Math.random() * pool.length)];
  if (opts.className) {
    const hit = resolveClassName(opts.className);
    if (!hit) return { success: false, error: `Unknown class "${opts.className}". Valid: ${rollableClasses().join(', ')}` };
    if (isExclusiveClass(hit) && !opts.allowExclusive) return { success: false, error: `${hit} is an exclusive class and cannot be assigned.` };
    className = hit;
  }
  if (opts.quality != null) {
    const q = Math.round(Number(opts.quality));
    if (!(q >= MIN_AWAKEN_QUALITY && q <= MAX_AWAKEN_QUALITY)) return { success: false, error: `Quality must be ${MIN_AWAKEN_QUALITY}-${MAX_AWAKEN_QUALITY}.` };
    player.classQuality = q; // applyClassToPlayer keeps a pre-set quality
  }
  const _newData = _CLASS_DATA[className];
  if (_newData && Number(_newData.qualityFixed) > 0) player.classQuality = Number(_newData.qualityFixed);
  applyClassToPlayer(player, className);
  player.class = player.class || className; // Monster branch sets variant name
  player.classBase = player.classBase || className;
  player.classAssignedAt = Date.now();
  player.classReconAt = Date.now();
  try { require('./SkillCatalog').resetPlayerSkills(player); } catch (e) {}
  // Push #88: a recon'd hunter gets the NEW class's weapon ladder + its
  // passives/skills fully provisioned (the old class weapon used to linger).
  try { require('./ClassPower').ensureClassWeapon(player, true); } catch (e) {}
  return { success: true, oldName, className, quality: player.classQuality, weapon: player.weapon };
}

// ── Roll a monster variant ───────────────────────────────────────────────────
// Push #94: variants are UNIQUE across the roster — no two hunters share a
// Monster. Pass `db` (or set setDbProvider) so taken variants are excluded.
let _dbProvider = null;
function setDbProvider(fn) { _dbProvider = typeof fn === 'function' ? fn : null; }
function _usersOf(db) {
  const d = db || (_dbProvider ? (() => { try { return _dbProvider(); } catch (e) { return null; } })() : null);
  return (d && (d.users || d.players)) || {};
}
function takenMonsterVariants(db, exceptJid) {
  const taken = new Set();
  for (const [jid, u] of Object.entries(_usersOf(db))) {
    if (!u || jid === exceptJid) continue;
    const v = u.monsterVariant;
    const name = typeof v === 'string' ? v : (v && v.name);
    if (name) taken.add(name);
  }
  return taken;
}
function freeMonsterVariants(db, exceptJid) {
  const taken = takenMonsterVariants(db, exceptJid);
  return _MONSTER_VARIANTS.filter(v => v && v.name && !taken.has(v.name));
}
function rollMonsterVariant(db, exceptJid) {
  const free = freeMonsterVariants(db, exceptJid);
  const pool = free.length ? free : _MONSTER_VARIANTS;
  return pool[Math.floor(Math.random() * pool.length)];
}

// Push #88y: every Monster MUST be a named variant. Players whose class is the
// bare word "Monster" (old awakenings / recon) get a variant rolled on sight.
function ensureMonsterVariant(player) {
  if (!player) return null;
  const cls = typeof player.class === 'object' ? (player.class?.name || '') : String(player.class || '');
  const isMon = /^monster$/i.test(cls) || /^monster$/i.test(String(player.classBase || '')) || !!player.monsterVariant;
  if (!isMon) return null;
  let v = player.monsterVariant;
  if (typeof v === 'string') v = _MONSTER_VARIANTS.find(x => x && x.name === v) || null;
  if (!v || !v.name) { v = rollMonsterVariant(); }
  player.monsterVariant = v;
  player.classBase = 'Monster';
  if (!/^monster$/i.test(cls) && cls && cls !== v.name && _MONSTER_VARIANTS.some(x => x && x.name === cls)) { player.monsterVariant = _MONSTER_VARIANTS.find(x => x.name === cls); return player.monsterVariant; }
  player.class = v.name;
  return v;
}

// ── Apply a class to a player ───────────────────────────────────────────────
function applyClassToPlayer(player, className) {
  const data = _CLASS_DATA[className];
  if (!data) return false;

  // Quality is rolled ONCE at awakening and is permanent. If the player
  // already has one (e.g. from a previous awakening or migration), keep it.
  // EXCEPTION: owner and co-owner always awaken at 100% quality (their classes
  // are mapped via ASSIGNED_CLASSES in SoloLevelingCore.js — we read the map
  // dynamically so the policy stays in one place).
  let quality = player.classQuality;
  if (Number(data.qualityFixed) >= 1 && Number(data.qualityFixed) <= 100) { quality = Number(data.qualityFixed); player.classQuality = quality; }
  if (className === 'Monster' || player.monsterVariant) { quality = MAX_AWAKEN_QUALITY; player.classQuality = quality; } // Push #96h-d
  if (!quality) {
    quality = isPrivilegedAssignment(player, className)
      ? MAX_AWAKEN_QUALITY
      : rollQuality();
    player.classQuality = quality;
  }

  // Apply stat bonuses scaled by quality
  // Push #74: record what was applied so ClassPower.ensureClassBonuses never
  // double-applies and can strip it exactly on recon.
  const _applied74 = {};
  for (const [stat, max] of Object.entries(data.maxBonuses || {})) {
    const bonus = applyQuality(max, quality);
    { const _k = stat === 'hp' ? 'maxHp' : stat; _applied74[_k] = (_applied74[_k] || 0) + bonus;
      if (player.baseStats && typeof player.baseStats === 'object') { const _bk = _k === 'maxHp' ? 'hp' : _k; player.baseStats[_bk] = (player.baseStats[_bk] || 0) + bonus; } }
    if (stat === 'hp' || stat === 'maxHp') {
      player.stats.maxHp = (player.stats.maxHp || 100) + bonus;
      player.stats.hp    = Math.min(player.stats.hp || 100, require('./GearSystem').effectiveMaxHp(player));
    } else if (stat === 'maxEnergy') {
      player.stats.maxEnergy = (player.stats.maxEnergy || 100) + bonus;
    } else if (stat === 'lifesteal' || stat === 'critChance' || stat === 'magicPower') {
      player.stats[stat] = (player.stats[stat] || 0) + bonus;
    } else if (bonus > 0 || (bonus < 0 && player.stats[stat])) {
      player.stats[stat] = (player.stats[stat] || 0) + bonus;
    }
  }

  player.classBonusApplied = { cls: className, quality, bonuses: _applied74, at: Date.now(), base: true };
  player.classPowerV74 = true;
  // Push #103k (BUG-147): the class's energy NAME/colour follow the class (a recon'd Necromancer → Monster kept "Mana"; it is "Primal").
  try { const PMc = require('../player/PlayerManager'); const cd = (PMc.classDefinitions || {})[className] || data; if (cd && cd.energyType) { player.energyType = cd.energyType; player.energyColor = cd.energyColor || player.energyColor; } } catch (e) { if (data.energyType) { player.energyType = data.energyType; player.energyColor = data.energyColor || player.energyColor; } }

  // Assign class skills scaled by quality
  player.classSkills = (data.skills || []).map(skill => ({
    name:       skill.name,
    type:       skill.type,
    potency:    applyQuality(skill.maxPotency, quality),
    desc:       (skill.desc || '')
                  .replace(/{p}/g, String(applyQuality(skill.maxPotency, quality)))
                  .replace(/{p\/(\d+)}/g, (_, d) => String(Math.floor(applyQuality(skill.maxPotency, quality) / parseInt(d)))),
    maxPotency: skill.maxPotency,
    quality,
    unlockLevel: Number(skill.unlockLevel) || null,
    guideIndex: Number(skill.guideIndex) || null,
  }));
  // Push #101: a Monster's awakening card must name the VARIANT's moves (Toxic Serpent Lunge…), not the
  // generic kit ("Primal Strike") — hunters typed the generic name and got "doesn't know the skill".
  try {
    if (className === 'Monster' || player.classBase === 'Monster') {
      const SCm = require('./SkillCatalog'); const vr = SCm.getRoster(player); const gen = SCm.buildRoster ? SCm.buildRoster('Monster', null) : [];
      if (vr && vr.length && gen && gen.length) player.classSkills = player.classSkills.map(cs => { const gi = gen.findIndex(g => g && g.name === cs.name); return gi >= 0 && vr[gi] ? { ...cs, name: vr[gi].name } : cs; });
    }
  } catch (e) {}

  // If Monster class, also assign a specific variant
  if (className === 'Monster' && !player.monsterVariant) {
    const variant = rollMonsterVariant(null, player._jid);
    player.monsterVariant = variant;
    player.class          = variant.name;
    player.classBase      = 'Monster';
    return true;
  }

  return true;
}

// ── Check if player should awaken a class ────────────────────────────────────
const MIN_AWAKEN_XP = 50000;
const MAX_AWAKEN_XP = 150000;

function checkClassAwakening(player) {
  if (!player || player.class) return { shouldAwaken: false };
  // Use LIFETIME XP (player.totalXp) — level-progress `player.xp` resets every
  // level-up, so a 50k–150k threshold would never trigger on the old counter.
  // Push #96h-t: some XP rails never bumped totalXp, so hunters sat at 300k XP
  // with no class. Lifetime XP is now the BEST of: totalXp, current xp, and the
  // XP it took to reach the current level.
  let totalXp = Math.max(player.totalXp || 0, player.xp || 0);
  try { const SLC = require('./SoloLevelingCore'); let acc = 0; for (let l = 1; l < Math.min(200, player.level || 1); l++) acc += SLC.getXpRequired(l); totalXp = Math.max(totalXp, acc + (player.xp || 0)); } catch (e) {}
  if (!player.classAwakeningThreshold) {
    player.classAwakeningThreshold = MIN_AWAKEN_XP + Math.floor(Math.random() * (MAX_AWAKEN_XP - MIN_AWAKEN_XP));
  }
  if (totalXp >= player.classAwakeningThreshold) return { shouldAwaken: true };
  return { shouldAwaken: false };
}

// ── Awaken a class (if the player's lifetime XP crossed their threshold) ─────
// Called from SilentXP.awardXP on every XP grant. Assigns a random class the
// first time cumulative XP crosses the per-player 50k–150k threshold.
function tryClassAwaken(player, sock, chatId) {
  if (!player || player.class) return null;
  const { shouldAwaken } = checkClassAwakening(player);
  if (!shouldAwaken) return null;

  // Batch-41: hardcoded assignments (co-owner Berserker, owner Senku, …)
  // are GUARANTEED here — the old code rolled pure random, so a mapped
  // player could awaken the wrong class. Unmapped players roll as before.
  const forced = hardcodedClassFor(player);
  const className = (forced && _CLASS_DATA[forced]) ? forced : rollClassAwakening();
  applyClassToPlayer(player, className);
  player.class           = className;
  player.classBase       = player.classBase || className;
  player.classAssignedAt = Date.now();
  try { require('./ClassPower').ensureClassWeapon(player, false); } catch (e) {}
  player.classAwakenedAt = Date.now();

  // Fire-and-forget aura bonus + announcement (never block XP award).
  try {
    const { AuraSystem } = require('./AuraSystem');
    AuraSystem.addAura(player, 'classUnlock');
  } catch (e) { /* non-fatal */ }

  if (sock && chatId) {
    const shown = player.monsterVariant?.name || className;
    const baseClass = player.classBase || className;
    const data = _CLASS_DATA[baseClass] || _CLASS_DATA[className];
    const quality = player.classQuality || 100;
    const stars = formatQualityStars(quality);
    const qLabel = getQualityLabel(quality);

    const _isMon = baseClass === 'Monster' || !!player.monsterVariant;
    const msg1 = (_isMon ? [
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      `☣️ *YOUR MANA IS CORRUPTED!*`,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      ``,
      `*${player.name}*, something goes WRONG. The mana does not flow — it FESTERS.`,
      `Black veins crawl under your skin. Bones crack and re-knit. Your reflection no longer looks back.`,
      `You did not awaken as a hunter. You awakened as the *prey*... and the prey is hungry.`,
      `${player.monsterVariant?.emoji || '👹'} The ${shown} inside you opens its eyes.`,
    ] : [
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      `🌋 *THE MANA VEINS BURST OPEN!*`,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      ``,
      `*${player.name}*, a fierce cosmic surge shatters your physical limitations!`,
      `The long grind is complete. The gates of dormant power inside your soul crack open with blinding light!`,
    ]).join('\n');

    const msg2 = [
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      `🎭 *CLASS REVELATION*`,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      ``,
      _isMon ? `☣️ Corrupted Form: **${player.monsterVariant?.emoji || '👹'} ${shown}** _(Monster variant)_` : `✨ Awakened Class: **${data?.emoji || '🎭'} ${shown}**`,
      `⭐ Quality: *${quality}%* (${qLabel}) ${stars}`,
      ``,
      `💭 _"${player.monsterVariant?.lore || data?.lore || 'A legendary authority wraps around your core.'}"_`,
    ].join('\n');

    const msg3 = [
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      `⚔️ *CLASS SKILLS & POWER UNLOCKED!*`,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      ``,
      `Your class skills and stat multipliers are now active!`,
      ...(player.classSkills || []).map((s, i) => `  ${i+1}. *${s.name}* — ${s.desc}`),
      ...(_isMon ? [``, `🧬 *TRANSFORMATIONS* (Lv.10 → 60): Quarter ×5 · Complete Quarter ×5 · Half ×10 · Complete Half ×10 · Full ×15 · Complete Full ×15 — ATK/DEF/SPD; HP only ×2 with a +4%/turn regen pulse — named after your ${shown} form.`, `😈 Below Lv.15 the beast may take over in battle (47%/turn BERSERK surge); from Lv.15, BERSERK chance is 0%. Every form ends in Weaken/Stun/Bleed.`] : []),
      ``,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      `💡 Use */class* to inspect your full class mastery!`,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    ].join('\n');

    (async () => {
      try {
        await sock.sendMessage(chatId, { text: msg1 });
        await new Promise(r => setTimeout(r, 1200));
        await sock.sendMessage(chatId, { text: msg2 });
        await new Promise(r => setTimeout(r, 1200));
        await sock.sendMessage(chatId, { text: msg3 });
      } catch (_) {}
    })();
  }
  return className;
}

// ── Format class info for display ────────────────────────────────────────────
function formatClassInfo(player) {
  if (!player.class) return '_No class yet. Awaiting awakening..._';

  const baseClass = player.classBase || player.class;
  const data      = _CLASS_DATA[baseClass] || _CLASS_DATA[player.class];
  const quality   = player.classQuality || 0;

  const variantLore = player.monsterVariant?.lore || data?.lore || '';
  const lines = [
    `${data?.emoji || player.monsterVariant?.emoji || '🎭'} *${player.class}*`,
    `✨ Quality: *${quality}%* ${getQualityLabel(quality)} ${formatQualityStars(quality)}`,
    variantLore ? `_${variantLore}_` : '',
    ``,
    `📊 *Class Skills:*`,
    ...(player.classSkills || []).map((s, i) => `  ${i+1}. *${s.name}* — ${s.desc}`),
  ];

  return lines.filter(l => l !== '').join('\n');
}

// ── Quality label ────────────────────────────────────────────────────────────
// NOTE: getQualityLabel is now defined near the top of the file alongside
// the other canonical quality helpers (rollQuality, applyQuality, etc.).
// See the section "Quality bounds & helpers" above.

// ── Tier helpers ─────────────────────────────────────────────────────────────
function getTier(className) {
  for (const tier of TIERS) {
    const dir = path.join(CLASSES_DIR, tier);
    if (!fs.existsSync(dir)) continue;
    if (fs.existsSync(path.join(dir, `${className}.js`))) return tier;
  }
  return null;
}

function listByTier(tier) {
  if (!TIERS.includes(tier)) return [];
  const dir = path.join(CLASSES_DIR, tier);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.js'))
    .map(f => f.replace(/\.js$/, ''));
}

module.exports = {
  setDbProvider, takenMonsterVariants, freeMonsterVariants,
  // Public API
  ALL_CLASSES,
  CLASS_DATA:        _CLASS_DATA,        // live reference (rebuilt on reload)
  MONSTER_VARIANTS:  _MONSTER_VARIANTS,
  TIERS,

  // Core functions
  hardcodedClassFor,
  resolveClassName,
  rollClassAwakening, MONSTER_AWAKEN_CHANCE, rollableClasses, isExclusiveClass, stripClassFromPlayer, reconClass,
  rollMonsterVariant,
  ensureMonsterVariant,
  applyClassToPlayer,
  checkClassAwakening,
  tryClassAwaken,
  formatClassInfo,
  getTier,
  listByTier,

  // Quality helpers (see rpg/classes/QUALITY.md)
  rollQuality,          // 1-100 uniform roll
  applyQuality,         // floor(max * quality / 100)
  getQualityLabel,      // tier label (Common .. Mythic)
  formatQualityStars,   // 5-star display

  // Constants
  MIN_AWAKEN_XP,
  MAX_AWAKEN_XP,
  MIN_AWAKEN_QUALITY,
  MAX_AWAKEN_QUALITY,

  // Utilities
  reload,
  CLASSES_DIR, CUSTOM_DIR,
};
