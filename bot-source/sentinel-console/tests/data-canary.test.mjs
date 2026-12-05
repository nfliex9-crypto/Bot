import test from "node:test";import assert from "node:assert/strict";
import canary,{parity} from "../worker/cloud-trader/data-canary.mjs";
test("canary denies public requests",async()=>{assert.equal((await canary.fetch(new Request("https://test.invalid"))).status,401);assert.equal((await canary.fetch(new Request("https://test.invalid",{method:"POST",body:"{}"}))).status,401)});
test("parity evaluates all OHLC fields and never permits execution",()=>{const r=parity([{time:0,open:100,high:101,low:99,close:100}],[{timestamp:0,open:100,high:102,low:99,close:100}],300000,300000);assert.equal(r.matched,1);assert.ok(r.max_ohlc_diff_bps>90);assert.equal(r.execution_enabled,false)});
