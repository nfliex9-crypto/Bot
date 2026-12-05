"use strict";
/** Adaptive Execution V3: shadow-only history diagnostics and independent
 * candidate evaluation. No provider writes, position sizing or order API.
 * Candle request sizes are HOURS, not numbers of bars. */
const {aggregateClosed}=require("./data-resilience.js");
const CONFIG=Object.freeze({
 M1:Object.freeze({period:60000,min:110,maxAge:120000,base:12,expand:24,compact:12}),
 M5:Object.freeze({period:300000,min:110,maxAge:600000,base:16,expand:36,compact:12}),
 M15:Object.freeze({period:900000,min:110,maxAge:16*60000,base:40,expand:72,compact:36}),
 H1:Object.freeze({period:3600000,min:90,maxAge:4*3600000,base:100,expand:168,compact:96})
});
function timestamp(value){
 if(typeof value==="number")return value<1e11?value*1000:value;
 return typeof value==="string"&&value.trim()?Date.parse(value):NaN;
}
function inspectBatch(payload,tf,now){
 const cfg=CONFIG[tf];
 if(!cfg||!Number.isSafeInteger(now))throw Error("INVALID_HISTORY_CONTEXT");
 const input=Array.isArray(payload?.candles)?payload.candles:[];
 const meta={coverage:typeof payload?.coverage==="string"?payload.coverage.slice(0,40):"unknown",
  truncated:payload?.truncated===true,stop_reason:typeof payload?.stopReason==="string"?payload.stopReason.replace(/[^A-Za-z0-9 _.-]/g,"").slice(0,80):null,
  received:input.length,closed:0,open_excluded:0,last_closed_age_ms:null,gaps:0,spread_verified_rows:0};
 let prev=-Infinity;
 const bars=[];
 const fail=reason=>({ok:false,reason,meta,bars:[]});
 if(!Array.isArray(payload?.candles))return fail("MALFORMED_HISTORY");
 if(payload.timeBasis&&payload.timeBasis!=="utc"&&payload.timeBasis!=="UTC")return fail("NON_UTC_HISTORY");
 if(input.length>10000)return fail("OVERSIZED_HISTORY");
 for(const b of input){
  const t=timestamp(b?.timestamp??b?.time);
  const fields=[b?.open,b?.high,b?.low,b?.close];
  if(!Number.isSafeInteger(t)||t<Date.UTC(1990,0,1)||t>now||t<=prev||
     fields.some(x=>x===null||x===undefined||typeof x==="boolean"||typeof x==="string"&&!x.trim()))return fail("INVALID_OR_NONMONOTONIC_BARS");
  const [open,high,low,close]=fields.map(Number);
  if(![open,high,low,close].every(Number.isFinite)||low<=0||high<Math.max(open,close)||low>Math.min(open,close))return fail("INVALID_OHLC");
  prev=t;
  if(t+cfg.period>now){meta.open_excluded++;continue}
  const spread=typeof b.spread==="number"&&Number.isFinite(b.spread)&&b.spread>0?b.spread:null;
  if(spread!==null)meta.spread_verified_rows++;
  bars.push({time:t,open,high,low,close,spread});
 }
 meta.closed=bars.length;
 if(bars.length){meta.last_closed_age_ms=now-bars.at(-1).time-cfg.period;
  const window=bars.slice(-cfg.min);
  meta.gaps=window.slice(1).filter((b,i)=>b.time-window[i].time!==cfg.period).length;
 }
 if(meta.truncated||meta.coverage!=="complete")return fail("HISTORY_NOT_COMPLETE");
 if(bars.length<cfg.min)return fail("INSUFFICIENT_CLOSED_BARS");
 if(meta.last_closed_age_ms>cfg.maxAge)return fail("STALE_CLOSED_BARS");
 return {ok:true,reason:"HISTORY_READY",meta,bars};
}
async function loadHistory(read,account,symbol,tf,now,{allowRetry=true,deadline=Infinity,clock=Date.now}={}){
 const cfg=CONFIG[tf];if(!cfg)throw Error("INVALID_TIMEFRAME");
 const attempts=[];
 async function one(hours){
  let x;
  try{x=inspectBatch(await read.candles(account,symbol,tf,hours),tf,now)}
  catch(_){x={ok:false,reason:"HISTORY_REQUEST_FAILED",meta:{},bars:[]}}
  attempts.push({hours,reason:x.reason,...x.meta});
  return x;
 }
 if(clock()+25000>deadline)return {ok:false,reason:"HISTORY_BUDGET_EXHAUSTED",meta:{},bars:[],attempts};
 let result=await one(cfg.base);
 if(!result.ok&&allowRetry&&clock()+25000<=deadline){
  // Never synthesize missing bars or relax coverage/freshness checks.
  const next=result.reason==="INSUFFICIENT_CLOSED_BARS"?cfg.expand:
    ["HISTORY_NOT_COMPLETE","STALE_CLOSED_BARS","HISTORY_REQUEST_FAILED"].includes(result.reason)?cfg.compact:null;
  if(next!==null){
   // Anchor recovery to the decision snapshot and ask for an exact range.
   // Legacy/mocked providers still use their bounded look-back API.
   if(typeof read.candlesRange==="function"&&result.reason!=="INSUFFICIENT_CLOSED_BARS"){
    const to=Math.floor(now/cfg.period)*cfg.period-1,from=to+1-next*3600000;
    let x;
    try{x=inspectBatch(await read.candlesRange(account,symbol,tf,from,to),tf,now)}
    catch(_){x={ok:false,reason:"HISTORY_REQUEST_FAILED",meta:{},bars:[]}}
    attempts.push({hours:next,request_mode:"EXACT_UTC_RANGE",reason:x.reason,...x.meta});
    // Fresh range recovery is kept in research until its live parity is checked.
    result=x.ok?{...x,provenance:"BROKER_RANGE_RECOVERY"}:x;
   }else result=await one(next);
  }
 }
 // Derived bars remain from the SAME broker and require complete, fresh source coverage.
 if(!result.ok&&allowRetry&&["M5","M15"].includes(tf)&&clock()+25000<=deadline){
  const sourceTf=tf==="M5"?"M1":"M5", sourcePeriod=CONFIG[sourceTf].period;
  const hours=tf==="M5"?12:36;
  try{
   const source=inspectBatch(await read.candles(account,symbol,sourceTf,hours),sourceTf,now);
   if(source.ok){
    const candles=aggregateClosed(source.bars,sourcePeriod,cfg.period,now);
    const derived=inspectBatch({candles,coverage:"complete",truncated:false,timeBasis:"UTC"},tf,now);
    attempts.push({hours,source_timeframe:sourceTf,provenance:"BROKER_AGGREGATED",reason:derived.reason,...derived.meta});
    if(derived.ok)result={...derived,provenance:"BROKER_AGGREGATED_"+sourceTf};
   }else attempts.push({hours,source_timeframe:sourceTf,reason:source.reason,...source.meta});
  }catch(_){attempts.push({hours,source_timeframe:sourceTf,reason:"BROKER_AGGREGATION_FAILED"})}
 }
 return {...result,attempts};
}
function evaluateShadow(core,symbol,m15,h1,now,priorities={}){
 if(!m15?.ok||!h1?.ok)return {mode:"SHADOW_ONLY",execution_enabled:false,
  reason:"HISTORY_NOT_READY",signals:[]};
 const signals=[];
 for(const mode of ["source_only","baseline"]){
  const x=core.decide(symbol,m15.bars,h1.bars,now,mode,priorities);
  if(x)signals.push({mode,family:x.family,side:x.side,bar_time:x.bar_time,
    evidence:mode==="source_only"?"SOURCE_OHLC_HYPOTHESIS":"BASELINE_OHLC_HYPOTHESIS"});
 }
 return {mode:"SHADOW_ONLY",execution_enabled:false,
  reason:signals.length?"SHADOW_CANDIDATES":"NO_CANDIDATE",signals};
}
module.exports={CONFIG,inspectBatch,loadHistory,evaluateShadow};
