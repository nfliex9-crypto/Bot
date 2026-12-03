"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {aggregateClosed,compareClosed}=require("../worker/cloud-trader/data-resilience.js");
const {loadHistory}=require("../worker/cloud-trader/adaptive-v3.js");
const m=60000,t=Date.UTC(2026,11,3,9);
const fixture=Array.from({length:15},(_,i)=>({time:t+i*m,open:100+i,high:102+i,low:99+i,close:101+i}));
test("only exact closed groups; correct OHLC and no inferred spread",()=>{const r=aggregateClosed(fixture,m,5*m,t+15*m);assert.equal(r.length,3);assert.deepEqual(r[0],{timestamp:t,open:100,high:106,low:99,close:105,spread:null});assert.equal(aggregateClosed(fixture.filter((_,i)=>i!==3),m,5*m,t+15*m).length,2);assert.equal(aggregateClosed(fixture.slice(0,14),m,5*m,t+14*m).length,2)});
test("duplicates and malformed data fail closed",()=>{assert.throws(()=>aggregateClosed([fixture[0],fixture[0]],m,5*m,t+15*m));assert.throws(()=>aggregateClosed([{...fixture[0],high:1}],m,5*m,t+15*m))});
test("independent comparisons are diagnostic only",()=>{const r=compareClosed(fixture,fixture,m,t+15*m);assert.equal(r.status,"MATCHED_RESEARCH_ONLY");assert.equal(r.execution_enabled,false);assert.equal(r.max_absolute_bps,0);assert.equal(compareClosed(fixture,fixture.slice(0,2),m,t+15*m).status,"INSUFFICIENT_FRESH_OVERLAP");assert.equal(compareClosed(fixture,[...fixture,fixture[0]],m,t+15*m).status,"DUPLICATE_DATA")});
test("empty M5 recovers from complete fresh M1, never incomplete external feed",async()=>{const now=t+720*m;const candles=Array.from({length:720},(_,i)=>({timestamp:t+i*m,open:100,high:102,low:99,close:101}));const calls=[];const read={candles:async(a,s,tf,h)=>{calls.push([tf,h]);return tf==="M1"?{candles,coverage:"complete",truncated:false}:{candles:[],coverage:"partial",truncated:true}}};const r=await loadHistory(read,"demo","XAUUSD","M5",now);assert.equal(r.ok,true);assert.equal(r.bars.length,144);assert.equal(r.provenance,"BROKER_AGGREGATED_M1");assert.deepEqual(calls,[["M5",16],["M5",12],["M1",12]]);assert.ok(r.bars.every(b=>b.spread===null));});
test("no recovery when deadline is exhausted",async()=>{let calls=0;const r=await loadHistory({candles:async()=>{calls++;return {candles:[],coverage:"partial"}}},"demo","XAUUSD","M5",t,{clock:()=>1000,deadline:1001});assert.equal(r.ok,false);assert.equal(calls,0)});

test("exact UTC recovery uses only closed ranges and marks provenance",async()=>{
 const p=900000,now=t+160*p+1234;
 const candles=Array.from({length:144},(_,i)=>({timestamp:t+(16+i)*p,open:100,high:102,low:99,close:101}));
 let call;
 const read={candles:async()=>({candles:[],coverage:"partial",truncated:true}),candlesRange:async(a,s,tf,from,to)=>{call={a,s,tf,from,to};return {candles,coverage:"complete",truncated:false}}};
 const r=await loadHistory(read,"demo","XAUUSD","M15",now);
 assert.equal(r.ok,true);assert.equal(r.provenance,"BROKER_RANGE_RECOVERY");assert.equal(call.to,t+160*p-1);assert.equal(call.from,call.to+1-36*3600000);assert.equal(r.attempts[1].request_mode,"EXACT_UTC_RANGE");
});
test("provider range endpoint is bounded, GET-only and encodes exact UTC dates",async()=>{
 const {provider}=require("../worker/cloud-trader/provider.js");let seen;
 const p=provider("fixture_token_123456",{fetcher:async(url,opt)=>{seen={url,opt};return {ok:true,json:async()=>({candles:[]})}}});
 const from=Date.UTC(2026,0,1),to=from+3600000;
 await p.candlesRange("demo","XAUUSD","M1",from,to);
 const url=new URL(seen.url);assert.equal(url.searchParams.get("from"),new Date(from).toISOString());assert.equal(url.searchParams.get("to"),new Date(to).toISOString());assert.equal(seen.opt.method,"GET");assert.throws(()=>p.candlesRange("demo","XAUUSD","M1",from,from));assert.throws(()=>p.candlesRange("demo","XAUUSD","M1",from,from+401*3600000));
});
