"use strict";
function validProofTick(proof,symbol,now,maxAge=15000){
 if(!proof||!["ALL_BROKER_CLOCKS_OBSERVED","PROBE_WINDOW_COMPLETE"].includes(proof.status)||proof.transport?.rejected>0)return null;
 const t=proof.ticks?.[symbol];
 if(!t||t.symbol!==symbol||t.broker_clock_verified!==true||!Number.isSafeInteger(t.source_at)||!Number.isSafeInteger(now)||now<t.source_at||now-t.source_at>maxAge||typeof t.bid!=="number"||typeof t.ask!=="number"||!Number.isFinite(t.bid)||!Number.isFinite(t.ask)||t.bid<=0||t.ask<=t.bid)return null;
 return t;
}

function flatAudit(s,now){
 const a=s?.audit,t=Date.parse(s?.observed_at);
 return !!(Number.isSafeInteger(now)&&Number.isFinite(t)&&now>=t&&now-t<=480000&&a?.status==="MATCHED_READ_ONLY"&&a.book_verified===true&&a.history_complete===true&&a.order_history_complete===true&&a.positions===0&&a.pending_orders===0&&a.unknown===0&&a.unowned_positions===0&&a.fill_mismatches===0&&a.partial_or_ambiguous===0&&a.confirmed_open===0&&Number.isInteger(a.confirmed_closed)&&a.confirmed_closed>=0&&a.matching_fill_amounts===a.confirmed_closed);
}

function rankTrial({symbol,signal,m15,h1,tick,spec,performance,currency,now}){
 const no=reason=>({ok:false,reason,score:null}),n=x=>typeof x==="number"&&Number.isFinite(x),clip=(x,a,b)=>Math.max(a,Math.min(b,x));
 const fast=typeof signal?.family==="string"&&signal.family.endsWith("_m5"),period=fast?300000:900000;
 if(!signal||signal.symbol!==symbol||!["pdf_sweep_bos","pdf_fvg_retest","pdf_sweep_bos_m5","pdf_fvg_retest_m5"].includes(signal.family)||(fast?signal.timeframe!=="M5":signal.timeframe!==undefined&&signal.timeframe!=="M15")||![-1,1].includes(signal.side)||!n(signal.atr)||signal.atr<=0||!n(signal.stop_atr)||signal.stop_atr<=0)return no("SOURCE_SIGNAL_REQUIRED");
 if(!Array.isArray(m15)||m15.length<110||!Array.isArray(h1)||h1.length<90||signal.bar_time!==m15.at(-1)?.time||m15.at(-1).time+period>now||now-m15.at(-1).time-period>period||h1.at(-1).time+3600000>now||now-h1.at(-1).time-3600000>7200000)return no("HISTORY_NOT_FRESH");
 if(!m15.slice(-28).every((x,i,a)=>Number.isSafeInteger(x.time)&&x.time%period===0&&[x.open,x.high,x.low,x.close].every(p=>n(p)&&p>0)&&x.high>=Math.max(x.open,x.close)&&x.low<=Math.min(x.open,x.close)&&(!i||x.time-a[i-1].time===period)))return no("RECENT_BAR_GAP");
 if(!tick||tick.symbol!==symbol||tick.broker_clock_verified!==true||!Number.isSafeInteger(tick.source_at)||now-tick.source_at<0||now-tick.source_at>15000||!n(tick.bid)||!n(tick.ask)||tick.ask<=tick.bid||tick.bid<=0)return no("BROKER_CLOCK_REQUIRED");
 if(!spec||spec.specSource!=="broker"||(spec.name!==undefined&&spec.name!==symbol)||spec.tickValueCurrency?.source!=="wire"||spec.tickValueCurrency?.code!==currency||!n(spec.tickValueAccount)||spec.tickValueAccount<=0||!n(spec.tickSize)||spec.tickSize<=0||!n(spec.point)||spec.point<=0||!n(spec.volumeMin)||spec.volumeMin<=0||!n(spec.volumeStep)||spec.volumeStep<=0||!n(spec.volumeMax)||spec.volumeMax<spec.volumeMin||!Number.isInteger(spec.stopLevel)||spec.stopLevel<0||!Number.isInteger(spec.freezeLevel)||spec.freezeLevel<0)return no("CONTRACT_NOT_VERIFIED");
 const last=m15.at(-1),spread=tick.ask-tick.bid,mid=(tick.ask+tick.bid)/2,friction=spread/(signal.atr*signal.stop_atr);
 if(!n(friction)||friction>.20||!n(signal.reference_close)||Math.abs(mid-signal.reference_close)>3*signal.atr+spread)return no("PRICE_OR_SPREAD_GATE");
 const hs=h1.slice(-21);
 if(!hs.every((x,i)=>n(x.close)&&x.close>0&&Number.isSafeInteger(x.time)&&(!i||x.time>hs[i-1].time)))return no("CONTEXT_INVALID");
 const body=clip(signal.side*(last.close-last.open)/signal.atr,0,1),loc=last.high>last.low?clip(signal.side*(2*(last.close-last.low)/(last.high-last.low)-1),0,1):0;
 const path=hs.slice(1).reduce((a,b,i)=>a+Math.abs(b.close-hs[i].close),0);
 const efficiency=path>0?clip(signal.side*(hs.at(-1).close-hs[0].close)/path,0,1):0;
 const count=performance?.count,gain=performance?.gain,loss=performance?.loss;
 const support=Number.isSafeInteger(count)&&count>=30&&n(gain)&&gain>=0&&n(loss)&&loss>0;
 if(support&&Number.isSafeInteger(performance?.days)&&performance.days>=5&&gain/loss<.8)return no("BROKER_FORWARD_LOSS_PAUSE");
 const components={signal:30*(body+loc)/2,momentum:25*efficiency,friction:20*clip(1-friction/.2,0,1),history:support?15*clip((gain/loss-1)/.5,0,1):null,flat_exposure:10};
 const score=Math.round(Object.values(components).reduce((a,b)=>a+(b??0),0)*100)/100;
 return {ok:true,score,components,history_supported:support,historical_trades:Number.isSafeInteger(count)?count:null,spread_to_stop:friction};
}

function finalRiskCheck(request,tick,spec,equity,riskPct){
 const valid=x=>typeof x==="number"&&Number.isFinite(x);
 if(!request||!tick||!spec||!["BUY","SELL"].includes(request.side)||![request.volume,request.stopLoss,request.takeProfit,tick.bid,tick.ask,spec.tickSize,spec.tickValueAccount,spec.point,spec.volumeMin,spec.volumeStep,spec.volumeMax,equity,riskPct].every(x=>valid(x)&&x>0)||riskPct>.25||tick.ask<=tick.bid||!Number.isInteger(spec.stopLevel)||spec.stopLevel<0||!Number.isInteger(spec.freezeLevel)||spec.freezeLevel<0)return {ok:false,reason:"FINAL_RISK_INPUT_INVALID"};
 const side=request.side==="BUY"?1:-1,entry=side===1?tick.ask:tick.bid,trigger=side===1?tick.bid:tick.ask,distance=(entry-request.stopLoss)*side,min=Math.max(spec.stopLevel,spec.freezeLevel)*spec.point;
 const aligned=(v,step)=>Math.abs(v/step-Math.round(v/step))<=1e-6;
 if(!aligned(request.stopLoss,spec.tickSize)||!aligned(request.takeProfit,spec.tickSize)||!aligned(request.volume,spec.volumeStep)||request.volume<spec.volumeMin||request.volume>spec.volumeMax||(trigger-request.stopLoss)*side<=min||(request.takeProfit-trigger)*side<=min||distance<=0)return {ok:false,reason:"FINAL_GRID_OR_STOP_DISTANCE_INVALID"};
 const risk=distance/spec.tickSize*spec.tickValueAccount*request.volume;
 if(!valid(risk)||risk>equity*riskPct/100+1e-8)return {ok:false,reason:"FINAL_RISK_LIMIT"};
 return {ok:true,risk};
}
module.exports={validProofTick,flatAudit,rankTrial,finalRiskCheck};
