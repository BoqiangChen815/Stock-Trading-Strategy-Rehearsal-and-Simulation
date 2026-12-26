'use strict';
// Plan C: no scheduler, SDK, or authority here. Decimals use the exact ticker's
// JSON representation: rounding the hard ceiling UP by even one tick is unsafe.
const p = require('./policy.cjs');
const limits = Object.freeze({buyProtectionPercent:0.3,chaseIntervalMs:5000,chaseMaxRounds:10,chaseCapPercent:1,chaseWindowMs:150000});
function priceWithMarkup(value,perMille,roundUp){
  if(!Number.isFinite(value)||value<=0||value>100000)throw p.fail('PRICE','Invalid reference price for the chase.');
  const [digits,exponent='0']=String(value).split('e');
  const dp=(digits.split('.')[1]||'').length-Number(exponent);
  const numerator=BigInt(digits.replace('.',''))*BigInt(1000+perMille)*10n**BigInt(Math.max(-dp,0));
  const denominator=1000n*10n**BigInt(Math.max(dp,0));
  const scale=numerator>=denominator?100n:10000n;
  const ticks=(numerator*scale+(roundUp?denominator-1n:0n))/denominator;
  return p.price(Number(ticks)/Number(scale));
}
function capAt(price){return priceWithMarkup(price,10,false);}
function offer(price,cap){
  if(price>cap)throw p.fail('CHASE_CAP','Last trade exceeds the 1% cap above the initial reference price.');
  return Math.min(cap,priceWithMarkup(price,3,true));
}
function active(o){return o?.side==='BUY'&&!o.restored&&['WATCH','CANCELLING'].includes(o.chase?.phase);}
function create(id,anchor,at,expiry){
  return {rootId:id,anchor,cap:capAt(anchor),round:0,phase:'WATCH',until:Math.min(at+limits.chaseWindowMs,expiry),nextAt:at+limits.chaseIntervalMs};
}
function child(previous,at){
  const c=previous.chase;
  if(!active(previous)||c.phase!=='CANCELLING'||!c.ack||!c.ready||c.round>=limits.chaseMaxRounds||at>=c.until)throw p.fail('CHASE_REVOKED','Chase authorization is no longer valid or the replacement limit was reached.');
  return {rootId:c.rootId,anchor:c.anchor,cap:c.cap,round:c.round+1,phase:'WATCH',until:c.until,nextAt:at+limits.chaseIntervalMs,previousClientId:previous.clientId};
}
function guard(previous,plan){
  return {previousOrderId:previous.orderId,previousClientId:previous.clientId,previousLimit:previous.limit,basePosition:previous.basePosition,anchor:plan.anchor,cap:plan.cap,round:plan.round};
}
function proof(previous,snapshot){
  const list=snapshot.accountOrders??snapshot.orders;
  const matches=list.filter(o=>o.clientId===previous.clientId||o.orderId===previous.orderId);
  if(!previous.orderId||!previous.cancelAttempted||previous.filledQuantity!==0||matches.length!==1||p.working(list).length||p.working(snapshot.orders).length||snapshot.position.quantity!==previous.basePosition||snapshot.position.canSellQuantity!==previous.basePosition)throw p.fail('CHASE_PROOF','Cannot verify the order ID, position, or open orders after cancellation.');
  const old=p.matching(previous,matches[0]);
  if(old.status!=='CANCELLED_ALL'||old.filledQuantity!==0||old.orderType!=='LIMIT')throw p.fail('CHASE_PROOF','Cannot confirm that the old limit order was fully canceled with zero fills.');
}
function restore(o){
  const c=o.chase;if(c===undefined||c===null)return;
  if(o.side!=='BUY'||o.orderType!=='LIMIT'||!Number.isInteger(c.round)||c.round<0||c.round>limits.chaseMaxRounds||!['WATCH','CANCELLING','REPLACED','STOPPED'].includes(c.phase)||typeof c.rootId!=='string'||!Number.isSafeInteger(c.until)||c.cap!==capAt(c.anchor)||o.limit>c.cap)throw p.fail('STATE','Invalid capped chase record. Restore blocked.');
  // Cross-process cancellation receipts can NEVER authorize a new order.
  if(['WATCH','CANCELLING'].includes(c.phase)){c.phase='STOPPED';c.reason='Chase stopped when the process restarted.';c.ready=false;}
}
module.exports={limits,capAt,offer,active,create,child,guard,proof,restore};
