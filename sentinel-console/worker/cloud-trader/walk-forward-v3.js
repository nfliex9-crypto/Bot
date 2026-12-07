"use strict";
/** Fixed chronological research split; no broker writes or self-promotion. */
const market=require("./market-v3.js");
const {summary,priorSpread}=require("./replay-v3.js");
const FAMILIES=["trend_pullback","donchian_breakout","range_sweep_reclaim"];
const HOLD={M1:30,M5:12,M15:8};
function validate(rows,tf){
 if(!Array.isArray(rows)||!market.TF[tf])throw Error("INVALID_DATASET");
 let prev=-Infinity;
 for(const b of rows){if(!Number.isSafeInteger(b?.time)||b.time<=prev||![b.open,b.high,b.low,b.close].every(x=>typeof x==="number"&&Number.isFinite(x)&&x>0)||b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close))throw Error("INVALID_BAR");prev=b.time;}
}
function spreadBefore(bars,i,quotes,time,period){
 // A bar's spread is used only after that bar has closed. Quotes are
 // observed at/before the requested time, not future exit data.
 const q=priorSpread(quotes,time,period);
 if(q!==null)return q;
 const b=bars[i-1];
 return b&&b.time+period===time&&typeof b.spread==="number"&&Number.isFinite(b.spread)&&b.spread>0?b.spread:null;
}
function simulate(bars,i,sig,tf,quotes,segmentEnd){
 const period=market.TF[tf],entry=bars[i+1],dist=sig.atr*sig.stop_atr;
 if(!(dist>0)||!(sig.reward_r>0)||![1,-1].includes(sig.side))throw Error("INVALID_SIGNAL");
 if(!entry||entry.time!==bars[i].time+period||entry.time+period>segmentEnd)return {status:"NO_ENTRY",resume:bars[i].time+period};
 const stop=entry.open-sig.side*dist,target=entry.open+sig.side*sig.reward_r*dist;
 for(let j=i+1;j<=i+HOLD[tf];j++){
  const b=bars[j];
  if(!b||b.time!==bars[j-1].time+period||b.time+period>segmentEnd)return {status:"UNRESOLVED",resume:b?.time??segmentEnd};
  const sh=sig.side===1?b.low<=stop:b.high>=stop,th=sig.side===1?b.high>=target:b.low<=target;
  if(sh||th||j===i+HOLD[tf]){
   const price=sh?(sig.side===1?Math.min(stop,b.open):Math.max(stop,b.open)):th?target:b.close;
   const grossR=sig.side*(price-entry.open)/dist;
   const a=spreadBefore(bars,i+1,quotes,entry.time,period),z=spreadBefore(bars,j,quotes,b.time,period);
   const cost=a===null||z===null?null:(a+z)/(2*dist);
   return {status:"RESOLVED",resume:b.time+period,side:sig.side,grossR,proxyR:cost===null?null:grossR-cost,stressR:cost===null?null:grossR-1.5*cost,ambiguous:sh&&th,regime:sig.regime};
  }
 }
 throw Error("INVALID_HOLD");
}
function evaluate(bars,context,quotes,{tf,contextTf,start,end}){
 validate(bars,tf);validate(context,contextTf);
 if(!HOLD[tf]||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end||!Array.isArray(quotes)||quotes.some((q,i)=>!Number.isSafeInteger(q.time)||!(q.spread>0)||!Number.isFinite(q.spread)||i&&q.time<quotes[i-1].time))throw Error("INVALID_RESEARCH_RANGE");
 const p=market.TF[tf],cp=market.TF[contextTf],cut1=start+Math.floor((end-start)*.6),cut2=start+Math.floor((end-start)*.8);
 const names=["train","validation","holdout"],ends=[cut1,cut2,end];
 const slots=Object.fromEntries(FAMILIES.map(f=>[f,names.map(()=>({signals:0,busy:0,unresolved:0,missing:0,resume:-Infinity,trades:[],regimes:{}}))]));
 let hi=0,eligible=0,skipped=0;
 for(let i=0;i<bars.length;i++){
  const t=bars[i].time+p;if(t<start||t>=end)continue;
  while(hi<context.length&&context[hi].time+cp<=t)hi++;
  const b=bars.slice(Math.max(0,i-119),i+1),h=context.slice(Math.max(0,hi-120),hi);
  if(!market.valid(b,tf,t)||!market.valid(h,contextTf,t)){skipped++;continue}
  eligible++;
  const x=market.candidates(b,h,tf,contextTf,t),s=t<cut1?0:t<cut2?1:2;
  for(const signal of x.signals){
   const z=slots[signal.family][s];z.signals++;z.regimes[signal.regime]=(z.regimes[signal.regime]||0)+1;
   if(t<z.resume){z.busy++;continue}
   const trade=simulate(bars,i,signal,tf,quotes,ends[s]);z.resume=trade.resume;
   if(trade.status==="RESOLVED")z.trades.push(trade);else if(trade.status==="UNRESOLVED")z.unresolved++;else z.missing++;
  }
 }
 const families=Object.fromEntries(FAMILIES.map(f=>[f,Object.fromEntries(names.map((name,i)=>{const x=slots[f][i];return [name,{signals:x.signals,busy:x.busy,unresolved:x.unresolved,missing:x.missing,regimes:x.regimes,gross:summary(x.trades,"grossR"),proxy:summary(x.trades,"proxyR"),stress:summary(x.trades,"stressR"),directions:{
  long:summary(x.trades.filter(t=>t.side===1),"grossR"),
  short:summary(x.trades.filter(t=>t.side===-1),"grossR")
 }}]}))]));
 return {tf,contextTf,eligible,skipped,period:{start:new Date(start).toISOString(),train_end:new Date(cut1).toISOString(),validation_end:new Date(cut2).toISOString(),end:new Date(end).toISOString()},families,costs:"OBSERVED_SPREAD_PROXY_ONLY_COMMISSION_SLIPPAGE_UNVERIFIED",selection:"FIXED_RULES_NO_HOLDOUT_OPTIMIZATION",execution_enabled:false,auto_promotion:false};
}
module.exports={evaluate,simulate,spreadBefore};
