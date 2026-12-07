import crypto from "node:crypto";
import {CONFIG,expectedWeekend,inspectPage,cacheRows} from "./phase-a-history.mjs";
import stream from "./broker-ticks.cjs";
import { archiveStorage, collectMinute, SAMPLE_NAME } from "./meta-minute-archive.mjs";
const MIN=60000, NAME="sentinel-learning-minute", clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const priority=["XAUUSD","EURUSD"], rotating=["GBPUSD","AUDUSD","USDCAD","USDCHF","USDJPY","EURGBP","XAGUSD","NAS100","US500","US30","GER40"];
const iso=t=>new Date(t).toISOString();
const finite=x=>typeof x==="number"&&Number.isFinite(x);
export function selectMarkets(names,slot,pending=[]){
 const exact=s=>Array.isArray(names)&&names.filter(n=>n===s).length===1;
 const others=rotating.filter(exact), offset=others.length?Math.floor(slot/(30*MIN))%others.length:0;
 const followup=pending.find(symbol=>others.includes(symbol));
 const rotated=others[offset];
 return [...new Set([...priority.filter(exact),...[followup,rotated].filter(Boolean)])];
}
export function normalize(raw,slot){
 if(!raw||raw.coverage!=="complete"||raw.truncated===true||(raw.timeBasis&&!/^utc$/i.test(raw.timeBasis))||!Array.isArray(raw.candles)||raw.candles.length>40)return [];
 const out=[];let last=-Infinity;
 for(const x of raw.candles){
  const time=typeof x.timestamp==="number"?(x.timestamp<1e11?x.timestamp*1000:x.timestamp):Date.parse(x.timestamp??x.time);
  if(!Number.isSafeInteger(time)||time%MIN||time<=last||time>slot)return [];
  last=time;
  const [o,h,l,c]=[x.open,x.high,x.low,x.close].map(v=>typeof v==="number"||typeof v==="string"&&v.trim()?Number(v):NaN);
  if(![o,h,l,c].every(finite)||l<=0||h<Math.max(o,c)||l>Math.min(o,c))return [];
  if(time+MIN<=slot)out.push({time,o,h,l,c,tickVolume:finite(x.tickVolume)&&x.tickVolume>=0?x.tickVolume:null});
 }
 if(out.length<3||slot-out.at(-1).time-MIN>MIN)return [];
 return out;
}
function initial(){return {weights:[0,0,0,0],n:0,correct:0,brier:0,last:0,pending:null};}
function restore(v){
 if(!v||!Array.isArray(v.weights)||v.weights.length!==4||!v.weights.every(x=>finite(x)&&Math.abs(x)<=8)||!Number.isSafeInteger(v.n)||v.n<0||!Number.isSafeInteger(v.correct)||v.correct<0||v.correct>v.n||!finite(v.brier)||v.brier<0||v.brier>v.n||!Number.isSafeInteger(v.last)||v.last<0)return initial();
 const p=v.pending;
 const pending=p&&p.time===v.last&&finite(p.close)&&p.close>0&&finite(p.prob)&&p.prob>=0&&p.prob<=1&&Array.isArray(p.f)&&p.f.length===4&&p.f.every(finite)?p:null;
 return {...v,weights:[...v.weights],pending};
}
export function learn(rawState,bars){
 const model=restore(rawState),observations=[];
 for(let i=2;i<bars.length;i++){
  const b=bars[i],a=bars[i-1],prev=bars[i-2];
  if(b.time<=model.last)continue;
  if(b.time-a.time!==MIN||a.time-prev.time!==MIN){model.pending=null;continue;}
  const scale=Math.max((b.h-b.l+a.h-a.l+prev.h-prev.l)/3,b.c*1e-7);
  const f=[1,clamp((b.c-b.o)/scale,-3,3),clamp((b.c-prev.c)/scale,-3,3),clamp((2*b.c-b.h-b.l)/scale,-3,3)];
  let evaluated=false;
  const p=model.pending;
  if(p&&b.time===p.time+MIN&&b.c!==p.close){
   const y=Number(b.c>p.close),err=y-p.prob,rate=.05/Math.sqrt(1+model.n/250);
   model.n++;model.correct+=Number((p.prob>=.5)===Boolean(y));model.brier+=err*err;
   model.weights=model.weights.map((w,j)=>clamp(w+rate*(err*p.f[j]-.001*w),-8,8));evaluated=true;
  }
  const prob=1/(1+Math.exp(-clamp(f.reduce((s,x,j)=>s+x*model.weights[j],0),-12,12)));
  model.last=b.time;model.pending={time:b.time,close:b.c,f,prob};
  observations.push({minute:iso(b.time),open:b.o,high:b.h,low:b.l,close:b.c,tick_volume:b.tickVolume,prediction_up:prob,evaluated,samples:model.n,brier:model.n?model.brier/model.n:null,accuracy:model.n?model.correct/model.n:null,source:"TICKERALL_METAQUOTES_DEMO_M1",execution_enabled:false});
 }
 return {model,observations};
}
export function compareM5(m1,m5,slot){
 const by=new Map(m1.map(b=>[b.time,b])),reports=[];
 for(const b of m5){if(b.time%(5*MIN)||b.time+5*MIN>slot)continue;
  const g=Array.from({length:5},(_,i)=>by.get(b.time+i*MIN));if(g.some(x=>!x))continue;
  const a={o:g[0].o,h:Math.max(...g.map(x=>x.h)),l:Math.min(...g.map(x=>x.l)),c:g.at(-1).c};
  const max_bps=Math.max(...["o","h","l","c"].map(k=>Math.abs(a[k]-b[k])/b[k]*10000));
  reports.push({minute:iso(b.time),max_bps,within_0_1bps:max_bps<=.1});
 }return reports;
}
function normalizeM5(raw,slot){
 if(raw?.coverage!=="complete"||raw.truncated===true||raw.timeBasis&&!/^utc$/i.test(raw.timeBasis)||!Array.isArray(raw.candles)||raw.candles.length>20)return [];
 const bars=[];let last=-Infinity;
 for(const x of raw.candles){const time=typeof x.timestamp==="number"?(x.timestamp<1e11?x.timestamp*1000:x.timestamp):Date.parse(x.timestamp??x.time),[o,h,l,c]=[x.open,x.high,x.low,x.close].map(v=>typeof v==="number"||typeof v==="string"&&v.trim()?Number(v):NaN);
 if(!Number.isSafeInteger(time)||time%(5*MIN)||time<=last||time+5*MIN>slot||![o,h,l,c].every(finite)||l<=0||h<Math.max(o,c)||l>Math.min(o,c))return [];last=time;bars.push({time,o,h,l,c});}return bars;
}
async function sql(q,params=[]){
 const conn=process.env.STREAM_DATABASE_URL,u=new URL(conn);
 if(!u.hostname.endsWith(".neon.tech")||decodeURIComponent(u.username)!=="sentinel_stream_worker")throw Error("ISOLATED_ROLE_REQUIRED");
 const r=await fetch("https://"+u.hostname+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":conn,"Neon-Raw-Text-Output":"false","Neon-Array-Mode":"false"},body:JSON.stringify({query:q,params}),redirect:"error",signal:AbortSignal.timeout(6000)});
 if(!r.ok)throw Error("DB_UNAVAILABLE");const data=await r.json();if(!Array.isArray(data.rows))throw Error("DB_INVALID");return data.rows;
}
function decrypt(cipher){const key=process.env.MT5_CLOUD_ENCRYPTION_KEY;if(!/^[a-f0-9]{64}$/i.test(key||""))throw Error("KEY_UNAVAILABLE");const [iv,tag,body]=String(cipher).split(".").map(x=>Buffer.from(x,"base64"));const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),iv);d.setAuthTag(tag);return Buffer.concat([d.update(body),d.final()]).toString("utf8");}
async function broker(token,path,params){
 if(!/^\/v1\/accounts(?:\/[A-Za-z0-9_-]{3,128}(?:\/symbols(?:\/[A-Za-z0-9._#-]{2,24}\/(?:quote|spec))?|\/candles)?)?$/.test(path))throw Error("READ_PATH_BLOCKED");
 const u=new URL("https://api.tickerall.com"+path);if(params)u.search=new URLSearchParams(params);
 const r=await fetch(u,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});
 if(r.status===429)throw Error("RATE_LIMITED");if(!r.ok)throw Error("BROKER_READ_FAILED");
 return r.json();
}

async function sample(slot){
 const id=process.env.SENTINEL_SAMPLE_ACCOUNT_ID;
 if(!/^[A-Za-z0-9_-]{3,128}$/.test(id??""))throw Error("PINNED_DEMO_REQUIRED");
 const token=decrypt(process.env.SENTINEL_SAMPLE_PROVIDER_CIPHER),path="/v1/accounts/"+id;
 const storage=archiveStorage();
 return collectMinute({slot,storage,normalize,learn,
  async readAccount(){
   const a=await broker(token,path);
   return {verified:a?.id===id&&a.broker==="mt5"&&a.isDemo===true&&a.status==="online"&&
     a.server==="MetaQuotes-Demo"&&a.account?.accountType==="demo",at:Date.now(),
    currency:a.account?.currency,equity:a.account?.equity};
  },
  readBars:s=>broker(token,path+"/candles",{symbol:s,timeframe:"M1",from:iso(slot-8*MIN),to:iso(slot-1)}),
  readQuotes:markets=>stream.streamProbeV2(token,id,markets,{budgetMs:3500})
 });
}

export function contractAudit(spec,quote,currency){
 const n=x=>typeof x==="number"||typeof x==="string"&&x.trim()?Number(x):NaN;
 const bid=n(quote?.bid),ask=n(quote?.ask);
 const quoteReady=Number.isFinite(bid)&&Number.isFinite(ask)&&bid>0&&ask>bid;
 const [tick,value,min,max,step,point,stop]=[spec?.tickSize,spec?.tickValueAccount,spec?.volumeMin,spec?.volumeMax,spec?.volumeStep,spec?.point,spec?.stopLevel].map(n);
 let status="BROKER_CONTRACT_UNVERIFIED";
 if(spec?.specSource==="broker"&&[tick,value,min,max,step,point,stop].every(Number.isFinite)&&[tick,value,min,max,step,point].every(x=>x>0)&&max>=min&&stop>=0&&Number.isInteger(spec?.digits)&&spec.digits>=0&&spec.digits<=10){
 status=/^[A-Z]{3}$/.test(currency||"")&&spec.tickValueCurrency?.code===currency&&["wire","override"].includes(spec.tickValueCurrency?.source)?"BROKER_CONTRACT_VERIFIED":"ACCOUNT_CURRENCY_TICK_VALUE_UNVERIFIED";
 }
 return {status,quote_ready:quoteReady,spread_bps:quoteReady?(ask-bid)/((bid+ask)/2)*10000:null,account_currency:/^[A-Z]{3}$/.test(currency||"")?currency:null,tick_size:Number.isFinite(tick)?tick:null,tick_value_account:Number.isFinite(value)?value:null,volume_min:Number.isFinite(min)?min:null,volume_step:Number.isFinite(step)?step:null,stop_level:Number.isFinite(stop)?stop:null,quote_timestamp_verified:false,execution_enabled:false};
}
async function auditMarket(token,id,symbol,currency,slot){
 const [quote,spec]=await Promise.all([broker(token,"/v1/accounts/"+id+"/symbols/"+symbol+"/quote"),broker(token,"/v1/accounts/"+id+"/symbols/"+symbol+"/spec")]);
 const result=contractAudit(spec?.spec,quote,currency);
 if(priority.includes(symbol)){
  const proof=await stream.streamProbeV2(token,id,[symbol],{budgetMs:3500});
  const tick=proof.ticks[symbol];
  result.stream_status=proof.status;
  result.quote_timestamp_verified=Boolean(tick?.broker_clock_verified&&proof.transport.rejected===0&&Date.now()-tick.source_at<=10000);
  if(result.quote_timestamp_verified){
   result.broker_quote_at=iso(tick.source_at);
   result.spread_bps=(tick.ask-tick.bid)/((tick.ask+tick.bid)/2)*10000;
  }
 }
 await sql("INSERT INTO sentinel_stream.meta_contract_audit(symbol,observed_at,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING",[symbol,iso(slot),JSON.stringify(result)]);
 return result;
}

// Keep the existing research-only MTF cache current using actual closed broker pages.
export async function collectHigherPage(query,read,account,symbol,timeframe,slot,clock=Date.now){
 const period=CONFIG[timeframe].period,end=Math.floor(slot/period)*period;
 const count=Math.max(1,30*MIN/period),from=end-count*period;
 const [known]=await query("SELECT count(*)::int AS n FROM sentinel_stream.meta_higher_bars WHERE symbol=$1 AND timeframe=$2 AND bar_time>=$3 AND bar_time<$4",[symbol,timeframe,iso(from),iso(end)]);
 if(known?.n===count)return {timeframe,status:"RESEARCH_CACHE_CURRENT",stored:0};
 const page=inspectPage(await read(symbol,timeframe,from,end-1),timeframe,from,end,slot);
 if(!page.ok)return {timeframe,status:page.reason,stored:0};
 const rows=cacheRows(symbol,timeframe,page,clock());
 const written=await query("INSERT INTO sentinel_stream.meta_research_higher_cache(account_id,symbol,timeframe,bar_time,open,high,low,close,fetched_at) SELECT a.provider_id,x.symbol,x.timeframe,x.bar_time,x.open,x.high,x.low,x.close,x.fetched_at FROM jsonb_to_recordset($1::jsonb) AS x(symbol text,timeframe text,bar_time timestamptz,open numeric,high numeric,low numeric,close numeric,fetched_at timestamptz) JOIN sentinel_stream.meta_account_binding a ON a.id=1 AND a.server='MetaQuotes-Demo' AND a.provider_id=$2 ON CONFLICT(account_id,symbol,timeframe,bar_time) DO NOTHING RETURNING bar_time",[JSON.stringify(rows),account]);
 return {timeframe,status:"RESEARCH_PAGE_VERIFIED",stored:written.length};
}
async function run(slot){
 const slotIso=iso(slot);
 const claim=await sql("INSERT INTO sentinel_stream.meta_m1_cycles(slot,status) VALUES($1,'RUNNING') ON CONFLICT DO NOTHING RETURNING slot",[slotIso]);
 if(!claim.length)return {status:"DUPLICATE",execution_enabled:false};
 let report={status:"BLOCKED",rows:[],execution_enabled:false,orders_sent:0};
 try{
  const c=await sql("SELECT cipher_value FROM sentinel_stream.provider_config WHERE id=1");if(c.length!==1)throw Error("CONFIG_UNAVAILABLE");
  const binding=await sql("SELECT provider_id FROM sentinel_stream.meta_account_binding WHERE id=1 AND server='MetaQuotes-Demo'"); if(binding.length!==1)throw Error("META_BINDING_REQUIRED");
  const token=decrypt(c[0].cipher_value),r=await broker(token,"/v1/accounts"),arr=Array.isArray(r)?r:r?.accounts;
  const demos=(Array.isArray(arr)?arr:[]).filter(a=>a?.broker==="mt5"&&a.isDemo===true&&a.hot===true&&a.server==="MetaQuotes-Demo"&&a.id===binding[0].provider_id&&a.blocked!==true);
  if(demos.length!==1)throw Error("UNIQUE_DEMO_REQUIRED");const id=demos[0].id;
  const accountRead=broker(token,"/v1/accounts/"+id).then(account=>({account,observedAt:Date.now()}));
  const [{account:a,observedAt},cat]=await Promise.all([accountRead,broker(token,"/v1/accounts/"+id+"/symbols")]);
  if(a?.id!==id||a.broker!=="mt5"||a.isDemo!==true||a.status!=="online"||a.account?.accountType!=="demo"||a.server!=="MetaQuotes-Demo")throw Error("DEMO_NOT_VERIFIED");
  const catalog=Array.isArray(cat)?cat:cat?.symbols; if(!Array.isArray(catalog))throw Error("CATALOG_INVALID");
  const pending=await sql("SELECT symbol FROM (SELECT symbol,entry_at AS due FROM sentinel_stream.meta_lab_trials WHERE status='PENDING' AND entry_at>=$1::timestamptz-interval '60 minutes' AND entry_at<$1 UNION ALL SELECT symbol,target AS due FROM sentinel_stream.meta_forecasts WHERE status='PENDING' AND target>=$1::timestamptz-interval '60 minutes' AND target<$1) x GROUP BY symbol ORDER BY min(due),symbol LIMIT 16",[slotIso]);
  const symbols=selectMarkets(catalog,slot,pending.map(x=>x.symbol)); const approved=[...priority,...rotating]; const listed=catalog.filter(x=>typeof x==="string"&&approved.some(s=>x.toUpperCase()===s||x.toUpperCase().startsWith(s+"."))).slice(0,40);
  const states=await sql("SELECT symbol,model FROM sentinel_stream.meta_m1_state WHERE symbol=ANY($1::text[])",["{"+symbols.join(",")+"}"]);
  const models=Object.fromEntries(states.map(x=>[x.symbol,typeof x.model==="string"?JSON.parse(x.model):x.model]));
  const results=await Promise.all(symbols.map(async symbol=>{
   try{
    const payload=await broker(token,"/v1/accounts/"+id+"/candles",{symbol,timeframe:"M1",from:iso(slot-38*MIN),to:iso(slot-1)});
    const bars=normalize(payload,slot);if(!bars.length)return {symbol,status:"NO_FRESH_COMPLETE_M1"};
    const r=learn(models[symbol],bars);
    if(r.observations.length){
     await sql("WITH s AS (INSERT INTO sentinel_stream.meta_m1_state(symbol,bar_time,model) VALUES($1,$2,$3::jsonb) ON CONFLICT(symbol) DO UPDATE SET bar_time=EXCLUDED.bar_time,model=EXCLUDED.model WHERE sentinel_stream.meta_m1_state.bar_time<EXCLUDED.bar_time RETURNING symbol) INSERT INTO sentinel_stream.meta_m1_observations(symbol,minute,payload) SELECT s.symbol,(j->>'minute')::timestamptz,j FROM s CROSS JOIN jsonb_array_elements($4::jsonb) j ON CONFLICT DO NOTHING",[symbol,iso(r.model.last),JSON.stringify(r.model),JSON.stringify(r.observations)]);
    }
    // Record a real-time forecast of the next closed bar, never a backfilled prediction.
    // The target minute has already begun by a few seconds: this is forecast scoring, NOT a trade fill.
    const pending=r.model.pending,issued=Date.now();
    let prospective=false;
    if(pending?.time===slot-MIN&&issued>=slot&&issued-slot<=10000){
     const payload={p:pending.prob,reference:pending.close,target:slot,source_bar:pending.time,issued,horizon:"NEXT_CLOSE_NOT_TRADABLE_AT_OPEN",execution_enabled:false};
     try{const ins=await sql("INSERT INTO sentinel_stream.meta_forecasts(symbol,issued,target,payload) SELECT $1,$2,$3,$4::jsonb WHERE now()<$3::timestamptz+interval '10 seconds' ON CONFLICT DO NOTHING RETURNING symbol",[symbol,iso(issued),iso(slot),JSON.stringify(payload)]);prospective=ins.length===1;}catch(_){}
    }
    let parity_status=null;
    if(priority.includes(symbol)&&new Date(slot).getUTCMinutes()%15===0){
     try{
      const end=Math.floor(slot/(5*MIN))*5*MIN,raw=await broker(token,"/v1/accounts/"+id+"/candles",{symbol,timeframe:"M5",from:iso(end-60*MIN),to:iso(end-1)});
      const cached=await sql("SELECT minute,payload FROM sentinel_stream.meta_m1_observations WHERE symbol=$1 AND minute>=$2 AND minute<$3 ORDER BY minute",[symbol,iso(end-60*MIN),iso(end)]);
      const observed=cached.map(x=>{const p=typeof x.payload==="string"?JSON.parse(x.payload):x.payload;return {time:Date.parse(x.minute),o:p.open,h:p.high,l:p.low,c:p.close}}).filter(x=>[x.o,x.h,x.l,x.c].every(v=>finite(v)&&v>0));
      const evidence=compareM5(observed,normalizeM5(raw,end),end);
      if(evidence.length)await sql("INSERT INTO sentinel_stream.meta_m5_parity(symbol,minute,max_bps,within_tolerance,observed_at) SELECT $1,x.minute,x.max_bps,x.within_0_1bps,now() FROM jsonb_to_recordset($2::jsonb) AS x(minute timestamptz,max_bps float,within_0_1bps boolean) ON CONFLICT(symbol,minute) DO NOTHING",[symbol,JSON.stringify(evidence)]);
      parity_status={matched:evidence.length,within_tolerance:evidence.filter(x=>x.within_0_1bps).length,execution_enabled:false};
     }catch(_){parity_status={status:"PARITY_UNAVAILABLE",execution_enabled:false};}
    }
    let contract=null;try{const prior=await sql("SELECT observed_at FROM sentinel_stream.meta_contract_audit WHERE symbol=$1 AND observed_at>now()-interval '60 minutes' ORDER BY observed_at DESC LIMIT 1",[symbol]);if(!prior.length)contract=await auditMarket(token,id,symbol,a.account?.currency,slot);}catch(_){contract={status:"CONTRACT_READ_FAILED",execution_enabled:false};}
    return {symbol,status:"M1_READY",contract,closed_bars:bars.length,new_bars:r.observations.length,samples:r.model.n,latest_bar:iso(bars.at(-1).time),age_ms:slot-bars.at(-1).time-MIN,prospective,parity:parity_status};
   }catch(e){return {symbol,status:e?.message==="RATE_LIMITED"?"RATE_LIMITED":"READ_OR_STORAGE_FAILED"}}
  }));
  const marketReader=(symbol,timeframe,from,to)=>broker(token,"/v1/accounts/"+id+"/candles",{symbol,timeframe,from:iso(from),to:iso(to)});
  const higher=await Promise.all(results.filter(x=>priority.includes(x.symbol)).map(async x=>({
   symbol:x.symbol,pages:await Promise.all(["M5","M15","H1"].map(async timeframe=>{
    try{return await collectHigherPage(sql,marketReader,id,x.symbol,timeframe,slot);}
    catch{return {timeframe,status:"HIGHER_TIMEFRAME_READ_OR_STORAGE_FAILED",stored:0};}
   }))
  })));
  const boundary=observedAt%86400000<5*MIN&&a.account.currency==="EUR"&&finite(a.account.equity)&&a.account.equity>0
   ?{server:"MetaQuotes-Demo",currency:"EUR",equity:a.account.equity,observed_at:iso(observedAt),source:"PINNED_TICKERALL_ACCOUNT",execution_enabled:false}:null;
  report={status:results.some(x=>x.status==="M1_READY")?"LEARNING_ACTIVE":expectedWeekend(slot)||"DATA_BLOCKED",
   rows:results,higher_timeframes:higher,boundary_equity:boundary,catalog_size:catalog.length,forex_catalog:listed,server:"MetaQuotes-Demo",
   execution_enabled:false,orders_sent:0};
 }catch(e){report.reason=/^[A-Z_]{1,60}$/.test(e?.message)?e.message:"RESEARCH_FAILED";}
 await sql("UPDATE sentinel_stream.meta_m1_cycles SET status=$2,payload=$3::jsonb,finished_at=now() WHERE slot=$1",[slotIso,report.status,JSON.stringify(report)]);
 // Limit storage without touching other services' data.
 if(new Date(slot).getUTCMinutes()===0)await sql("DELETE FROM sentinel_stream.meta_m1_cycles WHERE slot<now()-interval '7 days'").catch(()=>[]);
 if(new Date(slot).getUTCMinutes()===0)await sql("DELETE FROM sentinel_stream.meta_m1_observations WHERE minute<now()-interval '7 days'").catch(()=>[]);
 if(new Date(slot).getUTCMinutes()===0)await sql("DELETE FROM sentinel_stream.meta_m5_parity WHERE minute<now()-interval '30 days'").catch(()=>[]);
 return report;
}
export default {async fetch(req){
 const marker=req.headers.get("x-neon-trigger-invocation-id");
 if(req.method!=="POST"||!marker)return new Response("Not authorized",{status:401});
 let body;try{body=await req.json()}catch(_){return new Response("Bad request",{status:400})}
 const slot=Date.parse(body?.data?.scheduled_at);
 const sampling=new URL(req.url).pathname==="/sample";
 if(body?.version!==1||body?.invocation_id!==marker||body?.trigger?.name!==(sampling?SAMPLE_NAME:NAME)||body?.trigger?.type!=="schedule"||!Number.isSafeInteger(slot)||slot%MIN||Date.now()-slot<0||Date.now()-slot>45000)return new Response("Not authorized",{status:401});
 try{const r=await (sampling?sample(slot):run(slot));console.log(JSON.stringify({event:sampling?"SENTINEL_META_M1_ARCHIVE":"SENTINEL_META_M1_LEARNING",slot:iso(slot),...r}));return Response.json(r)}
 catch(_){console.log(JSON.stringify({event:"SENTINEL_META_M1_LEARNING_ERROR",execution_enabled:false}));return Response.json({status:"ERROR",execution_enabled:false},{status:503})}
}};
