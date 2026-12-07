import {createHash} from "node:crypto";
import {neon} from "@neondatabase/serverless";
import walkForward from "../worker/cloud-trader/walk-forward-v3.js";

const M=60000;
const start=Date.parse("2026-12-03T20:30:00Z");
const ends=["2026-12-04T10:00:00Z","2026-12-04T14:30:00Z","2026-12-04T21:00:00Z"].map(Date.parse);
const symbols=["XAUUSD","EURUSD"];
const configurations=[
 ["scalping","M1","M5",1,5],
 ["intraday","M5","M15",5,15],
 ["swing_context","M15","H1",15,60]
];
function aggregate(bars,multiple){
 if(multiple===1)return bars;
 const lookup=new Map(bars.map(x=>[x.time,x]));
 return bars.filter(x=>x.time%(multiple*M)===0).flatMap(first=>{
  const group=Array.from({length:multiple},(_,i)=>lookup.get(first.time+i*M));
  if(group.some(x=>!x))return [];
  return [{time:first.time,open:first.open,high:Math.max(...group.map(x=>x.high)),
   low:Math.min(...group.map(x=>x.low)),close:group.at(-1).close}];
 });
}
async function run(){
 const conn=process.env.SENTINEL_RETROSPECTIVE_DATABASE_URL,url=new URL(conn);
 if(url.protocol!=="postgresql:"||url.username!=="sentinel_lse_research"||
    !/^ep-twilight-tree-bazc7ne7(?:-pooler)?\.c-8\.eu-central-1\.aws\.neon\.tech$/.test(url.hostname)||
    url.pathname!=="/neondb")throw Error("ISOLATED_READ_ROLE_REQUIRED");
 const sql=neon(conn),results=[];
 for(const symbol of symbols){
  const source=await sql`SELECT minute,payload FROM sentinel_stream.meta_m1_observations
   WHERE symbol=${symbol} AND minute>=${new Date(start-360*M).toISOString()}
    AND minute<${new Date(ends.at(-1)).toISOString()} AND payload->>'source'='TICKERALL_METAQUOTES_DEMO_M1'
   ORDER BY minute`;
  const bars=source.map(({minute,payload:p})=>({time:Date.parse(minute),open:p.open,high:p.high,low:p.low,close:p.close}));
  const hash=createHash("sha256").update(JSON.stringify(bars)).digest("hex");
  const resultsByHorizon=configurations.map(([horizon,tf,contextTf,multiple,contextMultiple])=>{
   const market=aggregate(bars,multiple),context=aggregate(bars,contextMultiple);
   const folds=market.length>=60&&context.length>=60?ends.map(end=>{
    const f=walkForward.evaluate(market,context,[],{tf,contextTf,start,end});
    return {period:f.period,eligible:f.eligible,skipped:f.skipped,costs:f.costs,families:f.families};
   }):[];
   return {horizon,tf,contextTf,bars:market.length,context_bars:context.length,
    status:folds.length?"RETROSPECTIVE_ONLY":"INSUFFICIENT_COMPLETE_CONTEXT",folds};
  });
  results.push({symbol,m1_rows:bars.length,source_sha256:hash,results:resultsByHorizon});
 }
 return {protocol:"FIXED_CHRONOLOGICAL_60_20_20_DISJOINT_HOLDOUTS",source:"PINNED_TICKERALL_METAQUOTES_DEMO",
  classification:"PREVIOUSLY_OBSERVED_RETROSPECTIVE",measured_net_available:false,
  preregistered_forward_trials_changed:false,execution_enabled:false,results};
}
try{console.log(JSON.stringify(await run(),null,2));}catch(e){console.error("RETROSPECTIVE_UNAVAILABLE",/^[A-Z_]{1,60}$/.test(e?.message)?e.message:"DATA_OR_EVALUATION_ERROR");process.exitCode=1;}
