'use strict';
// Saiyan Warrior — forms actually change stats, upkeep/aftermath match the guide.
const assert = require('assert');
const SS = require('./SaiyanSystem');
const CP = require('./ClassPower');
const StatScaling = require('./StatScaling');

function saiyan(level = 60) {
  const p = {
    name: 'Kakarot', level, xp: 0, class: 'Saiyan Warrior', classBase: 'Saiyan Warrior', classQuality: 100, awakenRank: 'E',
    stats: { maxHp: 200000, hp: 200000, atk: 20000, def: 15000, magicPower: 0, speed: 8000, maxEnergy: 1000, energy: 1000, critChance: 10, critDamage: 20, lifesteal: 0, magicResist: 100 },
    baseStats: { hp: 200000, atk: 20000, def: 15000, magicPower: 0, speed: 8000, maxEnergy: 1000, critChance: 10, critDamage: 20, lifesteal: 0, magicResist: 100 },
    statAllocations: { hp: 0, atk: 0, def: 0, magicPower: 0, speed: 0, critChance: 0, critDamage: 0, lifesteal: 0, magicResist: 0 },
    statusEffects: [], tempBuffs: {},
  };
  CP.ensureClassBonuses(p);
  return p;
}

// ── 1. casting physically multiplies ATK/DEF/SPD, revert restores exactly ──
{
  const p = saiyan();
  const pre = { ...p.stats };
  const r = SS.cast(p, 'Super Saiyan');
  assert.ok(r.ok, 'cast failed: ' + r.error);
  assert.strictEqual(p.stats.atk, Math.round(pre.atk * 4), `SS ATK ${p.stats.atk} != ×4 of ${pre.atk}`);
  assert.strictEqual(p.stats.def, Math.round(pre.def * 4), 'SS DEF ×4');
  assert.strictEqual(p.stats.speed, Math.round(pre.speed * 4), 'SS SPD ×4');
  assert.strictEqual(p.stats.maxHp, pre.maxHp, 'SS must not touch the HP pool');
  // combat must not multiply a second time
  const pm = CP.passiveMultipliers(p);
  assert.strictEqual(pm.formAtk, 1, `double count: combat formAtk ${pm.formAtk}`);
  assert.ok(pm.atk >= 40, 'Saiyan class passive +40% ATK still applies');
  // revert is exact
  SS.revert(p);
  assert.strictEqual(p.stats.atk, pre.atk, `revert ATK ${p.stats.atk} != ${pre.atk}`);
  assert.strictEqual(p.stats.def, pre.def, 'revert DEF');
  assert.strictEqual(p.stats.speed, pre.speed, 'revert SPD');
  assert.ok(!p.saiyanFormApplied, 'form record cleared');
}

// ── 2. form survives a level-up rebuild and still reverts exactly ──
{
  const p = saiyan();
  SS.cast(p, 'Super Blue'.replace('Super Blue', 'Super Saiyan Blue'));
  const beforeLvl = { ...p.stats };
  p.level += 1;
  StatScaling.applyLevelGains(p, 1);
  assert.ok(p.stats.atk > beforeLvl.atk, 'level-up while transformed must still raise ATK');
  assert.ok(p.saiyanFormApplied, 'form record survives rebuild');
  const expected = Math.round(p.baseStats.atk * 7 + (Number(p.statAllocations.atk) || 0) * 0); // rank E: base ×1
  assert.ok(Math.abs(p.stats.atk - expected) <= 2, `rebuild lost the form: ${p.stats.atk} vs ${expected}`);
  SS.revert(p);
  const pure = Math.round(p.baseStats.atk * 1);
  assert.ok(Math.abs(p.stats.atk - pure) <= 2, `revert after rebuild left ${p.stats.atk} (pure ${pure})`);
}

// ── 3. upkeep is the tier's cost per combat action (guide: 10 / 15 / 5 / 20 / 30) ──
{
  const cases = [['Super Saiyan', 10], ['Super Saiyan 3', 15], ['Super Saiyan Blue', 5], ['Super Saiyan 4', 20], ['Mastered Ultra Instinct', 30]];
  for (const [form, cost] of cases) {
    const p = saiyan();
    if (form === 'Super Saiyan 4') p.saiyanOozaruThisFight = true;
    const r = SS.cast(p, form);
    assert.ok(r.ok, `${form}: ${r.error}`);
    const before = p.stats.energy;
    const t = SS.onCombatAction(p); // DJO revamp: upkeep is per action, not wall-clock
    assert.strictEqual(before - p.stats.energy, cost, `${form}: upkeep ${before - p.stats.energy} != ${cost}`);
    assert.ok(p.saiyanForm, `${form} ended unexpectedly`);
  }
}

// ── 4. running dry ends the form and applies the aftermath ──
{
  const p = saiyan();
  SS.cast(p, 'Super Saiyan 3');       // ascended → Weaken 8 + Bleed 3
  p.stats.energy = 5;                  // less than the 15 upkeep
  const t = SS.onCombatAction(p);
  assert.ok(t.formBroke && !p.saiyanForm, 'form should break when Ki runs out');
  const wk = p.statusEffects.find(e => e.type === 'weaken');
  const bl = p.statusEffects.find(e => e.type === 'bleed');
  assert.ok(wk && bl, 'aftermath statuses missing');
  assert.ok(wk.duration >= 8, `weaken ${wk.duration} < 8`);
  assert.ok(bl.duration >= 3, `bleed ${bl.duration} < 3`);
  assert.strictEqual(p.stats.atk, Math.round(p.baseStats.atk * 1 + 0), 'form stats reverted on break');
}

// ── 5. holding a form lengthens the aftermath (+1 per 5 turns, max +3) ──
{
  const p = saiyan();
  SS.cast(p, 'Super Saiyan');
  p.saiyanFormTurns = 30;             // long hold
  SS.revert(p);
  assert.strictEqual(p.saiyanAftermath.weaken, 5 + 3, 'weaken should cap at +3');
  assert.strictEqual(p.saiyanAftermath.bleed, 3 + 3, 'bleed should cap at +3');
}

// ── 6. Kaioken stacks ×2 on the active form and costs 10% max HP/tick ──
{
  const p = saiyan();
  SS.cast(p, 'Super Saiyan');
  const ssAtk = p.stats.atk;
  assert.ok(SS.cast(p, 'Kaioken').ok);
  assert.strictEqual(p.stats.atk, Math.round(ssAtk * 2), 'Kaioken must stack ×2 on Super Saiyan');
  const hpBefore = p.stats.hp;
  SS.onCombatAction(p);
  assert.ok(hpBefore - p.stats.hp >= Math.ceil(p.stats.maxHp * 0.10), 'Kaioken HP upkeep missing');
}

// ── 7. Great Ape: ×3 ATK, ×3 HP pool, ×0.7 SPD ──
{
  const p = saiyan();
  const pre = { ...p.stats };
  assert.ok(SS.cast(p, 'Great Ape').ok);
  assert.strictEqual(p.stats.atk, Math.round(pre.atk * 3), 'Ape ATK ×3');
  assert.strictEqual(p.stats.maxHp, Math.round(pre.maxHp * 3), 'Ape HP ×3');
  assert.strictEqual(p.stats.speed, Math.round(pre.speed * 0.7), 'Ape SPD ×0.7');
  SS.revert(p);
  assert.strictEqual(p.stats.maxHp, pre.maxHp, 'Ape revert HP');
  assert.strictEqual(p.stats.atk, pre.atk, 'Ape revert ATK');
}

// ── 8. guide multipliers on the live stats ──
{
  const table = { 'Super Saiyan': 4, 'Super Saiyan 2': 5, 'Super Saiyan 3': 6, 'Super Saiyan God': 6.5, 'Super Saiyan 4': 6.8, 'Super Saiyan Blue': 7, 'Blue Evolved': 8, 'Super Saiyan Beast': 8.5, 'Ultra Instinct Sign': 9, 'Mastered Ultra Instinct': 10 };
  for (const [form, mult] of Object.entries(table)) {
    const p = saiyan();
    p.saiyanOozaruThisFight = true;
    const pre = p.stats.atk;
    const r = SS.cast(p, form);
    assert.ok(r.ok, `${form}: ${r.error}`);
    assert.strictEqual(p.stats.atk, Math.round(pre * mult), `${form} ATK ×${mult} (got ${p.stats.atk} from ${pre})`);
  }
}

// ── 9. every form has its own call-out line ──
{
  const lines = SS.FORMS.map(f => SS.transformationLine(f, 'Kakarot'));
  assert.strictEqual(new Set(lines).size, SS.FORMS.length, 'transformation lines are not unique per form');
  for (const l of lines) {
    assert.ok(/ATK ×/.test(l), 'missing multiplier line: ' + l);
    assert.ok(/Upkeep \d+ Ki/.test(l), 'missing upkeep line: ' + l);
  }
}

console.log(`✅ Saiyan forms OK — ${SS.FORMS.length} forms, stats/upkeep/aftermath verified`);
