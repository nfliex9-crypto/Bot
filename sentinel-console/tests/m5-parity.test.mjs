import test from "node:test";import assert from "node:assert/strict";import {compareM5} from "../worker/realtime/minute-learning.mjs";
const t=Date.UTC(2026,11,3,11);const b=Array.from({length:5},(_,i)=>({time:t+i*60000,o:100+i,h:102+i,l:99+i,c:101+i}));
test("M5 parity requires all five closed minute bars",()=>{const a=[{time:t,o:100,h:106,l:99,c:105}];assert.equal(compareM5(b,a,t+300000)[0].max_bps,0);assert.equal(compareM5(b.slice(1),a,t+300000).length,0);assert.equal(compareM5(b,[{...a[0],h:107}],t+300000)[0].within_0_1bps,false);});
