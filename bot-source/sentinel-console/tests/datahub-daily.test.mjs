import test from "node:test";import assert from "node:assert/strict";import {parseEcb,parseBoc,compare,collect} from "../worker/realtime/datahub-daily.mjs";
const slot=Date.parse("2026-12-03T17:00:00Z");
const xml='<Cube time="2026-12-03"><Cube currency="USD" rate="1.1"/><Cube currency="GBP" rate="0.85"/><Cube currency="CAD" rate="1.5"/><Cube currency="JPY" rate="170"/><Cube currency="CHF" rate="0.95"/><Cube currency="AUD" rate="1.7"/></Cube>';
const json={observations:[{d:"2026-12-03",FXEURCAD:{v:"1.5"},FXUSDCAD:{v:"1.36"},FXGBPCAD:{v:"1.76"},FXJPYCAD:{v:"0.0088"},FXCHFCAD:{v:"1.58"},FXAUDCAD:{v:"0.88"}}]};
test("ECB parses only daily reference",()=>{const r=parseEcb(xml,slot);assert.equal(r.rates.USD,1.1);assert.equal(r.execution_enabled,false);assert.throws(()=>parseEcb(xml.replace("2026-12-03","2026-11-01"),slot));});
test("BoC normalizes currency direction",()=>{const r=parseBoc(json,slot);assert.equal(r.rates.CAD,1.5);assert.ok(Math.abs(r.rates.USD-1.5/1.36)<1e-10);});
test("only comparable daily observations",()=>{assert.equal(compare(parseEcb(xml,slot),parseBoc(json,slot)).same_fixing_time,false);assert.equal(compare(null,parseBoc(json,slot)).status,"DIFFERENT_DATES_OR_UNAVAILABLE");});
test("single provider failure is explicit",async()=>{const r=await collect(slot,async url=>url.includes("ecb.europa.eu")?new Response(xml):new Response("",{status:503}));assert.equal(r.status,"ONE_DAILY_REFERENCE_READY");assert.equal(r.sources[1].status,"UNAVAILABLE");});
