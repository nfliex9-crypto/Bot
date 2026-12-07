import test from "node:test";import assert from "node:assert/strict";import {reconciliation,execute} from "../worker/realtime/order-gateway.mjs";import {requestFor} from "../worker/realtime/meta-demo-execution-core.mjs";import fs from "node:fs";import path from "node:path";
test("manual positions ignored except same-symbol netting risk; orphan bot tags block",()=>{const p={symbol:"EURUSD",comment:"manual",ticket:"1"};assert.equal(reconciliation([p],[],[],"XAUUSD"),"RECONCILED");assert.equal(reconciliation([p],[],[],"EURUSD"),"MANUAL_SYMBOL_OCCUPIED");assert.equal(reconciliation([{...p,comment:"STC-orphan"}],[],[],"XAUUSD"),"RECONCILIATION_MISMATCH");assert.equal(reconciliation([],[],[{status:"UNKNOWN"}],"XAUUSD"),"RECONCILIATION_MISMATCH");});
test("minimum lot cannot be rounded up above 0.25%",()=>{const now=Math.floor(Date.now()/300000)*300000,p={side:1,signal:new Date(now-300000).toISOString(),reference:100.01,atr:1,stop:99,target:103},t={symbol:"XAUUSD",broker_clock_verified:true,source_at:now,bid:100,ask:100.02},s={name:"XAUUSD",specSource:"broker",tickValueCurrency:{source:"wire",code:"EUR"},tickSize:.01,tickValueAccount:100,point:.01,volumeMin:.01,volumeStep:.01,volumeMax:10,stopLevel:1,freezeLevel:1,digits:2};assert.equal(requestFor(p,"XAUUSD",t,s,3000,.25,now).reason,"BELOW_MIN_VOLUME");assert.equal(requestFor(p,"XAUUSD",t,{...s,tickValueAccount:1},3000,2,now).ok,false);});
test("no other direct order transport in active Node source or native MT5 adapter",()=>{for(const root of ["worker","brain","api","lib"]){if(!fs.existsSync(root))continue;for(const f of fs.readdirSync(root,{recursive:true})){const n=path.join(root,f);if(!/\.(js|mjs|cjs)$/.test(n)||n.endsWith("order-gateway.mjs"))continue;const s=fs.readFileSync(n,"utf8");assert.doesNotMatch(s,/(?:\.submit\(|\/orders["\x60]\s*,\s*["']POST|["']POST["']\s*,\s*[\x60"'][^\n]*\/orders)/,n);}}assert.doesNotMatch(fs.readFileSync("../app/brokers/mt5_broker.py","utf8"),/mt5\.order_send\s*\(/);});

function fixture({revoked=false,timeout=false,manual=false,rateLimit=false,dryAdmission="DRY_RUN_APPROVED"}={}){
 const now=Math.floor(Date.now()/300000)*300000,id="fixture-demo",approval={approved:true,expected_server:"MetaQuotes-Demo",scope:"DEMO_TRIAL_ONLY",provider_id:id,expected_last4:"1234",risk_pct:.25,expires_at:new Date(now+3600000).toISOString()};
 const r={id,broker:"mt5",isDemo:true,hot:true,readOnly:false,server:"MetaQuotes-Demo",accountNumber:"****1234",marginMode:"hedging"},d={...r,status:"online",account:{accountType:"demo",currency:"EUR",equity:3000,freeMargin:2900},positions:manual?[{symbol:"XAUUSD",comment:"manual",ticket:"1"}]:[]};
 const spec={name:"XAUUSD",specSource:"broker",tickValueCurrency:{source:"wire",code:"EUR"},tickSize:.01,tickValueAccount:1,point:.01,volumeMin:.01,volumeStep:.01,volumeMax:10,stopLevel:1,freezeLevel:1,digits:2};
 const tick={symbol:"XAUUSD",broker_clock_verified:true,source_at:now,bid:100,ask:100.02};
 let state=null,sends=0,header=null;
 const sql=async(q,p)=>{if(q.includes("SELECT * FROM sentinel_gateway_v2.intents"))return [];
 if(q.includes("SELECT max_spread_bps"))return [{max_spread_bps:5,cost_buffer_eur_per_lot:1}];
 if(q.includes("SELECT risk_pct"))return [{risk_pct:.25,timeframe:"M5",expires_at:approval.expires_at}];
 if(q.includes(".pre_submit("))return [{result:"SUBMISSION_ALLOWED"}];
 if(q.includes(".gate(")){if(p[0]==="DRY_RUN")return [{result:dryAdmission}];if(p[0]==="RESERVE"){if(state)return [{result:"DUPLICATE_SIGNAL"}];state="RESERVED";return [{result:state}];}state=revoked?"NOT_SENT":"SUBMITTING";return [{result:revoked?"NO_VALID_APPROVAL":state}];}
 if(q.includes(".transition(")){state=p[2];return [{changed:true}];}return [];};
 const args={sql,read:{roster:async()=>[r],account:async()=>d,orders:async()=>[],history:async()=>[],spec:async()=>({spec}),marginCheck:async p=>({...p,source:"MT5_ORDER_CALC_MARGIN",account_id:id,currency:"EUR",required_eur:10,observed_at:now})},token:"fixture-only",approval,signal:{symbol:"XAUUSD",plan:{strategy:"FIXTURE",side:1,signal:new Date(now-300000).toISOString(),reference:100.01,atr:1,stop:99,target:103}},probe:async()=>({ticks:{XAUUSD:tick},transport:{rejected:0}}),clock:()=>now,dryRun:false,fetcher:async(url,opt)=>{sends++;header=opt.headers["Idempotency-Key"];if(timeout)throw Error("TIMEOUT");if(rateLimit)return {ok:false,status:429};return {ok:true,json:async()=>({ticket:"123"})};}};
 return {args,stats:()=>({state,sends,header})};
}
test("mock broker receives exactly one order with deterministic key",async()=>{const f=fixture();assert.equal((await execute(f.args)).orders_sent,1);assert.equal((await execute(f.args)).status,"DUPLICATE_SIGNAL");assert.equal(f.stats().sends,1);assert.match(f.stats().header,/^[a-f0-9]{64}$/);});
test("revoked between reservation and arming sends nothing",async()=>{const f=fixture({revoked:true});assert.equal((await execute(f.args)).status,"NO_VALID_APPROVAL");assert.equal(f.stats().state,"NOT_SENT");assert.equal(f.stats().sends,0);});
test("timeout marks UNKNOWN and same signal never resends",async()=>{const f=fixture({timeout:true});assert.equal((await execute(f.args)).status,"BROKER_OUTCOME_UNKNOWN");assert.equal(f.stats().state,"UNKNOWN");assert.equal((await execute(f.args)).status,"DUPLICATE_SIGNAL");assert.equal(f.stats().sends,1);});
test("manual same-symbol position blocks without broker writes",async()=>{const f=fixture({manual:true});assert.equal((await execute(f.args)).status,"MANUAL_SYMBOL_OCCUPIED");assert.equal(f.stats().sends,0);});
test("dry run cannot submit",async()=>{const f=fixture();assert.equal((await execute({...f.args,dryRun:true})).status,"DRY_RUN_NO_ORDER");assert.equal(f.stats().sends,0);});

test("dry run respects DB admission and incomplete broker books",async()=>{
 const f=fixture({dryAdmission:"DRAWDOWN_LIMIT"});
 assert.equal((await execute({...f.args,dryRun:true})).status,"DRAWDOWN_LIMIT");
 assert.equal(f.stats().state,null);
 assert.equal((await execute({...f.args,read:{...f.args.read,history:async()=>({trades:[],truncated:true})},dryRun:true})).status,"BROKER_BOOK_UNKNOWN");
 assert.equal(f.stats().sends,0);
});

test("reconciliation requires exact owned ticket and complete broker costs before recording a close",async()=>{
 const {reconcileCycle}=await import("../worker/realtime/order-gateway.mjs");
 const intent={signal_hash:"a".repeat(64),status:"ACK",comment:"SG2-"+ "a".repeat(24),symbol:"XAUUSD",side:1,broker_ticket:"47"};
 const close={comment:intent.comment,symbol:intent.symbol,side:"BUY",ticket:"47",complete:true,closeTime:"2026-12-06T12:00:00Z",profit:"8",swap:0,commission:-1};
 const writes=[];let active=true;
 const sql=async(q,p)=>{if(q.includes(".record_close(")){writes.push(p);active=false;return [{changed:true}];}return active?[intent]:[];};
 const args={sql,id:"fixture-demo",positions:[],pending:[],closed:[]};
 for(const x of [{...close,commission:null},{...close,ticket:"49"},{...close,partial:true},{...close,comment:"manual"}]){
  assert.equal(await reconcileCycle({...args,closed:[x]}),"RECONCILIATION_MISMATCH");
 }
 assert.equal(writes.length,0);
 assert.equal(await reconcileCycle({...args,closed:[close]}),"RECONCILED");
 assert.deepEqual(writes,[["fixture-demo",intent.signal_hash,"47","2026-12-06T12:00:00.000Z",8,0,-1]]);
});

test("submission is blocked when the broker has not verified hedging",async()=>{
 const f=fixture(),roster=f.args.read.roster;
 const records=await roster();
 f.args.read.roster=async()=>({accounts:[{...records[0],marginMode:"netting"}]});
 assert.equal((await execute(f.args)).status,"HEDGING_ACCOUNT_REQUIRED");
 assert.equal(f.stats().sends,0);
});

test("short sizing uses bid and preserves the same EUR risk ceiling",()=>{
 const f=fixture(),{signal,clock,approval}=f.args,now=clock();
 const plan={...signal.plan,side:-1,reference:100.01,stop:101,target:97};
 const spec={name:"XAUUSD",specSource:"broker",tickValueCurrency:{source:"wire",code:"EUR"},tickSize:.01,tickValueAccount:1,point:.01,volumeMin:.01,volumeStep:.01,volumeMax:10,stopLevel:1,freezeLevel:1,digits:2};
 const tick={symbol:"XAUUSD",broker_clock_verified:true,source_at:now,bid:100,ask:100.02};
 const order=requestFor(plan,"XAUUSD",tick,spec,3000,approval.risk_pct,now);
 assert.equal(order.ok,true);
 assert.equal(order.request.side,"SELL");
 assert.equal(order.request.stopLoss,101);
 assert.equal(order.request.takeProfit,97);
 assert.ok(order.risk_eur<=7.5);
 assert.equal(requestFor({...plan,stop:99},"XAUUSD",tick,spec,3000,approval.risk_pct,now).ok,false);
});

test("missing and insufficient terminal margin prove no submission",async()=>{
 const f=fixture();
 assert.equal((await execute({...f.args,read:{...f.args.read,marginCheck:undefined}})).status,"BROKER_MARGIN_UNVERIFIED");
 const realProof=f.args.read.marginCheck;
 const read={...f.args.read,marginCheck:async p=>({...await realProof(p),required_eur:2900})};
 assert.equal((await execute({...f.args,read})).status,"INSUFFICIENT_FREE_MARGIN");
 assert.equal(f.stats().sends,0);
});
test("quotes or contracts that change after reservation block even if the request lots match",async()=>{
 const f=fixture(),base=f.args.probe;
 let hits=0;
 const probe=async()=>{const p=await base();
 if(++hits===2){p.ticks.XAUUSD={...p.ticks.XAUUSD,bid:100.001};}
 return p;};
 assert.equal((await execute({...f.args,probe})).status,"FINAL_ORDER_CHANGED");
 assert.equal(f.stats().state,"NOT_SENT");
 assert.equal(f.stats().sends,0);
});
test("broker throttle is an uncertain submission and cannot cause an automatic retry",async()=>{
 const f=fixture({rateLimit:true});
 const first=await execute(f.args);
 assert.equal(first.status,"BROKER_RATE_LIMIT_UNKNOWN");
 assert.equal(first.submission_attempted,true);
 assert.equal((await execute(f.args)).status,"DUPLICATE_SIGNAL");
 assert.equal(f.stats().sends,1);
});
test("a database outage or emergency stop at the submission fence sends nothing",async()=>{
 for(const bad of ["outage","EMERGENCY_HALT"]){
  const f=fixture(),base=f.args.sql;
  const sql=async(q,p)=>{if(!q.includes(".pre_submit("))return base(q,p);
   if(bad==="outage")throw Error("DB_UNAVAILABLE");return [{result:bad}];};
  const r=await execute({...f.args,sql});
  assert.equal(r.status,bad==="outage"?"SUBMISSION_FENCE_UNAVAILABLE":bad);
  assert.equal(f.stats().state,bad==="outage"?"SUBMITTING":"NOT_SENT");
  assert.equal(f.stats().sends,0);
 }
});
test("simultaneous workers share one reservation and never send a duplicate",async()=>{
 const f=fixture();
 const results=await Promise.all([execute(f.args),execute(f.args)]);
 assert.deepEqual(results.map(x=>x.status).sort(),["ACK_PENDING_RECONCILIATION","DUPLICATE_SIGNAL"]);
 assert.equal(f.stats().sends,1);
});
test("a consumed or unconfirmed fence never releases the pending intent",async()=>{
 for(const token of [null,"SUBMISSION_FENCE_ALREADY_CONSUMED"]){
  const f=fixture(),base=f.args.sql;
  const sql=(q,p)=>q.includes(".pre_submit(")?Promise.resolve(token?[{result:token}]:[]):base(q,p);
  assert.equal((await execute({...f.args,sql})).status,token??"SUBMISSION_FENCE_UNAVAILABLE");
  assert.equal(f.stats().state,"SUBMITTING");
  assert.equal(f.stats().sends,0);
 }
});
test("owned position protection requires exact volume and target, with no looser stop",async()=>{
 const {positionProtection}=await import("../worker/realtime/order-gateway.mjs");
 const p={volume:.21,stopLoss:98.5,takeProfit:103},i={volume:".21",stop_loss:"99",take_profit:"103",side:1};
 assert.equal(positionProtection(p,i),false);
 assert.equal(positionProtection({...p,stopLoss:99},i),true);
 assert.equal(positionProtection({...p,stopLoss:100,volume:.22},i),false);
 assert.equal(positionProtection({...p,stopLoss:100,takeProfit:null},i),false);
 assert.equal(positionProtection({...p,stopLoss:101,takeProfit:97},{...i,side:-1,stop_loss:102,take_profit:97}),true);
});
test("aligned timeframe freshness expires without widening the M5 limit",async()=>{
 const {signalWindow}=await import("../worker/realtime/meta-demo-execution-core.mjs");
 const start=Date.parse("2026-12-07T04:00:00Z");
 for(const [tf,length] of [["M1",60000],["M5",300000],["M15",900000],["H1",3600000],["H4",14400000]]){
  const p={timeframe:tf,signal:new Date(start).toISOString()};
  assert.equal(signalWindow(p,start+length-1).reason,"SIGNAL_EXPIRED");
  assert.equal(signalWindow(p,start+length).timeframe,tf);
  assert.equal(signalWindow(p,start+length+Math.min(length,300000)).reason,"SIGNAL_EXPIRED");
  assert.equal(signalWindow({...p,signal:new Date(start+1000).toISOString()},start+length).reason,"SIGNAL_TIMEFRAME_OR_GRID");
 }
});
