const assert=require('assert');
const CS=require('./ClassSystem');
const roster=require('./SkillCatalog').buildRoster('Crimson Empress');
const dispatcher=require('../../commands/rpg/classcmd_dispatcher');
const {getClassCmdName}=require('./classcmd');

// Owner-only assignment path
const player={jid:'1@s',name:'Owner',level:60,stats:{hp:1000,maxHp:1000,atk:100,def:50,speed:20,energy:100,maxEnergy:1000},inventory:{},classSkills:[]};
const db={users:{'1@s':player}};
let denied=CS.reconClass({...player,stats:{...player.stats}},{className:'Crimson Empress',db,jid:'1@s'});
assert.equal(denied.success,false,'exclusive without allowExclusive is refused');
const res=CS.reconClass(player,{className:'crimson empress',db,jid:'1@s',allowExclusive:true});
assert.equal(res.success,true,res.error);
assert.equal(player.classBase,'Crimson Empress');
assert.equal(player.classQuality,100,'fixed quality 100%');
assert.equal(player.energyType,'Blood');
assert.equal(player.stats.maxHp,1000+75000);
assert.equal(player.stats.atk,100+21500);
assert.equal(player.stats.def,50+17500);
assert.equal(player.stats.speed,20+100);
assert.equal(player.stats.maxEnergy,1000+200);
assert(!CS.rollableClasses().includes('Crimson Empress'),'never in the awakening pool');
assert.equal(roster.length,26);

// /reign is the class command and is a registered alias of the skill dispatcher
assert.equal(getClassCmdName('Crimson Empress'),'reign');
assert(dispatcher.aliases.includes('reign'),'dispatcher exposes /reign');
assert.equal(dispatcher.aliases.filter(a=>a==='reign').length,1,'no duplicate alias');
console.log('Crimson Empress assignment, fixed stats and /reign wiring passed');
