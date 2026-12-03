// ═══════════════════════════════════════════════════════════════
// RewardInventory — single source of truth for item rewards
//
// inventory.items[] is the ONLY live bucket (/inv displays it,
// /gear + /equip read it). Legacy buckets (weapons/armor/
// accessories/materials) are migrated into items on every grant.
// artifacts/scrolls/potions/cards/keyStones are separate systems
// and are NEVER touched here.
// ═══════════════════════════════════════════════════════════════

'use strict';

// CRITICAL: slots MUST be GearSystem slots (helmet/chestplate/boots/cloak/
// vambrace/ring) — /gear equip reads SLOT_INFO[slot].emoji and crashes on
// anything else. Reward-type → real-slot map:
const SLOT_MAP = {
  weapon: 'vambrace', weapons: 'vambrace',   // striking arm (ATK/crit)
  armor: 'chestplate',                        // core armor (DEF/HP) — refined by subtype below
  ring: 'ring',                               // jewelry
  accessory: 'ring', accessories: 'ring',     // trinkets ride the ring slot
  artifact: 'cloak', artifacts: 'cloak',      // Push #97 (BUG-010): crafted artifacts are worn in the cloak slot
  helmet: 'helmet', chestplate: 'chestplate', boots: 'boots', cloak: 'cloak', vambrace: 'vambrace',
};
// Push #97 (BUG-010): crafted armor used to land in "chestplate" whatever it was — a helmet, boots, gloves…
// The recipe subtype (Helmet / Chest / Gloves / Boots / Leggings / Weapons / Accessories / Artifacts) decides the slot.
const SUBTYPE_SLOT = {
  helmet: 'helmet', helm: 'helmet', hood: 'helmet', head: 'helmet',
  chest: 'chestplate', chestplate: 'chestplate', body: 'chestplate',
  gloves: 'vambrace', gauntlets: 'vambrace', weapons: 'vambrace', weapon: 'vambrace',
  boots: 'boots', leggings: 'boots', legs: 'boots',
  accessories: 'ring', accessory: 'ring', ring: 'ring',
  artifacts: 'cloak', artifact: 'cloak', cloak: 'cloak',
};
function slotFor(item) {
  if (!item) return null;
  const sub = String(item.subtype || '').toLowerCase();
  if (SUBTYPE_SLOT[sub]) return SUBTYPE_SLOT[sub];
  const type = String(item.type || '').toLowerCase();
  if (type === 'gear' && VALID_SLOTS.has(item.slot)) return item.slot;
  return SLOT_MAP[type] || null;
}
const VALID_SLOTS = new Set(['helmet', 'chestplate', 'boots', 'cloak', 'vambrace', 'ring']);

// Repair pass: remap any gear already stored with a non-GearSystem slot
// (e.g. 'weapon'/'armor'/'accessory' from earlier builds) and rescue
// pieces parked under bogus equippedGear keys back into items.
function repairGearSlots(player) {
  if (!player) return 0;
  let fixed = 0;
  const items = player.inventory?.items;
  if (Array.isArray(items)) {
    for (const it of items) {
      if (!it || !it.isGear) continue;
      if (!VALID_SLOTS.has(it.slot)) {
        it.slot = SLOT_MAP[it.slot] || SLOT_MAP[it.type] || 'vambrace';
        fixed++;
      }
      if (!it.stats || typeof it.stats !== 'object') { it.stats = {}; fixed++; }
      // equipGear removes by id — id-less gear would delete the WRONG item.
      if (!it.id) { it.id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); fixed++; }
    }
  }
  if (player.equippedGear && typeof player.equippedGear === 'object') {
    for (const k of Object.keys(player.equippedGear)) {
      if (VALID_SLOTS.has(k)) continue;
      const piece = player.equippedGear[k];
      delete player.equippedGear[k];
      const real = VALID_SLOTS.has(piece?.slot) ? piece.slot : (SLOT_MAP[k] || 'vambrace');
      if (piece) piece.slot = real;
      if (piece && !player.equippedGear[real]) player.equippedGear[real] = piece;
      else if (piece && Array.isArray(items)) items.push(piece);
      fixed++;
    }
  }
  return fixed;
}
const LEGACY_BUCKETS = ['weapons', 'armor', 'accessories', 'materials'];

function ensureInventory(player) {
  if (!player.inventory) player.inventory = {};
  if (!Array.isArray(player.inventory.items)) player.inventory.items = [];
  return player.inventory;
}

// Normalize ANY reward item into inventory.items.
// Wearables get the gear shape (/gear equip + /inv tiers work).
// Everything else keeps its fields + gets type/rarity/source.
// `extra` is merged into gear entries only (e.g. { seasonal: true }).
function grantItem(player, item, source = 'reward', extra = {}) {
  if (!item) return null;
  const inv = ensureInventory(player);
  const type = String(item.type || 'material').toLowerCase();
  const _slotPick = slotFor(item);
  if (!_slotPick) {
    const entry = { ...item, type: item.type || 'material', rarity: item.rarity || 'common', source: item.source || source, acquiredAt: Date.now() };
    inv.items.push(entry);
    return entry;
  }
  repairGearSlots(player); // heal any bad-slot gear from earlier builds
  const slot = _slotPick;
  const stats = {};
  const atk = item.stats?.atk ?? item.stats?.bonus ?? item.atk ?? item.bonus ?? 0;
  if (atk) stats.atk = atk;
  const map = [['def', 'def'], ['hp', 'hp'], ['speed', 'speed'], ['spd', 'speed'],
    ['crit', 'critChance'], ['critChance', 'critChance'],
    ['magicPower', 'magicPower'], ['lifesteal', 'lifesteal'], ['energy', 'energy']];
  for (const [k, sk] of map) {
    const v = item.stats?.[sk] ?? item.stats?.[k] ?? item[k];
    if (v) stats[sk] = v;
  }
  // Push #103i (owner): pass / battle-pass gear climbs the rank ladder (×0.75 of the hunters' multiplier by rarity)
  // so a Legendary pass blade is relevant next to store and crafted gear.
  let _rank = null;
  if (/^(pass|battlepass)$/i.test(String(source || '')) && !item._ladderApplied) {
    try {
      const RP = require('./RankPower'); const RR = { common: 'E', uncommon: 'D', rare: 'C', epic: 'B', legendary: 'A', mythic: 'S' };
      _rank = RR[String(item.rarity || 'rare').toLowerCase()] || 'C'; const gm = RP.gearMult(_rank);
      for (const k of ['atk', 'def', 'hp', 'magicPower']) if (stats[k]) stats[k] = Math.round(stats[k] * gm);
    } catch (e) {}
  }
  if (item.special || item.stats?.special) stats.special = item.special || item.stats.special;
  const entry = {
    ...(_rank ? { rank: _rank } : {}),
    id: item.id || ('g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)),
    name: item.name, type: 'gear', isGear: true, slot,
    rarity: item.rarity || 'rare',
    durability: item.durability || 100,
    maxDurability: item.maxDurability || item.durability || 100,
    stats, lore: item.lore || item.desc || '',
    source: item.source || source, acquiredAt: Date.now(), _ladder: true, // Push #103j: minted on the rank ladder (pass/BP gear is pre-scaled; others are store grade)
    ...extra,
  };
  inv.items.push(entry);
  return entry;
}

// Move legacy-bucket entries into items (normalized). Idempotent.
// Returns number of entries migrated.
function migrateLegacy(player) {
  if (!player || !player.inventory) return 0;
  const inv = player.inventory;
  let n = 0;
  // Push #97 (BUG-010): crafted artifacts sat in a hidden bucket nothing displayed — bring them into items.
  if (Array.isArray(inv.artifacts) && inv.artifacts.length) {
    for (const a of inv.artifacts) { if (a && typeof a === 'object') { grantItem(player, { ...a, type: 'artifact', subtype: a.subtype || 'Artifacts' }, a.source || 'craft', { craftedBy: a.craftedBy, fromKey: a.fromKey, craftedAt: a.craftedAt, infusions: a.infusions || [] }); n++; } }
    inv.artifacts = [];
  }
  // Push #97 (BUG-010): crafted gear stored under the wrong slot (helmet as chestplate…) → re-slot from its subtype.
  if (Array.isArray(inv.items)) {
    for (const it of inv.items) {
      if (!it || it.type !== 'gear' || it._slotFixed) continue;
      let want = SUBTYPE_SLOT[String(it.subtype || '').toLowerCase()];
      if (!want && it.source === 'craft') { try { want = SUBTYPE_SLOT[require('./CraftingSystem').recipeCategoryOf(it.name) || ''] || null; } catch (e) {} }
      if (want && it.slot !== want) { it.slot = want; n++; }
      it._slotFixed = 1;
    }
  }
  for (const bucket of LEGACY_BUCKETS) {
    const arr = inv[bucket];
    if (!Array.isArray(arr) || arr.length === 0) continue;
    for (const raw of arr) {
      const item = (raw && typeof raw === 'object') ? raw : { name: String(raw), type: 'material' };
      grantItem(player, item, item.source || 'legacy');
      n++;
    }
    inv[bucket] = [];
  }
  return n;
}

// Push #84: material detection rewritten — crafting used to see "have 0"
// for materials the player clearly owned. Now matches by NORMALISED name
// (case/space/punctuation-insensitive) across EVERY place a material can
// live, and no longer requires type === 'material' (store/pass/craft
// grants used 'Material', 'ingredient', or no type at all):
//   • inventory.items (any non-gear, non-weapon, non-consumable entry)
//   • inventory.materials (legacy list)
//   • player.materials {name: count}  (artifact spawns / old drops)
const _GEARISH = new Set(['weapon','armor','armour','gear','helmet','chest','chestplate','legs','boots','gloves','ring','amulet','accessory','shield','artifact','potion','consumable','food','petfood','pet_food','scroll','card','egg','pet']);
function _normName(n) { return String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function _isMaterialish(it) {
  if (!it || typeof it !== 'object') return true; // bare string entries in legacy list
  if (it.isGear || it.isWeapon || it.slot) return false;
  const t = String(it.type || it.kind || '').toLowerCase();
  if (!t) return true;
  if (t === 'material' || t === 'materials' || t === 'ingredient' || t === 'resource' || t === 'ore' || t === 'essence') return true;
  return !_GEARISH.has(t);
}
function countMaterial(player, name) {
  if (!player || !name) return 0;
  const want = _normName(name);
  if (!want) return 0;
  let n = 0;
  for (const it of (player.inventory?.items || [])) {
    if (it && _isMaterialish(it) && _normName(it.name) === want) n += Math.max(1, Number(it.count || it.qty || it.quantity || 1) || 1);
  }
  for (const m of (player.inventory?.materials || [])) {
    const nm = (m && typeof m === 'object') ? m.name : m;
    if (_normName(nm) === want) n += (m && typeof m === 'object') ? Math.max(1, Number(m.count || m.qty || 1) || 1) : 1;
  }
  for (const [k, v] of Object.entries(player.materials || {})) {
    if (_normName(k) === want && Number(v) > 0) n += Math.floor(Number(v));
  }
  return n;
}

// Atomically consume qty of a material (items first, then legacy list, then
// player.materials counters). Returns true only if the full qty was consumed.
function consumeMaterial(player, name, qty) {
  if (!player || !name || !(qty > 0)) return false;
  if (countMaterial(player, name) < qty) return false;
  const want = _normName(name);
  let remaining = qty;
  const inv = player.inventory || {};
  if (Array.isArray(inv.items)) {
    const keep = [];
    for (const it of inv.items) {
      if (remaining > 0 && it && _isMaterialish(it) && _normName(it.name) === want) {
        const c = Math.max(1, Number(it.count || it.qty || it.quantity || 1) || 1);
        if (c <= remaining) { remaining -= c; continue; }
        // partial stack
        const left = c - remaining; remaining = 0;
        if (it.count != null) it.count = left; else if (it.qty != null) it.qty = left; else it.quantity = left;
      }
      keep.push(it);
    }
    inv.items = keep;
  }
  if (remaining > 0 && Array.isArray(inv.materials)) {
    inv.materials = inv.materials.filter(m => {
      const nm = (m && typeof m === 'object') ? m.name : m;
      if (remaining > 0 && _normName(nm) === want) { remaining--; return false; }
      return true;
    });
  }
  if (remaining > 0 && player.materials) {
    for (const k of Object.keys(player.materials)) {
      if (remaining <= 0) break;
      if (_normName(k) !== want) continue;
      const have = Math.floor(Number(player.materials[k]) || 0);
      const take = Math.min(have, remaining);
      player.materials[k] = have - take; remaining -= take;
      if (player.materials[k] <= 0) delete player.materials[k];
    }
  }
  return remaining === 0;
}


// Fix (10-30, BUG-239): gifting from a STACKED item object ({count:n}) used to splice the whole stack and hand all n
// units over while the card said "×1". Take exactly one unit: decrement the stack, return a single-unit copy.
function takeOne(items, idx) {
  const it = items[idx]; if (!it) return null;
  const isGearish = it.isGear || it.isWeapon || ['gear', 'weapon', 'armor', 'accessory'].includes(String(it.type || '').toLowerCase());
  const c = isGearish ? 1 : Math.max(1, Number(it.count || it.qty || it.quantity || 1) || 1);
  if (c > 1) { it.count = c - 1; delete it.qty; delete it.quantity; const one = { ...it, count: 1 }; delete one.qty; delete one.quantity; return one; }
  return items.splice(idx, 1)[0];
}

// Owner (12-02): gifts take N units from a stack — NEVER more than the stack
// holds, and gear/weapons stay 1-per-gift silently. Splits a stack with a fresh
// id so the two halves can't be confused by serial lookups later.
function takeN(items, idx, n = 1) {
  const it = items[idx]; if (!it) return null;
  n = Math.max(1, Math.floor(Number(n) || 1));
  const isGearish = it.isGear || it.isWeapon || ['gear', 'weapon', 'armor', 'accessory'].includes(String(it.type || '').toLowerCase());
  if (isGearish) return takeOne(items, idx); // cap 1, silently
  const c = Math.max(1, Number(it.count || it.qty || it.quantity || 1) || 1);
  const take = Math.min(c, n);
  if (take >= c) {
    const moved = { ...it, count: take };
    delete moved.qty; delete moved.quantity;
    items.splice(idx, 1);
    return moved;
  }
  it.count = c - take; delete it.qty; delete it.quantity; // normalize source to count
  const moved = { ...it, count: take };
  delete moved.qty; delete moved.quantity;
  moved.id = 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); // fresh id for the split piece
  return moved;
}
module.exports = { takeOne, takeN,  ensureInventory, grantItem, migrateLegacy, countMaterial, consumeMaterial, repairGearSlots, SLOT_MAP, VALID_SLOTS };
