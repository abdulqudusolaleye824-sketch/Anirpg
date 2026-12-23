'use strict';
const assert=require('assert'),Module=require('module'),original=Module._load;let sockets={};
Module._load=function(req,parent,isMain){
 if(req==='../../utils/permissions' && /\/commands\/rpg\/(gclist|leavegc|joingc)\.js$/.test(parent?.filename||''))return {isBotMod:()=>true};
 if(req==='../../bots/MultiSocketManager' && /\/commands\/rpg\/(gclist|leavegc|joingc)\.js$/.test(parent?.filename||''))return {getAllSockets:()=>sockets,getSocket:k=>sockets[k]};
 if(req==='../../rpg/utils/OwnerDeparture' && /\/commands\/rpg\/joingc\.js$/.test(parent?.filename||''))return {blocked:()=>false};
 return original.apply(this,arguments);
};
const M=require('./rpg/utils/GroupMembershipList'),GG=require('./rpg/utils/GroupGuard');
const list=require('./commands/rpg/gclist'),leave=require('./commands/rpg/leavegc'),join=require('./commands/rpg/joingc');
const group=(id,subject)=>({tag:'group',attrs:{id,subject}}),response=(...xs)=>({content:[{tag:'groups',content:xs}]});
(async()=>{
 let sent=[],left=0,saves=0;
 const rem={user:{id:'rem-id'},ws:{isOpen:true},query:async()=>response(group('123','Main Hall'),group('456','Old Main')),sendMessage:async(_chat,p)=>sent.push(p.text),groupLeave:async()=>{left++},groupGetInviteInfo:async()=>({id:'789@g.us',subject:'Newly joined'}),groupAcceptInvite:async()=>{throw Error('test network should not join in this test')}};
 sockets={rem};
 const db={astralGroups:{'123@g.us':{groupId:'123@g.us',isMain:true},'456@g.us':{groupId:'456@g.us',isMain:true}},linkedBots:{rem:{}},botJoinedGCs:{'1':{serial:1,groupId:'456@g.us',botKey:'raven',name:'Old Main'}}};
 const msg={key:{remoteJid:'1@s.whatsapp.net'},message:{conversation:'/gclist rem'}};
 await list.execute(rem,msg,['rem'],()=>db,()=>saves++,'mod');let text=sent.pop();
 assert(text.includes('*Main Hall* [main; protected] · #2'));assert(text.includes('*Old Main* [main; protected] · #1'));
 assert.equal(db.mainGroupSerials['123@g.us'].serial,2);assert(!db.botJoinedGCs['2']);assert(!GG.allowedSet({mainGroupSerials:db.mainGroupSerials},'rem').has('123@g.us'));
 await list.execute(rem,msg,['rem'],()=>db,()=>saves++,'mod');assert.equal(db.mainGroupSerials['123@g.us'].serial,2);assert.equal(saves,1);
 await leave.execute(rem,msg,['2'],()=>db,()=>saves++,'mod');assert(sent.pop().includes('main-group identifier'));assert.equal(left,0);
 await leave.execute(rem,msg,['1'],()=>db,()=>saves++,'mod');assert(sent.pop().includes('protected main'));assert.equal(left,0);assert(db.botJoinedGCs['1']);
 const added=GG.trackJoin(db,'999@g.us','rem','1',null);assert.equal(added.serial,3);
 // Two absent checks must not prune any existing main-group serial even if tied to a bot.
 const main={botJoinedGCs:{'5':{serial:5,groupId:'456@g.us',botKey:'raven',joinedAt:1}},astralGroups:{'456@g.us':{isMain:true}}};
 const snap=(at)=>({groups:new Map([['123@g.us',{}]]),identity:'raven-id',startedAt:at-1,at});
 M.reconcile(main,'raven',snap(1000),()=>{});M.reconcile(main,'raven',snap(400000),()=>{});assert(main.botJoinedGCs['5']);
 // Validate /joingc also skips IDs reserved for main-group references.
 let accepted=false;rem.groupAcceptInvite=async()=>{accepted=true;return '789@g.us'};
 await join.execute(rem,msg,['https://chat.whatsapp.com/AbCdEf'],()=>db,()=>saves++,'mod');assert(accepted);assert.equal(db.botJoinedGCs['4'].groupId,'789@g.us');
 console.log('PASS protected stable main serials, cross-bot lookup, /leavegc safeguards, allocation and no fake membership');
})().catch(e=>{console.error(e);process.exitCode=1});
