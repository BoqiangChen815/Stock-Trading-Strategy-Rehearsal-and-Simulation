'use strict';
const {Engine}=require('../lib/engine.cjs');
const {Broker}=require('./broker.cjs');
const {prepare,demoActions,nextBars,normalizeQuote,num,MIN,clock,must}=require('./sources.cjs');
const p=require('../lib/policy.cjs');
const {windowAt}=require('../lib/us-session.cjs');
const phaseNames={PRE:'Premarket',POST:'After hours',RTH:'Regular hours',OVERNIGHT:'Overnight'};
const models={normal:'Next tick',rest:'No fills',partial:'Partial fill',lost:'Lost response','cancel-lost':'Cancel unconfirmed','late-fill':'Fill during cancel'};
const labels={buy:'Buy','sell-all':'Sell all','set-stop':'Set stop','set-breakout':'Set breakout buy','cancel-stop':'Clear rules','resume-stop':'Resume rule','cancel-order':'Cancel order',reconcile:'Reconcile',disable:'Pause strategy',enable:'Enable strategy'};
const orderNames={WORKING:'Working',PREPARED:'Ready to submit',UNKNOWN:'UNKNOWN',PARTIAL:'Partially filled',CANCEL_REQUESTED:'Cancel pending',FILLED:'Filled',CANCELLED:'Canceled',REJECTED:'Rejected',SETTLING:'Settling'};
const states={ARMED:'Watching',PAUSED:'Paused',TRIGGERED:'Triggered',ORDER_PENDING:'Reconciling',COMPLETED:'Complete',EXPIRED:'Expired',NEEDS_REVIEW:'Review needed'};
const round=n=>Math.round(n*10000)/10000;
function ruleText(r){
 if(!r)return 'No rule set';
 const bits=[];if(r.kind==='breakout')bits.push(`Buy ${r.quantity} above ${r.threshold} on breakout`);
 if(r.price)bits.push(`Price stop ${r.price}`);
 if(r.lowerMinutes)bits.push(`${r.lowerMinutes}m lower low ${r.lower?.armed?.stop??'pending'} · ${r.buffer==='atr'?'ATR':'At low'}`);
 if(r.trailing)bits.push(`Trail ${r.trailing.percent}% · Highest close ${r.trailing.high??'—'} / Stop ${r.trailing.level?round(r.trailing.level):'—'}`);
 if(r.lastSignal)bits.push('Triggered by '+({price:'price stop',trailing:'trailing stop','lower-low':'lower low',breakout:'breakout'}[r.lastSignal.kind]||r.lastSignal.kind));
 return states[r.status]+'  |  '+bits.join('  /  ');
}
function desc(o){
 const c=o.chase;
 return `${o.orderId||o.clientId}  ${o.side==='BUY'?'Buy':'Sell'} ${o.filledQuantity}/${o.quantity} sh · ${o.limit||'market'} · ${orderNames[o.status]}${c?` · Plan C ${c.round}/10 cap ${c.cap}`:''}`;
}
class Lab {
 constructor(now=Date.now){this.wall=now;this.elapsed=0;this.applied=false;this.logs=[];this.samples=[];this.index=-1;this.tip='';}
 log(note){this.logs.push(`${this.stamp()}  ${note}`);if(this.logs.length>2000)this.logs.shift();}
 stamp(){return this.at!=null?clock(this.at):'--:--:--';}
 async setup(opts){
  this.src=prepare(opts);const s=this.src;
  this.rows=s.rows;this.sym=s.symbol;this.cash=opts.cash??100000;this.qty=opts.shares??s.shares;
  this.model=opts.model??s.model;
  must(Number.isFinite(this.cash)&&this.cash>=1&&this.cash<=100000000&&Number.isSafeInteger(this.qty)&&this.qty>=0&&this.qty<=100000&&Object.hasOwn(models,this.model),'Invalid starting funds, share count or fill model.');
  if(s.mode==='A'){
   must(this.qty===0&&this.model==='normal','Live quotes require zero starting shares and the normal fill model.');
   this.tip='Quotes only. No account access. Waiting for the first sample…';return;
  }
  await this.advance();
 }
 async boot(f){
  const now=()=>this.time;let id=0;
  const cost=f.price??0;
  must(this.qty===0||this.qty*cost<=this.cash,'The initial position costs more than the starting funds.');
  this.broker=new Broker({now,symbol:this.sym,model:this.model,cash:this.cash-this.qty*cost,quantity:this.qty,cost});
  this.broker.setFrame(f);
  const store={load:()=>structuredClone(this.memory),save:v=>{this.memory=structuredClone(v);}};
  const gateway={request:(op,args)=>{
   // One teaching fault: an actual second synthetic print between detection and
   // the Engine's pre-submit price recheck. No rule or order is edited here.
   if(op==='quote'&&args.symbol===this.sym&&this.recheck&&++this.reads===2){
    this.time+=100;this.at=this.time;this.tradeTime=this.time;this.price=this.recheck;
    this.rows=nextBars(this.rows,this);this.broker.setFrame(this);this.log('Price recovered before submission to '+this.price);this.recheck=null;
   }
   return this.broker.request(op,args);
  }};
  this.make=()=>new Engine({gateway,store,now,newId:()=>`L${++id}`});
  const e=this.engine=this.make();
  // Entirely in process. The only injected gateway is the memory ledger.
  await e.command({action:'watch',symbol:this.sym});await e.command({action:'bind',accountId:'10001'});
  await e.command({action:'enable',confirm:'ENABLE_SIMULATE'});
  this.eventHead=e.state.events.at(-1);this.log(`${this.src.name} · ${this.sym} · ${models[this.model]} · Starting shares ${this.qty}`);
 }
 async frame(f){
  this.time=f.time;this.at=f.at??f.time;this.price=f.price;this.rows=f.rows;this.tradeTime=f.tradeTime;this.printAt=f.printAt??f.at??f.time;
  if(!this.engine){await this.boot(f);return;}
  const count=this.broker.summary().fills.length;
  this.broker.setFrame(f);
  this.reads=0;this.recheck=f.recheck;
  if(this.src.id==='restart'&&this.index===1){
   this.engine=this.make();this.eventHead=this.engine.state.events.at(-1);
   await this.engine.command({action:'bind',accountId:'10001'});
   this.log('In-memory engine restarted. Strategy paused. Open orders remain active and no orders were resubmitted.');
  }
  await this.engine.tick();this.recheck=null;
  // Bring an actual virtual fill to the panel before allowing another manual decision.
  if(this.broker.summary().fills.length!==count)await this.engine.command({action:'reconcile'});
  this.drain();
 }
 drain(){
  const events=this.engine.state.events;
  for(const e of events.slice(events.indexOf(this.eventHead)+1))this.log(e.message.replaceAll('broker','simulator'));
  this.eventHead=events.at(-1);
 }
 async advance(){
  const s=this.src;must(s.mode!=='A','Step is unavailable with live quotes.');
  if(this.index+1>=s.points.length)return false;
  const point=s.points[++this.index];
  await this.frame({...point,tradeTime:num(point.price)?point.time:null,rows:nextBars(this.rows,point)});
  if(point.price===null&&this.tip==='')this.log('No valid tick. Fills paused.');
  this.tip=point.price===null?'No tick. Fills paused.':this.index===s.points.length-1?'End of data. Open orders are unchanged. Reset to replay.':'';
  return true;
 }
 async progress(ms,speed,step=false){
  must([1,5,10,30].includes(speed)&&Number.isInteger(ms)&&ms>=0&&ms<=2000,'Invalid playback settings.');
  must(this.src.mode!=='A','Live quotes run in real time.');
  const points=this.src.points;if(step){this.elapsed=0;await this.advance();return;}
  this.elapsed+=ms*speed;
  for(let i=0;i<100&&this.index+1<points.length;i++){
   const delta=points[this.index+1].time-this.time;if(this.elapsed<delta)break;
   this.elapsed-=delta;await this.advance();
  }
 }
 async inject(price,seconds){
  must(this.src.id==='custom'&&num(price)&&Number.isInteger(seconds)&&seconds>=1&&seconds<=300,'Use Custom to send a valid price with an interval of 1 to 300 seconds.');
  const t=this.time+seconds*1000;
  must(windowAt(t).phase==='RTH'&&this.index<12000,'This run has reached its limit.');
  const a=this.src.points;
  // Manual edits branch here: never replay a point earlier than the new sample.
  a.splice(this.index+1,a.length,{time:t,price});this.elapsed=0;await this.advance();
  this.tip='Manual prices are active. Send another price or reset.';this.log('Manual price '+price);
 }
 async accept(q){
  must(this.src.mode==='A'&&!this.ended,'Live quotes are off or have ended.');
  try{
   const f=normalizeQuote(q,this.sym,this.wall(),this.base);
   if(this.phase&&this.phase!==f.phase||this.at&&f.at-this.at>120000){this.ended=true;throw Error('Session changed or feed paused for over 2 minutes. Reset and reconnect.');}
   if(this.at&&f.at<=this.at)return; // request already in flight at manual action
   this.phase=f.phase;this.base??=f.at;this.offset=f.offset;
   if(f.price!==null){
    const last=this.samples.at(-1);
    must(!last||last.time<f.printAt||last.time===f.printAt&&last.price===f.price,'Conflicting trade timestamps.');
    if(last?.time!==f.printAt)this.samples.push({time:f.printAt,price:f.price});
   }
   await this.frame(f);this.tip=f.price===null?'No fresh tick. Minute bars are for display only. Fills paused.':'';this.fault=false;
  }catch(e){this.failLive(e.message);throw e;}
 }
 failLive(text){this.fault=true;this.price=null;this.tip=text||'Quote feed interrupted.';if(this.logs.at(-1)?.endsWith(this.tip)!==true)this.log(this.tip);}
 usable(){return num(this.price)&&!this.fault&&(!this.ended)&& (this.src.mode!=='A'||(this.wall()>=this.at&&this.wall()-this.printAt<=15000&&windowAt(this.wall()).phase===this.phase));}
 async suspend(text){
  this.failLive(text);
  if(this.engine?.state.writesEnabled){await this.engine.command({action:'disable'});this.drain();}
 }
 async demo(){
  must(this.src.mode==='C'&&this.src.id!=='custom'&&this.index===0&&!this.applied,'Reset a preset scenario before loading the demo.');
  for(const x of demoActions(this.src.id))await this.act(x);
 }
 async act(input){
  const e=this.engine,key=input?.action;must(e&&Object.hasOwn(labels,key),'Wait for the first tick or select a valid action.');
  const fields={buy:['quantity','chase','limit','stopAfter'],'set-breakout':['threshold','quantity','chase','limit','stopAfter'],'sell-all':['limit'],'set-stop':['price','lowerMinutes','buffer','trailingPercent'],'cancel-order':['clientId']};
  p.exactFields(input,['action',...(fields[key]||[])]);
  if(input.stopAfter!==undefined)p.exactFields(input.stopAfter,['price','lowerMinutes','buffer','trailingPercent']);
  if(['buy','set-breakout','set-stop','sell-all','resume-stop'].includes(key)){
   must(this.usable(),'Missing or stale tick. Wait for a fresh price before continuing.');
   if(['buy','set-breakout'].includes(key)){
    must(input.limit!==undefined||input.chase===true,'Select Plan C explicitly to leave Limit blank.');
    must(!this.src.barsOnly||input.limit!==undefined,'Minute bars cannot test tick-by-tick chasing. Enter a limit price.');
   }
   if(key==='set-stop'){
    must(this.broker.summary().quantity>0,'This exercise requires a simulated position.');
    if(input.price!==undefined)must(input.price<this.price,'The price stop must be below the current simulated price.');
   }
  }
  if(this.src.mode==='A'&&this.usable()&&!['reconcile','disable'].includes(key)){
   // Do not let a delayed sample from before a button click fill that order.
   const t=this.wall();this.time=t+this.offset;this.at=t;
   this.broker.setFrame({time:this.time,tradeTime:this.tradeTime,price:this.price,rows:this.rows});
  }
  const c={...input};
  if(key==='enable')c.confirm='ENABLE_SIMULATE';
  else if(!['disable','reconcile'].includes(key)){
   c.confirm='SIMULATE';if(key!=='cancel-order')c.symbol=this.sym;
   if(key==='resume-stop'&&e.state.rules[this.sym]?.chase)c.chase=true;
  }
  try{
   await e.command(c);this.applied=true;
   if(key==='cancel-order')await e.command({action:'reconcile'});
   if(['set-stop','set-breakout'].includes(key))await e.tick();
   this.log('Local action · '+labels[key]+(key==='set-stop'?' · '+ruleText(e.state.rules[this.sym]):''));
  }finally{this.drain();}
 }
 view(){
  const e=this.engine,s=this.src,v=e?.view(),r=v?.rules[this.sym],summary=this.broker?.summary()??{quantity:0,cost:0,cash:this.cash,realized:0,fills:[]};
  const usable=this.usable(),price=usable?this.price:null,orders=v?.orders??[],last=orders.at(-1),frozen=v?.blocked??false;
  const open=e?.pending().at(-1);const status=ruleText(r);
  const mark=price??null;
  const pnl=summary.quantity===0?0:mark===null?null:round((mark-summary.cost)*summary.quantity);
  const plotted=this.rows.map(b=>[b.start,b.open,b.high,b.low,b.close,b.complete]);
  const active=r?.status==='ARMED';
  const view={mode:s.mode,symbol:this.sym,name:s.name,hint:s.hint,model:models[this.model],stage:this.phase?phaseNames[this.phase]:'',
   time:this.stamp(),trade:usable?clock(this.printAt):'—',at:this.at??null,price,ready:!!e,usable,quantity:summary.quantity,cost:round(summary.cost),cash:round(summary.cash),realized:round(summary.realized),pnl,
   blocked:frozen,enabled:v?.writesEnabled??false,tip:this.tip||(!usable?'Waiting for a fresh trade. New actions paused.':''),ended:!!this.ended,
   count:s.points.length,index:this.index,finish:s.mode!=='A'&&this.index===s.points.length-1,
   demo:s.mode==='C'&&s.id!=='custom'&&this.index===0&&!this.applied,custom:s.id==='custom',barsOnly:!!s.barsOnly,
   bars:plotted,offset:this.offset??(this.time-this.at||0),last:((this.offset??0)||this.time)&&this.rows.length?this.rows.at(-1).close:null,
   stop:active?r.price??null:null,lower:active?r.lower?.armed?.stop??null:null,trail:active?r.trailing?.level??null:null,breakout:active?r.threshold??null:null,
   status,rule:r?.status??'',detail:r?.message??'',pending:!!open,canCancel:open?.orderId&&!frozen?open.clientId:'',
   latest:last?desc(last):'No simulated orders yet',records:orders.slice(-80).reverse().map(desc),
   logs:this.logs.slice(-60).reverse(),trades:summary.fills.slice(-60).reverse().map(f=>`${f.orderId}   ${f.side==='BUY'?'Buy':'Sell'} ${f.quantity} sh @ ${f.price}  ·  ${clock(f.time-(this.time-this.at))}`),samples:this.samples.length};
  return view;
 }
 export(kind){
  if(kind==='csv'){
   must(this.samples.length>=2,'Collect at least two distinct valid ticks.');return ['time,symbol,price',...this.samples.map(t=>`${t.time},${this.sym},${t.price}`)].join('\r\n');
  }
  const v=this.view();return ['TradingSys Strategy Lab · Preview.10 | Local simulation only. This is not a broker statement.','Disclaimer: For education only. No investment advice. Simulated results do not predict returns. Real trading can lead to losses.',`${v.mode} / ${v.name} / ${this.sym} / ${v.model} / ${v.time} ET${v.mode==='C'?' (synthetic)':''}`,v.barsOnly?'Estimates use 1-minute closing prices only. No individual trades or order book data.':'Discrete samples exclude order book data, fees and actual slippage.',`Starting funds ${this.cash} · Starting shares ${this.qty} · Cash ${v.cash} · Shares ${v.quantity} · Avg cost ${v.cost} · Realized P&L ${v.realized} · Unrealized P&L ${v.pnl??'unknown'}`,v.status,v.tip,`Open order — ${v.pending?'Yes':'No'} · Blocked by unconfirmed response — ${v.blocked?'Yes':'No'}`,'','Simulated orders',...(this.engine?.state.orders??[]).map(o=>`${desc(o)} · ${o.reason} · ${o.message}`),'','Simulated fills',...(this.broker?.summary().fills??[]).map(f=>`${clock(f.time-(this.time-this.at))} ${f.orderId} ${f.side} ${f.quantity} @ ${f.price}`),'','Activity log (last 2,000 entries)',...this.logs,'','Previous runs in this window (up to 10 snapshots on reset or switch). Compare runs with the same source, progress and starting funds.',...(this.history??[])].join('\r\n');
 }
}
module.exports={Lab};
