"use strict";
// Independent market data is research-only. Never pass these bars to order sizing,
// broker validation or order generation. Explicit, same-instrument mapping only.
const {compareClosed}=require("./data-resilience.js");
const PERIOD={M5:300000,M15:900000,H1:3600000};
const PAIRS=new Set(["XAUUSD","XAGUSD","GBPUSD","USDJPY","AUDUSD","USDCAD","USDCHF","EURGBP"]);
function normalize(rows,tf,now){
 const p=PERIOD[tf];if(!p||!Array.isArray(rows)||!Number.isSafeInteger(now))throw Error("INVALID_EXTERNAL_CONTEXT");
 const result=[];const seen=new Set();
 for(const x of rows){
  const t=x.time;if(!Number.isSafeInteger(t)||t%p||t>now||seen.has(t))throw Error("INVALID_EXTERNAL_TIMESTAMP");
  seen.add(t);if(t+p>now)continue;
  const raw=[x.open,x.high,x.low,x.close];
  if(raw.some(v=>v==null||typeof v==="boolean"||typeof v==="string"&&!v.trim()))throw Error("INVALID_EXTERNAL_OHLC");
  const [open,high,low,close]=raw.map(Number);
  if(![open,high,low,close].every(Number.isFinite)||low<=0||high<Math.max(open,close)||low>Math.min(open,close))throw Error("INVALID_EXTERNAL_OHLC");
  result.push({time:t,open,high,low,close,spread:null});
 }
 return result.sort((a,b)=>a.time-b.time);
}
async function request(fetcher,url,headers,timeoutMs){
 const r=await fetcher(url,{method:"GET",headers,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(timeoutMs)});
 if(!r.ok)throw Error("EXTERNAL_HTTP_"+r.status);
 return r.json();
}
async function readExternal(symbol,tf,{fetcher=fetch,now=Date.now(),env=process.env,timeoutMs=5000}={}){
 if(!PERIOD[tf]||!PAIRS.has(symbol))return {status:"UNMAPPED_INSTRUMENT",feeds:[],execution_enabled:false};
 const pair=symbol.slice(0,3),quote=symbol.slice(3);
 const plans=[];
 if(env.OANDA_PRACTICE_TOKEN)plans.push(["OANDA_PRACTICE",async()=>{
  const u=new URL("https://api-fxpractice.oanda.com/v3/instruments/"+pair+"_"+quote+"/candles");
  u.search=new URLSearchParams({granularity:tf,count:"120",price:"M",smooth:"false"});
  const data=await request(fetcher,u.toString(),{Authorization:"Bearer "+env.OANDA_PRACTICE_TOKEN,Accept:"application/json"},timeoutMs);
  if(data.instrument!==pair+"_"+quote||data.granularity!==tf||!Array.isArray(data.candles))throw Error("EXTERNAL_IDENTITY_MISMATCH");
  return normalize(data.candles.filter(x=>x.complete===true).map(x=>({time:Date.parse(x.time),open:x.mid?.o,high:x.mid?.h,low:x.mid?.l,close:x.mid?.c})),tf,now);
 }]);
 const twelveKey=env.TWELVE_DATA_API_KEY||env.TWELVEDATA_API_KEY;
 if(twelveKey)plans.push(["TWELVE_DATA",async()=>{
  const u=new URL("https://api.twelvedata.com/time_series");
  const interval={M5:"5min",M15:"15min",H1:"1h"}[tf];
  u.search=new URLSearchParams({symbol:pair+"/"+quote,interval,outputsize:"120",timezone:"UTC"});
  const data=await request(fetcher,u.toString(),{Accept:"application/json",Authorization:"apikey "+twelveKey},timeoutMs);
  if(data.status==="error"||data.meta?.symbol!==pair+"/"+quote||data.meta?.interval!==interval||!Array.isArray(data.values))throw Error("EXTERNAL_IDENTITY_MISMATCH");
  return normalize(data.values.map(x=>({time:typeof x.datetime==="string"&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(x.datetime)?Date.parse(x.datetime.replace(" ","T")+"Z"):NaN,open:x.open,high:x.high,low:x.low,close:x.close})),tf,now);
 }]);
 const feeds=await Promise.all(plans.map(async([provider,load])=>{
  try{const bars=await load();return {provider,status:bars.length>=10&&now-bars.at(-1).time-PERIOD[tf]<=PERIOD[tf]?"READY_RESEARCH_ONLY":"STALE_OR_INSUFFICIENT",bars}}
  catch(_){return {provider,status:"UNAVAILABLE",bars:[]}}
 }));
 return {status:plans.length?"RESEARCH_ONLY":"NO_EXTERNAL_CREDENTIALS",feeds,execution_enabled:false};
}
async function crossCheck(symbol,tf,broker,options={}){
 const now=options.now??Date.now();const ext=await readExternal(symbol,tf,{...options,now});
 return {status:ext.status,execution_enabled:false,feeds:ext.feeds.map(x=>({provider:x.provider,status:x.status,bars:x.bars.length,comparison:x.status==="READY_RESEARCH_ONLY"?compareClosed(broker,x.bars,PERIOD[tf],now):null}))};
}
// Keep external OHLC in its own existing provider-keyed research table.
// No writes to broker candles, strategies, authorizations, or order tables.
async function refreshExternalResearch(sql,symbol,tf,broker,options={}){
 const now=options.now??Date.now();
 const ext=await readExternal(symbol,tf,{...options,now});
 const feeds=[];
 for(const x of ext.feeds){
  const report={provider:x.provider,status:x.status,bars:x.bars.length,stored:false,comparison:x.status==="READY_RESEARCH_ONLY"?compareClosed(broker,x.bars,PERIOD[tf],now):null};
  if(x.status==="READY_RESEARCH_ONLY"){
   const payload=JSON.stringify(x.bars.map(b=>({t:new Date(b.time).toISOString(),o:b.open,h:b.high,l:b.low,c:b.close})));
   try{
    await sql`INSERT INTO sentinel_autonomy_public_candles
     (provider,symbol,timeframe,bar_time,open,high,low,close)
     SELECT ${x.provider},${symbol},${tf},r.t,r.o,r.h,r.l,r.c
     FROM jsonb_to_recordset(${payload}::jsonb) AS r(t timestamptz,o numeric,h numeric,l numeric,c numeric)
     ON CONFLICT(provider,symbol,timeframe,bar_time) DO UPDATE SET open=EXCLUDED.open,high=EXCLUDED.high,low=EXCLUDED.low,close=EXCLUDED.close,fetched_at=NOW()`;
    report.stored=true;
   }catch(_){report.status="RESEARCH_STORAGE_FAILED"}
  }
  feeds.push(report);
 }
 return {status:ext.status,symbol,timeframe:tf,feeds,execution_enabled:false};
}
module.exports={normalize,readExternal,crossCheck,refreshExternalResearch};
