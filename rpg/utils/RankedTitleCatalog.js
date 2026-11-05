'use strict';

const RANKS = ['E', 'D', 'C', 'B', 'A', 'S'];
const POOL_SIZE = 50;
const DAILY_PER_RANK = 5;
const RANK_WORDS = {
  E: { a: ['Wandering','Newborn','Ironbound','Quiet','Wayfarer','Dawnlit','Steadfast','Unbroken','Firstlight','Humble'], n: ['Vanguard','Trailblazer','Gatekeeper','Pathfinder','Sentinel'] },
  D: { a: ['Tempered','Rising','Runed','Stormwise','Emberforged','Keen','Silverguard','Oathbound','Wildheart','Surefoot'], n: ['Duelist','Warden','Stalker','Spellblade','Guardian'] },
  C: { a: ['Runeborn','Moonlit','Flamecrest','Frostmarked','Thunderous','Veiled','Starfallen','Ashen','Gale-touched','Brightsteel'], n: ['Champion','Arcanist','Vanguard','Pathfinder','Revenant'] },
  B: { a: ['Shadowforged','Bloodsworn','Tempest-crowned','Aetherbound','Dreadmarked','Nightfall','Void-touched','Stormrider','Soulbound','Dawnbreaker'], n: ['Conqueror','Spellbreaker','Warcaller','Dreadnought','Executioner'] },
  A: { a: ['Dragonforged','Celestial','Abyssal','Sun-crowned','Worldshaper','Eclipse-born','Mythbound','Crownless','Riftwalker','Everflame'], n: ['Paragon','Archon','Monarch','Demonbane','Starwarden'] },
  S: { a: ['Monarch’s','Architect’s','Eternal','Godslayer’s','World-ending','Sovereign','Absolute','Cosmic','Unrivalled','Genesis'], n: ['Chosen','Calamity','Sovereign','Shadow Monarch','Gatebreaker'] },
};
const BOOSTS = {
  E: { atk: 2, def: 1, maxHp: 25, speed: 1 },
  D: { atk: 4, def: 3, maxHp: 50, speed: 2 },
  C: { atk: 7, def: 5, maxHp: 90, speed: 3 },
  B: { atk: 12, def: 9, maxHp: 160, speed: 5 },
  A: { atk: 22, def: 16, maxHp: 300, speed: 8 },
  S: { atk: 36, def: 26, maxHp: 520, speed: 12 },
};
const RARITY = { E:'uncommon', D:'rare', C:'rare', B:'epic', A:'legendary', S:'legendary' };
const RANK_INDEX = Object.fromEntries(RANKS.map((r, i) => [r, i]));
const MANA_FLOOR = { E:50, D:100, C:250, B:1000, A:150000, S:400000 };

function hashSeed(text) {
  let h = 2166136261;
  for (const c of String(text)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) {
  let x = hashSeed(seed) || 1;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 0x100000000; };
}
function watDay(ms = Date.now()) {
  try { return require('./ArmoryStore').dayKey(ms); }
  catch (_) { const d = new Date(ms + 3600000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`; }
}
function rankPrice(rank, ms = Date.now()) {
  let stock = [];
  try { stock = require('./ArmoryStore').getStock(ms) || []; } catch (_) {}
  const items = stock.filter(x => x.rank === rank && x.price);
  const avg = key => items.length ? items.reduce((s, x) => s + (Number(x.price[key]) || 0), 0) / items.length : 0;
  const roundTo = (n, step) => Math.ceil(n / step) * step;
  const nexus = roundTo(avg('nexus') * 1.5, rank === 'S' ? 50000 : 1000);
  const stones = Math.max(MANA_FLOOR[rank], roundTo(avg('stones') * 1.5, rank === 'S' || rank === 'A' ? 5000 : 25));
  return { gold: nexus, crystals: stones, nexus, manaStones: stones };
}
function buildCatalog(titles) {
  // Keep the six old shop titles as named legacy entries in their corresponding pools.
  const legacy = {
    A: ['Phoenix Knight', 'Celestial Sage', 'Demon Slayer'],
    S: ['Shadow King', 'Eternal Wanderer', 'Dragon Lord'],
  };
  for (const [rank, ids] of Object.entries(legacy)) {
    for (const id of ids) {
      const t = titles[id];
      if (!t) continue;
      t.rank = rank;
      t.shop = { ...(t.shop || {}), rank, rotatesDaily: true };
    }
  }
  for (const rank of RANKS) {
    const retained = new Set(legacy[rank] || []);
    const slots = POOL_SIZE - retained.size;
    for (let i = 1; i <= slots; i++) {
      const { a, n } = RANK_WORDS[rank];
      const adjective = a[(i - 1) % a.length];
      const noun = n[Math.floor((i - 1) / a.length) % n.length];
      const id = `${rank}-T${String(i).padStart(2, '0')}`;
      const name = `${adjective} ${noun} ${String(i).padStart(2, '0')}`;
      titles[id] = {
        display: `${rank === 'S' ? '🌌' : rank === 'A' ? '🟠' : rank === 'B' ? '🟣' : rank === 'C' ? '🔵' : rank === 'D' ? '🟢' : '⚪'} ${name}`,
        rarity: RARITY[rank], rank,
        desc: `A ${rank}-rank title from the daily rotating Hunter Association collection.`,
        shop: { rank, rotatesDaily: true },
        boost: { ...BOOSTS[rank] },
        boostDesc: Object.entries(BOOSTS[rank]).map(([k,v]) => `+${v} ${({atk:'ATK',def:'DEF',maxHp:'HP',speed:'SPD'})[k]}`).join(', '),
      };
    }
  }
  return titles;
}
function poolFor(rank, titles) {
  return Object.entries(titles).filter(([, t]) => t && t.shop?.rotatesDaily && t.shop.rank === rank).map(([id]) => id);
}
function dailyTitles(ms = Date.now(), titles = {}) {
  const day = watDay(ms);
  const out = [];
  for (const rank of RANKS) {
    const pool = poolFor(rank, titles);
    const r = rng(`ranked-titles:${day}:${rank}`);
    const a = pool.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    out.push(...a.slice(0, DAILY_PER_RANK).map(id => ({ id, rank, day })));
  }
  return out;
}
function getPrice(title, ms = Date.now()) {
  if (!title?.shop) return null;
  if (title.shop.rotatesDaily && title.shop.rank) return rankPrice(title.shop.rank, ms);
  return title.shop.price || null;
}
function canBuyRank(playerRank, titleRank) {
  const p = String(playerRank || 'E').toUpperCase();
  const t = String(titleRank || 'E').toUpperCase();
  const pi = p === 'SS' ? RANKS.length : (RANK_INDEX[p] ?? 0);
  const ti = RANK_INDEX[t] ?? 0;
  return pi >= ti;
}
module.exports = { RANKS, POOL_SIZE, DAILY_PER_RANK, BOOSTS, buildCatalog, dailyTitles, getPrice, canBuyRank, rankPrice, watDay };
