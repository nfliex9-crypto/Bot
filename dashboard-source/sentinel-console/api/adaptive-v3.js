"use strict";
/** Protected, preview-only, on-demand DEMO research. No order/SQL writes. */
const crypto=require("node:crypto");
const {neon}=require("@neondatabase/serverless");
const {provider}=require("../worker/cloud-trader/provider.js");
const history=require("../worker/cloud-trader/adaptive-v3.js");
const market=require("../worker/cloud-trader/market-v3.js");
const core=require("../worker/cloud-trader/core.js");
const walk=require("../worker/cloud-trader/walk-forward-v3.js");
const SYMBOLS=new Set(["XAUUSD","BTCUSD","NAS100","EURUSD"]);
const FRAMES=new Set(["M1","M5","M15"]);
function reply(res,status,data){
 res.setHeader("Cache-Control","private, no-store, max-age=0");
 res.setHeader("X-Content-Type-Options","nosniff");
 res.setHeader("Cross-Origin-Resource-Policy","same-origin");
 return res.status(status).json({...data,execution_enabled:false,mode:"SHADOW_ONLY"});
}
function decrypt(cipher,key){
 if(!/^[a-f0-9]{64}$/i.test(key||""))throw Error("KEY_UNAVAILABLE");
 const parts=String(cipher||"").split(".");
 if(parts.length!==3)throw Error("CONFIG_INVALID");
 const [iv,tag,data]=parts.map(x=>Buffer.from(x,"base64"));
 const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),iv);d.setAuthTag(tag);
 return Buffer.concat([d.update(data),d.final()]).toString("utf8");
}
function allowed(req,env){
 return req.method==="GET"&&env.VERCEL_ENV==="preview"&&
 env.VERCEL_GIT_COMMIT_REF==="sentinel-adaptive-execution-v3"&&
 env.SENTINEL_VERCEL_SSO==="enabled"&&
 /^sentinel-mt5-console-[a-z0-9-]+\.vercel\.app$/.test(String(req.headers.host||"").toLowerCase());
}
async function readOnlyCandles(token,account,symbol,tf,hours){
 if(!/^[A-Za-z0-9_-]{3,128}$/.test(account)||!SYMBOLS.has(symbol)||!Object.hasOwn(history.CONFIG,tf)||!Number.isInteger(hours)||hours<1||hours>400)throw Error("INVALID_REQUEST");
 const url=new URL("https://api.tickerall.com/v1/accounts/"+account+"/candles");
 url.search=new URLSearchParams({symbol,timeframe:tf,hours:String(hours)}).toString();
 const response=await fetch(url,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw Error("HISTORY_HTTP_ERROR");
 return response.json();
}
async function handler(req,res){
 if(req.method!=="GET")return reply(res,405,{ok:false,error:"READ_ONLY"});
 if(!allowed(req,process.env))return reply(res,403,{ok:false,error:"PREVIEW_ONLY"});
 const symbol=req.query?.symbol,tf=req.query?.tf||"M15",run=req.query?.run||"probe";
 if(!SYMBOLS.has(symbol)||!FRAMES.has(tf)||!["probe","research"].includes(run))return reply(res,400,{ok:false,error:"INVALID_SYMBOL_OR_TIMEFRAME"});
 try{
  const sql=neon(process.env.DATABASE_URL);
  const [accounts,keys]=await Promise.all([
   sql`SELECT account_id FROM sentinel_cloud_trader_cycles WHERE account_id IS NOT NULL ORDER BY observed_at DESC LIMIT 1`,
   sql`SELECT cipher_value FROM sentinel_mt5_cloud_config WHERE config_key='tickerall_api_token' LIMIT 1`
  ]);
  if(accounts.length!==1||keys.length!==1)return reply(res,503,{ok:false,error:"DEMO_CONFIG_UNAVAILABLE"});
  const id=accounts[0].account_id,token=decrypt(keys[0].cipher_value,process.env.MT5_CLOUD_ENCRYPTION_KEY);
  const api=provider(token,{allowWrites:false,timeoutMs:8000});
  const account=await api.account(id);
  if(account?.id!==id||account.broker!=="mt5"||account.isDemo!==true||account.status!=="online"||account.account?.accountType!=="demo")return reply(res,409,{ok:false,error:"DEMO_ACCOUNT_NOT_VERIFIED"});
  const now=Date.now(),deadline=now+42000,contextTf=tf==="M15"?"H1":"M15";
  const read={candles:(a,s,t,h)=>readOnlyCandles(token,a,s,t,h)};
  if(run==="research"){
   const hours={M1:48,M5:120,M15:168}[tf],warm={M1:4,M5:16,M15:40}[tf];
   const higherHours=tf==="M15"?336:Math.max(168,hours+40);
   const [raw,rawContext]=await Promise.all([read.candles(id,symbol,tf,hours+warm),read.candles(id,symbol,contextTf,higherHours)]);
   const e=history.inspectBatch(raw,tf,now),h=history.inspectBatch(rawContext,contextTf,now);
   const meta={entry:{ok:e.ok,reason:e.reason,...e.meta},context:{ok:h.ok,reason:h.reason,...h.meta}};
   if(!e.ok||!h.ok)return reply(res,200,{ok:true,symbol,tf,run,as_of:new Date(now).toISOString(),status:"DATA_BLOCKED",...meta,promotion:"RESEARCH_ONLY"});
   const end=Math.floor(now/market.TF[tf])*market.TF[tf],start=end-hours*3600000;
   if(e.bars[0].time>start-warm*3600000+market.TF[tf]*2||h.bars[0].time>start-market.TF[contextTf]*60)
    return reply(res,200,{ok:true,symbol,tf,run,status:"REQUESTED_WINDOW_NOT_COVERED",...meta,requested_start:new Date(start).toISOString(),available_start:new Date(e.bars[0].time).toISOString(),promotion:"RESEARCH_ONLY"});
   const result=walk.evaluate(e.bars,h.bars,[],{tf,contextTf,start,end});
   return reply(res,200,{ok:true,symbol,tf,run,status:"RESEARCH_COMPLETE",...meta,result,promotion:"RESEARCH_ONLY",elapsed_ms:Date.now()-now});
  }
  const [entry,context,quote]=await Promise.all([
   history.loadHistory(read,id,symbol,tf,now,{deadline}),
   history.loadHistory(read,id,symbol,contextTf,now,{deadline}),
   api.quote(id,symbol).catch(()=>null)
  ]);
  const q=quote&&typeof quote.bid==="number"&&typeof quote.ask==="number"&&quote.bid>0&&quote.ask>quote.bid;
  const research=entry.ok&&context.ok?market.candidates(entry.bars,context.bars,tf,contextTf,now):{regime:"DATA_NOT_READY",signals:[]};
  const incumbent=tf==="M15"?history.evaluateShadow(core,symbol,entry,context,now):null;
  return reply(res,200,{ok:true,as_of:new Date(now).toISOString(),symbol,tf,context_tf:contextTf,
   entry:{ok:entry.ok,reason:entry.reason,attempts:entry.attempts},context:{ok:context.ok,reason:context.reason,attempts:context.attempts},
   quote_ready:Boolean(q),quote_timestamp_verified:false,regime:research.regime,higher_regime:research.higher_regime||null,
   candidate_families:research.signals.map(x=>x.family),incumbent_candidate_families:incumbent?.signals?.map(x=>x.family)||[],
   elapsed_ms:Date.now()-now,account_type:"DEMO",promotion:"RESEARCH_ONLY"});
 }catch(_){return reply(res,503,{ok:false,error:"READ_ONLY_PROBE_UNAVAILABLE"})}
}
module.exports=handler;
