import test from 'node:test';import assert from 'node:assert/strict';import {fingerprint,cfTrial} from '../worker/realtime/meta-v151-monitor.mjs';
const m=60000,f=15*m,t=Date.parse('2026-12-01T00:00:00Z');
const rows=Array.from({length:320},(_,i)=>({bar_time:new Date(t+i*f).toISOString(),fetched_at:new Date(t+(i+1)*f).toISOString(),open:100+i*.01,high:101+i*.01,low:99+i*.01,close:100.2+i*.01}));
test('DNA warmup, stale and causal close',()=>{assert.equal(fingerprint(rows,t+299*f).status,'WARMUP');const r=fingerprint(rows,t+310*f);assert.equal(r.bars,310);assert.equal(r.status,'DNA_READY');assert.equal(r.decision_use,false);assert.equal(fingerprint(rows,t+322*f).status,'DNA_HISTORICAL_STALE');});
test('DNA missing bar resets event continuity',()=>{const r=fingerprint(rows.filter((_,i)=>i!==150),t+320*f);assert.equal(r.gaps,1);assert.equal(r.execution_enabled,false);});
const trial={issued:new Date(t-1000).toISOString(),entry_at:new Date(t).toISOString(),payload:{distance:1,reward:2,hold:2,side:1},outcome:{status:'RESOLVED',stress_r:-1.1}};
const bs=[{t,o:100,h:103,l:98,c:102},{t:t+m,o:101,h:103,l:100.5,c:102},{t:t+2*m,o:102,h:103,l:101.5,c:102}];
test('CF stop first; later alternatives diagnostic',()=>{const r=cfTrial(trial,bs,t+3*m);assert.equal(r.variants.NOW.PLAN_FIXED,-1.1);assert.equal(r.variants.WAIT1.PLAN_FIXED,1.9);assert.equal(r.attribution,'TIMING_HYPOTHESIS');assert.equal(r.execution_enabled,false);});
test('CF never backdates or bridges missing bars',()=>{assert.equal(cfTrial({...trial,issued:trial.entry_at},bs,t+3*m).status,'INVALID');assert.equal(cfTrial(trial,bs.slice(1),t+40*m).status,'DATA_GAP');assert.equal(cfTrial(trial,bs,t+2*m).status,'PENDING');});
