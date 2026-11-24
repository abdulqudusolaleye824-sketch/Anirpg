'use strict';
// One-time recalculation for the rank/UP/gear soft-cap rebalance. Base stats,
// saved allocation counts, gear ownership, currencies and inventory are retained.
const KEY = 'stat_balance_104b';
function run(db) {
  if (!db || !db.users) return { changed:0, gearAdjusted:0, skipped:0 };
  db.migrations = db.migrations || {};
  if (db.migrations[KEY]) return { changed:0, gearAdjusted:0, skipped:0, already:true };
  const SAS=require('./StatAllocationSystem'), CP=require('./ClassPower'), RP=require('./RankPower');
  let changed=0, gearAdjusted=0, skipped=0;
  const seen=new Set();
  function rescale(item) {
    if (!item || typeof item!=='object' || seen.has(item)) return;
    seen.add(item);
    const old=Number(item._ladderMult), rank=String(item.rank||'').toUpperCase();
    if (!(old>0) || !RP.MULT[rank]) return;
    const next=RP.gearMult(rank), factor=next/old;
    if (!Number.isFinite(factor) || factor<=0 || Math.abs(factor-1)<1e-6) { item._ladderMult=next; return; }
    if (item.stats && typeof item.stats==='object') {
      for (const k of ['atk','def','hp','maxHp','magicPower']) if (Number(item.stats[k])>0) item.stats[k]=Math.max(1,Math.round(Number(item.stats[k])*factor));
    }
    for (const k of ['attack','bonus','defense','hp','magicPower']) if (Number(item[k])>0) item[k]=Math.max(1,Math.round(Number(item[k])*factor));
    item._ladderMult=next; item._balance104b=true; gearAdjusted++;
  }
  for (const u of Object.values(db.users)) {
    if (!u || typeof u!=='object') { skipped++; continue; }
    const before=JSON.stringify([u.stats?.hp,u.stats?.maxHp,u.stats?.atk,u.stats?.def,u.stats?.magicPower,u.stats?.speed]);
    try {
      if (u.stats && u.baseStats) {
        // Reconstruct the permanent crystal-shop boosts that older shop code
        // recorded only as names in artifacts.inventory, before rebuilding stats.
        const shopNames = Array.isArray(u.artifacts?.inventory) ? u.artifacts.inventory : [];
        const shopPerks = { 'Power Ring':['atk',3], 'Guardian Amulet':['def',3], 'Vitality Orb':['hp',20], 'Energy Core':['maxEnergy',10], 'Swift Boots':['speed',5], 'Crit Gem':['critChance',2] };
        for (const name of shopNames) { const perk=shopPerks[String(name)]; if (perk) u.baseStats[perk[0]]=(Number(u.baseStats[perk[0]])||0)+perk[1]; }
        if (u.class) CP.ensureClassBonuses(u);
        if (u.statAllocations) SAS.applyAllocationsToStats(u);
        const after=JSON.stringify([u.stats.hp,u.stats.maxHp,u.stats.atk,u.stats.def,u.stats.magicPower,u.stats.speed]);
        if (before!==after) changed++;
      } else skipped++;
    } catch(e) { skipped++; }
    for (const it of (u.inventory?.items||[])) rescale(it);
    for (const it of Object.values(u.equippedGear||{})) rescale(it);
    if (u.weapon) rescale(u.weapon);
    for (const it of (u.weapons||[])) rescale(it);
  }
  db.migrations[KEY]={at:Date.now(),changed,gearAdjusted,skipped,rankLadder:RP.MULT};
  return { changed, gearAdjusted, skipped };
}
module.exports={KEY,run};
