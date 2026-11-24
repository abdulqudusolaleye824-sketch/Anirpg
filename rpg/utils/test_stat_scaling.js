'use strict';
// Verifies the single stat formula (StatScaling): no level-up may reduce a stat,
// at any rank, for any class, with or without active forms.
const assert = require('assert');
const StatScaling = require('./StatScaling');
const ClassPower = require('./ClassPower');
const CS = require('./ClassSystem');
const SAS = require('./StatAllocationSystem');

const RANKS = ['E', 'D', 'C', 'B', 'A', 'S', 'SS'];
const CLASSES = ['Warrior', 'Mage', 'Paladin', 'Crimson Empress', 'Saiyan Warrior', 'Berserker'];
const CORE = ['maxHp', 'atk', 'def', 'magicPower', 'speed', 'maxEnergy'];

function makePlayer(cls, rank, quality = 80, level = 20) {
  const p = {
    name: 'Test', level, xp: 0, awakenRank: rank, class: cls, classBase: cls, classQuality: quality,
    stats: { maxHp: 1000, hp: 1000, atk: 100, def: 80, magicPower: 40, speed: 50, maxEnergy: 100, energy: 100, critChance: 5, critDamage: 10, lifesteal: 0, magicResist: 10 },
    baseStats: { hp: 1000, atk: 100, def: 80, magicPower: 40, speed: 50, maxEnergy: 100, critChance: 5, critDamage: 10, lifesteal: 0, magicResist: 10 },
    statAllocations: { hp: 4, atk: 6, def: 3, magicPower: 2, speed: 2, critChance: 1, critDamage: 1, lifesteal: 0, magicResist: 1 },
    upgradePoints: 0,
  };
  return p;
}

let checks = 0;
function run(title, expectGain) {
  for (const rank of RANKS) {
    for (const cls of CLASSES) {
      const p = makePlayer(cls, rank, 80, 20);
      ClassPower.ensureClassBonuses(p);
      let prev = StatScaling.snapshot(p);
      for (let i = 0; i < 15; i++) {
        p.level += 1;
        const r = StatScaling.applyLevelGains(p, 1);
        const now = StatScaling.snapshot(p);
        for (const k of CORE) {
          assert.ok(now[k] >= prev[k], `${title}: ${cls} ${rank} Lv${p.level} ${k} fell ${prev[k]} → ${now[k]}`);
          if (expectGain && (k === 'maxHp' || k === 'atk' || k === 'def')) {
            const floor = StatScaling.LEVEL_GAINS[k === 'maxHp' ? 'hp' : k] * StatScaling.rankMult(p);
            assert.ok(now[k] - prev[k] >= Math.floor(floor * 0.99) - 1, `${title}: ${cls} ${rank} ${k} gained only ${now[k] - prev[k]} (rank floor ${floor})`);
          }
        }
        // class refresh must be idempotent after a level-up
        const mid = StatScaling.snapshot(p);
        ClassPower.ensureClassBonuses(p);
        const after = StatScaling.snapshot(p);
        for (const k of CORE) assert.ok(after[k] >= mid[k] - 1, `${title}: ensureClassBonuses shrank ${k} ${mid[k]} → ${after[k]} (${cls} ${rank})`);
        prev = after;
        checks++;
      }
    }
  }
}

run('level-up monotonic', true);

// /upgrade after level-ups must only add
{
  const p = makePlayer('Warrior', 'A', 80, 30);
  ClassPower.ensureClassBonuses(p);
  const before = StatScaling.snapshot(p);
  p.statAllocations.atk += 5; p.upgradePoints = 0;
  SAS.applyAllocationsToStats(p);
  const after = StatScaling.snapshot(p);
  assert.ok(after.atk > before.atk, `allocation did not raise ATK (${before.atk} → ${after.atk})`);
  for (const k of CORE) assert.ok(after[k] >= before[k] - 1, `allocation dropped ${k}`);
}

// repeated reconciliation is stable (idempotent)
{
  const p = makePlayer('Crimson Empress', 'S', 100, 40);
  ClassPower.ensureClassBonuses(p);
  const a = StatScaling.snapshot(p);
  ClassPower.ensureClassBonuses(p); ClassPower.ensureClassBonuses(p);
  SAS.applyAllocationsToStats(p); SAS.applyAllocationsToStats(p);
  const b = StatScaling.snapshot(p);
  for (const k of CORE) assert.ok(Math.abs(a[k] - b[k]) <= 1, `not idempotent: ${k} ${a[k]} → ${b[k]}`);
}

// legacy drift: a live value ABOVE the canonical stack is never nerfed by reconcile
{
  const p = makePlayer('Warrior', 'S', 80, 30);
  p.stats.maxHp = 9_000_000; // old double-applied bonus
  const res = StatScaling.reconcile(p);
  assert.ok(p.stats.maxHp >= 9_000_000 - 1, `reconcile nerfed HP ${p.stats.maxHp}`);
  assert.ok(res.changed === true, 'reconcile should have lifted the base');
  // second call is a no-op
  const before = StatScaling.snapshot(p);
  StatScaling.reconcile(p);
  assert.deepStrictEqual(StatScaling.snapshot(p), before);
}

// gain table itself
assert.deepStrictEqual(StatScaling.LEVEL_GAINS, { hp: 500, atk: 25, def: 35, speed: 5, energy: 5 });

console.log(`✅ stat scaling OK — ${checks} level-ups checked across ${RANKS.length} ranks × ${CLASSES.length} classes`);
