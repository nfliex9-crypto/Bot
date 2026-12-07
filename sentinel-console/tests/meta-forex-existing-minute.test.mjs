import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {selectMarkets,learn} from '../worker/realtime/meta-forex-existing-minute.mjs';const src=readFileSync(new URL('../worker/realtime/meta-forex-existing-minute.mjs',import.meta.url),'utf8');
test('reuse existing minute trigger with separate pinned read-only account',()=>{assert.match(src,/NAME="sentinel-learning-minute"/);assert.match(src,/a\.id===binding\[0\]\.provider_id/);assert.match(src,/META_BINDING_REQUIRED/);assert.match(src,/method:"GET",headers:\{Authorization:/);assert.doesNotMatch(src,/FusionMarkets-Demo|EXPECTED_META_ACCOUNT_ID|"BTCUSD"/);});
test('existing worker only learns new broker observations',()=>{const bars=[0,1,2,3].map(i=>({time:(i+1)*60000,o:10+i,h:12+i,l:9+i,c:11+i}));assert.ok(learn(null,bars).observations.every(x=>x.source==='TICKERALL_METAQUOTES_DEMO_M1'&&x.execution_enabled===false));assert.deepEqual(selectMarkets(['BTCUSD','ETHUSD'],0),[]);});

test('research always prioritizes both exact broker symbols and rotates the remainder by poll',()=>{
 const catalog=['XAUUSD','EURUSD','GBPUSD','AUDUSD'];
 assert.deepEqual(selectMarkets(catalog,0),['XAUUSD','EURUSD','GBPUSD']);
 assert.deepEqual(selectMarkets(catalog,30*60000),['XAUUSD','EURUSD','AUDUSD']);
 assert.deepEqual(selectMarkets([...catalog,'XAUUSD'],0),['EURUSD','GBPUSD']);
});

test('research MTF cache only appends complete exact broker bars',async()=>{
 const {collectHigherPage}=await import('../worker/realtime/meta-forex-existing-minute.mjs');
 const slot=Date.parse('2026-12-07T08:30:00Z'),period=15*60000;
 let cached=0,calls=0;
 const sql=async(q,p)=>{
  if(q.startsWith('SELECT'))return [{n:cached}];
  const rows=JSON.parse(p[0]);cached+=rows.length;return rows;
 };
 const read=async(symbol,tf,from,to)=>{
  calls++;assert.equal(to,slot-1);
  return {coverage:'complete',candles:[from,from+period].map(t=>({timestamp:t,open:100,high:101,low:99,close:100}))};
 };
 assert.equal((await collectHigherPage(sql,read,'fixture-demo','XAUUSD','M15',slot,()=>slot+15)).stored,2);
 assert.equal((await collectHigherPage(sql,read,'fixture-demo','XAUUSD','M15',slot,()=>slot+15)).status,'RESEARCH_CACHE_CURRENT');
 assert.equal(calls,1);
 cached=0;
 const gap=await collectHigherPage(sql,async()=>({coverage:'complete',candles:[]}),'fixture-demo','XAUUSD','M15',slot,()=>slot+15);
 assert.equal(gap.status,'MISSING_CLOSED_BARS');
 assert.equal(gap.stored,0);
 assert.equal(cached,0);
});

test('rotating research retains a bounded pending market for forward resolution',()=>{
 const catalog=['XAUUSD','EURUSD','GBPUSD','AUDUSD','USDJPY'];
 assert.deepEqual(selectMarkets(catalog,0,['AUDUSD','USDJPY']),['XAUUSD','EURUSD','AUDUSD','GBPUSD']);
 assert.deepEqual(selectMarkets(catalog,0,['GBPUSD','USDJPY']),['XAUUSD','EURUSD','GBPUSD']);
});
