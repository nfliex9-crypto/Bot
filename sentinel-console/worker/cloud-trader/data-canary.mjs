import crypto from "node:crypto";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {provider}=require("./provider.js");
const {loadHistory,inspectBatch,CONFIG}=require("./adaptive-v3.js");
const {aggregateClosed}=require("./data-resilience.js");
// Single-purpose DEV canary. No broker POST route, order method, strategy
// promotion, production database connection or credential logging.
const TRIGGER="sentinel-v11-data-canary";
const START=Date.parse("2026-12-03T10:30:00Z");
const END=Date.parse("2026-12-03T11:00:00Z");
const symbols=["XAUUSD","NAS100"];
async function sql(query){
 if(query!=="SELECT cipher_value FROM sentinel_mt5_cloud_config WHERE config_key='tickerall_api_token' LIMIT 1")throw Error("DB_READ_NOT_ALLOWED");
 const conn=process.env.DATABASE_URL,u=new URL(conn);
 if(!u.hostname.endsWith(".neon.tech"))throw Error("DB_HOST_NOT_ALLOWED");
 const r=await fetch("https://"+u.hostname+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":conn,"Neon-Raw-Text-Output":"true","Neon-Array-Mode":"false"},body:JSON.stringify({query,params:[]}),redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error("DB_READ_FAILED");const rows=(await r.json()).rows;
 if(!Array.isArray(rows)||rows.length!==1)throw Error("CONFIG_UNAVAILABLE");return rows[0].cipher_value;
}
function decrypt(cipher){
 const key=process.env.MT5_CLOUD_ENCRYPTION_KEY;
 if(!/^[a-f0-9]{64}$/i.test(key||""))throw Error("KEY_UNAVAILABLE");
 const [iv,tag,data]=String(cipher).split(".").map(x=>Buffer.from(x,"base64"));
 const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),iv);d.setAuthTag(tag);
 return Buffer.concat([d.update(data),d.final()]).toString("utf8");
}
export function parity(direct,derived,period,now){
 const byTime=new Map(derived.map(b=>[b.timestamp,b]));
 const matched=direct.filter(b=>byTime.has(b.time)).slice(-20);
 const diffs=matched.flatMap(b=>["open","high","low","close"].map(k=>Math.abs(b[k]-byTime.get(b.time)[k])/b[k]*10000));
 return {matched:matched.length,latest_overlap_age_ms:matched.length?now-matched.at(-1).time-period:null,max_ohlc_diff_bps:diffs.length?Math.max(...diffs):null,execution_enabled:false};
}
async function run(){
 const token=decrypt(await sql("SELECT cipher_value FROM sentinel_mt5_cloud_config WHERE config_key='tickerall_api_token' LIMIT 1"));
 // Enforce GET even if provider code is later changed.
 const getOnly=async(url,opt)=>{if(opt?.method!=="GET"||new URL(url).origin!=="https://api.tickerall.com")throw Error("BROKER_READ_ONLY");return fetch(url,opt)};
 const read=provider(token,{fetcher:getOnly,allowWrites:false});
 const raw=await read.accounts(),accounts=Array.isArray(raw)?raw:raw?.accounts;
 const matches=(Array.isArray(accounts)?accounts:[]).filter(a=>a?.broker==="mt5"&&a.isDemo===true&&a.hot===true&&/fusion/i.test(String(a.server||"")));
 if(matches.length!==1)throw Error("UNIQUE_FUSION_DEMO_REQUIRED");
 const id=matches[0].id,account=await read.account(id);
 if(account?.id!==id||account.broker!=="mt5"||account.isDemo!==true||account.status!=="online"||account.account?.accountType!=="demo")throw Error("DEMO_NOT_VERIFIED");
 const catalog=await read.symbols(id),names=Array.isArray(catalog)?catalog:catalog?.symbols;
 const selected=symbols.filter(s=>Array.isArray(names)&&names.filter(n=>n===s).length===1);
 const results=[];
 for(const symbol of selected){
  const now=Date.now(),deadline=now+80000;
  const [m5,m15]=await Promise.all([loadHistory(read,id,symbol,"M5",now,{deadline}),loadHistory(read,id,symbol,"M15",now,{deadline})]);
  const row={symbol,M5:{ok:m5.ok,reason:m5.reason,provenance:m5.provenance??"DIRECT",attempts:m5.attempts},M15:{ok:m15.ok,reason:m15.reason,provenance:m15.provenance??"DIRECT",attempts:m15.attempts}};
  if(m5.ok&&!m5.provenance&&m15.ok&&!m15.provenance){
   const candles=aggregateClosed(m5.bars,CONFIG.M5.period,CONFIG.M15.period,now);
   row.parity_M15=parity(m15.bars,candles,CONFIG.M15.period,now);
  }
  results.push(row);
 }
 return {status:results.length?"OBSERVED":"NO_EXACT_SYMBOLS",results,execution_enabled:false,orders_sent:0};
}
export default {async fetch(req){
 const marker=req.headers.get("x-neon-trigger-invocation-id");
 if(req.method!=="POST"||!marker)return new Response("Not authorized",{status:401});
 let body;try{body=await req.json()}catch(_){return new Response("Invalid trigger",{status:400})}
 const scheduled=Date.parse(body?.data?.scheduled_at);
 if(body?.trigger?.name!==TRIGGER||body?.invocation_id!==marker||!Number.isFinite(scheduled)||scheduled<START||scheduled>=END||Math.abs(Date.now()-scheduled)>300000)return new Response("Not authorized",{status:401});
 let result;try{result=await run()}catch(e){const code=String(e?.message||"");result={status:"BLOCKED",reason:/^(DB_READ_FAILED|DB_HOST_NOT_ALLOWED|CONFIG_UNAVAILABLE|KEY_UNAVAILABLE|UNIQUE_FUSION_DEMO_REQUIRED|DEMO_NOT_VERIFIED)$/.test(code)?code:"CANARY_READ_FAILED",execution_enabled:false,orders_sent:0}}
 console.log(JSON.stringify({event:"SENTINEL_V11_DATA_CANARY",...result}));
 return Response.json(result);
}};
