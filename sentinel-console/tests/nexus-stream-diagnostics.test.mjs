function tickFailure(e,now){
 if(e?.stale===true)return "STALE_FLAG";
 if(e?.stale!==undefined&&e.stale!==false)return "INVALID_STALE_FLAG";
 if(e?.bid===null||e?.ask===null||e?.bid===undefined||e?.ask===undefined)return "MISSING_PRICE";
 if(typeof e.bid!=="number"||typeof e.ask!=="number"||!Number.isFinite(e.bid)||!Number.isFinite(e.ask))return "NON_NUMERIC_PRICE";
 if(e.bid<=0||e.ask<=0)return "NON_POSITIVE_PRICE";
 if(e.ask<=e.bid)return "INVERTED_OR_ZERO_SPREAD";
 if(typeof e.timestamp!=="string"||!e.timestamp)return "MISSING_TIMESTAMP";
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(e.timestamp))return "TIMESTAMP_FORMAT";
 const t=Date.parse(e.timestamp),canonical=e.timestamp.length===20?e.timestamp.slice(0,-1)+".000Z":e.timestamp;
 if(!Number.isSafeInteger(t)||new Date(t).toISOString()!==canonical)return "INVALID_TIMESTAMP";
 if(t>now)return "FUTURE_TIMESTAMP";if(now-t>15000)return "OLD_TIMESTAMP";
 return "VALID_PRICE_TIME";
}

function transportState(status,transport,counts){
 if(status!=="PROBE_WINDOW_COMPLETE")return status;
 if(!transport.opened)return "STREAM_OPEN_TIMEOUT";
 if(Object.values(counts).every(x=>x.frames===0))return transport.subscribed?"SUBSCRIBED_NO_TICKS":transport.messages===0?"OPEN_NO_MESSAGES":"NO_MATCHED_TICK_FRAMES";
 return status;
}

function lifecycleGuard(audit,account){
 const reasons=[];
 if(account?.isDemo!==true||account?.account?.accountType!=="demo"||account?.status!=="online")reasons.push("DEMO_ACCOUNT_NOT_VERIFIED");
 if(audit?.status!=="MATCHED_READ_ONLY")reasons.push("BROKER_RECONCILIATION_REQUIRED");
 if(!Array.isArray(account?.positions)||account.positions.length!==0||audit?.positions!==0)reasons.push("OPEN_OR_UNKNOWN_POSITIONS");
 if(audit?.pending_orders!==0)reasons.push("PENDING_OR_UNKNOWN_ORDERS");
 // Shadow never adopts positions managed by another engine.
 reasons.push("INCUMBENT_EXECUTION_OWNER_NOT_TRANSFERRED","V11_NATIVE_PARITY_NOT_VERIFIED");
 return {status:"SHADOW_BLOCKED_FOR_EXECUTION",reasons,execution_enabled:false,cutover_authorized:false};
}
import assert from "node:assert/strict";
import test from "node:test";
const now=Date.parse("2026-12-02T22:10:00Z"),good={bid:10,ask:11,timestamp:new Date(now-1000).toISOString(),stale:false};
test("classify failed stream frames without weakening quote checks",()=>{for(const [event,status] of [[{"bid":10,"ask":11,"timestamp":"2026-12-02T22:09:59.000Z","stale":false},"VALID_PRICE_TIME"],[{"bid":null,"ask":11,"timestamp":"2026-12-02T22:09:59.000Z","stale":false},"MISSING_PRICE"],[{"bid":10,"ask":"11","timestamp":"2026-12-02T22:09:59.000Z","stale":false},"NON_NUMERIC_PRICE"],[{"bid":0,"ask":11,"timestamp":"2026-12-02T22:09:59.000Z","stale":false},"NON_POSITIVE_PRICE"],[{"bid":10,"ask":10,"timestamp":"2026-12-02T22:09:59.000Z","stale":false},"INVERTED_OR_ZERO_SPREAD"],[{"bid":10,"ask":11,"timestamp":"2026-12-02T22:09:59.000Z","stale":true},"STALE_FLAG"],[{"bid":10,"ask":11,"timestamp":"2026-12-02T22:09:59.000Z","stale":"false"},"INVALID_STALE_FLAG"],[{"bid":10,"ask":11,"timestamp":null,"stale":false},"MISSING_TIMESTAMP"],[{"bid":10,"ask":11,"timestamp":"2026-12-02T22:10:00","stale":false},"TIMESTAMP_FORMAT"],[{"bid":10,"ask":11,"timestamp":"2026-02-30T00:00:00Z","stale":false},"INVALID_TIMESTAMP"],[{"bid":10,"ask":11,"timestamp":"2026-12-02T22:10:00.001Z","stale":false},"FUTURE_TIMESTAMP"],[{"bid":10,"ask":11,"timestamp":"2026-12-02T22:09:44.999Z","stale":false},"OLD_TIMESTAMP"]])assert.equal(tickFailure(event,now),status)});
test("distinguish no subscription, no messages and no ticks",()=>{assert.equal(transportState("PROBE_WINDOW_COMPLETE",{opened:false,messages:0},{A:{frames:0}}),"STREAM_OPEN_TIMEOUT");assert.equal(transportState("PROBE_WINDOW_COMPLETE",{opened:true,subscribed:true,messages:2},{A:{frames:0}}),"SUBSCRIBED_NO_TICKS");assert.equal(transportState("PROBE_WINDOW_COMPLETE",{opened:true,messages:0},{A:{frames:0}}),"OPEN_NO_MESSAGES")});
test("lifecycle stays shadow for a matched existing position",()=>{const p=lifecycleGuard({status:"MATCHED_READ_ONLY",positions:1,pending_orders:0},{isDemo:true,status:"online",account:{accountType:"demo"},positions:[{}]});assert.ok(p.reasons.includes("OPEN_OR_UNKNOWN_POSITIONS"));assert.equal(p.execution_enabled,false);assert.equal(p.cutover_authorized,false)});
