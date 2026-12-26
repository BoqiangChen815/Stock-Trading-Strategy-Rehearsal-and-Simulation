'use strict';
const {update,below}=require('./trailing-close.cjs');
async function poll(io, verifyOnly = false) {
  const prior=io.trailing?.();
  if(!prior) return false;
  let frame,next,effective;
  try {
    frame=await io.bars();
    if(!io.active()) return false;
    if(frame.symbol!==io.symbol || frame.resolution!=='1' || Math.abs(io.now()-frame.observedAt)>=5000 || io.now()-(frame.rows?.at(-1)?.start??0)>600000) throw Error('没有新鲜的 1 分钟 K 线');

    const current=io.trailing(); effective=current;
    if(!current) return false;
    next=update(current,frame.rows,io.now());
    if(next.lastStart!==null && io.now()-(next.lastStart+60000)>600000) throw Error('已收盘 K 线超过 10 分钟未更新');
  } catch(error) {
    if(io.active()) { io.setTrailing({...io.trailing(),feedError:'止损不起作用'}); }
    if(io.active() && io.now()-(prior.warnedAt??0)>60000) { io.setTrailing({...io.trailing(),warnedAt:io.now()}); io.note?.({event:'warning',code:'TRAILING_FEED',message:`回撤止损不起作用：${error.message}`}); }
    return false;
  }
  if(effective.retrying && !below(next.lastClose,next.high,next.percent)) next.retrying=false;
  next.feedError=null;
  io.setTrailing(next);
  if(next.missedBreach) io.note?.({event:'warning',code:'TRAILING_MISSED',direct:true,message:`断线期间曾在 ${new Date(next.missedBreach.start+60000).toISOString()} 收盘 ${next.missedBreach.close} 跌破回撤线 ${next.missedBreach.level}，现已回到线上，未卖出，请确认`});
  if(next.incomplete && !prior.incomplete) io.note?.({event:'warning',code:'TRAILING_HISTORY',direct:true,message:'回撤止损历史窗口可能有缺失，最高点记录可能不完整'});
  if(verifyOnly) {
    const valid=below(next.lastClose,next.high,next.percent);
    if(!valid) io.note?.({event:'retryStopped',message:'最新收盘价回到回撤线上，停止重发，继续盯盘'});
    return valid;
  }
  const retry=effective.retrying && below(next.lastClose,next.high,next.percent);
  if(effective.retrying && !retry) io.note?.({event:'retryStopped',message:'收盘价回到回撤线上，停止重试，继续盯盘'});
  if(!next.triggered && !retry) return false;
  const signal={event:'trailing-stop',trigger:'trailing',symbol:io.symbol,t:frame.observedAt,observedAt:frame.observedAt,high:next.high,percent:next.percent,threshold:next.level,price:next.lastClose};
  try { await io.filled('sell',await io.send('sell',signal)); return true; }
  catch(error) { if(!error.notSent) throw error; io.setTrailing({...io.trailing(),retrying:true}); return false; }
}
async function watch(io) {
  await io.prepare('sell');
  while(io.active()) {
    if(io.upgrade?.()) return 'upgrade';
    if(io.floor?.()>0) {
      const q=await io.quote();
      if(!io.active()) break;
      if(io.upgrade?.()) return 'upgrade';
      const floor=io.floor?.();
      if(Number.isFinite(floor) && floor>0 && Number.isSafeInteger(q?.t) && io.now()-q.t>=0 && io.now()-q.t<=io.maxQuoteAge && Number.isFinite(q.price) && q.price>0 && q.price<floor) {
        try { await io.filled('sell',await io.send('sell',{trigger:'price',symbol:io.symbol,t:q.t,price:q.price,threshold:floor})); return 'done'; }
        catch(error) { if(!error.notSent) throw error; }
      }
    }
    if(await poll(io)) return 'done';
    await io.pause();
  }
  return 'expired-position-needs-attention';
}
module.exports=watch; module.exports.poll=poll;
