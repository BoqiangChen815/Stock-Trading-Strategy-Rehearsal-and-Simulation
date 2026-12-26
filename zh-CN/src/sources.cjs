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
 ['chase','04  方案 C · 撤换与硬顶','rest',0,'示范：1 股留空限价，强制挂单。看 30.09 首单、撤单核对、重挂与 30.30 硬顶。'],
 ['order','01–03  买入、对账、卖出','normal',0,'示范：限价 30.05 买 1 股。单步看成交，核对后点全部卖出，再走一步。'],
 ['price','05  拖动固定止损','normal',10,'初始 10 股。示范设 29.80，或拖图中红签后确认。跌破时尝试全平。'],
 ['low3','06  三分钟破低','normal',10,'示范：3 分钟贴低。先等参考低点，再观察连续两次破低确认。'],
 ['low5','07  五分钟破低','normal',10,'示范：5 分钟贴低。可重置后改用 ATR 缓冲，比较实际触发价。'],
 ['draw','08  最高收盘价回撤','normal',10,'示范：回撤 1.5%。用 30× 播放；仅按已收 1 分钟 K 线更新最高收盘价。'],
 ['mix','09  三种止损组合','normal',10,'示范：固定价 + 3 分钟破低 + 1.5% 回撤。观察触发原因及是否只卖一次。'],
 ['cross','10  突破后自动买入','normal',0,'示范：上穿 30.10 才买 1 股，核对成交后附加 29.70 全仓止损。'],
 ['pause','11  暂停与恢复规则','normal',10,'示范：设置 29.80 并暂停策略。走一步，点允许策略，再点恢复规则，继续播放。'],
 ['partial','异常 · 部分成交','partial',0,'示范：方案 C 买 4 股，只成交部分。检查撤余、不补买。'],
 ['lost','异常 · 下单回执丢失','lost',0,'示范：丢失下单回执。观察 UNKNOWN 阻断，核对也不能猜测成交或重发。'],
 ['cancel-lost','异常 · 撤单未确认','cancel-lost',0,'示范：撤单回执未知，必须停追，不得直接重挂。'],
 ['late-fill','异常 · 撤单时成交','late-fill',0,'示范：原单在撤单时才回报成交。核对后不得重复买入。'],
 ['gap','异常 · 行情中断','rest',0,'示范：挂单后行情中断。观察停止追价；价格恢复不能重启同一追价链。'],
 ['recover','异常 · 跌破后提交前收回','normal',10,'示范：跌破 29.80 后，在提交复核时送入 29.92。核实继续监听而没有卖单。'],
 ['restart','异常 · 重新载入策略','normal',10,'示范：设好止损后，在第 2 帧模拟重启。只恢复本轮内存，不自动启用，不自动卖出。'],
 ['jump','异常 · 跳空跌穿止损','normal',10,'示范：从 30.10 跳至 27.50，触发不等于成交。看下一笔实际模拟成交价。'],
 ['custom','自由编辑 · 自定义路径','normal',0,'在「自定义」内写入秒数和价格，或用手动送价。没有预设委托。']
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
 must(typeof text==='string'&&text.length<900000,'文件为空或过大，最多 90 万字符');
 const a=text.replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
 must(a.length>=2&&a.length<=12001,'需要至少两条数据，最多 12000 条');return a;
}
function number(s){must(/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(s),'格式错误：只能用十进制非负数');return Number(s);}
function custom(text){
 let last=-1;return lines(text).map((s,i)=>{
  const a=s.split(/[,，\s]+/), sec=number(a[0]);
  must(a.length===2&&Number.isInteger(sec)&&sec>last&&sec<=18000&&(i!==0||sec===0),'每行：累计秒数,价格。第一行从 0 开始，递增，最长 5 小时');
  last=sec;const price=a[1]==='-'?null:number(a[1]);must(num(price)||i&&price===null,'价格无效；仅首行后可用 - 表示无报价');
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
  return {symbol,name:`模拟回放 · ${symbol} · 美东 ${clock(start)} 起 · ${points.length} 笔`,points,barsOnly:false,synthetic:replay.synthetic};
 }
 const all=lines(text), head=all.shift().toLowerCase().replaceAll(' ','');
 const barsOnly=head==='time,open,high,low,close', hasSymbol=head==='time,symbol,price';
 must((hasSymbol||head==='time,price'||barsOnly)&&all.length>=2,'表头用 time,price 或 time,symbol,price 或 time,open,high,low,close，至少两条');
 let first,prev=0,t0;
 const points=all.map((s,i)=>{
  const a=s.split(',').map(x=>x.trim());must(a.length===(barsOnly?5:hasSymbol?3:2),'第 '+(i+2)+' 行列数不一致');
  const raw=a.shift();must(/^\d{13}$/.test(raw)||/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(Z|[+-]\d\d:\d\d)$/.test(raw),'时间须为 13 位 Unix 毫秒或带时区的 ISO 时间');
  const t=raw.length===13?Number(raw):Date.parse(raw);
  if(hasSymbol){const code=checkSymbol(a.shift());if(!i)sym=code;else must(sym===code,'每次只回放一只股票');}
  if(!i){first=t;t0=anchor(first);}
  must(Number.isSafeInteger(t)&&t>prev&&t-first<=21600000&&(!barsOnly||t%MIN===0),'时间须递增，总长不超过 6 小时；分钟数据使用整分钟结束时间');
  prev=t;const v=a.map(number);must(v.every(num),'历史价格超出范围');const point={time:t0+t-first,at:t,price:v.at(-1)};
  if(barsOnly){const [open,high,low,close]=v;must(high>=Math.max(open,close)&&low<=Math.min(open,close),'分钟线高低不合法');point.bar={start:point.time-MIN,open,high,low,close,complete:true};}
  return point;
 });
 if(barsOnly&&points[0].time===BASE)for(const point of points){point.time+=15*MIN;point.bar.start+=15*MIN;}
 return {points,barsOnly,symbol:checkSymbol(sym),name:sym+' · 导入 '+points.length+(barsOnly?' 根已收分钟线 · 收盘近似':' 条历史成交')};
}
function prepare(options){
 const {mode,id='chase',symbol='SOXL',text=''}=options;checkSymbol(symbol);
 must(['C','B','A'].includes(mode),'未知数据来源');
 if(mode==='A')return {mode,symbol,model:'normal',shares:0,points:[],rows:[],name:'OpenD 只读采样 · '+symbol,hint:'仅以新鲜逐笔演练。暂停后不补发；时段变化或长时间中断，请重新连接。'};
 if(mode==='B'){
  const h=history(text,symbol);return {mode,...h,shares:0,model:'normal',rows:[],hint:h.synthetic?'每 4 秒一笔模拟价格，SOXL 仅用作演练标记。买入可填限价或留空练习方案 C。':h.barsOnly?'按收盘价近似，不反推分钟内顺序。仅可手填买价，不作追价精度验证。':'历史成交采样，非完整盘口；首笔就绪后可先填限价或留空练习方案 C。'};
 }
 const lesson=lessons.find(x=>x.id===id);must(lesson,'无此场景');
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
 must(q?.ok===true&&q.symbol===sym&&q.phase===w.phase&&['RTH','PRE','POST','OVERNIGHT'].includes(w.phase),'行情标的或交易时段不一致');
 must(Number.isSafeInteger(t)&&t<=now&&t>=Math.max(now-15000,w.startsAt)&&Array.isArray(q.rows)&&q.rows.length<=180,'行情已过期或分钟数据异常');
 const t0=base??t;must(t>=t0&&t-t0<=14400000,'单次实时演练上限为 4 小时，请重置');
 // Reserve two hours of context and four hours for new live observations.
 const offset=anchor(t0,120*MIN)-t0;
 let last=w.startsAt-1;const rows=[];
 for(const b of q.rows){
  must(Number.isSafeInteger(b.start)&&b.start%MIN===0&&b.start>last&&b.start<=t&&b.complete===(b.start+MIN<=t)&&[b.open,b.high,b.low,b.close].every(num)&&b.low<=Math.min(b.open,b.close)&&b.high>=Math.max(b.open,b.close),'分钟线不可信，演练已冻结');
  last=b.start;if(b.start+offset>=BASE)rows.push({start:b.start+offset,open:b.open,high:b.high,low:b.low,close:b.close,complete:b.complete});
 }
 const fresh=num(q.price)&&Number.isSafeInteger(q.tradeTime)&&q.tradeTime<=t&&q.tradeTime>=Math.max(w.startsAt,now-15000);
 return {time:t+offset,tradeTime:fresh?q.tradeTime+offset:null,price:fresh?q.price:null,rows,at:t,printAt:fresh?q.tradeTime:null,phase:w.phase,offset};
}
module.exports={prepare,lessons,demoActions,nextBars,normalizeQuote,num,MIN,START,clock,must};
