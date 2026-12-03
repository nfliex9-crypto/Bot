"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {forwardOutcome,forwardStart}=require("../worker/cloud-trader/v11-forward-research.js");
const {fastRotation}=require("../lib/v11-smart-market.cjs");
function pureTests(){
 let n=0;const ck=(b,s)=>{if(!b)throw Error("TEST:"+s);n++};const t=Date.parse("2026-12-03T10:00:00Z");
 const s={family:"trend_pullback",side:1,bar_time:t-300000,atr:1,stop_atr:1,reward_r:2},a=forwardStart(s,"M5",t+500);
 ck(Date.parse(a.entry_at)===t+300000,"future entry");ck(forwardStart({...s,bar_time:t},"M5",t)===null,"open signal");ck(forwardStart(s,"M5",t+600000)===null,"stale signal");
 const trial={...a,timeframe:"M5"},b={time:t+300000,open:100,high:103,low:98,close:101};
 ck(forwardOutcome(trial,[b],t+600000).gross_r===-1,"stop first");ck(forwardOutcome(trial,[b],t+600000).ambiguous===true,"ambiguous");
 ck(forwardOutcome(trial,[{...b,low:99.5}],t+600000).gross_r===2,"target");ck(forwardOutcome(trial,[{...b,low:99.5}],t+600000).spread_stress_r===null,"no fabricated costs");
 ck(Math.abs(forwardOutcome(trial,[{...b,low:99.5}],t+600000,[{time:t+299000,spread:.1}]).spread_stress_r-1.85)<1e-10,"observed proxy");
 ck(forwardOutcome(trial,[],t+400000).status==="PENDING","wait closed");ck(forwardOutcome(trial,[{...b,time:t+600000}],t+900000).status==="GAP_UNRESOLVED","gap");ck(forwardOutcome(trial,[b],t+400000).status==="INVALID_EVIDENCE","open future bar");
 const bars=Array.from({length:12},(_,i)=>({time:t+300000+i*300000,open:100,high:100.5,low:99.5,close:100.2}));ck(forwardOutcome(trial,bars,t+3900000).reason==="TIME","bounded hold");
 ck(forwardOutcome({...trial,side:-1},[{...b,high:100.5,low:97,close:98}],t+600000).gross_r===2,"short");
 const seen=new Set(),xs=Array.from({length:12},(_,i)=>String(i));for(let i=0;i<3;i++)for(const x of fastRotation(xs,t+i*120000))seen.add(x);ck(seen.size===12,"rotation");ck(fastRotation([],t).length===0,"empty");return n;
}
test("prospective research, no lookahead, no fabricated costs, and two-minute scan rotation",()=>{assert.equal(pureTests(),15)});
