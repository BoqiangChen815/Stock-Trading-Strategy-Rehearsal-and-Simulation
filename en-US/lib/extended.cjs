'use strict';
const p=require('./policy.cjs');
const {phaseAt,manualPhase,windowAt,lastBell}=require('./us-session.cjs');
const MIN=60000;
const STATES=Object.freeze({PRE:'PRE_MARKET_BEGIN',POST:'AFTER_HOURS_BEGIN',OVERNIGHT:'OVERNIGHT'});
const LABEL=Object.freeze({PRE:'Premarket',POST:'After-hours',OVERNIGHT:'Overnight'});
const positive=n=>Number.isFinite(n)&&n>0;
const time=(n,low,high)=>Number.isSafeInteger(n)&&n>=low&&n<=high;
function inWindow(q,symbol,w,now,age) {
  return Object.hasOwn(STATES,w.phase) && q?.phase===w.phase && q.symbol===symbol &&
    q.marketState===STATES[w.phase] && time(q.observedAt,Math.max(w.startsAt,now-age),now) &&
    time(q.marketStateAt,Math.max(w.startsAt,now-age,q.observedAt-5000),q.observedAt);
}
function hasTrade(q,w,now) {
  return positive(q.price) && time(q.tradeTime,Math.max(w.startsAt,now-15000),q.observedAt);
}
// Called only on an independent, bound preflight. A display quote, submitted
// command, restored account or client-side flag can never replace this proof.
function verifyEth(q,account,symbol,phase,now) {
  p.simAccount(account);p.symbol(symbol);
  if(!Number.isSafeInteger(now)||now<0||now>8640000000000000)throw p.fail('SESSION','Cannot verify the time.');
  const w=windowAt(now);
  if(!w.manual || phase!==w.phase)throw p.fail('SESSION','Cannot verify a premarket or after-hours session on a regular trading day.');
  if(account.marginPaper!==true||q?.environment!=='SIMULATE'||q.accountId!==account.accountId||q.marginPaper!==true||q.session!=='ETH')
    throw p.fail('ACCOUNT','Cannot verify the simulated account or extended-hours permissions. No order sent.');
  if(!inWindow(q,symbol,w,now,5000)||!hasTrade(q,w,now))throw p.fail('STALE','Cannot verify the extended-hours trade, session, or time. No order sent.');
  return q;
}
function chartFrom(q,w,live) {
  if(!Array.isArray(q.rows)||q.rows.length===0||q.rows.length>1000)return null;
  const bars=[];let previous=w.startsAt-1;
  for(const r of q.rows){
    if(!r||!time(r.start,previous+1,q.observedAt)||r.start%MIN||(r.symbol!==undefined&&r.symbol!==q.symbol)||
       r.complete!==(r.start+MIN<=q.observedAt)||(r.end!==undefined&&r.end!==r.start+MIN)||
       ![r.open,r.high,r.low,r.close].every(positive)||r.high<Math.max(r.open,r.close)||r.low>Math.min(r.open,r.close))return null;
    previous=r.start;
    if(live||r.complete)bars.push([r.start,r.close,r.open,r.high,r.low]);
  }
  return bars.length?{symbol:q.symbol,source:'opend',minutes:1,observedAt:q.observedAt,bars}:null;
}
// Only the completed minute ending at the immediately prior regular close may
// supply the change baseline. A last trade from 15:53 is NOT the 16:00 close.
function baseline(q,chart,now){
  const bell=lastBell(now);
  if(bell!==null){
    const last=chart?.bars.at(-1);
    const fromChart=last && last[0]+MIN===bell ? last[1]:null;
    const fromWire=q.regularCloseAt===bell&&positive(q.regularClose)?q.regularClose:null;
    if(!fromWire||!fromChart||Math.abs(fromChart-fromWire)<1e-7){
      const value=fromWire??fromChart;
      if(positive(value))return {regularClose:value,regularCloseAt:bell};
    }
  }
  return {regularClose:null,regularCloseAt:null};
}
// A returned closing minute can remain useful when recent prints or the entire
// session chart are missing. It is a historic price only; never invent a bar.
function closeOnly(q,symbol,now,chart){
  if(q?.source!=='opend'||!inWindow(q,symbol,windowAt(now),now,15000))return null;
  const {regularClose:price,regularCloseAt:asOf}=baseline(q,chart,now);
  return price?{kind:'history',price,asOf,rth:false,reason:'No verified trade this session. Showing the regular close only.'}:null;
}
function displayFrame(q,symbol,now,historyChart=null) {
  const w=windowAt(now);
  if(q?.source!=='opend'||!inWindow(q,symbol,w,now,15000))return null;
  const live=hasTrade(q,w,now), chart=chartFrom(q,w,live);
  if(!live&&!chart)return null;
  const last=chart?.bars.at(-1);
  const displayMarket={kind:live?'extended':'extended-bar',phase:w.phase,symbol,rth:false,
    price:live?q.price:last[1],asOf:live?q.tradeTime:last[0]+MIN,...baseline(q,historyChart,now),
    reason:LABEL[w.phase]+(live?' · Last trade':' · Closed minute bar, not a live trade')};
  return {displayMarket,chart:chart??{symbol,source:'opend',minutes:1,observedAt:null,bars:[]}};
}
function reasonFor(panel,state,w,now){
  const sym=panel.status.symbol;
  if(w.phase==='OVERNIGHT')return 'moomoo US paper trading does not support overnight orders. Quotes only.';
  if(!w.manual)return 'Extended-hours simulated orders are unavailable on early-close days.';
  if(!panel.bound||!state.bound||!panel.binding)return 'Quotes only. Select “Simulated Account / Link” to load an account.';
  if(state.selectedSymbol!==sym||panel.binding.symbol!==sym)return 'Check the selected symbol.';
  if(panel.binding.marginPaper!==true||state.account?.marginPaper!==true)return 'US simulated margin account unverified. Quotes only.';
  if(panel.blocked!==false||panel.status.reconcile||state.blocked!==false)return 'Orders paused pending reconciliation or account review.';
  if(!panel.status.snapshotFresh||state.data[sym]?.snapshotError)return 'Waiting to verify the position and open orders.';
  const snapshot=state.data[sym]?.snapshot;
  try{
    p.snapshot(snapshot,state.account,sym,now);
    if(!Array.isArray(snapshot.accountOrders))return 'Open orders across the account are unverified.';
    for(const o of snapshot.accountOrders)p.validateOrder(o,p.symbol(o?.symbol));
  }catch{return 'Cannot verify the account or position snapshot.';}
  if(snapshot.observedAt>now||p.working(snapshot.accountOrders).length||
     p.working(snapshot.orders).length||state.orders.some(o=>!p.FINISHED.has(o.status)||['WATCH','CANCELLING'].includes(o.chase?.phase)))return 'Reconcile all open orders in the account first.';
  if(snapshot.position.quantity!==snapshot.position.canSellQuantity)return 'Shares available to sell differ from the current position.';
  if(panel.status.rule)return 'This symbol has a local rule. Strategies and manual orders are disabled outside regular hours.';
  if(panel.displayMarket?.kind!=='extended')return 'No recent trade this session. Historical prices cannot be used for orders.';
  if(!state.writesEnabled||!panel.writesEnabled||!panel.binding.simAuthorized)return 'Linked in read-only mode. Each order still requires an extended-hours permission check after simulation is enabled.';
  return null;
}
function decorateExtended(panel,state,now){
  const w=windowAt(now);
  if(!Object.hasOwn(STATES,w.phase))return panel;
  const reason=reasonFor(panel,state,w,now);
  return {...panel,extended:{phase:w.phase,endsAt:w.endsAt,manualEligible:reason===null,session:reason===null?'ETH':null,
    reason:reason??'Manual limits only. Check extended-hours (ETH) capacity before submission. Automated strategies are off outside regular hours.'}};
}
module.exports={phaseAt,manualPhase,verifyEth,displayFrame,closeOnly,decorateExtended};
