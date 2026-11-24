const assert=require('assert'); const S=require('./rpg/utils/SaiyanSystem');
const p={class:'Saiyan Warrior',level:60,stats:{energy:50,hp:100,maxHp:100},statusEffects:[]};
assert(S.cast(p,'Super Saiyan').ok); const start=Date.now(); p._saiyanKiTickAt=start;
assert(S.tickFormKi(p,start+4999).active); assert.equal(p.stats.energy,50);
assert(S.tickFormKi(p,start+5000).active); assert.equal(p.stats.energy,40);
assert(S.tickFormKi(p,start+10000).active); assert.equal(p.stats.energy,30);
assert(S.revert(p).ok); assert.equal(p.saiyanForm,null);
const q={class:'Saiyan Warrior',level:60,stats:{energy:20,hp:100,maxHp:100}};S.cast(q,'Super Saiyan');q.stats.energy=9;q._saiyanKiTickAt=start;assert.equal(S.tickFormKi(q,start+5000).active,false);assert.equal(q.saiyanForm,null);console.log('Timed form Ki upkeep tests passed');
