"use strict";
/** Causal closed-bar research only. No broker fills, orders or capital allocation.
 * Stored OHLC is not proof of provider coverage. Sampled spread is a proxy only. */
const M15=900000,H1=3600000;
function validate(bars){
 if(!Array.isArray(bars))throw Error("INVALID_STORED_BARS");
 let last=-Infinity;
 for(const b of bars){
  if(!Number.isSafeInteger(b?.time)||b.time<=last||
    ![b.open,b.high,b.low,b.close].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>0)||
    b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close))throw Error("INVALID_STORED_BAR");
  last=b.time;
 }
}
function priorSpread(quotes,time,maxAge=900000){
 let lo=0,hi=quotes.length;
 while(lo<hi){const mid=(lo+hi)>>1;if(quotes[mid].time<=time)lo=mid+1;else hi=mid}
 const q=quotes[lo-1];
 return q&&q.time<=time&&time-q.time<=maxAge&&Number.isFinite(q.spread)&&q.spread>0?q.spread:null;
}
function simulate(bars,i,signal,quotes,end,maxHold=8){
 const p=bars[i],entryBar=bars[i+1];
 if(!entryBar||entryBar.time!==p.time+M15||entryBar.time+M15>end)return {status:"NO_CONTIGUOUS_ENTRY",resume:p.time+M15};
 const entry=entryBar.open,dist=signal.atr*signal.stop_atr;
 if(!(dist>0)||!(signal.reward_r>0)||![1,-1].includes(signal.side))throw Error("INVALID_RESEARCH_SIGNAL");
 const side=signal.side,stop=entry-side*dist,tp=entry+side*signal.reward_r*dist;
 let exit=null,exitBar=null,why=null,ambiguous=false;
 for(let j=i+1;j<=i+maxHold;j++){
  const b=bars[j];
  if(!b||b.time!==bars[j-1].time+M15||b.time+M15>end)
   return {status:"UNRESOLVED_PATH",resume:b?.time??end};
  const stopHit=side===1?b.low<=stop:b.high>=stop;
  const targetHit=side===1?b.high>=tp:b.low<=tp;
  if(stopHit){exit=side===1?Math.min(stop,b.open):Math.max(stop,b.open);why="STOP";ambiguous=targetHit;exitBar=b;break}
  if(targetHit){exit=tp;why="TARGET";exitBar=b;break}
  if(j===i+maxHold){exit=b.close;why="TIME";exitBar=b}
 }
 if(exit===null)return {status:"UNRESOLVED_PATH",resume:end};
 const grossR=side*(exit-entry)/dist;
 // The actual exit instant is unknown inside OHLC. Use only a preceding
 // quote as an explicitly labelled research proxy; not actual paid costs.
 const es=priorSpread(quotes,entryBar.time),xs=priorSpread(quotes,exitBar.time);
 return {status:"OHLC_SIMULATION",resume:exitBar.time+M15,grossR,
   spreadProxyR:es===null||xs===null?null:grossR-(es+xs)/2/dist,
   ambiguous,exit_reason:why};
}
function summary(trades,key){
 const rs=trades.map(x=>x[key]).filter(Number.isFinite);
 let running=0,peak=0,dd=0,gain=0,loss=0,wins=0;
 for(const r of rs){running+=r;peak=Math.max(peak,running);dd=Math.max(dd,peak-running);
  if(r>0){gain+=r;wins++}else loss-=r}
 const round=x=>Number(x.toFixed(3));
 return {n:rs.length,net_r:rs.length?round(running):null,expectancy_r:rs.length?round(running/rs.length):null,
  profit_factor:loss>0?round(gain/loss):null,winners:wins,max_closed_r_drawdown:rs.length?round(dd):null};
}
function replay(core,symbol,m,h,quotes,{start,end,priorities={}}={}){
 validate(m);validate(h);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end)throw Error("INVALID_REPLAY_RANGE");
 if(!Array.isArray(quotes)||quotes.some((q,i)=>!Number.isSafeInteger(q.time)||!(q.spread>0)||!Number.isFinite(q.spread)||i&&q.time<quotes[i-1].time))throw Error("INVALID_QUOTE_SERIES");
 const modes=["source_only","baseline"],stats=Object.fromEntries(modes.map(mode=>[mode,{
  signals:{},trades:[],busy:0,unresolved:0,missing_entry:0,resume:-Infinity
 }]));
 let hi=0,eligible=0,missing=0,barsInPeriod=0,overlap=0;
 for(let i=0;i<m.length;i++){
  const t=m[i].time+M15;if(t<start||t>end)continue;
  barsInPeriod++;
  while(hi<h.length&&h[hi].time+H1<=t)hi++;
  const mm=m.slice(Math.max(0,i-159),i+1),hh=h.slice(Math.max(0,hi-100),hi);
  if(mm.length<110||hh.length<90||t-(hh.at(-1).time+H1)>4*H1){missing++;continue}
  eligible++;let hits=0;
  for(const mode of modes){
   const sig=core.decide(symbol,mm,hh,t,mode,priorities);if(!sig)continue;
   hits++;const x=stats[mode];x.signals[sig.family]=(x.signals[sig.family]||0)+1;
   if(t<x.resume){x.busy++;continue}
   const trade=simulate(m,i,sig,quotes,end);
   x.resume=trade.resume;
   if(trade.status==="OHLC_SIMULATION")x.trades.push(trade);
   else if(trade.status==="UNRESOLVED_PATH")x.unresolved++;
   else x.missing_entry++;
  }
  if(hits===2)overlap++;
 }
 return {symbol,barsInPeriod,eligible,missing,overlap,execution_enabled:false,
  evidence:"STORED_OHLC_RESEARCH_ONLY",spread_evidence:"PRIOR_QUOTE_PROXY_NOT_BROKER_COST",
  modes:Object.fromEntries(modes.map(mode=>{const x=stats[mode];return [mode,{
    signals:x.signals,signals_while_simulated_position_open:x.busy,unresolved_paths:x.unresolved,
    missing_contiguous_entry:x.missing_entry,ambiguous_stop_first:x.trades.filter(t=>t.ambiguous).length,
    gross:summary(x.trades,"grossR"),spread_proxy_subset:summary(x.trades,"spreadProxyR")
  }]}))};
}
module.exports={replay,simulate,priorSpread,summary};
