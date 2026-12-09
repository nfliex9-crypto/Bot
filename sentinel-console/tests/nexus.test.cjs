"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {allowed,candidate,radar,num,clean}=require("../api/nexus")._test;
test("worker status marks stale and future observations without hiding their last result",()=>{
 const {researchCycle}=require("../api/nexus")._test,now=Date.parse("2026-12-09T06:00:00Z"),limit=35*60000;
 const cycle={slot:"2026-12-08T14:00:00Z",finished_at:"2026-12-08T14:01:00Z",status:"LEARNING_ACTIVE"};
 assert.equal(researchCycle(cycle,limit,now).stale,true);
 assert.equal(researchCycle(cycle,limit,now).status,"LEARNING_ACTIVE");
 assert.equal(researchCycle({...cycle,finished_at:new Date(now-60000).toISOString()},limit,now).stale,false);
 assert.equal(researchCycle({...cycle,finished_at:new Date(now+1000).toISOString()},limit,now).stale,true);
 assert.equal(researchCycle({...cycle,finished_at:null},limit,now).stale,true);
});
test("GET and private SSO required",()=>{const req={method:"GET",headers:{host:"sentinel-mt5-console.vercel.app"}},env={SENTINEL_VERCEL_SSO:"enabled"};assert.equal(allowed(req,env),true);assert.equal(allowed(req,{}),false);assert.equal(allowed({...req,method:"POST"},env),false);assert.equal(allowed({...req,headers:{host:"evil.example"}},env),false);assert.equal(allowed({...req,headers:{...req.headers,"sec-fetch-site":"cross-site"}},env),false)});
test("numeric unknowns remain unknown",()=>{assert.equal(num(null),null);assert.equal(num(""),null);assert.equal(num("NaN"),null);assert.equal(num("0"),0)});
test("candidate exports only whitelisted fields, never enables orders",()=>{const r=candidate({candidate_id:"x",spec:{fast:20,secret:"credential"},metrics:{validation:{trades:12,expectancy_r:0.2}},execution_enabled:true});assert.deepEqual(r.spec,{fast:20});assert.equal(r.validation.trades,12);assert.equal(r.holdout.trades,null);assert.equal(r.execution_enabled,false);assert.equal(r.secret,undefined)});
test("untrusted control characters removed",()=>{assert.equal(clean("a\u202eb\u2066c"),"a b c")});
test("market data remains research only",()=>{const r=radar({markets:[{symbol:"BTCUSD",return_24h_pct:null}],links:[{a:"BTCUSD",b:"XAUUSD",same_hour:{n:60,r:0.5}}],execution_enabled:true});assert.equal(r.markets[0].return_24h_pct,null);assert.equal(r.links[0].same_hour.r,0.5);assert.equal(r.execution_enabled,false);assert.equal(radar(null),null)});

test("numeric coercion rejects nonnumeric objects, arrays, booleans and whitespace",()=>{for(const x of [true,false,[],[1],{}," "])assert.equal(num(x),null);assert.equal(num("-1.2e-3"),-.0012)});

test("research panel redacts secrets and cannot authorize execution",()=>{const {labView}=require("../api/nexus")._test;const x=labView({status:"LEARNING_ACTIVE",payload:{rows:[{symbol:"XAUUSD",samples:12,secret:"hidden"}]}},[],{payload:{execution_enabled:true,external:{unknown:{key:"secret"},coinbase:{status:"READY",secret:"key"}}}},[]);assert.equal(x.execution_enabled,false);assert.equal(x.minute.markets[0].secret,undefined);assert.equal(x.lab.providers.length,1);assert.equal(x.lab.providers[0].secret,undefined);});

test("Nexus pins the demo and preserves unavailable, observational and actual evidence",()=>{
 const {demoContext,intelligenceView}=require("../api/nexus")._test;
 assert.equal(demoContext([{pinned_server:"MetaQuotes-Demo",mode:"SHADOW_ONLY"}]),true);
 assert.equal(demoContext([{pinned_server:"MetaQuotes-Live",mode:"DEMO_EXECUTION"}]),false);
 const radar={markets:[{symbol:"EURUSD",status:"RESEARCH_READY",momentum_z:-2},{symbol:"XAUUSD",status:"RESEARCH_READY",momentum_z:1},{symbol:"US500",status:"HISTORICAL_STALE",momentum_z:4}]};
 const meta={dna:[{symbol:"XAUUSD",status:"DNA_READY"}],strategies:[{symbol:"XAUUSD"}]};
 const view=intelligenceView(radar,meta,null,{memory:[]});
 assert.deepEqual(view.momentum.map(x=>x.symbol),["EURUSD","XAUUSD"]);
 assert.equal(view.specialists[0].strategies,1);
 assert.equal(view.champion_challenger.status,"DATA_UNAVAILABLE");
 assert.equal(view.champion_challenger.promotion_enabled,false);
 assert.equal(view.failure_memory.status,"NO_VERIFIED_BOT_FILLS");
 assert.equal(view.execution_enabled,false);
});
