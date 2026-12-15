'use strict';
// The numeric wallet remains authoritative for backwards compatibility.
// Tracked lots begin when this code first touches a wallet. Existing funds are
// deliberately labelled unknown and remain transferable by owner decision.
const amount = n => Math.max(0, Math.floor(Number(n) || 0));
function sync(p) {
  const balance = amount(p.procoin);
  if (!p.pcLots || !Array.isArray(p.pcLots)) p.pcLots = balance ? [{ amount: balance, source: 'legacy_unknown', transferable: true }] : [];
  p.pcLots = p.pcLots.filter(l => l && amount(l.amount) > 0).map(l => ({ ...l, amount: amount(l.amount), transferable: l.transferable !== false }));
  let total = p.pcLots.reduce((s, l) => s + l.amount, 0);
  if (total < balance) p.pcLots.push({ amount: balance - total, source: 'untracked_adjustment', transferable: true });
  if (total > balance) {
    // Unknown external reductions consume transferable lots before locked lots:
    // they must not accidentally turn BP returns into giftable PC.
    let deficit = total - balance;
    for (const transferable of [true, false]) for (const l of p.pcLots) {
      if (!deficit || l.transferable !== transferable) continue;
      const n = Math.min(deficit, l.amount); l.amount -= n; deficit -= n;
    }
    p.pcLots = p.pcLots.filter(l => l.amount > 0);
  }
  return p.pcLots;
}
function addLot(p, lot) {
  const n = amount(lot.amount); if (!n) return;
  const copy = { ...lot, amount: n, transferable: lot.transferable !== false };
  const last = p.pcLots[p.pcLots.length - 1];
  if (last && last.source === copy.source && last.actor === copy.actor && last.via === copy.via && last.transferable === copy.transferable && last.season === copy.season) last.amount += n;
  else p.pcLots.push(copy);
}
function credit(p, n, meta = {}) {
  n = amount(n); sync(p);
  if (!n) return;
  addLot(p, { ...meta, amount:n, source: meta.source || 'untracked_adjustment' });
  p.procoin = amount(p.procoin) + n;
}
function available(p) { return sync(p).filter(l => l.transferable).reduce((a,l)=>a+l.amount,0); }
function spend(p, n, opts = {}) {
  n = amount(n); const lots = sync(p);
  if (!n || n > amount(p.procoin)) throw Error('insufficient Procoin');
  if (opts.transfer && n > available(p)) throw Error('insufficient transferable Procoin');
  const used=[]; let remaining=n;
  // Spending uses restricted PC first so it remains useful for the owner;
  // gifting can never consume it, even after later unrestricted credits.
  const order=opts.transfer ? [true] : [false,true];
  for (const transferable of order) for (const l of lots) {
    if (!remaining || l.transferable !== transferable || !l.amount) continue;
    const take=Math.min(remaining,l.amount); used.push({ ...l, amount:take }); l.amount-=take; remaining-=take;
  }
  if (remaining) throw Error('wallet inconsistent');
  p.pcLots=lots.filter(l=>l.amount>0); p.procoin=amount(p.procoin)-n;
  return used;
}
function transfer(from, to, n, sender) {
  sync(to);
  const allocations=spend(from,n,{transfer:true});
  for (const lot of allocations) addLot(to,{ ...lot, via:String(sender||'unknown') });
  to.procoin=amount(to.procoin)+amount(n);
  return allocations;
}
function recordPro(p, event, wasActive) {
  if (!wasActive) { p.proPurchaseHistory=[]; delete p.proHistoryTruncated; }
  if (!Array.isArray(p.proPurchaseHistory)) p.proPurchaseHistory=[{ kind:'unknown_existing', at:null }];
  p.proPurchaseHistory.push(event);
  if (p.proPurchaseHistory.length>100) { p.proPurchaseHistory=p.proPurchaseHistory.slice(-100); p.proHistoryTruncated=true; }
}
module.exports={sync,credit,available,spend,transfer,recordPro};
