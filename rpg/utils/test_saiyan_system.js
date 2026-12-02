'use strict';
const assert=require('assert');
const S=require('./SaiyanSystem');
function player(level=60){return {class:'Saiyan Warrior',classBase:'Saiyan Warrior',classQuality:100,level,stats:{hp:1000,maxHp:1000,energy:100,maxEnergy:100}}}
let p=player(2);assert.equal(S.cast(p,'Great Ape').ok,false);
p=player();let r=S.cast(p,'Super Saiyan');assert.equal(r.ok,true);assert.equal(p.stats.energy,100);assert.equal(S.formMultiplier(p).atk,4);S.onCombatAction(p);assert.equal(p.stats.energy,90);S.onCombatAction(p);assert.equal(p.stats.energy,80);
r=S.cast(p,'Super Saiyan 2');assert.equal(r.ok,true);assert.equal(r.cost,0);assert.equal(p.saiyanForm,'Super Saiyan 2');
p=player(22);assert.equal(S.cast(p,'Super Saiyan 4').ok,false);S.cast(p,'Great Ape');S.endForm(p,{switching:true});p.saiyanOozaruThisFight=true;assert.equal(S.cast(p,'Super Saiyan 4').ok,true);
p=player();S.cast(p,'Kaioken');assert.equal(S.formMultiplier(p).atk,2);S.onCombatAction(p);assert.equal(p.stats.energy,90);assert.equal(p.stats.hp,900);S.endForm(p);assert.equal(p.saiyanAftermath.weaken,5);
p=player();S.cast(p,'Super Saiyan');assert.equal(S.cast(p,'Kaioken').ok,true);assert.equal(p.saiyanForm,'Super Saiyan');assert.equal(p.saiyanKaioken,true);assert.equal(S.formMultiplier(p).atk,8);assert.equal(S.findForm('god').name,'Super Saiyan God');assert.match(S.transformationLine(S.findForm('god'),'Test Saiyan'),/Divine ki/);S.onCombatAction(p);assert.equal(p.stats.energy,80);assert.equal(p.stats.hp,900); // SS upkeep 10 + Kaioken 10, Kaioken burns 10% HP
p=player();S.cast(p,'Super Saiyan');S.cast(p,'Kaioken');assert.equal(S.cast(p,'Kaioken').ok,true);assert.equal(p.saiyanKaioken,false);
p=player();S.cast(p,'Super Saiyan');p.stats.hp=400;assert.equal(S.formMultiplier(p).atk,4); // health loss does not boost ordinary forms
p=player(60);assert.equal(S.cast(p,'Mastered Ultra Instinct').ok,true);S.resetFight(p);assert.equal(p.saiyanMUIUsed,undefined);
p=player(3);assert.equal(S.cast(p,'Ultra Instinct Sign').ok,false);p.skills={learned:['Ultra Instinct Sign']};assert.equal(S.cast(p,'Ultra Instinct Sign').ok,true); // DJO revamp: bonus rune bypasses the level gate
p=player();p.class='Mage';assert.equal(S.cast(p,'Super Saiyan').ok,false);S.removeClassState(p);assert.equal(p.saiyanForm,undefined);
console.log('SaiyanSystem targeted tests passed');
