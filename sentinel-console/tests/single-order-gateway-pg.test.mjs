import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {PGlite} from "@electric-sql/pglite";
import G from "../worker/order-gateway/gateway.cjs";
import adapters from "../worker/order-gateway/signal-adapters.cjs";
const migration=fs.readFileSync(new URL("../migrations/2026-12-05-single-order-gateway.sql",import.meta.url),"utf8");
async function fixture(t,{approval=true,equity=3000,positions=[],onSpec=null,timeout=false}={}){
 const db=new PGlite();t.after(()=>db.close());
 await db.exec('CREATE ROLE sentinel_demo_executor NOLOGIN');
 await db.exec(migration);
 await db.exec("INSERT INTO sentinel_gateway.account_policy(account_id,server,expected_last4,enabled) VALUES('fixture-demo','MetaQuotes-Demo','1234',true); INSERT INTO sentinel_gateway.symbol_policy VALUES('fixture-demo','XAUUSD',10); INSERT INTO sentinel_gateway.day_equity SELECT 'fixture-demo',(now() AT TIME ZONE 'UTC')::date,3000,'VERIFIED_BROKER_DAY_OPEN',date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';");
 if(approval)await db.exec("INSERT INTO sentinel_gateway.strategy_approval(account_id,strategy_id,symbol,approved_by,expires_at,risk_pct,protocol_ref,evidence_ref,shadow_trades,shadow_days) VALUES('fixture-demo','TEST_FIXTURE','XAUUSD','fixture-owner',now()+interval '1 day',0.25,'fixture-protocol','fixture-evidence',20,10)");
 const now=Date.now(),bar=Math.floor(now/300000)*300000-300000;
 const signal={strategy_id:"TEST_FIXTURE",symbol:"XAUUSD",side:1,bar_time:new Date(bar).toISOString(),period_ms:300000,stop:99,target:103};
 const roster={id:"fixture-demo",broker:"mt5",isDemo:true,hot:true,readOnly:false,server:"MetaQuotes-Demo",accountNumber:"****1234"};
 const detail={...roster,status:"online",positions,account:{accountType:"demo",currency:"EUR",equity}};
 const spec={name:"XAUUSD",specSource:"broker",tickValueCurrency:{source:"wire",code:"EUR"},tickSize:.01,tickValueAccount:1,point:.01,volumeMin:.01,volumeStep:.01,volumeMax:10,stopLevel:1,freezeLevel:1,digits:2};
 const tick={symbol:"XAUUSD",broker_clock_verified:true,source_at:now,bid:100,ask:100.02};
 const sql=async(q,p=[])=>(await db.query(q,p)).rows;
 const calls=[];let specs=0;
 const read={accounts:async()=>[roster],account:async()=>detail,orders:async()=>[],history:async()=>[],spec:async()=>{if(onSpec)await onSpec(++specs,db);return {spec};}};
 const options={sql,read,quote:async()=>tick,token:"fixture_token_not_real",accountId:"fixture-demo",signal,dryRun:false,env:{},clock:()=>now,fetcher:async(url,opt)=>{calls.push({url,opt});if(timeout)throw Error("fixture timeout");return {ok:true,json:async()=>({ticket:"123456"})};}};
 const run=(extra={})=>G.execute({...options,...extra});
 return {db,sql,run,calls,signal,spec,tick,now,detail,options};
}
test("real PostgreSQL: duplicate signal reserves and sends once, with deterministic header",async t=>{
 const x=await fixture(t);const rs=await Promise.all([x.run(),x.run(),x.run()]);
 assert.equal(x.calls.length,1);assert.equal(rs.filter(r=>r.orders_sent===1).length,1);
 assert.equal(x.calls[0].opt.headers["Idempotency-Key"],G.signalHash(x.signal));
 assert.equal(x.calls[0].opt.method,"POST");
 const rows=await x.sql("SELECT status,risk_pct,risk_eur,broker_ticket FROM sentinel_gateway.intent");
 assert.equal(rows.length,1);assert.equal(rows[0].status,"ACK");assert.equal(Number(rows[0].risk_pct),.25);assert.ok(Number(rows[0].risk_eur)<=7.5);assert.equal(rows[0].broker_ticket,"123456");
 assert.equal((await x.run()).orders_sent,0);assert.equal(x.calls.length,1);
 console.log("SQL duplicate fixture:",JSON.stringify(rows));
});
test("real PostgreSQL: missing approval logs NOT_SENT, no reservation",async t=>{
 const x=await fixture(t,{approval:false});const r=await x.run();
 assert.equal(r.reason,"STRATEGY_NOT_APPROVED");assert.equal(x.calls.length,0);
 assert.equal((await x.sql("SELECT count(*)::int AS n FROM sentinel_gateway.intent"))[0].n,0);
 assert.equal((await x.sql("SELECT reason FROM sentinel_gateway.decision ORDER BY id DESC LIMIT 1"))[0].reason,"STRATEGY_NOT_APPROVED");
});
test("real PostgreSQL: revoke during final broker check prevents send and marks NOT_SENT",async t=>{
 const x=await fixture(t,{onSpec:async(n,db)=>{if(n===2)await db.exec("UPDATE sentinel_gateway.strategy_approval SET revoked_at=now()");}});
 const r=await x.run();assert.equal(r.reason,"STRATEGY_NOT_APPROVED");assert.equal(x.calls.length,0);
 assert.equal((await x.sql("SELECT status FROM sentinel_gateway.intent"))[0].status,"NOT_SENT");
});
test("real PostgreSQL: hard risk cap and expiry rejected by SQL constraints",async t=>{
 const x=await fixture(t);
 await assert.rejects(x.db.exec("UPDATE sentinel_gateway.account_policy SET risk_pct=0.251"));
 await assert.rejects(x.db.exec("UPDATE sentinel_gateway.strategy_approval SET risk_pct=2"));
 await assert.rejects(x.db.exec("UPDATE sentinel_gateway.strategy_approval SET expires_at=approved_at+interval '31 days'"));
 await assert.rejects(x.db.exec("INSERT INTO sentinel_gateway.intent(account_id,signal_hash,strategy_id,symbol,bar_time,side,comment,status,equity,risk_pct,risk_eur,spread_bps,request) VALUES('fixture-demo',repeat('a',64),'x','XAUUSD',now(),1,'fixture-bad','RESERVED',3000,0.25,8,1,'{}')"));
 await assert.rejects(x.db.exec("INSERT INTO sentinel_gateway.intent(account_id,signal_hash,strategy_id,symbol,bar_time,side,comment,status,equity,risk_pct,risk_eur,spread_bps,request) VALUES('fixture-demo',repeat('b',64),'x','XAUUSD',now(),1,'fixture-bad2','RESERVED',3000,0.26,7,1,'{}')"));
});
test("real PostgreSQL: 1% equity loss blocks entry, missing verified day baseline blocks",async t=>{
 const x=await fixture(t,{equity:2970});
 assert.equal((await x.run()).reason,"DAILY_LOSS_CAP");assert.equal(x.calls.length,0);
 await x.db.exec("DELETE FROM sentinel_gateway.day_equity");
 x.detail.account.equity=3000;assert.equal((await x.run()).reason,"DAY_OPEN_EQUITY_UNVERIFIED");
});
test("real PostgreSQL: 2 daily entries cap, realized losses stop new entries",async t=>{
 const x=await fixture(t);
 await x.db.exec("INSERT INTO sentinel_gateway.intent(account_id,signal_hash,strategy_id,symbol,bar_time,side,comment,status,equity,risk_pct,risk_eur,spread_bps,request,net_eur,closed_at) VALUES('fixture-demo',repeat('a',64),'x','XAUUSD',now(),1,'fixture-close-a','CLOSED',3000,0.25,7,1,'{}',-16,now()),('fixture-demo',repeat('b',64),'x','XAUUSD',now(),1,'fixture-close-b','CLOSED',3000,0.25,7,1,'{}',-14,now())");
 assert.equal((await x.run()).reason,"DAILY_LOSS_CAP");
 await x.db.exec("UPDATE sentinel_gateway.intent SET net_eur=0");
 assert.equal((await x.run()).reason,"DAILY_TRADE_CAP");assert.equal(x.calls.length,0);
});
test("real PostgreSQL: orphan bot position blocks; manual position never touched",async t=>{
 const orphan={ticket:"77",comment:"SMD-"+"a".repeat(20),symbol:"XAUUSD",side:"BUY"};
 const manual={ticket:"88",comment:"manual",symbol:"XAUUSD",side:"BUY"};
 const x=await fixture(t,{positions:[orphan,manual]});const r=await x.run();
 assert.equal(r.reason,"RECONCILIATION_OR_ACTIVE_POSITION");assert.equal(x.calls.length,0);
 const rec=(await x.sql("SELECT blocked,detail FROM sentinel_gateway.reconciliation"))[0];assert.equal(rec.blocked,true);assert.equal(rec.detail.manual,1);assert.equal(rec.detail.orphans,1);
 x.detail.positions=[manual];const dry=await x.run({dryRun:true});
 assert.equal(dry.reason,"DRY_RUN_WOULD_RESERVE");assert.equal(x.calls.length,0);assert.deepEqual(x.detail.positions,[manual]);
});
test("real PostgreSQL: ambiguous timeout UNKNOWN, no retransmission",async t=>{
 const x=await fixture(t,{timeout:true});assert.equal((await x.run()).status,"UNKNOWN");
 assert.equal((await x.sql("SELECT status FROM sentinel_gateway.intent"))[0].status,"UNKNOWN");
 assert.equal((await x.run()).orders_sent,0);assert.equal(x.calls.length,1);
});
test("minimum lot above risk is skipped; stale clock and live account are refused",async t=>{
 const x=await fixture(t);
 assert.equal(G.buildOrder(x.signal,x.tick,{...x.spec,tickValueAccount:100},3000,.25,10,x.now).reason,"BELOW_MIN_VOLUME");
 assert.equal(G.buildOrder(x.signal,x.tick,x.spec,3000,2,10,x.now).reason,"RISK_LIMIT");
 assert.equal(G.buildOrder(x.signal,{...x.tick,source_at:x.now-11000},x.spec,3000,.25,10,x.now).ok,false);
 x.detail.server="MetaQuotes-Live";assert.equal((await x.run()).reason,"DEMO_IDENTITY_UNVERIFIED");assert.equal(x.calls.length,0);
});
test("Brain V12 adapter accepts only an exact single-leg market plan; no submit function",()=>{
 const p={symbol:"XAUUSD",strategyId:"v12-test",side:"BUY",timeframe:"M15",bar_time:Date.UTC(2026,11,4,0),entryType:"market",stop:99,tp2:103,legs:[{fraction:1,takeProfit:103}]};
 assert.equal(adapters.fromBrainV12(p).stop,99);assert.equal(adapters.fromBrainV12({...p,entryType:"limit"}),null);
 assert.equal(adapters.fromBrainV12({...p,legs:[{fraction:.5,takeProfit:102},{fraction:.5,takeProfit:103}]}),null);
});
test("single Node broker order transport; no direct submit or order POST outside gateway",()=>{
 const root=path.dirname(new URL("../package.json",import.meta.url).pathname),bad=[];
 function scan(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())scan(f);else if(/\.(?:mjs|cjs|js)$/.test(e.name)&&!f.endsWith("/worker/order-gateway/gateway.cjs")){const s=fs.readFileSync(f,"utf8");if(/\.submit\s*\(|\bsubmit\s*:\s*|(?:["']POST["'].{0,180}\/orders|\/orders.{0,180}["']POST["'])/s.test(s))bad.push(path.relative(root,f));}}}
 for(const d of ["worker","brain","lib","api"])scan(path.join(root,d));
 assert.deepEqual(bad,[]);
});

test("real PostgreSQL restricted executor can reserve and arm, cannot alter owner approvals",async t=>{
 const x=await fixture(t);
 await x.db.exec("SET ROLE sentinel_demo_executor");
 try{
  await assert.rejects(x.db.exec("UPDATE sentinel_gateway.strategy_approval SET risk_pct=0.1"));
  const r=await x.run();assert.equal(r.status,"ACK_PENDING_RECONCILIATION");assert.equal(x.calls.length,1);
 }finally{await x.db.exec("RESET ROLE");}
});
