"use strict";
// Closed-bar, research-only regimes and independently evaluated candidates.
const TF=Object.freeze({M1:60000,M5:300000,M15:900000,H1:3600000});
function ema(xs,n){if(xs.length<n)return null;let x=xs.slice(0,n).reduce((a,b)=>a+b,0)/n;for(const v of xs.slice(n))x+=(v-x)*2/(n+1);return x}
function atr(b,n=14){if(b.length<n+1)return null;return b.slice(-n).reduce((s,x,i)=>{const prev=b[b.length-n+i-1];return s+Math.max(x.high-x.low,Math.abs(x.high-prev.close),Math.abs(x.low-prev.close))},0)/n}
function valid(b,tf,now,min=60){if(!Array.isArray(b)||b.length<min||!TF[tf]||!Number.isSafeInteger(now))return false;
 return b.every((x,i)=>Number.isSafeInteger(x?.time)&&x.time+TF[tf]<=now&&(!i||x.time>b[i-1].time)&&[x.open,x.high,x.low,x.close].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>0)&&x.high>=Math.max(x.open,x.close)&&x.low<=Math.min(x.open,x.close))&&now-b.at(-1).time-TF[tf]<=TF[tf]*2;
}
function regime(b,tf,now){if(!valid(b,tf,now))return {label:"DATA_NOT_READY"};
 const x=b.slice(-21),path=x.slice(1).reduce((s,v,i)=>s+Math.abs(v.close-x[i].close),0);
 const efficiency=path?Math.abs(x.at(-1).close-x[0].close)/path:0;
 const a=atr(b),samples=[];for(let i=15;i<b.length-1;i+=4){const v=atr(b.slice(0,i));if(v>0)samples.push(v)}
 samples.sort((a,b)=>a-b);const mid=samples[Math.floor(samples.length/2)];
 if(!(a>0)||!(mid>0))return {label:"DATA_NOT_READY"};
 const ratio=a/mid,closes=b.map(x=>x.close),fast=ema(closes,20),slow=ema(closes,50);
 return {label:ratio>=1.9?"SHOCK":efficiency>=.38?"TREND":efficiency<=.19?"RANGE":"MIXED",efficiency,atr_ratio:ratio,atr:a,bias:fast>slow?1:fast<slow?-1:0};
}
function candidates(b,context,tf,contextTf,now){
 const state=regime(b,tf,now),higher=regime(context,contextTf,now);
 const result={mode:"SHADOW_ONLY",execution_enabled:false,regime:state.label,higher_regime:higher.label,signals:[]};
 if(state.label==="DATA_NOT_READY"||higher.label==="DATA_NOT_READY"||state.label==="SHOCK")return result;
 // Do not infer a contiguous setup across a gap in its latest twenty bars.
 const recent=b.slice(-21);if(recent.slice(1).some((x,i)=>x.time-recent[i].time!==TF[tf]))return {...result,reason:"RECENT_BAR_GAP"};
 const x=b.at(-1),p=b.at(-2),cl=b.map(x=>x.close),fast=ema(cl,20),prev=ema(cl.slice(0,-1),20),side=higher.bias,top=Math.max(...recent.slice(0,-1).map(z=>z.high)),low=Math.min(...recent.slice(0,-1).map(z=>z.low));
 function add(family,direction){result.signals.push({family,side:direction,bar_time:x.time,atr:state.atr,stop_atr:1.5,reward_r:2,regime:state.label,edge_verified:false})}
 if(side!==0&&(state.label==="TREND"||state.label==="MIXED")){
  if(state.bias===side&&(side===1?p.close<=prev&&x.close>fast:p.close>=prev&&x.close<fast))add("trend_pullback",side);
  if(state.bias===side&&(side===1?x.close>top:x.close<low))add("donchian_breakout",side);
 }
 if(state.label==="RANGE"||state.label==="MIXED"){
  if(x.low<low&&x.close>low&&x.close>x.open&&side>=0)add("range_sweep_reclaim",1);
  if(x.high>top&&x.close<top&&x.close<x.open&&side<=0)add("range_sweep_reclaim",-1);
 }
 return result;
}
function reviewGate({train,validation,holdout,forward,completeCosts=false}={}){
 const ok=x=>x&&Number.isFinite(x.expectancy_r)&&x.expectancy_r>0&&Number.isFinite(x.profit_factor)&&x.profit_factor>1.15&&Number.isFinite(x.max_closed_r_drawdown)&&x.max_closed_r_drawdown<=10;
 const checks={complete_costs:completeCosts===true,train:ok(train)&&train.n>=60,validation:ok(validation)&&validation.n>=30,holdout:ok(holdout)&&holdout.n>=30,forward:ok(forward)&&forward.n>=30};
 return {checks,status:Object.values(checks).every(Boolean)?"MANUAL_DEMO_REVIEW":"RESEARCH_ONLY",execution_enabled:false,auto_promotion:false};
}
module.exports={TF,ema,atr,valid,regime,candidates,reviewGate};
