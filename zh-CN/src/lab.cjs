'use strict';
const {Engine}=require('../lib/engine.cjs');
const {Broker}=require('./broker.cjs');
const {prepare,demoActions,nextBars,normalizeQuote,num,MIN,clock,must}=require('./sources.cjs');
const p=require('../lib/policy.cjs');
const {windowAt}=require('../lib/us-session.cjs');
const phaseNames={PRE:'盘前',POST:'盘后',RTH:'正盘',OVERNIGHT:'夜盘'};
const models={normal:'下一笔撮合',rest:'只挂不成',partial:'部分成交',lost:'丢失回执','cancel-lost':'撤单未确认','late-fill':'撤单时成交'};
const labels={buy:'买入','sell-all':'全卖','set-stop':'设置止损','set-breakout':'突破买入','cancel-stop':'清除规则','resume-stop':'恢复规则','cancel-order':'撤销订单',reconcile:'核对虚拟订单',disable:'暂停策略',enable:'允许策略'};
const orderNames={WORKING:'挂单中',PREPARED:'待提交',UNKNOWN:'回执未知',PARTIAL:'部分成交',CANCEL_REQUESTED:'撤单待核对',FILLED:'已成交',CANCELLED:'已撤余',REJECTED:'已拒绝',SETTLING:'结算中'};
const states={ARMED:'盯盘中',PAUSED:'已暂停',TRIGGERED:'已触发',ORDER_PENDING:'等待核对',COMPLETED:'已完成',EXPIRED:'已到期',NEEDS_REVIEW:'待核对'};
const round=n=>Math.round(n*10000)/10000;
function ruleText(r){
 if(!r)return '未设置规则';
 const bits=[];if(r.kind==='breakout')bits.push(`上穿 ${r.threshold} 买 ${r.quantity} 股`);
 if(r.price)bits.push(`固定 ${r.price}`);
 if(r.lowerMinutes)bits.push(`${r.lowerMinutes} 分破低 ${r.lower?.armed?.stop??'待确认'} · ${r.buffer==='atr'?'ATR':'贴低'}`);
 if(r.trailing)bits.push(`回撤 ${r.trailing.percent}% · 最高收盘 ${r.trailing.high??'—'} / 触发线 ${r.trailing.level?round(r.trailing.level):'—'}`);
 if(r.lastSignal)bits.push('触发：'+({price:'价格',trailing:'回撤','lower-low':'破低',breakout:'突破'}[r.lastSignal.kind]||r.lastSignal.kind));
 return states[r.status]+'  |  '+bits.join('  /  ');
}
function desc(o){
 const c=o.chase;
 return `${o.orderId||o.clientId}  ${o.side==='BUY'?'买':'卖'} ${o.filledQuantity}/${o.quantity} 股 · ${o.limit||'市价'} · ${orderNames[o.status]}${c?` · C ${c.round}/10 顶 ${c.cap}`:''}`;
}
class Lab {
 constructor(now=Date.now){this.wall=now;this.elapsed=0;this.applied=false;this.logs=[];this.samples=[];this.index=-1;this.tip='';}
 log(note){this.logs.push(`${this.stamp()}  ${note}`);if(this.logs.length>2000)this.logs.shift();}
 stamp(){return this.at!=null?clock(this.at):'--:--:--';}
 async setup(opts){
  this.src=prepare(opts);const s=this.src;
  this.rows=s.rows;this.sym=s.symbol;this.cash=opts.cash??100000;this.qty=opts.shares??s.shares;
  this.model=opts.model??s.model;
  must(Number.isFinite(this.cash)&&this.cash>=1&&this.cash<=100000000&&Number.isSafeInteger(this.qty)&&this.qty>=0&&this.qty<=100000&&Object.hasOwn(models,this.model),'虚拟资金、初始股数或撮合模型无效');
  if(s.mode==='A'){
   must(this.qty===0&&this.model==='normal','行情模式从空仓开始，使用正常撮合');
   this.tip='仅请求行情，不读取任何账户。正在等待第一帧…';return;
  }
  await this.advance();
 }
 async boot(f){
  const now=()=>this.time;let id=0;
  const cost=f.price??0;
  must(this.qty===0||this.qty*cost<=this.cash,'初始仓位超过虚拟资金');
  this.broker=new Broker({now,symbol:this.sym,model:this.model,cash:this.cash-this.qty*cost,quantity:this.qty,cost});
  this.broker.setFrame(f);
  const store={load:()=>structuredClone(this.memory),save:v=>{this.memory=structuredClone(v);}};
  const gateway={request:(op,args)=>{
   // One teaching fault: an actual second synthetic print between detection and
   // the Engine's pre-submit price recheck. No rule or order is edited here.
   if(op==='quote'&&args.symbol===this.sym&&this.recheck&&++this.reads===2){
    this.time+=100;this.at=this.time;this.tradeTime=this.time;this.price=this.recheck;
    this.rows=nextBars(this.rows,this);this.broker.setFrame(this);this.log('提交前复核：价格收回至 '+this.price);this.recheck=null;
   }
   return this.broker.request(op,args);
  }};
  this.make=()=>new Engine({gateway,store,now,newId:()=>`L${++id}`});
  const e=this.engine=this.make();
  // Entirely in process. The only injected gateway is the memory ledger.
  await e.command({action:'watch',symbol:this.sym});await e.command({action:'bind',accountId:'10001'});
  await e.command({action:'enable',confirm:'ENABLE_SIMULATE'});
  this.eventHead=e.state.events.at(-1);this.log(`${this.src.name} · ${this.sym} · ${models[this.model]} · 虚拟初始 ${this.qty} 股`);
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
   this.log('仅重建内存引擎：已暂停，不恢复提交，不撤已有挂单。');
  }
  await this.engine.tick();this.recheck=null;
  // Bring an actual virtual fill to the panel before allowing another manual decision.
  if(this.broker.summary().fills.length!==count)await this.engine.command({action:'reconcile'});
  this.drain();
 }
 drain(){
  const events=this.engine.state.events;
  for(const e of events.slice(events.indexOf(this.eventHead)+1))this.log(e.message.replaceAll('券商','演练簿'));
  this.eventHead=events.at(-1);
 }
 async advance(){
  const s=this.src;must(s.mode!=='A','实时采样不提供单步');
  if(this.index+1>=s.points.length)return false;
  const point=s.points[++this.index];
  await this.frame({...point,tradeTime:num(point.price)?point.time:null,rows:nextBars(this.rows,point)});
  if(point.price===null&&this.tip==='')this.log('无有效逐笔，停止撮合');
  this.tip=point.price===null?'此处无逐笔 · 已停止撮合':this.index===s.points.length-1?'已到最后一帧，未成交委托保持原状。重置后可重演。':'';
  return true;
 }
 async progress(ms,speed,step=false){
  must([1,5,10,30].includes(speed)&&Number.isInteger(ms)&&ms>=0&&ms<=2000,'播放参数有误');
  must(this.src.mode!=='A','实时行情按实际时间采样');
  const points=this.src.points;if(step){this.elapsed=0;await this.advance();return;}
  this.elapsed+=ms*speed;
  for(let i=0;i<100&&this.index+1<points.length;i++){
   const delta=points[this.index+1].time-this.time;if(this.elapsed<delta)break;
   this.elapsed-=delta;await this.advance();
  }
 }
 async inject(price,seconds){
  must(this.src.id==='custom'&&num(price)&&Number.isInteger(seconds)&&seconds>=1&&seconds<=300,'仅自定义路径可送入有效价格，间隔 1–300 秒');
  const t=this.time+seconds*1000;
  must(windowAt(t).phase==='RTH'&&this.index<12000,'已到本次演练上限');
  const a=this.src.points;
  // Manual edits branch here: never replay a point earlier than the new sample.
  a.splice(this.index+1,a.length,{time:t,price});this.elapsed=0;await this.advance();
  this.tip='已按手动送价接管，继续送价或重置。';this.log('手动送价 '+price);
 }
 async accept(q){
  must(this.src.mode==='A'&&!this.ended,'实时采样未开启或已结束');
  try{
   const f=normalizeQuote(q,this.sym,this.wall(),this.base);
   if(this.phase&&this.phase!==f.phase||this.at&&f.at-this.at>120000){this.ended=true;throw Error('已跨时段或中断超过两分钟。请重置再连接。');}
   if(this.at&&f.at<=this.at)return; // request already in flight at manual action
   this.phase=f.phase;this.base??=f.at;this.offset=f.offset;
   if(f.price!==null){
    const last=this.samples.at(-1);
    must(!last||last.time<f.printAt||last.time===f.printAt&&last.price===f.price,'新旧逐笔时间冲突');
    if(last?.time!==f.printAt)this.samples.push({time:f.printAt,price:f.price});
   }
   await this.frame(f);this.tip=f.price===null?'没有新鲜逐笔；分钟线仅供查看，不撮合。':'';this.fault=false;
  }catch(e){this.failLive(e.message);throw e;}
 }
 failLive(text){this.fault=true;this.price=null;this.tip=text||'行情中断';if(this.logs.at(-1)?.endsWith(this.tip)!==true)this.log(this.tip);}
 usable(){return num(this.price)&&!this.fault&&(!this.ended)&& (this.src.mode!=='A'||(this.wall()>=this.at&&this.wall()-this.printAt<=15000&&windowAt(this.wall()).phase===this.phase));}
 async suspend(text){
  this.failLive(text);
  if(this.engine?.state.writesEnabled){await this.engine.command({action:'disable'});this.drain();}
 }
 async demo(){
  must(this.src.mode==='C'&&this.src.id!=='custom'&&this.index===0&&!this.applied,'先重置预设场景，再加载示范。');
  for(const x of demoActions(this.src.id))await this.act(x);
 }
 async act(input){
  const e=this.engine,key=input?.action;must(e&&Object.hasOwn(labels,key),'请先等待第一帧，或选择有效操作');
  const fields={buy:['quantity','chase','limit','stopAfter'],'set-breakout':['threshold','quantity','chase','limit','stopAfter'],'sell-all':['limit'],'set-stop':['price','lowerMinutes','buffer','trailingPercent'],'cancel-order':['clientId']};
  p.exactFields(input,['action',...(fields[key]||[])]);
  if(input.stopAfter!==undefined)p.exactFields(input.stopAfter,['price','lowerMinutes','buffer','trailingPercent']);
  if(['buy','set-breakout','set-stop','sell-all','resume-stop'].includes(key)){
   must(this.usable(),'逐笔缺失或已过期，请等待有效价格再演练');
   if(['buy','set-breakout'].includes(key)){
    must(input.limit!==undefined||input.chase===true,'限价留空需明确选择方案 C');
    must(!this.src.barsOnly||input.limit!==undefined,'纯分钟样本不能测试逐笔追价，请指定限价');
   }
   if(key==='set-stop'){
    must(this.broker.summary().quantity>0,'本练习须先持有虚拟仓位');
    if(input.price!==undefined)must(input.price<this.price,'固定止损必须低于当前演练价');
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
   this.log('本地操作 · '+labels[key]+(key==='set-stop'?' · '+ruleText(e.state.rules[this.sym]):''));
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
   blocked:frozen,enabled:v?.writesEnabled??false,tip:this.tip||(!usable?'等待新鲜成交，暂停新操作':''),ended:!!this.ended,
   count:s.points.length,index:this.index,finish:s.mode!=='A'&&this.index===s.points.length-1,
   demo:s.mode==='C'&&s.id!=='custom'&&this.index===0&&!this.applied,custom:s.id==='custom',barsOnly:!!s.barsOnly,
   bars:plotted,offset:this.offset??(this.time-this.at||0),last:((this.offset??0)||this.time)&&this.rows.length?this.rows.at(-1).close:null,
   stop:active?r.price??null:null,lower:active?r.lower?.armed?.stop??null:null,trail:active?r.trailing?.level??null:null,breakout:active?r.threshold??null:null,
   status,rule:r?.status??'',detail:r?.message??'',pending:!!open,canCancel:open?.orderId&&!frozen?open.clientId:'',
   latest:last?desc(last):'还没有虚拟委托',records:orders.slice(-80).reverse().map(desc),
   logs:this.logs.slice(-60).reverse(),trades:summary.fills.slice(-60).reverse().map(f=>`${f.orderId}   ${f.side==='BUY'?'买入':'卖出'} ${f.quantity} 股 @ ${f.price}  ·  ${clock(f.time-(this.time-this.at))}`),samples:this.samples.length};
  return view;
 }
 export(kind){
  if(kind==='csv'){
   must(this.samples.length>=2,'请至少收集两个不同的有效逐笔');return ['time,symbol,price',...this.samples.map(t=>`${t.time},${this.sym},${t.price}`)].join('\r\n');
  }
  const v=this.view();return ['TradingSys · Preview.10 | 仅本地模拟 · 非券商回报','免责声明：本报告仅供教学，不构成投资建议。模拟盈亏不能预测实际收益，真实交易可能亏损。',`${v.mode} / ${v.name} / ${this.sym} / ${v.model} / ${v.time} 美东${v.mode==='C'?'（合成）':''}`,v.barsOnly?'仅分钟线收盘近似，不代表逐笔或盘口。':'使用离散样本，无订单簿、手续费或真实滑点。',`虚拟起始资金 ${this.cash} · 预置 ${this.qty} 股；现在现金 ${v.cash} · 持仓 ${v.quantity} 股 · 均价 ${v.cost} · 已实现 ${v.realized} · 浮动 ${v.pnl??'未知'}`,v.status,v.tip,`未结清：${v.pending?'是':'否'} · 回执阻断：${v.blocked?'是':'否'}`,'','虚拟委托',...(this.engine?.state.orders??[]).map(o=>`${desc(o)} · ${o.reason} · ${o.message}`),'','虚拟成交',...(this.broker?.summary().fills??[]).map(f=>`${clock(f.time-(this.time-this.at))} ${f.orderId} ${f.side} ${f.quantity} @ ${f.price}`),'','过程记录（最近 2000 条）',...this.logs,'','本窗口前几轮快照（重置或切换时，最多 10 轮；比较时须保证来源、进度、资金一致）',...(this.history??[])].join('\r\n');
 }
}
module.exports={Lab};
