// LSE Data v3 read-only research adapter. No broker/order imports.
const BASE="https://download.londonstrategicedge.com";
const SOURCE="LONDON_STRATEGIC_EDGE_V3";
const PERIOD={"1m":60000,"5m":300000,"15m":900000,"1h":3600000};
export const MARKETS=Object.freeze([
 {symbol:"XAUUSD",market:"commodities",q:"XAU",aliases:["XAUUSD"]},
 {symbol:"EURUSD",market:"forex",q:"EUR_USD",aliases:["EURUSD"]},
 {symbol:"GBPUSD",market:"forex",q:"GBP_USD",aliases:["GBPUSD"]},
 {symbol:"USDJPY",market:"forex",q:"USD_JPY",aliases:["USDJPY"]},
 {symbol:"US500_REFERENCE",market:"indices",q:"SPX",aliases:["SPXIDX","SPX"]},
 {symbol:"NAS100_REFERENCE",market:"indices",q:"NDX",aliases:["NDXIDX","NDX"]}
]);
const code=x=>String(x??"").toUpperCase().replace(/[^A-Z0-9]/g,"");
const numeric=x=>typeof x==="number"?x:typeof x==="string"&&x.trim()?Number(x):NaN;
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const unavailable=reason=>({source:SOURCE,status:reason,execution_enabled:false});
export function createLseClient({key,fetcher=fetch,clock=Date.now,maxCalls=16,minIntervalMs=1100,requestTimeoutMs=6000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let calls=0,last=-Infinity,stopped=false;
 return {async get(route,params={}){
 if(typeof key!=="string"||!key.trim())throw Error("LSE_KEY_MISSING");
 if(!["usage","pairs","preview"].includes(route))throw Error("LSE_ROUTE_NOT_ALLOWED");
 if(stopped||calls>=maxCalls)throw Error("LSE_BUDGET_EXHAUSTED");
 const delay=minIntervalMs-(clock()-last);if(delay>0)await sleep(delay);
 calls++;last=clock();
 const url=new URL("/v3/"+route,BASE);
 url.search=new URLSearchParams(params);
 let r;try{r=await fetcher(url.toString(),{method:"GET",headers:{"X-API-Key":key,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(requestTimeoutMs)});}catch{stopped=true;throw Error("LSE_NETWORK_ERROR");}
 if(!r.ok){if([401,403,429].includes(r.status))stopped=true;throw Error("LSE_HTTP_"+(integer(r.status)?r.status:0));}
 const raw=await r.text();if(raw.length>1000000)throw Error("LSE_RESPONSE_TOO_LARGE");
 try{return JSON.parse(raw);}catch{throw Error("LSE_INVALID_JSON");}
 },calls:()=>calls};
}
export function normalizePreview(payload,pair,tf,receivedAt){
 const period=PERIOD[tf];
 if(!period||!Number.isSafeInteger(receivedAt)||payload?.market!==pair.market||payload.symbol!==pair.vendor_symbol||payload.timeframe!==tf||payload.data!=="candles"||!Array.isArray(payload.rows)||payload.rows.length>10)throw Error("LSE_INVALID_PREVIEW");
 const bars=[],seen=new Set();
 for(const x of payload.rows){
 // Documented archive timestamps are UTC. No local timezone parsing.
 const s=x?.time;
 if(typeof s!=="string"||!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:Z)?$/.test(s))throw Error("LSE_BAD_TIME");
 const ms=Date.parse(s.replace(" ","T").replace(/Z?$/,"Z"));
 const [o,h,l,c]=[x.open,x.high,x.low,x.close].map(numeric);
 if(!Number.isSafeInteger(ms)||ms%period||ms>receivedAt||seen.has(ms)||![o,h,l,c].every(Number.isFinite)||l<=0||h<Math.max(o,c)||l>Math.min(o,c))throw Error("LSE_INVALID_BAR");
 seen.add(ms);
 if(ms+period>receivedAt)continue;
 const volume=numeric(x.volume);
 bars.push({bar_time:new Date(ms).toISOString(),open:o,high:h,low:l,close:c,volume:Number.isFinite(volume)&&volume>=0?volume:null,spread:null,source:SOURCE,vendor_symbol:pair.vendor_symbol,market:pair.market,timeframe:tf,observed_at:new Date(receivedAt).toISOString(),execution_enabled:false});
 }
 bars.sort((a,b)=>a.bar_time.localeCompare(b.bar_time));
 return {status:bars.length?"PREVIEW_RESEARCH_ONLY":"NO_CLOSED_BARS",symbol:pair.symbol,market:pair.market,vendor_symbol:pair.vendor_symbol,timeframe:tf,rows:bars,coverage:"UNVERIFIED_PREVIEW",execution_enabled:false};
}
export async function collectLse({key=process.env.LSE_KEY,fetcher=fetch,clock=Date.now,sleep,requestTimeoutMs,markets=MARKETS,timeframe="1h"}={}){
 if(!key)return unavailable("LSE_KEY_MISSING");
 const client=createLseClient({key,fetcher,clock,sleep,requestTimeoutMs});
 let usage;try{usage=await client.get("usage");}catch(e){return unavailable(/^LSE_[A-Z_0-9]+$/.test(e?.message)?e.message:"LSE_ERROR");}
 // This adapter only performs small, uncharged preview requests on a free plan.
 if(usage?.plan!=="free"||!Array.isArray(usage.markets)||!integer(usage.calls_per_minute)||usage.calls_per_minute<20)return unavailable("LSE_FREE_PLAN_OR_QUOTA_UNVERIFIED");
 const results=[];
 for(const m of markets.slice(0,6)){
 if(!usage.markets.includes(m.market)){results.push({symbol:m.symbol,status:"MARKET_NOT_ENTITLED"});continue;}
 try{
 const p=await client.get("pairs",{market:m.market,q:m.q,limit:"20"});
 if(p?.market!==m.market||!Array.isArray(p.pairs))throw Error("LSE_INVALID_CATALOG");
 const hits=p.pairs.filter(x=>x.active===true&&typeof x.symbol==="string"&&m.aliases.includes(code(x.symbol)));
 if(hits.length!==1){results.push({symbol:m.symbol,status:"SYMBOL_UNVERIFIED"});continue;}
 const pair={symbol:m.symbol,market:m.market,vendor_symbol:hits[0].symbol};
 const payload=await client.get("preview",{market:pair.market,symbol:pair.vendor_symbol,timeframe});
 results.push(normalizePreview(payload,pair,timeframe,clock()));
 }catch(e){results.push({symbol:m.symbol,status:/^LSE_[A-Z_0-9]+$/.test(e?.message)?e.message:"LSE_ERROR"});}
 }
 const ready=results.filter(r=>r.status==="PREVIEW_RESEARCH_ONLY").length;
 return {source:SOURCE,status:ready?"LSE_RESEARCH_PREVIEWS_READY":"LSE_NO_VALID_PREVIEWS",plan:"free",calls:client.calls(),markets_ready:ready,results,execution_enabled:false};
}
