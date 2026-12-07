import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {selectMarkets,learn} from '../worker/realtime/meta-forex-existing-minute.mjs';const src=readFileSync(new URL('../worker/realtime/meta-forex-existing-minute.mjs',import.meta.url),'utf8');
test('reuse existing minute trigger with separate pinned read-only account',()=>{assert.match(src,/NAME="sentinel-learning-minute"/);assert.match(src,/a\.id===binding\[0\]\.provider_id/);assert.match(src,/META_BINDING_REQUIRED/);assert.match(src,/method:"GET",headers:\{Authorization:/);assert.doesNotMatch(src,/FusionMarkets-Demo|EXPECTED_META_ACCOUNT_ID|"BTCUSD"/);});
test('existing worker only learns new broker observations',()=>{const bars=[0,1,2,3].map(i=>({time:(i+1)*60000,o:10+i,h:12+i,l:9+i,c:11+i}));assert.ok(learn(null,bars).observations.every(x=>x.source==='TICKERALL_METAQUOTES_DEMO_M1'&&x.execution_enabled===false));assert.deepEqual(selectMarkets(['BTCUSD','ETHUSD'],0),[]);});

test('research always prioritizes both exact broker symbols and rotates the remainder by poll',()=>{
 const catalog=['XAUUSD','EURUSD','GBPUSD','AUDUSD'];
 assert.deepEqual(selectMarkets(catalog,0),['XAUUSD','EURUSD','GBPUSD']);
 assert.deepEqual(selectMarkets(catalog,30*60000),['XAUUSD','EURUSD','AUDUSD']);
 assert.deepEqual(selectMarkets([...catalog,'XAUUSD'],0),['EURUSD','GBPUSD']);
});
