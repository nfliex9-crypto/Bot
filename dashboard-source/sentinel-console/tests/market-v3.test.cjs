"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const market=require("../worker/cloud-trader/market-v3.js");
const history=require("../worker/cloud-trader/adaptive-v3.js");
const walk=require("../worker/cloud-trader/walk-forward-v3.js");
const now=Date.UTC(2026,11,2,10);
function bars(tf,n=120){return Array.from({length:n},(_,i)=>({time:now-(n-i)*market.TF[tf],open:100+i*.2,close:100+i*.2+.1,high:100+i*.2+.15,low:100+i*.2-.05,spread:.02}));}
test("native M1/M5 and spread provenance",()=>{for(const tf of ["M1","M5"]){const x=history.inspectBatch({coverage:"complete",candles:bars(tf)},tf,now);assert.equal(x.ok,true);assert.equal(x.meta.spread_verified_rows,120);assert.equal(x.bars[0].spread,.02)}});
test("regimes are closed bar and timeframe aware",()=>{for(const tf of ["M1","M5","M15"]){assert.equal(market.regime(bars(tf),tf,now).label,"TREND");assert.equal(market.regime(bars(tf),tf,now+market.TF[tf]*3).label,"DATA_NOT_READY")}});
test("future or duplicate candles and broker-local timestamp basis rejected",()=>{const b=bars("M1");assert.equal(market.valid([...b,{...b.at(-1),time:now}],"M1",now),false);assert.equal(market.valid([...b,b.at(-1)],"M1",now),false);assert.equal(history.inspectBatch({coverage:"complete",timeBasis:"broker",candles:b},"M1",now).ok,false)});
test("candidate gaps never silently form a new signal",()=>{const b=bars("M1");b.splice(-5,1);const x=market.candidates(b,bars("M15"),"M1","M15",now);assert.equal(x.reason,"RECENT_BAR_GAP");assert.equal(x.execution_enabled,false);assert.equal(x.signals.length,0)});
test("review gate cannot authorize execution",()=>{const s={n:60,expectancy_r:.2,profit_factor:1.5,max_closed_r_drawdown:5};assert.equal(market.reviewGate({train:s,validation:s,holdout:s,forward:s}).status,"RESEARCH_ONLY");const r=market.reviewGate({train:s,validation:s,holdout:s,forward:s,completeCosts:true});assert.equal(r.status,"MANUAL_DEMO_REVIEW");assert.equal(r.execution_enabled,false);assert.equal(r.auto_promotion,false)});
test("no future spread or stale spread",()=>{const b=bars("M1");const t=b[1].time;assert.equal(walk.spreadBefore(b,1,[{time:t+1,spread:9}],t,60000),.02);assert.equal(walk.spreadBefore([{...b[0],spread:null},b[1]],1,[],t,60000),null)});
test("holdout boundary and ambiguous stop first",()=>{const p=60000,ts=now-3*p,b=[{time:ts,open:100,high:101,low:99,close:100,spread:.1},{time:ts+p,open:100,high:103,low:97,close:101,spread:.1}];const s={side:1,atr:1,stop_atr:1,reward_r:2,regime:"RANGE"};const x=walk.simulate(b,0,s,"M1",[],ts+2*p);assert.equal(x.grossR,-1);assert.equal(x.ambiguous,true);assert.ok(Math.abs(x.stressR+1.15)<1e-8);assert.equal(walk.simulate(b,0,s,"M1",[],ts+p).status,"NO_ENTRY")});
test("fixed chronological evaluation is not auto promotion",()=>{const x=walk.evaluate(bars("M1",600),bars("M15",120),[],{tf:"M1",contextTf:"M15",start:now-18000000,end:now});assert.equal(x.execution_enabled,false);assert.equal(x.auto_promotion,false);assert.ok(x.eligible>0);assert.equal(Object.keys(x.families).length,3);});
