import test from "node:test";import assert from "node:assert/strict";
import {expectedSlots,selectSessionWindow} from "../worker/realtime/session-history-v2.mjs";
import {sessionsAt,spreadObservation} from "../worker/realtime/session-cost-observation.mjs";
const H=3600000,from=Date.parse("2026-12-04T20:00:00Z"),to=Date.parse("2026-12-06T23:00:00Z"),scope={account:"fixture-demo",server:"MetaQuotes-Demo",symbol:"EURUSD"};
const schedule={...scope,source:"BROKER_SYMBOL_SESSION_VERIFIED",issuedAt:from-1000,from,to,intervals:[{from,to:from+H,state:"OPEN"},{from:from+H,to:to-H,state:"CLOSED"},{from:to-H,to,state:"OPEN"}]};
const args={scope,schedule,period:H,from,to,asOf:to};
const bar=t=>({...scope,t,o:100,h:101,l:99,c:100,fetchedAt:t+H});
test("verified schedule excludes closure without manufacturing candles",()=>{const r=expectedSlots(args);assert.deepEqual(r.slots,[from,to-H]);assert.equal(selectSessionWindow([bar(from),bar(to-H)],args,2).ok,true);assert.equal(selectSessionWindow([bar(to-H)],args,2).reason,"OPEN_SESSION_DATA_GAP");});
test("missing, wrong-account, future-issued or gapped calendar cannot waive a gap",()=>{for(const s of [undefined,{...schedule,account:"other"},{...schedule,issuedAt:to+1},{...schedule,intervals:schedule.intervals.slice(1)}])assert.equal(expectedSlots({...args,schedule:s}).ok,false);});
test("same symbol on other account never supplies warmup",()=>{assert.equal(selectSessionWindow([bar(from),{...bar(to-H),account:"other"}],args,2).reason,"OPEN_SESSION_DATA_GAP");});
test("closed interval and partial session boundary are explicit",()=>{assert.equal(expectedSlots({...args,from:from+H,to:from+2*H}).reason,"MARKET_CLOSED");assert.equal(expectedSlots({...args,schedule:{...schedule,intervals:[{from,to:from+H/2,state:"OPEN"},{from:from+H/2,to,state:"CLOSED"}]}}).reason,"SESSION_BOUNDARY_PARTIAL_BAR");});
test("London/New York research overlap uses local DST",()=>{assert.ok(sessionsAt(Date.parse("2026-12-04T13:30:00Z")).includes("LONDON_NY_OVERLAP"));assert.ok(sessionsAt(Date.parse("2026-07-07T12:30:00Z")).includes("LONDON_NY_OVERLAP"));assert.deepEqual(sessionsAt(Date.parse("2026-12-05T13:30:00Z")),[]);});
test("prospective spread/ATR is descriptive; unknown execution costs remain null",()=>{const asOf=from, bars=Array.from({length:15},(_,i)=>bar(asOf-(15-i)*H)),quote={account:scope.account,symbol:scope.symbol,bid:100,ask:100.02,broker_clock_verified:true,source_at:asOf};const r=spreadObservation({scope,bars,quote,asOf});assert.equal(r.status,"SPREAD_ONLY_OBSERVED");assert.ok(Math.abs(r.spread_atr-.01)<1e-8);assert.equal(r.full_cost_ready,false);assert.equal(r.commission_eur,null);assert.equal(r.swap_eur,null);assert.equal(spreadObservation({scope,bars,quote:{...quote,source_at:asOf-11000},asOf}).status,"FRESH_BROKER_QUOTE_REQUIRED");assert.equal(spreadObservation({scope,bars:bars.slice(1),quote,asOf}).status,"CAUSAL_H1_WARMUP_REQUIRED");});

test("incremental session history skips verified closure, refetches only missing slots, and keeps explicit gaps",async()=>{
 const {syncSessionHistory}=await import("../worker/realtime/session-history-v2.mjs");
 const base=Date.parse("2026-12-01T00:00:00Z"),end=base+68*H,clock=()=>end+1000;
 const schedule={issued_at:new Date(base-1),starts_at:new Date(base),ends_at:new Date(end),intervals:[
  {from:base,to:base+31*H,state:"OPEN"},{from:base+31*H,to:base+35*H,state:"CLOSED"},{from:base+35*H,to:end,state:"OPEN"}
 ]};
 const cache=new Map(),queries=[],calls=[];
 const sql=async(q,params)=>{
  queries.push(params.slice(0,3));
  if(q.includes(".calendars"))return [schedule];
  if(q.includes(".session_bars"))return JSON.parse(params[4]).filter(t=>cache.has(t)).map(t=>cache.get(t));
  const rows=JSON.parse(params[4]);
  for(const x of rows)cache.set(x.bar_time,x);
  return [{status:"SESSION_PAGE_VERIFIED",stored:rows.length}];
 };
 const read={barsRange:async(symbol,tf,a,b)=>{
  calls.push([a,b]);
  return {coverage:"complete",candles:Array.from({length:Math.round((b+1-a)/H)},(_,i)=>({timestamp:a+i*H,open:100,high:101,low:99,close:100}))};
 }};
 const args={sql,read,scope,tf:"H1",asOf:clock(),clock};
 const first=await syncSessionHistory(args);
 assert.equal(first.ok,true);
 assert.equal(first.bars.length,64);
 assert.equal(calls.length,3);
 assert.ok(calls.every(([a,b])=>b<base+31*H||a>=base+35*H));
 calls.length=0;
 assert.equal((await syncSessionHistory(args)).ok,true);
 assert.deepEqual(calls,[]);
 const missing=end-H;
 cache.delete(new Date(missing).toISOString());
 assert.equal((await syncSessionHistory(args)).ok,true);
 assert.deepEqual(calls,[[missing,end-1]]);
 cache.delete(new Date(missing).toISOString());
 const gap=await syncSessionHistory({...args,read:{barsRange:async()=>({coverage:"complete",candles:[]})}});
 assert.equal(gap.reason,"OPEN_SESSION_DATA_GAP");
 assert.equal(gap.bars.length,0);
 assert.ok(queries.every(p=>p.join(";")===[scope.account,scope.server,scope.symbol].join(";")));
});
