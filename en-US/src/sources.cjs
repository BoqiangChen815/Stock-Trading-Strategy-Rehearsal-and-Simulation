'use strict';
// Only immutable samples and in-memory user data. No file path is accepted over the wire.
const {symbol:checkSymbol}=require('../lib/policy.cjs');
const {windowAt}=require('../lib/us-session.cjs');
const replay=require('../data/synthetic-replay.json');
const MIN=60000, BASE=Date.parse('2026-12-14T14:30:00Z'), START=BASE+60*MIN;
const num=n=>Number.isFinite(n)&&n>0&&n<=100000;
const et=new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const clock=t=>et.format(t);
function must(value,message){if(!value)throw Error(message);}
// A test never changes the calendar or quoted session in the live application. Preserve
// real sample intervals and 1/3/5 minute boundaries inside a private RTH clock.
function anchor(first,lookback=0){return BASE+lookback+first%(15*MIN);}
const lessons=[
 ['chase','04  Plan C · Price cap','rest',0,'Load demo, then click Play. The 1-share order starts at 30.09. Watch Plan C cancel and replace it up to the 30.30 cap.'],
 ['order','01–03  Buy, reconcile, sell','normal',0,'Load demo to buy 1 share with a 30.05 limit. Click Step to see the fill, then Reconcile, Sell all and Step again.'],
 ['price','05  Drag a price stop','normal',10,'Load demo to set a 29.80 stop or drag the red tag and confirm. A dip below the stop triggers an attempt to sell all 10 shares.'],
 ['low3','06  3-min lower low','normal',10,'Choose At low and 3m lower low. Wait for a reference low, then watch for two consecutive ticks below it.'],
 ['low5','07  5-min lower low','normal',10,'Choose At low and 5m lower low. Reset and try ATR buffer to compare trigger prices.'],
 ['draw','08  Trailing stop','normal',10,'Set a 1.5% trailing stop and play at 30×. Only completed 1-minute bars update the highest close.'],
 ['mix','09  Combined stops','normal',10,'Combine a price stop, a 3m lower low and a 1.5% trailing stop. Check which one triggers and look for just one sale.'],
 ['cross','10  Breakout buy','normal',0,'The demo buys 1 share only when the price crosses above 30.10. A 29.70 stop covers the position once the fill is confirmed.'],
 ['pause','11  Pause and resume','normal',10,'Load demo to set a paused stop at 29.80. Click Step, Enable strategy, Resume rule, then Play.'],
 ['partial','Fault · Partial fill','partial',0,'Plan C places a 4-share order that fills only in part. Check that the rest is canceled without another buy.'],
 ['lost','Fault · Lost order response','lost',0,'The order response is lost. UNKNOWN blocks new orders. Reconcile cannot assume a fill or resubmit the order.'],
 ['cancel-lost','Fault · Unconfirmed cancel','cancel-lost',0,'The cancellation is unconfirmed. The chase must stop without a replacement order.'],
 ['late-fill','Fault · Fill during cancel','late-fill',0,'A fill is reported during cancellation. After reconciliation, check that there is no second buy.'],
 ['gap','Fault · Feed outage','rest',0,'Quotes stop after the order is placed. The chase stops and cannot restart when prices return.'],
 ['recover','Fault · Price recovery','normal',10,'After a dip below 29.80, the price recovers to 29.92 before submission. The rule keeps watching without selling.'],
 ['restart','Fault · Strategy restart','normal',10,'The demo sets a stop and restarts the engine on tick 2. It restores only this run, stays paused and does not sell.'],
 ['jump','Fault · Gap below stop','normal',10,'The price gaps from 30.10 to 27.50. A trigger does not guarantee a fill. Check the fill price on the next tick.'],
 ['custom','Custom price path','normal',0,'Enter elapsed seconds and prices in Custom or use Send price. No orders are preset.']
].map(([id,name,model,shares,hint])=>({id,name,model,shares,hint}));
function demoActions(id){
 const buy={action:'buy',quantity:1,chase:true};
 switch(id){
  case 'custom':return [];
  case 'order':return [{action:'buy',quantity:1,limit:30.05}];
  case 'jump':case 'restart':case 'recover':case 'price':return [{action:'set-stop',price:29.8}];
  case 'low3':case 'low5':return [{action:'set-stop',lowerMinutes:id==='low3'?3:5,buffer:'none'}];
  case 'draw':return [{action:'set-stop',trailingPercent:1.5}];
  case 'mix':return [{action:'set-stop',price:29.8,lowerMinutes:3,buffer:'none',trailingPercent:1.5}];
  case 'cross':return [{action:'set-breakout',quantity:1,threshold:30.10,chase:true,stopAfter:{price:29.70}}];
  case 'pause':return [{action:'set-stop',price:29.80},{action:'disable'}];
  case 'partial':return [{...buy,quantity:4}];
  default:return [buy];
 }
}
function scenario(id){
 const out=[];
 const at=(s,v)=>out.push({time:START+1000*s,price:v});
 if(['draw','mix'].includes(id)){
  [30,30.01,30.05,30.12,30.2,30.35,30.46,30.6,30.7,30.8,30.87,30.9,30.75,30.61,30.52,30.4,30.31,30.24,29.66,29.58,29.55,29.6,29.7].forEach((v,n)=>at(n*10,v));
 }else if(id==='recover'){
  [30,30.1,29.81,29.64,29.96,30.04,30.01].forEach((v,n)=>at(n*3,v));out[3].recheck=29.92;
 }else if(id==='jump'){
  [30,30.1,27.50,27.22,27.08,27.67,27.92].forEach((v,n)=>at(n*3,v));
 }else if(['price','low3','low5','pause','restart'].includes(id)){
  [30,30.01,30.1,30.04,29.95,29.87,29.81,29.8,29.75,29.6,29.5,29.4,29.35,29.21,29.15,29,28.99,28.96,28.95,29.12,29.24,29.3].forEach((v,n)=>at(n*3,v));
 }else if(['chase','cancel-lost','late-fill'].includes(id)){
  for(let i=0;i<=90;i++)at(i,+(30+Math.min(.36,Math.floor(i/5)*.025)).toFixed(3));
 }else if(id==='gap'){
  for(let i=0;i<=40;i+=2)at(i,i>=4&&i<=24?null:30+i/100);
 }else{
  [30,30.01,30.02,30,29.98,30.03,30.09,30.10,30.15,30.16,30.18,30.22,30.2,30.24,30.3,30.26,30.22,30.14,30.08,30.04,30.12,30.16,30.2,30.23,30.25,30.29,30.35,30.32,30.26,30.19,30.14,30.08].forEach((v,n)=>at(2*n,v));
 }
 return out;
}
const cents=v=>+v.toFixed(2);
function warmup(price){
 // Deliberate troughs before the first frame; never stitched into a real dataset.
 const bars=[];let prev=price*.971;
 for(let i=0;i<60;i++){
  const v=price*(.976+.00036*i+.0035*Math.sin(i*.68)+.005*Math.sin(i*.24));
  const close=i===59?price:v, low=i===52?price*.986:Math.min(prev,close)-.0015*price;
  const x=v=>Math.max(.0001,+v.toFixed(price<1?4:2));
  bars.push({start:BASE+i*MIN,open:x(prev),high:x(Math.max(close,prev)+price*.0017),low:x(Math.min(low,prev,close)),close:x(close),complete:true});prev=close;
 }
 return bars;
}
function lines(text){
 must(typeof text==='string'&&text.length<900000,'Enter a price series under 900,000 characters.');
 const a=text.replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
 must(a.length>=2&&a.length<=12001,'Provide 2 to 12,000 data rows.');return a;
}
function number(s){must(/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(s),'Use nonnegative decimal numbers only.');return Number(s);}
function custom(text){
 let last=-1;return lines(text).map((s,i)=>{
  const a=s.split(/[,\uFF0C\s]+/), sec=number(a[0]);
  must(a.length===2&&Number.isInteger(sec)&&sec>last&&sec<=18000&&(i!==0||sec===0),'Enter elapsed seconds and price separated by a comma. Start at 0 and increase the time on each row, up to 5 hours.');
  last=sec;const price=a[1]==='-'?null:number(a[1]);must(num(price)||i&&price===null,'Invalid price. Use a hyphen (-) for a missing quote only after the first row.');
  return {time:START+sec*1000,price};
 });
}
function history(text,sym){
 if(!text){
  const start=Date.parse(replay.start),base=anchor(start),symbol=checkSymbol(replay.symbol);
  const points=replay.prices.map((price,i)=>{
   const ms=i*replay.intervalMs;
   return {time:base+ms,at:start+ms,price};
  });
  return {symbol,name:`Synthetic replay · ${symbol} · ${clock(start)} ET · ${points.length} ticks`,points,barsOnly:false,synthetic:replay.synthetic};
 }
 const all=lines(text), head=all.shift().toLowerCase().replaceAll(' ','');
 const barsOnly=head==='time,open,high,low,close', hasSymbol=head==='time,symbol,price';
 must((hasSymbol||head==='time,price'||barsOnly)&&all.length>=2,'Use time,price or time,symbol,price or time,open,high,low,close as the header. Add at least two rows.');
 let first,prev=0,t0;
 const points=all.map((s,i)=>{
  const a=s.split(',').map(x=>x.trim());must(a.length===(barsOnly?5:hasSymbol?3:2),'Wrong number of columns on line '+(i+2)+'.');
  const raw=a.shift();must(/^\d{13}$/.test(raw)||/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(Z|[+-]\d\d:\d\d)$/.test(raw),'Use a 13-digit Unix timestamp in milliseconds or an ISO timestamp with a time zone.');
  const t=raw.length===13?Number(raw):Date.parse(raw);
  if(hasSymbol){const code=checkSymbol(a.shift());if(!i)sym=code;else must(sym===code,'Replay supports one symbol at a time.');}
  if(!i){first=t;t0=anchor(first);}
  must(Number.isSafeInteger(t)&&t>prev&&t-first<=21600000&&(!barsOnly||t%MIN===0),'Times must increase and span at most 6 hours. Use whole-minute end times for minute bars.');
  prev=t;const v=a.map(number);must(v.every(num),'Replay price is out of range.');const point={time:t0+t-first,at:t,price:v.at(-1)};
  if(barsOnly){const [open,high,low,close]=v;must(high>=Math.max(open,close)&&low<=Math.min(open,close),'Invalid high or low for a minute bar.');point.bar={start:point.time-MIN,open,high,low,close,complete:true};}
  return point;
 });
 if(barsOnly&&points[0].time===BASE)for(const point of points){point.time+=15*MIN;point.bar.start+=15*MIN;}
 return {points,barsOnly,symbol:checkSymbol(sym),name:sym+' · Imported '+points.length+(barsOnly?' closed 1-min bars · close only':' historical trades')};
}
function prepare(options){
 const {mode,id='chase',symbol='SOXL',text=''}=options;checkSymbol(symbol);
 must(['C','B','A'].includes(mode),'Unknown data source.');
 if(mode==='A')return {mode,symbol,model:'normal',shares:0,points:[],rows:[],name:'OpenD read-only · '+symbol,hint:'Only fresh ticks count. No orders are queued during a pause. Reconnect after a session change or a long outage.'};
 if(mode==='B'){
  const h=history(text,symbol);return {mode,...h,shares:0,model:'normal',rows:[],hint:h.synthetic?'Synthetic prices every 4 seconds. SOXL is a label only. Enter a buy limit or leave it blank for Plan C.':h.barsOnly?'Replay uses closing prices only. Tick order within each bar is unknown. Enter a buy limit. Price chasing is unavailable.':'Sampled trades omit order book data. After the first tick, enter a limit or leave it blank for Plan C.'};
 }
 const lesson=lessons.find(x=>x.id===id);must(lesson,'Unknown scenario.');
 const points=id==='custom'?custom(text):scenario(id);
 return {...lesson,mode,symbol,points,rows:warmup(points[0].price)};
}
function nextBars(prev,point){
 const rows=prev.map(r=>({...r,complete:r.start+MIN<=point.time}));
 if(point.bar)rows.push({...point.bar});
 else if(num(point.price)){
  const t=Math.floor(point.time/MIN)*MIN,p=point.price,r=rows.at(-1);
  if(r?.start===t){r.close=p;r.high=Math.max(p,r.high);r.low=Math.min(p,r.low);}
  else rows.push({start:t,open:p,high:p,low:p,close:p,complete:false});
 }
 return rows.slice(-380);
}
function normalizeQuote(q,sym,now,base){
 const w=windowAt(now),t=q?.observedAt;
 must(q?.ok===true&&q.symbol===sym&&q.phase===w.phase&&['RTH','PRE','POST','OVERNIGHT'].includes(w.phase),'The symbol or trading session does not match.');
 must(Number.isSafeInteger(t)&&t<=now&&t>=Math.max(now-15000,w.startsAt)&&Array.isArray(q.rows)&&q.rows.length<=180,'The quote is stale or the minute bars are invalid.');
 const t0=base??t;must(t>=t0&&t-t0<=14400000,'Live quotes are limited to 4 hours per run. Reset to continue.');
 // Reserve two hours of context and four hours for new live observations.
 const offset=anchor(t0,120*MIN)-t0;
 let last=w.startsAt-1;const rows=[];
 for(const b of q.rows){
  must(Number.isSafeInteger(b.start)&&b.start%MIN===0&&b.start>last&&b.start<=t&&b.complete===(b.start+MIN<=t)&&[b.open,b.high,b.low,b.close].every(num)&&b.low<=Math.min(b.open,b.close)&&b.high>=Math.max(b.open,b.close),'Invalid minute bars. Simulation suspended.');
  last=b.start;if(b.start+offset>=BASE)rows.push({start:b.start+offset,open:b.open,high:b.high,low:b.low,close:b.close,complete:b.complete});
 }
 const fresh=num(q.price)&&Number.isSafeInteger(q.tradeTime)&&q.tradeTime<=t&&q.tradeTime>=Math.max(w.startsAt,now-15000);
 return {time:t+offset,tradeTime:fresh?q.tradeTime+offset:null,price:fresh?q.price:null,rows,at:t,printAt:fresh?q.tradeTime:null,phase:w.phase,offset};
}
module.exports={prepare,lessons,demoActions,nextBars,normalizeQuote,num,MIN,START,clock,must};
