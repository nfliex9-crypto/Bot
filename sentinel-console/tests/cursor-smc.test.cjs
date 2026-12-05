"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const smc=require("../brain/cursor-smc.js"),factory=require("../brain/strategy-factory.js");
const TF=300000;
function fixture(family,side=1){
 const bars=Array.from({length:100},(_,i)=>({timestamp:1700000000000+i*TF,open:100,high:101,low:99,close:100}));
 const put=(i,open,high,low,close)=>Object.assign(bars[i],{open,high,low,close});
 put(90,100,100.7,98,100.3);put(91,100.5,100.7,99.6,99.8);
 put(92,100,102.2,99.8,102);put(93,102,103,101.5,102.5);
 put(94,102.5,103,101.5,102.6);
 const low=family==="smc_order_block_retest"?100.5:family==="smc_midpoint_retest"?100.1:101;
 put(95,102,103,low,102.8);
 if(side===-1)for(const b of bars){const {open,high,low,close}=b;Object.assign(b,{open:200-open,high:200-low,low:200-high,close:200-close});}
 const ind=bars.map(()=>({atr:.5,ema20:side===1?101:99,ema50:100}));
 return {bars,ind,i:95};
}
for(const family of smc.FAMILIES){
 test(family+" recognizes causal long/short retests",()=>{
  for(const side of [1,-1]){
   const {bars,ind,i}=fixture(family,side),spec=factory.makeSpec(family);
   const d=smc.detect(family,bars,ind,i,spec);
   assert.ok(d);assert.equal(d.side,side);assert.equal(d.orders_enabled,false);
   assert.ok(d.sweep_time<d.bos_time&&d.bos_time<d.signal_time);
   assert.equal(factory.signal(spec,bars,ind,i),side);
   const mutated=bars.map((b,k)=>k>i?{...b,open:500,close:500,low:499,high:501}:b);
   assert.deepEqual(smc.detect(family,mutated,ind,i,spec),d);
  }
 });
 test(family+" rejects repeat touch, missing bar, and invalid break",()=>{
  const {bars,ind,i}=fixture(family);
  const old=bars[94];bars[94]={...old,low:99.5};
  assert.equal(smc.detect(family,bars,ind,i),null);
  bars[94]=old;bars[94]={...old,timestamp:old.timestamp+1};
  assert.equal(smc.detect(family,bars,ind,i),null);
  bars[94]=old;bars[92]={...bars[92],close:100.5};
  assert.equal(smc.detect(family,bars,ind,i),null);
 });
}
test("new hypotheses enter factory without enabling execution",()=>{
 const seeds=factory.seeds();assert.equal(seeds.length,28);
 for(const family of smc.FAMILIES)assert.equal(seeds.filter(s=>s.family===family).length,4);
 assert.equal(new Set(seeds.map(x=>x.id)).size,seeds.length);
 assert.equal(factory.scoreFamily([],{coverage:"partial"}).orders_enabled,false);
});
