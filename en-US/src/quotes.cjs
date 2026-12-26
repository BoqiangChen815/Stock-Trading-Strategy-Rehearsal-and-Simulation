'use strict';
// A single dedicated quote-only pipe. No inherited TradingSys settings or ports.
const path=require('node:path');
const {spawn}=require('node:child_process');
const {symbol}=require('../lib/policy.cjs');
const {must}=require('./sources.cjs');
function openFeed(code,permission){
 must(permission==='QUOTES_ONLY','Confirm access to live quotes for this run.');symbol(code);
 const env={};for(const key of ['SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','ProgramData','PATH'])if(process.env[key])env[key]=process.env[key];
 const python=path.resolve(env.LOCALAPPDATA,'TradingSys','opend-venv','Scripts','python.exe');
 const child=spawn(python,['-I','-B',path.resolve(__dirname,'../feed/read_quotes.py'),code],{env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 let closed=false,partial='',pending=null;
 function done(error,row){if(pending){const {resolve,reject,timer}=pending;pending=null;clearTimeout(timer);if(error)reject(Error(error));else resolve(row);}}
 function close(){if(closed)return;closed=true;done('Quote feed disconnected.');child.stdin.end();if(child.exitCode===null&&child.pid){const id=setTimeout(()=>{if(child.exitCode===null)child.kill();},2000);id.unref();child.once('exit',()=>clearTimeout(id));}}
 function fail(){done('Quote feed unavailable. Check the local dependencies, then reset and try again.');close();}
 for(const obj of [child,child.stdin,child.stdout])obj.on('error',fail);child.once('exit',fail);
 child.stdout.setEncoding('ascii');child.stdout.on('data',b=>{
  if(closed)return;partial+=b;if(!pending||partial.length>120000)return fail();
  if(!partial.includes('\n'))return;
  try{const rec=JSON.parse(partial);partial='';if(rec?.ok===true)done(null,rec);else done(typeof rec?.error==='string'?rec.error:'Invalid quote sample.');}catch{fail();}
 });
 return {poll(){must(!closed&&!pending,'Quote feed stopped or a request is still in progress.');return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{done('Quote request timed out. Check OpenD and reset.');close();},18000);
  pending={resolve,reject,timer};child.stdin.write('poll\n');
 });},close};
}
module.exports={openFeed};
