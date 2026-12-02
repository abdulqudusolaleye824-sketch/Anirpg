const assert=require('assert');
const dungeon=require('./dungeon');
const SS=require('../../rpg/utils/SaiyanSystem');
const oldRandom=Math.random;
try {
  Math.random=()=>0.99;
  const p={name:'Saiyan',class:'Saiyan Warrior',level:80,stats:{hp:1000,maxHp:1000,atk:200,def:10,speed:200,energy:1000,maxEnergy:1000},tempBuffs:{shield:{immune:true}},saiyanCounterPct:200,saiyanCounterTurns:1};
  const m={name:'Test Beast',emoji:'👹',stats:{hp:1000,maxHp:1000,atk:80,def:5,speed:10},abilities:[]};
  const line=dungeon.executeMonsterAI(m,p);
  assert.equal(p.stats.hp,1000,'Instant Step prevents the dungeon hit');
  assert(m.stats.hp<1000,'Instant Step counters the dungeon attacker');
  assert(!p.tempBuffs.shield && !p.saiyanCounterPct,'Instant Step is consumed exactly once');
  assert(line.includes('Instant Step'),'dungeon combat log reports the counter');
  const fragile={name:'Saiyan',class:'Saiyan Warrior',stats:{hp:20,maxHp:100,atk:50,def:0,speed:1,energy:10,maxEnergy:10},tempBuffs:{}};
  const boss={name:'Fatal Beast',emoji:'👹',isBoss:true,stats:{hp:1000,maxHp:1000,atk:10000,def:1,speed:10000},abilities:[]};
  dungeon.executeMonsterAI(boss,fragile);
  assert.equal(fragile.stats.hp,35,'Never Yield prevents lethal dungeon damage at the 35% floor');
  assert(fragile.saiyanNeverYieldUsed,'Never Yield is once per fight');
} finally { Math.random=oldRandom; }
console.log('Saiyan dungeon combat tests passed');
