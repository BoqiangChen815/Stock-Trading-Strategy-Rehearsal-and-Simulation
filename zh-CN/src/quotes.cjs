'use strict';
// A single dedicated quote-only pipe. No inherited TradingSys settings or ports.
const path=require('node:path');
const {spawn}=require('node:child_process');
const {symbol}=require('../lib/policy.cjs');
const {must}=require('./sources.cjs');
function openFeed(code,permission){
 must(permission==='QUOTES_ONLY','需明确允许本次行情采样');symbol(code);
 const env={};for(const key of ['SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','ProgramData','PATH'])if(process.env[key])env[key]=process.env[key];
 const python=path.resolve(env.LOCALAPPDATA,'TradingSys','opend-venv','Scripts','python.exe');
 const child=spawn(python,['-I','-B',path.resolve(__dirname,'../feed/read_quotes.py'),code],{env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 let closed=false,partial='',pending=null;
 function done(error,row){if(pending){const {resolve,reject,timer}=pending;pending=null;clearTimeout(timer);if(error)reject(Error(error));else resolve(row);}}
 function close(){if(closed)return;closed=true;done('本次行情采样已断开');child.stdin.end();if(child.exitCode===null&&child.pid){const id=setTimeout(()=>{if(child.exitCode===null)child.kill();},2000);id.unref();child.once('exit',()=>clearTimeout(id));}}
 function fail(){done('采集器未就绪，请确认已安装行情依赖，重置后再试。');close();}
 for(const obj of [child,child.stdin,child.stdout])obj.on('error',fail);child.once('exit',fail);
 child.stdout.setEncoding('ascii');child.stdout.on('data',b=>{
  if(closed)return;partial+=b;if(!pending||partial.length>120000)return fail();
  if(!partial.includes('\n'))return;
  try{const rec=JSON.parse(partial);partial='';if(rec?.ok===true)done(null,rec);else done(typeof rec?.error==='string'?rec.error:'采样无效');}catch{fail();}
 });
 return {poll(){must(!closed&&!pending,'行情采样已停止或仍在进行');return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{done('读取行情超时，请检查 OpenD 后重置');close();},18000);
  pending={resolve,reject,timer};child.stdin.write('poll\n');
 });},close};
}
module.exports={openFeed};
