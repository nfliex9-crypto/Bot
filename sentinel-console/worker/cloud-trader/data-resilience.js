"use strict";
// Closed broker bars only. Never infer spread or fill missing minutes.
function aggregateClosed(bars,sourcePeriod,targetPeriod,now){
 if(!Number.isSafeInteger(sourcePeriod)||!Number.isSafeInteger(targetPeriod)||sourcePeriod<=0||targetPeriod<=sourcePeriod||targetPeriod%sourcePeriod||!Number.isSafeInteger(now)||!Array.isArray(bars))throw Error("INVALID_AGGREGATION_CONTEXT");
 const count=targetPeriod/sourcePeriod,groups=new Map();let previous=-Infinity;
 for(const b of bars){
  if(!b||!Number.isSafeInteger(b.time)||b.time%sourcePeriod||b.time<=previous||b.time+sourcePeriod>now||![b.open,b.high,b.low,b.close].every(Number.isFinite)||b.low<=0||b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close))throw Error("INVALID_SOURCE_BAR");
  previous=b.time;const t=Math.floor(b.time/targetPeriod)*targetPeriod;
  if(t+targetPeriod>now)continue;
  if(!groups.has(t))groups.set(t,[]);groups.get(t).push(b);
 }
 const result=[];
 for(const [t,g] of groups){
  if(g.length!==count||g.some((b,i)=>b.time!==t+i*sourcePeriod))continue;
  result.push({timestamp:t,open:g[0].open,high:Math.max(...g.map(b=>b.high)),low:Math.min(...g.map(b=>b.low)),close:g.at(-1).close,spread:null});
 }
 return result;
}
function compareClosed(broker,external,period,now){
 if(!Array.isArray(broker)||!Array.isArray(external)||!Number.isSafeInteger(period)||period<=0||!Number.isSafeInteger(now))throw Error("INVALID_COMPARE_CONTEXT");
 const good=b=>b&&Number.isSafeInteger(b.time)&&b.time%period===0&&b.time+period<=now&&Number.isFinite(b.close)&&b.close>0;
 if(broker.some(b=>!good(b))||external.some(b=>!good(b)))return {status:"INVALID_DATA",execution_enabled:false};
 const m=new Map(external.map(b=>[b.time,b.close]));
 if(m.size!==external.length||new Set(broker.map(b=>b.time)).size!==broker.length)return {status:"DUPLICATE_DATA",execution_enabled:false};
 const b=broker.filter(x=>m.has(x.time)).slice(-20);
 const diff=b.map(x=>Math.abs(x.close-m.get(x.time))/x.close*1e4);
 return {status:b.length>=10&&now-b.at(-1).time-period<=period?"MATCHED_RESEARCH_ONLY":"INSUFFICIENT_FRESH_OVERLAP",matched:b.length,latest_overlap:b.at(-1)?.time??null,mean_absolute_bps:diff.length?diff.reduce((a,x)=>a+x,0)/diff.length:null,max_absolute_bps:diff.length?Math.max(...diff):null,execution_enabled:false};
}
module.exports={aggregateClosed,compareClosed};
