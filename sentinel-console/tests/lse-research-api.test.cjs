"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {allowed,researchDatabase,run}=require("../api/lse-research")._test;
const host="sentinel-mt5-console.vercel.app";
const req={method:"POST",headers:{host,origin:"https://"+host,"sec-fetch-site":"same-origin"}};
test("manual LSE probe requires private same-origin access and an isolated research role",()=>{
 const env={SENTINEL_VERCEL_SSO:"enabled"};
 assert.equal(allowed(req,env),true);
 assert.equal(allowed(req,{}),false);
 assert.equal(allowed({...req,headers:{...req.headers,origin:"https://other.invalid"}},env),false);
 assert.equal(allowed({...req,headers:{host}},env),false);
 const conn="postgresql://sentinel_lse_research:fixture@ep-twilight-tree-bazc7ne7-pooler.c-8.eu-central-1.aws.neon.tech/neondb?sslmode=require";
 assert.equal(researchDatabase(conn),conn);
 assert.equal(researchDatabase(conn.replace("twilight-tree","production")),null);
 assert.equal(researchDatabase(conn.replace("sentinel_lse_research","sentinel_demo_executor")),null);
});
test("LSE GET, missing credentials and cooldown make no vendor requests",async()=>{
 let collected=0,queries=0;
 const sql=async()=>{queries++;return [];};
 const collect=async()=>{collected++;};
 assert.equal((await run(sql,"GET",undefined,collect)).body.status,"LSE_PREVIEW_NOT_COLLECTED");
 assert.equal((await run(sql,"POST",undefined,collect)).body.status,"LSE_KEY_MISSING");
 assert.equal((await run(sql,"POST","fixture",collect)).code,429);
 assert.equal(queries,2);
 assert.equal(collected,0);
});
test("LSE permitted refresh persists normalized evidence and returns only a research summary",async()=>{
 const sqlCalls=[];
 const sql=async(strings,...args)=>{
  sqlCalls.push({query:strings.join("?"),args});
  if(sqlCalls.length===1)return [{attempt:"2026-12-06 21:00:00+00"}];
  return [{observed_at:"2026-12-06T21:00:10Z",payload:JSON.parse(args[0])}];
 };
 const result=await run(sql,"POST","fixture",async({key,requestTimeoutMs})=>{
  assert.equal(key,"fixture");
  assert.equal(requestTimeoutMs,4000);
  return {source:"LONDON_STRATEGIC_EDGE_V3",status:"LSE_RESEARCH_PREVIEWS_READY",plan:"free",calls:3,
   results:[{symbol:"EURUSD",vendor_symbol:"EUR_USD",timeframe:"1h",status:"PREVIEW_RESEARCH_ONLY",
    rows:[{bar_time:"2026-12-04T20:00:00Z",close:1.04}]}],execution_enabled:false};
 });
 assert.equal(sqlCalls[1].args[1],"2026-12-06 21:00:00+00");
 assert.equal(JSON.parse(sqlCalls[1].args[0]).results[0].rows[0].close,1.04);
 assert.deepEqual(result.body.markets,[{symbol:"EURUSD",status:"PREVIEW_RESEARCH_ONLY",timeframe:"1h",bars:1,last_bar_at:"2026-12-04T20:00:00.000Z"}]);
 assert.equal(result.body.plan,"free");
 assert.equal(result.body.execution_enabled,false);
 assert.equal(result.body.markets[0].rows,undefined);
});
