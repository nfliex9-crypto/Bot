"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const a=require("../worker/cloud-trader/adaptive-v3.js");
const p=require("../worker/cloud-trader/shadow-probe-v3.js");
const r=require("../worker/cloud-trader/replay-v3.js");
const now=Date.UTC(2026,11,2,10,0);
function bars(n,tf,end=now){const period=a.CONFIG[tf].period;
 return Array.from({length:n},(_,i)=>({timestamp:(end-(n-i)*period)/1000,open:100,high:101,low:99,close:100}));}
const batch=(candles,coverage="complete",truncated=false)=>({candles,coverage,truncated});
test("M15 and H1 minimum closed bars",()=>{
 assert.equal(a.inspectBatch(batch(bars(110,"M15")),"M15",now).ok,true);
 assert.equal(a.inspectBatch(batch(bars(109,"M15")),"M15",now).reason,"INSUFFICIENT_CLOSED_BARS");
 assert.equal(a.inspectBatch(batch(bars(90,"H1")),"H1",now).ok,true);
 assert.equal(a.inspectBatch(batch(bars(89,"H1")),"H1",now).ok,false);
});
test("partial and truncated history never accepted",()=>{
 assert.equal(a.inspectBatch(batch(bars(110,"M15"),"partial"),"M15",now).ok,false);
 assert.equal(a.inspectBatch(batch(bars(110,"M15"),"complete",true),"M15",now).ok,false);
});
test("stale, malformed, duplicate and future bars rejected",()=>{
 assert.equal(a.inspectBatch(batch(bars(110,"M15",now-3600000)),"M15",now).reason,"STALE_CLOSED_BARS");
 const b=bars(110,"M15"),last=b.at(-1);
 assert.equal(a.inspectBatch(batch([...b,last]),"M15",now).ok,false);
 assert.equal(a.inspectBatch(batch([...b,{...last,timestamp:now/1000+60}]),"M15",now).ok,false);
 assert.equal(a.inspectBatch(batch([{...last,high:null}]),"M15",now).ok,false);
 assert.equal(a.inspectBatch(batch([{...last,low:102}]),"M15",now).ok,false);
});
test("forming bar excluded",()=>{
 const b=bars(110,"M15"),open={...b.at(-1),timestamp:now/1000};
 assert.equal(a.inspectBatch(batch([...b,open]),"M15",now).meta.open_excluded,1);
});
test("short complete history expands once",async()=>{
 const calls=[];const read={candles:async(id,s,tf,h)=>{calls.push(h);return batch(bars(h===40?100:160,tf))}};
 const x=await a.loadHistory(read,"demo","XAUUSD","M15",now);
 assert.equal(x.ok,true);assert.deepEqual(calls,[40,72]);
});
test("incomplete coverage retries compact but never waives completeness",async()=>{
 const calls=[];const read={candles:async(id,s,tf,h)=>{calls.push(h);return batch(bars(120,tf),"partial")}};
 const x=await a.loadHistory(read,"demo","XAUUSD","M15",now);
 assert.equal(x.ok,false);assert.deepEqual(calls,[40,36,36]); // final read is M5 aggregation fallback
});
test("retry respects remaining budget",async()=>{
 let calls=0;const read={candles:async()=>{calls++;return batch([])}};
 const x=await a.loadHistory(read,"demo","XAUUSD","M15",now,{clock:()=>0,deadline:0});
 assert.equal(x.ok,false);assert.equal(calls,0); // deadline exhausted before the first network request
});
test("baseline and source signals independently evaluated, never executable",()=>{
 const modes=[];const core={decide:(s,m,h,t,mode)=>{modes.push(mode);return mode==="baseline"?{family:"trend_pullback",side:1,bar_time:now-900000}:null}};
 const x=a.evaluateShadow(core,"XAUUSD",{ok:true,bars:[]},{ok:true,bars:[]},now);
 assert.deepEqual(modes,["source_only","baseline"]);assert.equal(x.execution_enabled,false);assert.equal(x.signals.length,1);
 assert.equal(a.evaluateShadow(core,"XAUUSD",{ok:false},{ok:true},now).signals.length,0);
});
test("probe observes quote even if candles unavailable, never invokes submit",async()=>{
 const read={account:async()=>({id:"demo",broker:"mt5",isDemo:true,status:"online",account:{accountType:"demo"}}),
  candles:async()=>batch([],"partial"),quote:async()=>({bid:100,ask:101}),
  submit:async()=>{throw Error("MUST_NOT_SUBMIT")}};
 const x=await p.runShadowProbe(read,{accountId:"demo",symbols:["XAUUSD"],clock:()=>now});
 assert.equal(x.execution_enabled,false);
 assert.equal(x.observations[0].quote_observation.status,"OBSERVED_BID_ASK");
 assert.equal(x.observations[0].signals.length,0);
});
test("probe rejects real account",async()=>{
 const x=await p.runShadowProbe({account:async()=>({id:"demo",isDemo:false})},{accountId:"demo",symbols:["XAUUSD"],clock:()=>now});
 assert.equal(x.status,"DEMO_ACCOUNT_NOT_VERIFIED");assert.equal(x.observations.length,0);
});
test("spread proxy causal and stale samples missing",()=>{
 assert.equal(r.priorSpread([{time:now,spread:1},{time:now+100,spread:2}],now+10),1);
 assert.equal(r.priorSpread([{time:now,spread:1}],now+900001),null);
});
const priceBars=[{time:now,open:100,high:101,low:99,close:100},{time:now+900000,open:100,high:103,low:97,close:101}];
const sig={side:1,atr:1,stop_atr:1,reward_r:2};
test("ambiguous fill stop first and spread evidence separate",()=>{
 const x=r.simulate(priceBars,0,sig,[{time:now+900000,spread:.1}],now+1800000);
 assert.equal(x.grossR,-1);assert.equal(x.ambiguous,true);assert.ok(Math.abs(x.spreadProxyR+1.1)<1e-10);
 assert.equal(r.simulate(priceBars,0,sig,[],now+1800000).spreadProxyR,null);
});
test("gap and unavailable exit never fabricated",()=>{
 assert.equal(r.simulate([priceBars[0],{...priceBars[1],time:now+1800000}],0,sig,[],now+2700000).status,"NO_CONTIGUOUS_ENTRY");
 assert.equal(r.simulate(priceBars,0,sig,[],now+1000000).status,"NO_CONTIGUOUS_ENTRY");
});
test("closed R drawdown measured",()=>{
 assert.equal(r.summary([{grossR:2},{grossR:-1},{grossR:-2}],"grossR").max_closed_r_drawdown,3);
});

test("M1 recovery requests obey real provider minimum hours",async()=>{
 const {provider}=require("../worker/cloud-trader/provider.js");const calls=[];
 const read=provider("fixture-only-token",{fetcher:async(url,opt)=>{calls.push(Number(new URL(url).searchParams.get("hours")));return {ok:true,json:async()=>batch(bars(120,"M1"))};}});
 const x=await a.loadHistory(read,"fixture-demo","EURUSD","M1",now);
 assert.equal(x.ok,true);assert.deepEqual(calls,[12]);
 assert.ok(a.CONFIG.M1.compact>=12&&a.CONFIG.M1.expand>=12);
});
