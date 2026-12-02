const assert=require('assert');
const CS=require('./ClassSystem');
const p={jid:'1@s',name:'Owner',level:60,rank:'S',classBase:'Crimson Empress',class:'Crimson Empress',classQuality:100,energyType:'Blood',
  stats:{hp:76000,maxHp:76000,atk:21600,def:17550,speed:5520,energy:500,maxEnergy:1200},
  skills:{active:[],passive:[],library:[],locked:[]},availableSkills:[],inventory:{},crimsonEmpress:{raidId:'g:1',authority:40},domain:{unlocked:true,class:'Crimson Empress',name:'Crimson Territory'}};
const db={users:{'1@s':p}};
const res=CS.reconClass(p,{className:'Archer',db,jid:'1@s'});
assert.equal(res.success,true,res.error);
assert.equal(p.crimsonEmpress,undefined,'raid state cleared when the class is stripped');
assert.equal(p.domain.class,null,'domain assignment cleared with the class');
assert(p.stats.maxHp<76000&&p.stats.maxHp>0,'fixed HP bonus removed');
assert(p.stats.atk<21600,'fixed ATK bonus removed');
console.log('Crimson Empress class-switch cleanup passed');
