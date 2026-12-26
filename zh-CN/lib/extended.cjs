'use strict';
const p=require('./policy.cjs');
const {phaseAt,manualPhase,windowAt,lastBell}=require('./us-session.cjs');
const MIN=60000;
const STATES=Object.freeze({PRE:'PRE_MARKET_BEGIN',POST:'AFTER_HOURS_BEGIN',OVERNIGHT:'OVERNIGHT'});
const LABEL=Object.freeze({PRE:'盘前',POST:'盘后',OVERNIGHT:'夜盘'});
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
  if(!Number.isSafeInteger(now)||now<0||now>8640000000000000)throw p.fail('SESSION','时间无法核实。');
  const w=windowAt(now);
  if(!w.manual || phase!==w.phase)throw p.fail('SESSION','不在可核实的常规交易日盘前或盘后时段。');
  if(account.marginPaper!==true||q?.environment!=='SIMULATE'||q.accountId!==account.accountId||q.marginPaper!==true||q.session!=='ETH')
    throw p.fail('ACCOUNT','模拟账户或盘前盘后权限未通过核验，未提交。');
  if(!inWindow(q,symbol,w,now,5000)||!hasTrade(q,w,now))throw p.fail('STALE','盘外成交、时段或时间无法核实，未提交。');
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
  return price?{kind:'history',price,asOf,rth:false,reason:'本时段暂无可核实成交，仅显示正盘收盘价'}:null;
}
function displayFrame(q,symbol,now,historyChart=null) {
  const w=windowAt(now);
  if(q?.source!=='opend'||!inWindow(q,symbol,w,now,15000))return null;
  const live=hasTrade(q,w,now), chart=chartFrom(q,w,live);
  if(!live&&!chart)return null;
  const last=chart?.bars.at(-1);
  const displayMarket={kind:live?'extended':'extended-bar',phase:w.phase,symbol,rth:false,
    price:live?q.price:last[1],asOf:live?q.tradeTime:last[0]+MIN,...baseline(q,historyChart,now),
    reason:LABEL[w.phase]+(live?'最新成交':'已收分钟线，非实时成交')};
  return {displayMarket,chart:chart??{symbol,source:'opend',minutes:1,observedAt:null,bars:[]}};
}
function reasonFor(panel,state,w,now){
  const sym=panel.status.symbol;
  if(w.phase==='OVERNIGHT')return 'moomoo 美股模拟不支持夜盘下单，仅看行情。';
  if(!w.manual)return '提前收市日不开放盘前盘后模拟下单。';
  if(!panel.bound||!state.bound||!panel.binding)return '未绑定，仅看行情。点「模拟账户 / 绑定」读取账户。';
  if(state.selectedSymbol!==sym||panel.binding.symbol!==sym)return '请核对当前选中的股票。';
  if(panel.binding.marginPaper!==true||state.account?.marginPaper!==true)return '未核实美股融资融券模拟账户，仅看行情。';
  if(panel.blocked!==false||panel.status.reconcile||state.blocked!==false)return '有待核对的订单或账户异常，暂停下单。';
  if(!panel.status.snapshotFresh||state.data[sym]?.snapshotError)return '等待核对持仓和挂单。';
  const snapshot=state.data[sym]?.snapshot;
  try{
    p.snapshot(snapshot,state.account,sym,now);
    if(!Array.isArray(snapshot.accountOrders))return '全账户挂单未核实。';
    for(const o of snapshot.accountOrders)p.validateOrder(o,p.symbol(o?.symbol));
  }catch{return '账户或持仓快照无法核实。';}
  if(snapshot.observedAt>now||p.working(snapshot.accountOrders).length||
     p.working(snapshot.orders).length||state.orders.some(o=>!p.FINISHED.has(o.status)||['WATCH','CANCELLING'].includes(o.chase?.phase)))return '请先核对全账户挂单。';
  if(snapshot.position.quantity!==snapshot.position.canSellQuantity)return '可卖股数与当前持仓不一致。';
  if(panel.status.rule)return '该股票仍有本地规则，盘外不执行策略或手动下单。';
  if(panel.displayMarket?.kind!=='extended')return '未收到本时段新鲜成交，不能按历史价格下单。';
  if(!state.writesEnabled||!panel.writesEnabled||!panel.binding.simAuthorized)return '已绑定，只读。启用模拟后仍须逐单核实盘外权限。';
  return null;
}
function decorateExtended(panel,state,now){
  const w=windowAt(now);
  if(!Object.hasOwn(STATES,w.phase))return panel;
  const reason=reasonFor(panel,state,w,now);
  return {...panel,extended:{phase:w.phase,endsAt:w.endsAt,manualEligible:reason===null,session:reason===null?'ETH':null,
    reason:reason??'仅手动限价；提交前核实 ETH 额度。盘外不执行自动策略。'}};
}
module.exports={phaseAt,manualPhase,verifyEth,displayFrame,closeOnly,decorateExtended};
