'use strict';
const assert=require('assert'),Module=require('module'),old=Module._load;
Module._load=function(req,parent,isMain){
 if(parent?.filename.endsWith('/commands/rpg/help.js')&&req==='../../rpg/utils/UI')return {card:(_viewer,x)=>x.lines.join('\n')};
 if(parent?.filename.endsWith('/commands/rpg/help.js')&&req==='../../utils/permissions')return {isBotOwner:(_db,s)=>s==='owner',isBotMod:(_db,s)=>s==='mod'||s==='owner'};
 return old.apply(this,arguments);
};
const help=require('./commands/rpg/help');
(async()=>{let out='';const sock={sendMessage:async(_id,p)=>{out=p.text||p.caption}};
 const invoke=async(who)=>{await help.execute(sock,{key:{remoteJid:'123@s.whatsapp.net'}},[],()=>({users:{}}),()=>{},who);return out};
 let t=await invoke('player');assert(!t.includes('/gclist [bot]'));assert(!t.includes('/serverip'));
 t=await invoke('mod');assert(t.includes('/gclist [bot]'));assert(t.includes('/gchidden [bot]'));assert(!t.includes('/serverip'));
 t=await invoke('owner');for(const s of ['/gclist [bot]','/serverip','/spawngate','/gatetimer','/ownerblockcheck','/gcsweep'])assert(t.includes(s),s);
 console.log('PASS help: player/mod/owner visibility and new commands');
})().catch(e=>{console.error(e);process.exitCode=1});
