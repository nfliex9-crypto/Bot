// Public forex research sources. No broker credentials, account lookup, order or management endpoints.
const MIN=60000,DAY=86400000,NAME="sentinel-datahub-daily";
const CURRENCIES=["USD","CAD","GBP","JPY","CHF","AUD"],iso=t=>new Date(t).toISOString();
function validDay(s,slot){return typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(Date.parse(s)).toISOString().slice(0,10)===s&&Date.parse(s)<=slot&&slot-Date.parse(s)<7*DAY;}
function rate(x){if(typeof x!=="number"&&typeof x!=="string"||!String(x).trim())return null;const n=Number(x);return Number.isFinite(n)&&n>0&&n<1e6?n:null;}
export function parseEcb(raw,slot){
 const day=/<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(raw)?.[1];if(!validDay(day,slot))throw Error("STALE_OR_INVALID_DATE");
 const rates={};for(const m of raw.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)){if(CURRENCIES.includes(m[1])){if(Object.hasOwn(rates,m[1])||rate(m[2])===null)throw Error("INVALID_RATE");rates[m[1]]=rate(m[2]);}}
 if(CURRENCIES.some(x=>!rates[x]))throw Error("MISSING_RATE");
 return {provider:"ECB",date:day,base:"EUR",rates,status:"DAILY_REFERENCE_ONLY",execution_enabled:false};
}
export function parseBoc(raw,slot){
 if(!Array.isArray(raw?.observations)||raw.observations.length>5)throw Error("INVALID_OBSERVATIONS");
 const latest=raw.observations.filter(x=>validDay(x?.d,slot)).sort((a,b)=>b.d.localeCompare(a.d))[0];
 if(!latest)throw Error("STALE_OR_INVALID_DATE");
 const rates={CAD:1};for(const x of ["EUR","USD","GBP","JPY","CHF","AUD"]){const v=rate(latest["FX"+x+"CAD"]?.v);if(v===null)throw Error("MISSING_RATE");rates[x]=v;}
 // BoC source is CAD per currency; express as currency units per EUR for comparison.
 return {provider:"BANK_OF_CANADA",date:latest.d,base:"EUR",rates:Object.fromEntries(CURRENCIES.map(x=>[x,rates.EUR/rates[x]])),status:"DAILY_AVERAGE_ONLY",execution_enabled:false};
}
export function compare(a,b){
 if(!a||!b||a.date!==b.date)return {status:"DIFFERENT_DATES_OR_UNAVAILABLE",execution_enabled:false};
 return {status:"DAILY_REFERENCE_COMPARISON_ONLY",same_fixing_time:false,execution_enabled:false,differences_bps:Object.fromEntries(CURRENCIES.map(x=>[x,Math.round((a.rates[x]/b.rates[x]-1)*1000000)/100]))};
}
async function get(url,kind,fetcher){
 const r=await fetcher(url,{method:"GET",redirect:"error",cache:"no-store",headers:{Accept:kind==="json"?"application/json":"application/xml"},signal:AbortSignal.timeout(6000)});
 if(!r.ok)throw Error("HTTP_"+r.status);
 const raw=await r.text();if(raw.length>150000)throw Error("RESPONSE_TOO_LARGE");
 return kind==="json"?JSON.parse(raw):raw;
}
export async function collect(slot,fetcher=fetch){
 const sources=await Promise.all([
 ["ECB",async()=>parseEcb(await get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml","xml",fetcher),slot)],
 ["BANK_OF_CANADA",async()=>parseBoc(await get("https://www.bankofcanada.ca/valet/observations/FXEURCAD,FXUSDCAD,FXGBPCAD,FXJPYCAD,FXCHFCAD,FXAUDCAD/json?recent=2","json",fetcher),slot)]
 ].map(async ([provider,fn])=>{try{return await fn()}catch(e){return {provider,status:"UNAVAILABLE",reason:/^[A-Z_0-9]{1,60}$/.test(e?.message)?e.message:"FETCH_OR_PARSE_FAILED",execution_enabled:false}}}));
 const ready=sources.filter(x=>x.rates);
 return {status:ready.length===2?"TWO_DAILY_REFERENCES_READY":ready.length?"ONE_DAILY_REFERENCE_READY":"UNAVAILABLE",sources,comparison:compare(sources[0].rates?sources[0]:null,sources[1].rates?sources[1]:null),execution_enabled:false};
}
async function persist(slot,report){
 // Neon provides DATABASE_URL to functions on their own branch. Only fixed public research INSERT, no reads of account/secret tables.
 const conn=process.env.STREAM_DATABASE_URL??process.env.DATABASE_URL;if(!conn)throw Error("DATABASE_URL_NOT_INJECTED");
 const u=new URL(conn);if(!u.hostname.endsWith(".neon.tech")||!["postgres:","postgresql:"].includes(u.protocol))throw Error("NEON_DATABASE_REQUIRED");
 const query="INSERT INTO sentinel_stream.datahub_daily_cycles(slot,status,payload,finished_at) VALUES($1,$2,$3::jsonb,now()) ON CONFLICT(slot) DO NOTHING RETURNING slot";
 const r=await fetch("https://"+u.hostname+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":conn,"Neon-Raw-Text-Output":"false","Neon-Array-Mode":"false"},body:JSON.stringify({query,params:[iso(slot),report.status,JSON.stringify(report)]}),redirect:"error",signal:AbortSignal.timeout(7000)});
 if(!r.ok)throw Error("DB_WRITE_FAILED");const j=await r.json();if(!Array.isArray(j.rows))throw Error("DB_INVALID");return j.rows.length===1;
}
export default {async fetch(req){
 const marker=req.headers.get("x-neon-trigger-invocation-id");
 if(req.method!=="POST"||!marker)return new Response("Not authorized",{status:401});
 let body;try{body=await req.json()}catch{return new Response("Bad request",{status:400});}
 const slot=Date.parse(body?.data?.scheduled_at);
 if(body?.version!==1||body?.invocation_id!==marker||body?.trigger?.name!==NAME||body?.trigger?.type!=="schedule"||!Number.isSafeInteger(slot)||slot%MIN||Date.now()-slot<0||Date.now()-slot>45000)return new Response("Not authorized",{status:401});
 const report=await collect(slot);
 try{const inserted=await persist(slot,report);console.log(JSON.stringify({event:"SENTINEL_DATAHUB",slot:iso(slot),inserted,...report}));return Response.json({status:report.status,stored:inserted,execution_enabled:false});}
 catch(e){console.log(JSON.stringify({event:"SENTINEL_DATAHUB",slot:iso(slot),storage_status:"BLOCKED",reason:/^[A-Z_]{1,60}$/.test(e?.message)?e.message:"STORAGE_ERROR",...report}));return Response.json({status:report.status,stored:false,execution_enabled:false},{status:503});}
}};
