'use strict';
const {Lab}=require('./lab.cjs');
const {lessons,must}=require('./sources.cjs');
const {openFeed}=require('./quotes.cjs');
const {exactFields}=require('../lib/policy.cjs');
const {createInterface}=require('node:readline');
// No HTTP, no TCP server, no token, no reused store: one request pipe per window.
class Session {
 constructor(feed=openFeed,now=Date.now){this.feed=feed;this.now=now;this.next=0;this.queue=Promise.resolve();this.busy=false;this.end=false;this.issues=0;}
 serial(fn){const run=this.queue.then(fn);this.queue=run.catch(()=>{});return run;}
 dispose(){this.live?.close();this.live=null;this.busy=false;}
 startPoll(){
  const {live,lab}=this;
  if(this.busy||!live||this.now()<this.next||this.end)return;
  this.busy=true;this.next=this.now()+6800;
  Promise.resolve().then(()=>live.poll()).then(q=>this.serial(async()=>{if(this.live!==live)return;await lab.accept(q);this.issues=0;}))
  .catch(err=>this.serial(async()=>{if(this.live!==live)return;this.issues++;await lab.suspend(err.message);if(this.issues>=3||lab.ended){lab.ended=true;lab.tip+=' · Feed stopped. Reset to continue.';this.dispose();}}))
  .finally(()=>{if(this.live===live){this.next=Math.max(this.next,this.now()+6500);this.busy=false;}});
 }
 send(o){return this.serial(async()=>{
  try{
   must(!this.end,'This window is closed.');let extra={};
   switch(o.op){
    case 'setup':{
     exactFields(o,['op','options','consent']);exactFields(o.options,['mode','id','cash','shares','model','symbol','text']);
     const lab=new Lab(this.now);await lab.setup(o.options);
     const isA=lab.src.mode==='A';
     if(isA)must(o.consent==='QUOTES_ONLY','Confirm before starting the OpenD quote feed.');
     const past=this.lab?.view();
     if(past?.ready){
      this.history??=[];this.history.unshift(`${past.name}  /  ${past.symbol}  /  ${past.time}  |  Cash ${past.cash} · Shares ${past.quantity} · Realized P&L ${past.realized} · Unrealized P&L ${past.pnl??'unknown'} · ${past.status}${past.pending?' · Open order':''}`);
      this.history=this.history.slice(0,10);
     }
     lab.history=this.history??[];
     this.dispose();this.lab=lab;this.issues=0;
     if(isA){this.live=this.feed(lab.sym,o.consent);this.startPoll();}
     extra.lessons=lessons.map(x=>[x.id,x.name]);break;
    }
    case 'view':this.startPoll();break;
    case 'disconnect':must(this.lab.src.mode==='A','No active quote feed.');this.dispose();this.lab.ended=true;await this.lab.suspend('Disconnected. This run is still available. Reset to reconnect.');break;
    case 'play':await this.lab.progress(o.ms,o.speed);break;
    case 'step':await this.lab.progress(0,1,true);break;
    case 'bar':{
     const lab=this.lab,points=lab.src.points;
     must(lab.src.mode!=='A','Live quotes cannot be stepped forward.');
     if(lab.src.barsOnly){await lab.progress(0,1,true);break;}
     const next=points[lab.index+1];if(!next)break;
     const until=(Math.floor(next.time/60000)+1)*60000;
     let n=0;lab.elapsed=0;
     while(points[lab.index+1]?.time<until&&n++<300)await lab.advance();
     if(points[lab.index+1]?.time<until)lab.tip='Processed 300 ticks. Click Next minute again to finish this minute.';
     break;
    }
    case 'act':await this.lab.act(o.body);break;
    case 'demo':await this.lab.demo();break;
    case 'inject':await this.lab.inject(o.price,o.seconds);break;
    case 'export':extra.content=this.lab.export(o.kind);break;
    default:throw Error('Unsupported action.');
   }
   return {ok:true,view:this.lab.view(),...extra};
  }catch(e){return {ok:false,error:String(e.message).slice(0,260),view:this.lab?.view()};}
 });}
 close(){this.end=true;this.dispose();}
}
if(require.main===module){
 const s=new Session();const input=createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false});
 process.stdout.on('error',()=>{s.close();process.exitCode=1;input.close();});
 (async()=>{try{for await(const line of input){
  let body;try{if(line.length>2100000)throw Error();body=JSON.parse(line);}catch{process.stdout.write('{"ok":false,"error":"Invalid input"}\n');continue;}
  const r=await s.send(body);process.stdout.write(JSON.stringify(r)+'\n');
 }}finally{s.close();}})();
}
module.exports={Session};
