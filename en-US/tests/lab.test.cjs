'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const no=()=>{throw Error('forbidden in offline tests');};
for(const key of ['exec','execFile','spawn','fork','spawnSync','execSync','execFileSync'])require('node:child_process')[key]=no;
for(const key of ['connect','createConnection','createServer'])require('node:net')[key]=no;
globalThis.fetch=no;
const {Lab}=require('../src/lab.cjs');const {Session}=require('../src/bridge.cjs');const {prepare,normalizeQuote,lessons}=require('../src/sources.cjs');
const fresh=async(id='chase',o={})=>{const l=new Lab();await l.setup({mode:'C',id,...o});return l;};
const finish=async l=>{for(let i=0;i<200&&!l.view().finish;i++)await l.progress(2000,30);a.ok(l.view().finish);return l.view();};
const buy={action:'buy',quantity:1,chase:true};
const tick=()=>new Promise(r=>setImmediate(r));
const stamps={OVERNIGHT:'2026-12-16T02:20Z',RTH:'2026-12-15T15:31Z',PRE:'2026-12-15T14:20Z',POST:'2026-12-15T21:30Z'};
const quote=(t,phase='OVERNIGHT',px=30,s='SOXL')=>({ok:true,phase,observedAt:t,symbol:s,tradeTime:t-100,price:px,rows:[{start:Math.floor(t/60000)*60000-60000,open:29.98,high:30,low:29.95,close:29.97,complete:true}]});
test('C: 01/02/03 manual buy, query, all out; never fill on same print',async()=>{
 const l=await fresh('order');await l.act({action:'buy',quantity:1,limit:30.05});a.equal(l.view().quantity,0);await l.advance();await l.act({action:'reconcile'});a.equal(l.view().quantity,1);await l.act({action:'sell-all'});await l.advance();a.equal(l.view().trades.length,2);a.equal(l.view().cash,100000.01);a.equal(l.view().quantity,0);a.equal(l.view().realized,.01);
});
test('C: 04 full plan C replay and hard cap',async()=>{
 const l=await fresh();await l.demo();a.equal(l.engine.state.orders[0].limit,30.09);await finish(l);const list=l.engine.state.orders;a.ok(list.length>1&&list.length<=11);a.ok(list.every(o=>o.limit<=30.30&&o.chase.cap===30.30&&o.status==='CANCELLED'));a.match(l.export(),/exceeds the 1% cap/);a.equal(l.view().pending,false);
});
for(const [id,reason] of Object.entries({price:'price',low3:'lower-low',low5:'lower-low',draw:'trailing',mix:'price',jump:'price',cross:'breakout'}))test('C: trigger '+id,async()=>{
 const l=await fresh(id);await l.demo();if(id==='price'){await l.act({action:'set-stop',price:29.79});a.equal(l.view().stop,29.79);}
 const v=await finish(l);a.equal(v.trades.length,1);a.equal(v.records.length,1);a.equal(l.engine.state.orders[0].reason,reason);
 if(id==='jump')a.match(v.trades[0],/27.22/);
 if(id==='cross'){a.equal(v.stop,29.70);a.equal(v.quantity,1);}else a.equal(v.quantity,0);
});
test('C: 11 pause, enable not equivalent to resuming',async()=>{
 const l=await fresh('pause');await l.demo();await l.advance();a.equal(l.view().rule,'PAUSED');await l.act({action:'enable'});a.equal(l.view().rule,'PAUSED');await l.act({action:'resume-stop'});a.equal((await finish(l)).quantity,0);
});
for(const id of ['restart','recover','partial','lost','cancel-lost','gap','late-fill'])test('C: fault '+id,async()=>{
 const l=await fresh(id);await l.demo();const v=await finish(l);
 if(['lost','cancel-lost'].includes(id)){a.equal(v.blocked,true);await a.rejects(l.act(buy));a.equal(l.view().records.length,1);}
 else if(id==='recover'){a.equal(v.records.length,0);a.equal(v.rule,'ARMED');a.match(l.export(),/29.92/);}
 else if(id==='restart'){a.equal(v.enabled,false);a.equal(v.rule,'PAUSED');a.equal(v.records.length,0);a.equal(v.quantity,10);}
 else {a.equal(v.quantity,id==='partial'?2:id==='gap'?0:1);a.equal(v.records.length,1);}
});
test('C: manual branch, stale sample, price guards, reset',async()=>{
 const l=await fresh('custom',{text:'0,31.42\n2,-\n4,32.15'});await l.act({...buy,quantity:10});a.equal(l.engine.state.orders[0].limit,31.52);a.equal(l.engine.state.orders[0].chase.cap,31.73);
 await l.advance();a.equal(l.view().price,null);await a.rejects(l.act(buy));await l.inject(32.06,6);a.equal(l.view().price,32.06);a.equal(l.src.points.length,3);a.equal(l.view().finish,true);
 for(const str of ['1,3\n2,3','0,3\n0,5','0,-\n1,3','0,2\n5,NaN','0,20\n-1,3'])await a.rejects(fresh('custom',{text:str}));
});
test('B: teaching ticks are synthetic and CSV replay stays independent',async()=>{
 const lab=await fresh(null,{mode:'B'}),s=lab.src;
 a.match(lab.export(),/Disclaimer.*No investment advice/);
 a.equal(s.synthetic,true);a.equal(s.symbol,'SOXL');a.equal(s.points.length,25);
 a.match(s.name,/Synthetic replay/);a.match(s.hint,/Synthetic prices/);a.match(lab.export(),/Synthetic replay/);
 const start=Date.parse('2026-12-14T10:00:00-05:00');
 for(const [i,p] of s.points.entries()){
  a.equal(p.at,start+i*4000);a.equal(p.time,s.points[0].time+i*4000);
 }
 a.equal(s.points[1].price,30.01);
 const cross=s.points.findIndex(p=>p.price>30.10);
 a.ok(cross>0&&s.points.slice(cross+1).some(p=>p.price<29.80));
 const text='time,symbol,price\n2026-12-14T14:40:00Z,SOXS,20\n2026-12-14T14:40:07Z,SOXS,21';
 const csv=await fresh(null,{mode:'B',text});
 a.ok(!csv.src.synthetic);a.doesNotMatch(csv.src.name,/Synthetic replay/);a.doesNotMatch(csv.src.hint,/Synthetic prices/);
 a.equal(csv.view().symbol,'SOXS');a.equal(csv.view().count,2);a.equal(csv.view().price,20);
 await csv.advance();a.equal(csv.view().time,'09:40:07');a.equal(csv.view().price,21);
});
for(const speed of [1,5,10,30])test('B: built-in replay clock, speed x'+speed,async()=>{
 const l=await fresh(null,{mode:'B'});a.equal(l.view().price,30.00);a.equal(l.view().count,25);a.equal(l.view().time,'10:00:00');a.equal(l.rows.length,1);await l.progress(1000,speed);a.equal(l.index,l.src.points.filter(p=>p.time<=l.src.points[0].time+speed*1000).length-1);
 await finish(l);a.equal(l.view().price,30.12);a.equal(l.view().time,'10:01:36');
});
test('B: group samples by minute without peeking and repeat with a clean ledger',async()=>{
 const s=new Session(no);const setup={op:'setup',options:{mode:'B'}};
 await s.send(setup);await s.send({op:'act',body:buy});const part=(await s.send({op:'bar'})).view;
 a.equal(part.time,'10:00:56');a.equal(part.quantity,1);a.equal(part.index,14);a.equal(part.finish,false);
 const last=(await s.send({op:'bar'})).view;a.equal(last.finish,true);a.equal(last.price,30.12);
 const again=(await s.send(setup)).view;a.equal(again.index,0);a.equal(again.quantity,0);a.equal(again.records.length,0);a.match(s.lab.export(),/Shares 1/);s.close();
});
test('B: OHLC uses close only; high/low never imply a fill or a chase',async()=>{
 const text='time,open,high,low,close\n2026-12-14T14:30:00Z,30,40,20,30\n2026-12-14T14:31:00Z,30,45,20,35\n2026-12-14T14:32:00Z,35,39,20,34.5';
 const l=await fresh('',{mode:'B',symbol:'SOXS',text});a.equal(l.rows.length,1);a.equal(l.view().price,30);await a.rejects(l.act(buy));await l.act({action:'buy',quantity:1,limit:29});await l.advance();a.equal(l.rows.length,2);a.equal(l.view().price,35);a.equal(l.view().quantity,0);a.equal(l.view().barsOnly,true);a.equal(l.view().symbol,'SOXS');a.match(l.export(),/close only/);
});
test('B: reject wrong shape, bad time, bad symbol, inconsistent bars or multiple symbols',()=>{
 for(const text of ['time,price\n101,10\n102,11','time,price\n1797370497724,32\n1797370497724,33','time,symbol,price\n1797370497724,SOXL,12\n1797370497725,SOXS,20','time,open,high,low,close\n2026-12-14T14:30:00Z,30,25,20,30\n2026-12-14T14:31:00Z,30,45,20,35'])a.throws(()=>prepare({mode:'B',text}));
});
for(const phase of Object.keys(stamps))test('A: '+phase+' real ET label separate from private clock, no synthetic bars or historical fills',async()=>{
 let t=Date.parse(stamps[phase]);const l=new Lab(()=>t);await l.setup({mode:'A'});a.equal(l.view().price,null);await l.accept(quote(t,phase));a.equal(l.view().price,30);a.equal(l.view().bars.length,1);a.equal(l.view().quantity,0);if(phase==='OVERNIGHT')a.equal(l.view().time,'21:20:00');
 t+=5000;await l.act(buy);t+=3000;await l.accept({...quote(t,phase),tradeTime:t-4500});a.equal(l.view().quantity,0);
 t+=7000;await l.accept(quote(t,phase));a.equal(l.view().quantity,1);a.ok(l.view().trades.length===1);
 const csv=l.export('csv'),replay=await fresh('',{mode:'B',text:csv});a.equal(replay.view().count,3);a.equal(replay.view().symbol,'SOXL');t+=15500;a.equal(l.view().price,null);await a.rejects(l.act({action:'sell-all'}));
});
test('A: only current symbol and valid session; no closed minute fallback or stale trade',async()=>{
 let t=Date.parse(stamps.OVERNIGHT);const l=new Lab(()=>t);await l.setup({mode:'A'});await l.accept({...quote(t),price:null,tradeTime:null});a.equal(l.view().price,null);await a.rejects(l.act(buy));
 const q=quote(t);for(const o of [{symbol:'SOXS'},{phase:'RTH'},{observedAt:t+10},{rows:[{...q.rows[0],start:t}]}])a.throws(()=>normalizeQuote({...q,...o},'SOXL',t));
 t+=7000;await l.accept(quote(t));await l.act(buy);t+=8000;await l.accept({...quote(t),tradeTime:t-20000});a.equal(l.view().quantity,0);a.equal(l.view().price,null);t+=125000;await a.rejects(l.accept(quote(t)));a.equal(l.view().ended,true);
});
test('A: consent gate + no poll until confirmed + serialized polls + disconnect + stale callback isolation',async()=>{
 let t=Date.parse(stamps.OVERNIGHT),seen=0,polls=0,closed=0,resolve;
 const s=new Session(()=>{seen++;return {poll(){polls++;return new Promise(r=>resolve=r);},close(){closed++;}};},()=>t);
 const setup=(mode,consent)=>s.send({op:'setup',options:{mode},consent});
 await setup('B');await setup('C');a.equal((await setup('A')).ok,false);a.equal(seen,0);await setup('A','QUOTES_ONLY');await tick();a.equal(seen,1);a.equal(polls,1);t+=9000;await s.send({op:'view'});a.equal(polls,1);
 resolve(quote(t));await tick();a.equal(s.lab.view().price,30);await s.send({op:'view'});a.equal(polls,1);t+=7000;await s.send({op:'view'});a.equal(polls,2);
 await setup('B');a.equal(closed,1);resolve(quote(t));await tick();a.equal(s.lab.view().mode,'B');a.equal(s.lab.view().price,30.00);a.match(s.lab.export(),/Previous runs in this window/);s.close();
});
test('A: feed errors pause new submissions and three failures disconnect',async()=>{
 let t=Date.parse(stamps.OVERNIGHT),n=0,closed=0;
 const s=new Session(()=>({poll(){if(n++>0)throw Error('no quote');return quote(t);},close(){closed++;}}),()=>t);
 await s.send({op:'setup',options:{mode:'A'},consent:'QUOTES_ONLY'});await tick();a.ok(s.lab.view().usable);
 for(let i=0;i<3;i++){t+=8000;await s.send({op:'view'});await tick();a.equal(s.lab.view().enabled,false);a.equal(s.lab.view().usable,false);}
 a.equal(closed,1);a.ok(s.lab.view().ended);s.close();
});
test('IPC has no account/bind, environment, SDK, symbol override, foreign order or automatic restart route',async()=>{
 const s=new Session(no);await s.send({op:'setup',options:{mode:'C',id:'order'}});
 for(const body of [{...buy,environment:'REAL'},{action:'bind',accountId:'10001'},{action:'accounts'},{...buy,symbol:'SOXS'},{action:'cancel-order',clientId:'???'},{action:'place'},{action:'subscribe'}])a.equal((await s.send({op:'act',body})).ok,false);
 a.equal((await s.send({op:'act',body:buy})).ok,true);const reset=await s.send({op:'setup',options:{mode:'C',id:'order'}});a.equal(reset.view.quantity,0);a.deepEqual(reset.view.records,[]);a.equal(reset.view.rule,'');s.close();
});
test('no production trading APIs or localhost server in deployment modules',()=>{
 for(const dir of ['feed','ui','src'])for(const name of fs.readdirSync(path.join(__dirname,'..',dir))){if(!/\.(cjs|cs|py)$/.test(name))continue;
 const src=fs.readFileSync(path.join(__dirname,'..',dir,name),'utf8');a.doesNotMatch(src,/Open.*TradeContext|unlock_trade|place_order|modify_order|get_acc_list|order_list_query|TradingSysMoomooFull|gateway-client|createServer\(|878[23]|node:net|node:http|WebClient|HttpClient|TcpClient|\.listen\(/);
 if(dir==='src'&&name!=='quotes.cjs')a.doesNotMatch(src,/child_process|spawn\(|fetch\(/);
 }
 a.equal(lessons.length,18);
});
