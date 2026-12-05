"use strict";
// Cursor PR #1: pullback_entry.py and break_of_structure.py.
// Closed-bar price hypotheses, not evidence of institutional orders or stop liquidity.
// No execution, broker access, credentials, or model training.
const FAMILIES=Object.freeze(["smc_order_block_retest","smc_midpoint_retest","smc_bos_level_retest"]);
const finite=Number.isFinite;
function valid(b){
 return b&&[b.open,b.high,b.low,b.close].every(finite)&&b.low>0&&
 b.high>=Math.max(b.open,b.close)&&b.low<=Math.min(b.open,b.close);
}
function detect(family,bars,ind,i,{lookback=20,atrTrigger=1.7}={}){
 if(!FAMILIES.includes(family)||!Array.isArray(bars)||!Array.isArray(ind)||
 !Number.isInteger(i)||!Number.isInteger(lookback)||lookback<5||lookback>50||
 !finite(atrTrigger)||atrTrigger<1.2||atrTrigger>2.7||i<lookback+16||i>=bars.length)return null;
 const last=bars[i],v=ind[i],first=i-lookback-14,window=bars.slice(first,i+1);
 if(!window.every(valid)||!v||!finite(v.atr)||v.atr<=0||
 !finite(v.ema20)||!finite(v.ema50)||v.ema20===v.ema50)return null;
 const step=last.timestamp-bars[i-1].timestamp;
 if(!Number.isSafeInteger(step)||step<=0||!window.every((b,k)=>Number.isSafeInteger(b.timestamp)&&(!k||b.timestamp-window[k-1].timestamp===step)))return null;
 const side=v.ema20>v.ema50?1:-1;
 // Search newest confirmed impulse first. Sweep must precede the break, and
 // the level to be broken must exist BEFORE the sweep.
 for(let k=i-2;k>=i-10;k--){
  const bos=bars[k],atr=ind[k-1]?.atr;
  if(!finite(atr)||atr<=0||side*(bos.close-bos.open)<atr*atrTrigger||
     Math.abs(bos.close-bos.open)<.6*(bos.high-bos.low))continue;
  for(let s=k-1;s>=k-4;s--){
   const sweep=bars[s],prior=bars.slice(s-lookback,s);
   if(prior.length!==lookback)continue;
   const hi=Math.max(...prior.map(b=>b.high)),lo=Math.min(...prior.map(b=>b.low));
   const long=sweep.low<lo&&sweep.close>lo&&sweep.close<=hi;
   const short=sweep.high>hi&&sweep.close<hi&&sweep.close>=lo;
   if(long===short||!(side===1?long:short))continue;
   const level=side===1?hi:lo;
   if(side*(bos.close-level)<=0||
     bars.slice(s+1,k).some(b=>side*(b.close-level)>0||
       (side===1?b.low<sweep.low:b.high>sweep.high)))continue;
   if(side===1?bos.low<sweep.low:bos.high>sweep.high)continue;
   let lower,upper,origin=s;
   if(family==="smc_order_block_retest"){
    // Most recent opposing candle before displacement, at/after sweep.
    let j=k-1;while(j>=s&&side*(bars[j].close-bars[j].open)>=0)j--;
    if(j<s)continue;
    origin=j;lower=bars[j].low;upper=bars[j].high;
   }else if(family==="smc_midpoint_retest"){
    const mid=side===1?(sweep.low+bos.high)/2:(sweep.high+bos.low)/2;
    lower=mid-.1*atr;upper=mid+.1*atr;
   }else{
    lower=level-.1*atr;upper=level+.1*atr;
   }
   if(!finite(lower)||!finite(upper)||lower<=0||upper<=lower||
     (side===1?bos.close<=upper:bos.close>=lower))continue;
   // Only the first revisit after break. No same-bar or hindsight entry.
   const untouched=bars.slice(k+1,i).every(b=>side===1?b.low>upper:b.high<lower);
   if(!untouched)continue;
   const rejection=side===1?
     last.low<=upper&&last.low>=lower-.1*atr&&last.close>upper&&last.close>last.open:
     last.high>=lower&&last.high<=upper+.1*atr&&last.close<lower&&last.close<last.open;
   if(!rejection)continue;
   return {family,side,signal_time:last.timestamp,sweep_time:sweep.timestamp,
    bos_time:bos.timestamp,zone_origin:bars[origin].timestamp,lower,upper,
    evidence:"CLOSED_OHLC_PRICE_PATTERN_ONLY",orders_enabled:false,edge_verified:false};
  }
 }
 return null;
}
module.exports={FAMILIES,detect};
