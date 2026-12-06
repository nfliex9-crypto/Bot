"use strict";
const {neon}=require("@neondatabase/serverless");

const SOURCE="LONDON_STRATEGIC_EDGE_V3";
const HOST=/^sentinel-mt5-console(?:-[a-z0-9-]+)?\.vercel\.app$/;
const NEON_HOST=/^ep-twilight-tree-bazc7ne7(?:-pooler)?\.c-8\.eu-central-1\.aws\.neon\.tech$/;
const SYMBOLS=new Set(["XAUUSD","EURUSD","GBPUSD","USDJPY","US500_REFERENCE","NAS100_REFERENCE"]);
const status=x=>typeof x==="string"&&/^[A-Z][A-Z_0-9]{0,80}$/.test(x)?x:"LSE_UNKNOWN";
const datetime=x=>typeof x==="string"&&Number.isFinite(Date.parse(x))?new Date(x).toISOString():null;

function allowed(req,env){
 const host=String(req.headers.host||"").toLowerCase(),site=req.headers["sec-fetch-site"];
 if(env.SENTINEL_VERCEL_SSO!=="enabled"||!HOST.test(host)||site==="cross-site")return false;
 return req.method==="GET"||req.method==="POST"&&site==="same-origin"&&req.headers.origin==="https://"+host;
}
function researchDatabase(value){
 try{
  const u=new URL(value);
  return ["postgres:","postgresql:"].includes(u.protocol)&&u.username==="sentinel_lse_research"&&
   NEON_HOST.test(u.hostname)&&u.pathname==="/neondb"&&u.searchParams.get("sslmode")==="require"?value:null;
 }catch{return null;}
}
function view(row){
 const p=row?.payload;
 if(p?.source!==SOURCE)return {source:SOURCE,status:"LSE_PREVIEW_NOT_COLLECTED",execution_enabled:false};
 const markets=(Array.isArray(p.results)?p.results:[]).filter(x=>SYMBOLS.has(x?.symbol)).slice(0,6).map(x=>{
  const rows=Array.isArray(x.rows)?x.rows:[];
  return {symbol:x.symbol,status:status(x.status),timeframe:x.timeframe==="1h"?"1h":null,
   bars:Math.min(rows.length,10),last_bar_at:datetime(rows.at(-1)?.bar_time)};
 });
 return {source:SOURCE,status:status(p.status),plan:p.plan==="free"?"free":null,
  calls:Number.isSafeInteger(p.calls)&&p.calls>=0&&p.calls<=13?p.calls:null,observed_at:datetime(row.observed_at),
  coverage:"UNVERIFIED_PREVIEW",markets,execution_enabled:false};
}
async function run(sql,method,key,collect){
 if(method==="POST"){
  if(typeof key!=="string"||!key.trim())return {code:503,body:{source:SOURCE,status:"LSE_KEY_MISSING",execution_enabled:false}};
  const [reservation]=await sql`INSERT INTO sentinel_lse_research.snapshot(singleton,attempted_at)
   VALUES(true,clock_timestamp()) ON CONFLICT(singleton) DO UPDATE SET attempted_at=EXCLUDED.attempted_at
   WHERE snapshot.attempted_at<clock_timestamp()-interval '10 minutes' RETURNING attempted_at::text AS attempt`;
  if(!reservation)return {code:429,body:{source:SOURCE,status:"LSE_RESEARCH_COOLDOWN",execution_enabled:false}};
  const result=await collect({key,requestTimeoutMs:4000});
  const [saved]=await sql`UPDATE sentinel_lse_research.snapshot
   SET observed_at=clock_timestamp(),payload=${JSON.stringify(result)}::jsonb
   WHERE singleton AND attempted_at=${reservation.attempt}::timestamptz RETURNING observed_at,payload`;
  if(!saved)throw Error("LSE_RESERVATION_LOST");
  return {code:200,body:view(saved)};
 }
 const [row]=await sql`SELECT observed_at,payload FROM sentinel_lse_research.snapshot WHERE singleton`;
 return {code:200,body:view(row)};
}
module.exports=async function handler(req,res){
 res.setHeader("Cache-Control","private, no-store, max-age=0");
 res.setHeader("X-Content-Type-Options","nosniff");
 res.setHeader("Cross-Origin-Resource-Policy","same-origin");
 if(!["GET","POST"].includes(req.method))return res.status(405).json({status:"METHOD_NOT_ALLOWED"});
 if(!allowed(req,process.env))return res.status(403).json({status:"PRIVATE_SSO_REQUIRED"});
 const conn=researchDatabase(process.env.LSE_RESEARCH_DATABASE_URL);
 if(!conn)return res.status(503).json({source:SOURCE,status:"LSE_RESEARCH_DATABASE_UNAVAILABLE",execution_enabled:false});
 try{
  const collect=async options=>(await import("../worker/realtime/lse-data.mjs")).collectLse(options);
  const {code,body}=await run(neon(conn),req.method,process.env.LSE_KEY,collect);
  return res.status(code).json(body);
 }catch{return res.status(503).json({source:SOURCE,status:"LSE_RESEARCH_UNAVAILABLE",execution_enabled:false});}
};
module.exports._test={allowed,researchDatabase,view,run};
