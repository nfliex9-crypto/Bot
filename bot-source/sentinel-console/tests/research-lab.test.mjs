import test from "node:test";import assert from "node:assert/strict";import {normalizeSpot,parseCalendar,economic,parseEcb,parseFed,eventResponse} from "../worker/realtime/public-context.mjs";import app from "../worker/realtime/research-lab.mjs";
const t=Date.UTC(2026,11,3,11);
test("spot candle closed, exchange instrument distinct",()=>{const v=normalizeSpot([[t/1000-60,99,102,100,101,2],[t/1000,100,103,101,102,1]],t);assert.equal(v.length,1);assert.equal(v[0].c,101);});
test("official calendar eastern timezone converts to UTC",()=>{const raw="BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Employment Situation\nDTSTART;TZID=America/New_York:20261204T083000\nEND:VEVENT\nEND:VCALENDAR";assert.equal(parseCalendar(raw,t)[0].at,"2026-12-04T13:30:00.000Z");});
test("calendar unavailable is explicitly snapshot only",async()=>{const r=await economic(t,async()=>({ok:false,status:403}));assert.equal(r.status,"VERIFIED_SNAPSHOT_NOT_LIVE");assert.equal(r.actual_surprise_available,false);});
test("public request denied",async()=>assert.equal((await app.fetch(new Request("https://test.invalid"))).status,401));

test("daily FX reference not a live execution price",()=>{const r=parseEcb("<Cube time='2026-12-02'><Cube currency='USD' rate='1.1'/><Cube currency='GBP' rate='0.8'/></Cube>",t);assert.equal(r.rates.USD,1.1);assert.equal(r.execution_enabled,false);});
test("official news parses published metadata only",()=>{const r=parseFed("<rss><item><title>Policy statement</title><pubDate>Wed, 02 Dec 2026 19:00:00 GMT</pubDate></item></rss>",t);assert.equal(r[0].title,"Policy statement");});
test("event study refuses incomplete window",()=>assert.equal(eventResponse({at:new Date(t).toISOString()},[],t+900000).status,"GAP"));
