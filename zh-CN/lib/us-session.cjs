'use strict';
// Clock and reviewed NYSE calendar are only exclusion gates. A local clock
// cannot affirm the session of an instrument: require OpenD evidence as well.
const MIN = 60000, DAY = 1440 * MIN;
const et = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function etParts(t) { return Object.fromEntries(et.formatToParts(t).map(v => [v.type, v.value])); }
const holidays = {
  2026:'0101 0119 0216 0403 0525 0619 0703 0907 1126 1225',
  2027:'0101 0118 0215 0326 0531 0618 0705 0906 1125 1224',
  2028:'0117 0221 0414 0529 0619 0704 0904 1123 1225',
};
const early = new Set(['20261127','20261224','20271126','20280703','20281124']);
function session(at) {
  const {year,month,day,weekday,hour,minute} = etParts(at);
  const date=year+month+day, m=Number(hour)*60+Number(minute);
  const closed=!holidays[year] || ['Sat','Sun'].includes(weekday) || holidays[year].includes(month+day);
  const end=closed?0:early.has(date)?780:960;
  return {date,m,end,rth:m>=570 && m<end};
}
function windowAt(at) {
  const s=session(at);
  // No open session straddles a US DST change (Sunday morning). Determine the
  // overnight trading date from the *following* morning, including Sunday eve.
  const startOfDay=Math.floor(at/MIN)*MIN - s.m*MIN;
  let phase='CLOSED', from=0, until=0;
  if(s.m>=1200 && session(at+8*60*MIN).end) {phase='OVERNIGHT'; from=1200; until=1680;}
  else if(s.m<240 && s.end) {phase='OVERNIGHT'; from=-240; until=240;}
  else if(s.end && s.m>=240 && s.m<570) {phase='PRE'; from=240; until=570;}
  else if(s.rth) {phase='RTH'; from=570; until=s.end;}
  else if(s.end && s.m>=s.end && s.m<1200) {phase='POST'; from=s.end; until=1200;}
  return {phase,startsAt:from?startOfDay+from*MIN:null,endsAt:until?startOfDay+until*MIN:null,
    manual:s.end===960 && (phase==='PRE'||phase==='POST')};
}
function phaseAt(at){return windowAt(at).phase;}
function manualPhase(at){const w=windowAt(at);return w.manual?w.phase:null;}
// Find the bell by examining local noon. Counting back 24 hours from e.g.
// midnight across DST changes can otherwise miss the correct trading day.
function lastBell(at) {
  const s=session(at), noon=Math.floor(at/MIN)*MIN + (720-s.m)*MIN;
  for(let i=0;i<=5;i++) {
    const t=noon-i*DAY, d=session(t), bell=t+(d.end-d.m)*MIN;
    if(d.end && bell<=at)return bell;
  }
  return null;
}
module.exports={session,etParts,phaseAt,manualPhase,windowAt,lastBell};
