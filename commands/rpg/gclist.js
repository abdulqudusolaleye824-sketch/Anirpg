// Live memberships per bot; historical registry is never treated as proof.
'use strict';
const Perms=require('../../utils/permissions');
const AstralGroups=(()=>{try{return require('../../rpg/utils/AstralGroups');}catch(_){return null;}})();
const Membership=require('../../rpg/utils/GroupMembershipList');
module.exports={
  name:'gclist',aliases:['gcs','joinedgcs','gchidden','hiddengcs'],
  description:'List a bot’s current groups (bot mods, DM or mods GC)',
  usage:'/gclist [bot name] (e.g. /gclist rem); /gchidden [bot name]',
  async execute(sock,msg,args,getDatabase,saveDatabase,sender){
    const chatId=msg.key?.remoteJid, db=getDatabase();
    if(!Perms.isBotMod(db,sender)) return sock.sendMessage(chatId,{text:'❌ Only bot moderators can use this command.'},{quoted:msg});
    if(chatId?.endsWith('@g.us') && !(AstralGroups && AstralGroups.hosts(db,chatId,'mods'))) return sock.sendMessage(chatId,{text:'❌ Use this in my DM or the mods GC.'},{quoted:msg});
    const input=String(args?.[0]||'').toLowerCase();
    if((args||[]).length>1) return sock.sendMessage(chatId,{text:'Usage: /gclist [bot name] · /gchidden [bot name]'}, {quoted:msg});
    let sockets={}; try{sockets=require('../../bots/MultiSocketManager').getAllSockets()||{};}catch(_){}
    const known=[...new Set([...Object.keys(sockets),...Object.keys(db.linkedBots||{})])];
    let current=Object.keys(sockets).find(k=>sockets[k]===sock || (sock?.user?.id && sockets[k]?.user?.id===sock.user.id));
    if(!current && sock?.user?.id){current='current';sockets[current]=sock;known.push(current);}
    const key=input ? known.find(k=>k.toLowerCase()===input) : current;
    if(!key) return sock.sendMessage(chatId,{text:`❌ ${input ? `Unknown bot “${input}”.` : 'Could not identify this bot.'}\nAvailable: ${known.join(', ')||'none'}\nUsage: /gclist [bot name]`},{quoted:msg});
    const target=sockets[key];
    const invoked=String(this?._invokedAs||msg.message?.conversation||msg.message?.extendedTextMessage?.text||'').trim();
    const hiddenView=/^\/?(?:gchidden|hiddengcs)\b/i.test(invoked);
    const entries=Object.values(db.botJoinedGCs||{}).filter(e=>e?.groupId);
    const hidden=new Set(entries.filter(e=>e.silent).map(e=>e.groupId));
    const visible=entries.filter(e=>(hiddenView?!!e.silent:!hidden.has(e.groupId)) && (!e.botKey || String(e.botKey).toLowerCase()===key.toLowerCase()));
    const result=await Membership.fetch(key,target);
    const header=`${hiddenView?'🤫':'📋'} *${key.toUpperCase()} — ${hiddenView?'hidden groups':'current groups'}*`;
    if(!result.groups){
      const out=[header,'',`⚠️ Live membership unavailable: ${result.error}.`, 'No groups have been marked as left or removed.'];
      if(visible.length){out.push('',`*Unverified tracked records* (${visible.length}; not a live list):`);for(const e of visible.sort((a,b)=>(a.serial||0)-(b.serial||0)))out.push(`#${e.serial} — ${e.name && e.name!=='Unknown group'?e.name:'Name unavailable'} · ${e.groupId}`);}
      out.push('','Try /gclist <bot name> later. /gchidden <bot name> shows silent records.');
      return sock.sendMessage(chatId,{text:out.join('\n')},{quoted:msg});
    }
    const cleanup=Membership.reconcile(db,key,result,saveDatabase);
    const isMain=(gid)=>Membership.isProtectedMain(db,gid);
    const list=[...result.groups.values()].filter(g=>hiddenView?hidden.has(g.id):!hidden.has(g.id)).sort((a,b)=>(a.name||a.id).localeCompare(b.name||b.id));
    const out=[`${header} (${list.length})`,`${result.cached?'Cached check':'Checked'}: ${new Date(result.at).toISOString().replace('T',' ').slice(0,19)} UTC`, ''];
    if(!list.length)out.push('No visible groups in this verified response.');
    let newMainSerials=0;
    for(const g of list){
      const main=isMain(g.id);
      if(main){const reserved=Membership.ensureMainSerial(db,g.id,g.name,hiddenView);if(reserved && !entries.some(e=>e.groupId===g.id && Number(e.serial)===Number(reserved.entry.serial))){entries.push(reserved.entry);}if(reserved?.created)newMainSerials++;}
      const rows=(main?entries.filter(e=>e.groupId===g.id && !!e.silent===hiddenView):visible.filter(e=>e.groupId===g.id)); const named=rows.find(e=>e.name&&e.name!=='Unknown group');
      const title=g.name||named?.name||'Name unavailable';
      const serials=rows.map(e=>`#${e.serial}`).join(', ');
      out.push(`• *${title}*${main?' [main; protected]':''}${serials?` · ${serials}`:' [untracked]'}`);
      out.push(`  ${g.id}${rows.find(e=>e.link)?.link?` · ${rows.find(e=>e.link).link}`:''}`);
    }
    if(newMainSerials && typeof saveDatabase==='function')saveDatabase();
    if(cleanup.removed)out.push('',`🧹 Removed ${cleanup.removed} confirmed stale tracking record(s).`);
    if(cleanup.pending)out.push('',`ℹ️ ${cleanup.pending} old record(s) absent from this check; recheck after 5 minutes to confirm before removing.`);
    out.push('','/gclist <bot name> · /gchidden <bot name> · /leavegc <serial> (mod DM; affects multiple bots; main protected)');
    return sock.sendMessage(chatId,{text:out.join('\n')},{quoted:msg});
  }
};
