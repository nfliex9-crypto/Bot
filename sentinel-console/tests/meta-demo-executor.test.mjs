import test from "node:test";import assert from "node:assert/strict";import {approved,identity,requestFor,ownedPosition,management,actionConfirmed} from "../worker/realtime/meta-demo-execution-core.mjs";import executor from "../worker/realtime/meta-demo-executor.mjs";
const now=Date.parse("2026-12-04T06:04:00Z"),a={approved:true,expected_server:"MetaQuotes-Demo",scope:"DEMO_TRIAL_ONLY",provider_id:"fixture-demo",expected_last4:"1234",risk_pct:.25,expires_at:new Date(now+3600000).toISOString()},r={id:a.provider_id,broker:"mt5",isDemo:true,hot:true,readOnly:false,server:a.expected_server,accountNumber:"****1234"},d={...r,status:"online",account:{accountType:"demo",currency:"EUR",equity:3000},positions:[]};
const spec={name:"XAUUSD",specSource:"broker",tickValueCurrency:{source:"wire",code:"EUR"},tickSize:.01,tickValueAccount:1,point:.01,volumeMin:.01,volumeStep:.01,volumeMax:10,stopLevel:1,freezeLevel:1,digits:2};
const tick={symbol:"XAUUSD",broker_clock_verified:true,source_at:now,bid:100,ask:100.02};
const plan={side:1,signal:new Date(now-300000).toISOString(),reference:100.01,atr:1,stop:99,target:103};
test("exact demo consent, identity, server, writable broker, no live",()=>{assert.equal(identity(a,[r],d,now),true);assert.equal(identity(a,[{...r,isDemo:false}],d,now),false);assert.equal(identity(a,[r],{...d,server:"MetaQuotes-Live"},now),false);assert.equal(identity(a,[r],{...d,readOnly:undefined},now),false);assert.equal(approved({...a,risk_pct:.26},now),false);assert.equal(approved({...a,expires_at:new Date(now).toISOString()},now),false);});
test("structure order respects EUR risk and refuses stale tick, absent target and unknown contract",()=>{const x=requestFor(plan,"XAUUSD",tick,spec,3000,.25,now);assert.equal(x.ok,true);assert.ok(x.risk_eur<=7.5);assert.equal(x.request.stopLoss,99);assert.equal(x.request.takeProfit,103);assert.equal(requestFor(plan,"XAUUSD",{...tick,source_at:now-11000},spec,3000,.25,now).ok,false);assert.equal(requestFor({...plan,target:null},"XAUUSD",tick,spec,3000,.25,now).ok,false);assert.equal(requestFor(plan,"XAUUSD",tick,{...spec,tickValueCurrency:{source:"override",code:"EUR"}},3000,.25,now).ok,false);});
test("manual positions never managed",()=>{const p={ticket:"10",comment:"manual",symbol:"XAUUSD",side:"BUY"};assert.equal(ownedPosition(p,{broker_ticket:"10",comment:"SMD-test",symbol:"XAUUSD",side:1}),false);assert.equal(management(p,{broker_ticket:"10",comment:"SMD-test",symbol:"XAUUSD",side:1},[],tick,spec,now),null);});
test("endpoint denies unauthenticated requests",async()=>{assert.equal((await executor.fetch(new Request("https://test.invalid"))).status,405);assert.equal((await executor.fetch(new Request("https://test.invalid",{method:"POST",body:"{}"}))).status,401);});

test("management confirmation requires exact ownership or complete closed intent",()=>{const i={signal_hash:"a",broker_ticket:"10",comment:"SMD-test",symbol:"XAUUSD",side:"1",status:"OPEN"},p={ticket:"10",comment:"SMD-test",symbol:"XAUUSD",side:"BUY",stopLoss:100};assert.equal(actionConfirmed({signal_hash:"a",type:"MODIFY",stop_loss:"100"},i,p),true);assert.equal(actionConfirmed({signal_hash:"a",type:"MODIFY",stop_loss:"100"},i,{...p,comment:"manual"}),false);assert.equal(actionConfirmed({signal_hash:"a",type:"CLOSE"},i,null),false);assert.equal(actionConfirmed({signal_hash:"a",type:"CLOSE"},{...i,status:"CLOSED"},null),true);});

test("gateway schedule requires a separate credential, matching trigger and fresh exact slot",async()=>{
 const {authorizedInvocation}=await import("../worker/realtime/meta-demo-executor.mjs");
 const slot=Date.parse("2026-12-06T12:15:00Z"),mark="fixture-invocation",secret="f".repeat(64);
 const body={version:1,invocation_id:mark,trigger:{name:"sentinel-meta-demo-execution",type:"schedule"},
  data:{scheduled_at:new Date(slot).toISOString()}};
 const req=auth=>new Request("https://fixture.invalid",{headers:{authorization:auth,"x-neon-trigger-invocation-id":mark}});
 assert.equal(authorizedInvocation(req("Bearer "+secret),body,secret,slot+300),slot);
 assert.equal(authorizedInvocation(req("Bearer "+"b".repeat(64)),body,secret,slot+300),null);
 assert.equal(authorizedInvocation(req("Bearer "+secret),body,undefined,slot+300),null);
 assert.equal(authorizedInvocation(req("Bearer "+secret),body,secret,slot+45001),null);
 assert.equal(authorizedInvocation(req("Bearer "+secret),{...body,invocation_id:"different"},secret,slot+300),null);
});

test("authenticated manual dry run uses a separate invocation header and trigger type",async()=>{
 const {authorizedInvocation}=await import("../worker/realtime/meta-demo-executor.mjs");
 const slot=Date.parse("2026-12-06T12:15:00Z"),id="manual-fixture",secret="c".repeat(64);
 const request=new Request("https://fixture.invalid",{headers:{authorization:"Bearer "+secret,"x-sentinel-dry-run-id":id}});
 const body={version:1,invocation_id:id,trigger:{name:"sentinel-meta-demo-execution",type:"manual-dry-run"},data:{scheduled_at:new Date(slot).toISOString()}};
 assert.equal(authorizedInvocation(request,body,secret,slot+200),slot);
 assert.equal(authorizedInvocation(request,{...body,trigger:{...body.trigger,type:"schedule"}},secret,slot+200),null);
 assert.equal(authorizedInvocation(request,body,"a".repeat(64),slot+200),null);
});

test("unauthenticated clock or rejected stream evidence never becomes an execution quote",async()=>{
 const {quoteEvidence}=await import("../worker/realtime/meta-demo-executor.mjs");
 const now=Date.now(),symbol="EURUSD";
 const tick={symbol,bid:1.04,ask:1.05,source_at:now-500,broker_clock_verified:true};
 const rest={symbol,bid:1.06,ask:1.07};
 for(const [t,rejected] of [[{...tick,broker_clock_verified:false},0],[tick,1],[{...tick,source_at:now-11000},0]]){
  assert.deepEqual(quoteEvidence(symbol,t,rest,{rejected},now),
   {status:"REST_QUOTE_CLOCK_UNVERIFIED",bid:1.06,ask:1.07,at:null,execution_quote_verified:false});
 }
 assert.equal(quoteEvidence(symbol,tick,null,{rejected:0},now).execution_quote_verified,true);
 assert.equal(quoteEvidence(symbol,null,{...rest,symbol:"XAUUSD"},{rejected:0},now).bid,null);
});

test("cash and complete trades are separate evidence and cannot backdate UTC equity",async()=>{
 const {riskLedgerEvidence}=await import("../worker/realtime/meta-demo-executor.mjs");
 const page=rows=>({count:rows.length,windowed:true,hasMore:false,nextCursor:null});
 const costs=[{symbol:"EURUSD",complete:true,profit:2,swap:0,commission:-1},
  {symbol:"XAUUSD",complete:true,profit:1,swap:null,commission:0}];
 const trades={...page(costs),trades:costs},cash={...page([]),operations:[]};
 const result=riskLedgerEvidence(trades,cash,{trades,cash});
 const missingCoverage=riskLedgerEvidence({...trades,windowed:undefined},cash,{trades,cash});
 assert.equal(missingCoverage.cost_ledgers.trades.complete_page,true);
 assert.equal(missingCoverage.cost_window_qualified,false);
 assert.equal(result.today.qualified,true);
 assert.equal(result.boundary_equity_status,"DIRECT_BROKER_SNAPSHOT_REQUIRED");
 assert.deepEqual(result.cost_samples,[{symbol:"XAUUSD",complete_cost_samples:0},{symbol:"EURUSD",complete_cost_samples:1}]);
 for(const malformed of [{...cash,hasMore:true},{...cash,coverage:"partial"},{...cash,timeBasis:"broker"},{...cash,windowed:false}]){
  const failed=riskLedgerEvidence(trades,malformed,{trades,cash:malformed});
  assert.equal(failed.today.qualified,false);
  assert.equal(failed.cost_window_qualified,false);
  assert.equal(failed.today.cash.window_qualified,false);
  assert.equal(failed.today.cash.returned_rows,0);
 }
});
