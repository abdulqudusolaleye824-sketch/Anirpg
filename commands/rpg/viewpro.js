'use strict';
const Perms=require('../../utils/permissions');
const ProList=require('../../rpg/utils/ProUserList');
const Wallet=require('../../rpg/utils/ProcoinWallet');
function date(t) { const d=new Date(t); return t && Number.isFinite(d.getTime()) ? d.toISOString().replace('T',' ').replace('.000Z',' UTC') : 'not recorded'; }
function lot(l) {
  const type={legacy_unknown:'legacy balance (source not recorded)',untracked_adjustment:'untracked adjustment (source unknown)',owner_grant:'owner grant',battlepass_return:'Battle Pass return'}[l.source] || 'unknown source';
  return `${Number(l.amount||0).toLocaleString()} PC: ${type}${l.actor ? ` by ${l.actor}`:''}${l.via ? ` · gifted by ${l.via}`:''}${l.season ? ` · ${l.season}`:''}${l.transferable===false?' [non-transferable]':''}`;
}
function proEvents(p) {
  if (!Array.isArray(p.proPurchaseHistory) || !p.proPurchaseHistory.length) return ['  Source: not recorded for this subscription'];
  const lines=[];
  if (p.proHistoryTruncated) lines.push('  Earlier history was truncated.');
  for (const e of p.proPurchaseHistory) {
    if (e.kind==='pc_purchase') {
      lines.push(`  ${date(e.at)} — ${e.tier||'Pro'} purchased for ${e.cost} PC; expiry ${date(e.expiresAt)}`);
      for (const l of e.sources||[]) lines.push(`    • ${lot(l)}`);
    } else if(e.kind==='birthday') lines.push(`  ${date(e.at)} — birthday Pro gift; expiry ${date(e.expiresAt)}`);
    else if(e.kind==='weekly_card') lines.push(`  ${date(e.at)} — weekly Pro card; card source not recorded; expiry ${date(e.expiresAt)}`);
    else lines.push('  Earlier active subscription source not recorded.');
  }
  return lines;
}
module.exports={
 name:'viewpro', aliases:[], ownerOnly:true, category:'admin', usage:'/viewpro <serial from /prousers>',
 description:'Owner: inspect a Pro member and the PC sources used',
 async execute(sock,msg,args,getDatabase,saveDatabase,sender) {
  const chat=msg.key?.remoteJid, db=getDatabase();
  if(!Perms.isBotOwner(db,sender)) return sock.sendMessage(chat,{text:'🔒 Owner only.'},{quoted:msg});
  if(String(chat||'').endsWith('@g.us')) return sock.sendMessage(chat,{text:'🔒 Use /viewpro in the bot’s DM to keep subscription details private.'},{quoted:msg});
  const str=String(args[0]||''); const serial=/^[1-9]\d*$/.test(str)?Number(str):0;
  const selected=ProList.lookup(sender,serial); if(selected.error) return sock.sendMessage(chat,{text:`❌ ${selected.error}`},{quoted:msg});
  const p=db.users?.[selected.key]; if(!p) return sock.sendMessage(chat,{text:'❌ That player no longer exists. Run /prousers again.'},{quoted:msg});
  const now=Date.now(), active=!!((p.isPro||p.proStatus)&&p.proExpiresAt>now);
  const clone={...p,battlePass:{...(p.battlePass||{})},pcLots:Array.isArray(p.pcLots)?p.pcLots.map(l=>({...l})):undefined};
  const BP=require('../../rpg/utils/BattlePass'), bp=BP.getPassState(clone), season=BP.seasonInfo();
  const lots=Wallet.sync(clone), giftable=Wallet.available(clone);
  const lines=[`👑 *PRO SUBSCRIPTION #${serial}*`,`Snapshot: ${date(selected.at)} — /prousers serials can change.`,`Player: ${p.name||'Hunter'} (${selected.key})`,`Status: ${active?'active':'no longer active'}`,`Tier: ${p.proTier||p.proStatus||'not recorded'}`,`Activated: ${date(p.proActivatedAt)}`,`Expires: ${date(p.proExpiresAt)}`,'','*Pro funding / activation history*',...proEvents(p),'','*Battle Pass Premium*'];
  if(bp.premium) {
    lines.push(`Active · ${season.name} · ends ${date(season.end)}`,`Activated: ${date(bp.premiumSince)}`,`Tier: ${bp.level||1} · claimed: ${(bp.claimed||[]).length}`);
    if(bp.premiumPurchase) { const e=bp.premiumPurchase; lines.push(`Purchase: ${e.method||'unknown'} · ${e.cost} PC`); for(const l of e.sources||[]) lines.push(`  • ${lot(l)}`); }
    else lines.push('Purchase and PC source: not recorded.');
  } else lines.push('Not owned for the current season.');
  lines.push('',`*Current PC wallet:* ${(Number(p.procoin)||0).toLocaleString()} PC · transferable ${giftable.toLocaleString()} PC`);
  if(!lots.length) lines.push('  Empty.'); else for(const l of lots) lines.push(`  • ${lot(l)}`);
  return sock.sendMessage(chat,{text:lines.join('\n')},{quoted:msg});
 }
};
