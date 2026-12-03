"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {normalize,readExternal,crossCheck,refreshExternalResearch}=require("../worker/cloud-trader/external-research.js");
const p=300000,t=Date.UTC(2026,11,3,9),now=t+12*p;
const rows=Array.from({length:12},(_,i)=>({time:t+i*p,open:100,high:102,low:99,close:101}));
test("no credentials, no network; unmapped index is never guessed",async()=>{const fetcher=()=>{throw Error("unexpected request")};assert.equal((await readExternal("XAUUSD","M5",{env:{},fetcher,now})).status,"NO_EXTERNAL_CREDENTIALS");assert.equal((await readExternal("NAS100","M5",{env:{},fetcher,now})).status,"UNMAPPED_INSTRUMENT")});
test("reject duplicate and bad OHLC; omit open bar",()=>{assert.throws(()=>normalize([rows[0],rows[0]],"M5",now));assert.throws(()=>normalize([{...rows[0],high:1}],"M5",now));assert.equal(normalize([...rows,{...rows[0],time:now}],"M5",now).length,12)});
test("two feeds remain research-only; only GET and practice host",async()=>{const calls=[];const fetcher=async(url,opt)=>{calls.push([new URL(url).hostname,opt.method]);return {ok:true,json:async()=>url.includes("oanda")?{instrument:"XAU_USD",granularity:"M5",candles:rows.map(x=>({time:new Date(x.time).toISOString(),complete:true,mid:{o:x.open,h:x.high,l:x.low,c:x.close}}))}:{meta:{symbol:"XAU/USD",interval:"5min"},values:rows.map(x=>({datetime:new Date(x.time).toISOString().slice(0,19).replace("T"," "),open:x.open,high:x.high,low:x.low,close:x.close}))}}};const out=await crossCheck("XAUUSD","M5",rows,{env:{OANDA_PRACTICE_TOKEN:"fixture",TWELVE_DATA_API_KEY:"fixture"},fetcher,now});assert.equal(out.execution_enabled,false);assert.equal(out.feeds.length,2);assert.ok(out.feeds.every(x=>x.status==="READY_RESEARCH_ONLY"&&x.comparison.max_absolute_bps===0));assert.deepEqual(calls,[["api-fxpractice.oanda.com","GET"],["api.twelvedata.com","GET"]])});

test("missing credentials cannot write to research tables",async()=>{let calls=0;const r=await refreshExternalResearch(async()=>{calls++},"XAUUSD","M5",rows,{env:{},now});assert.equal(calls,0);assert.equal(r.execution_enabled,false)});
test("fresh data is isolated by provider in the public research table",async()=>{const calls=[];const sql=async(q,...v)=>{calls.push({q:q.join("?"),v})};const fetcher=async()=>({ok:true,json:async()=>({instrument:"XAU_USD",granularity:"M5",candles:rows.map(x=>({time:new Date(x.time).toISOString(),complete:true,mid:{o:x.open,h:x.high,l:x.low,c:x.close}}))})});const r=await refreshExternalResearch(sql,"XAUUSD","M5",rows,{env:{OANDA_PRACTICE_TOKEN:"fixture"},fetcher,now});assert.equal(calls.length,1);assert.ok(calls[0].q.includes("sentinel_autonomy_public_candles"));assert.equal(calls[0].v[0],"OANDA_PRACTICE");assert.equal(r.feeds[0].stored,true);assert.equal(r.execution_enabled,false)});

test("legacy Twelve Data key is supported but never included in URL",async()=>{
 let seen;
 const fetcher=async(url,opt)=>{seen={url,opt};return {ok:true,json:async()=>({meta:{symbol:"XAU/USD",interval:"5min"},values:rows.map(x=>({datetime:new Date(x.time).toISOString().slice(0,19).replace("T"," "),open:x.open,high:x.high,low:x.low,close:x.close}))})}};
 const r=await readExternal("XAUUSD","M5",{env:{TWELVEDATA_API_KEY:"fixture_secret"},fetcher,now});
 assert.equal(r.feeds[0].status,"READY_RESEARCH_ONLY");assert.ok(!seen.url.includes("fixture_secret"));assert.equal(seen.opt.headers.Authorization,"apikey fixture_secret");
});
