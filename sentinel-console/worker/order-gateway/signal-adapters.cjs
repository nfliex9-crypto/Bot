"use strict";
const G=require("./gateway.cjs");
const finite=x=>typeof x==="number"&&Number.isFinite(x);
const iso=x=>{const t=typeof x==="number"?x:Date.parse(x);return Number.isFinite(t)?new Date(t).toISOString():null;};
const period=tf=>({M1:60000,M5:300000,M15:900000,H1:3600000}[tf]||null);
function fromCloud(s,sp){
 if(!s||![-1,1].includes(s.side)||![s.reference_close,s.atr,s.stop_atr,s.reward_r,sp?.tickSize].every(x=>finite(x)&&x>0))return null;
 const side=s.side,dist=s.atr*s.stop_atr,tick=sp.tickSize,round=(v,up)=>Number(((up?Math.ceil(v/tick):Math.floor(v/tick))*tick).toFixed(10));
 return {strategy_id:s.family,symbol:s.symbol,side,bar_time:iso(s.bar_time),period_ms:period(s.timeframe||"M15"),stop:round(s.reference_close-side*dist,side<0),target:round(s.reference_close+side*dist*s.reward_r,side<0)};
}
// V12 plans are proposals, not orders. No multi-leg execution or management shortcut.
function fromBrainV12(p){
 if(!p||p.entryType!=="market"||!["BUY","SELL"].includes(p.side)||!Array.isArray(p.legs)||p.legs.length!==1||p.legs[0].fraction!==1||!finite(p.stop??p.stopLoss??p.sl)||!finite(p.legs[0].takeProfit))return null;
 return {strategy_id:p.strategyId,symbol:p.symbol,side:p.side==="BUY"?1:-1,bar_time:iso(p.bar_time),period_ms:period(p.timeframe||"M15"),stop:p.stop??p.stopLoss??p.sl,target:p.legs[0].takeProfit};
}
function fromMeta(symbol,p){return p&&{strategy_id:p.strategy,symbol,side:p.side,bar_time:iso(p.signal),period_ms:300000,stop:p.stop,target:p.target};}
async function proposeBrainV12({sql,accountId,plan}){const p=fromBrainV12(plan);return p?G.recordProposal(sql,accountId,p,"BRAIN_V12"):false;}
module.exports={fromCloud,fromBrainV12,fromMeta,proposeBrainV12};
