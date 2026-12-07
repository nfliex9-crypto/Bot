// Isolated MetaQuotes DEMO adapter. Explicit consent, exact identity and fresh broker proof.
import crypto from "node:crypto";
export const SYMBOLS=Object.freeze(["XAUUSD","XAGUSD","EURUSD","GBPUSD","AUDUSD","EURGBP","USDCAD","USDCHF","USDJPY","US30","US500"]);
const n=x=>typeof x==="number"&&Number.isFinite(x)?x:NaN;
export const hash=(...x)=>crypto.createHash("sha256").update(x.join("|")).digest("hex");
export function approved(a,now){return a?.approved===true&&a.expected_server==="MetaQuotes-Demo"&&a.scope==="DEMO_TRIAL_ONLY"&&typeof a.provider_id==="string"&&/^[A-Za-z0-9_-]{3,128}$/.test(a.provider_id)&&/^\d{4}$/.test(a.expected_last4)&&Number(a.risk_pct)>0&&Number(a.risk_pct)<=0.25&&Date.parse(a.expires_at)>now+30000;}
// Read-only identity is deliberately separate from order authorization.
export function verifiedDemoIdentity(a,roster,detail){
 if(a?.expected_server!=="MetaQuotes-Demo"||typeof a.provider_id!=="string"||!/^[A-Za-z0-9_-]{3,128}$/.test(a.provider_id)||!/^[0-9]{4}$/.test(a.expected_last4))return false;
 const matches=(Array.isArray(roster)?roster:roster?.accounts||[]).filter(x=>x.id===a.provider_id);
 const r=matches[0];
 return matches.length===1&&r.broker==="mt5"&&r.isDemo===true&&r.hot===true&&r.readOnly===false&&r.server===a.expected_server&&String(r.accountNumber).endsWith(a.expected_last4)&&detail?.id===r.id&&detail.broker==="mt5"&&detail.isDemo===true&&detail.status==="online"&&detail.readOnly===false&&detail.server===a.expected_server&&String(detail.accountNumber).endsWith(a.expected_last4)&&detail.account?.accountType==="demo"&&detail.account.currency==="EUR"&&n(detail.account.equity)>0&&Array.isArray(detail.positions);
}
export function identity(a,roster,detail,now){return approved(a,now)&&verifiedDemoIdentity(a,roster,detail);}
export function tickOK(t,s,now){return t?.symbol===s&&t.broker_clock_verified===true&&Number.isSafeInteger(t.source_at)&&now>=t.source_at&&now-t.source_at<=10000&&n(t.bid)>0&&n(t.ask)>t.bid;}
export function contractOK(s,symbol){return s?.specSource==="broker"&&(s.name===undefined||s.name===symbol)&&s.tickValueCurrency?.source==="wire"&&s.tickValueCurrency?.code==="EUR"&&[s.tickSize,s.tickValueAccount,s.point,s.volumeMin,s.volumeStep,s.volumeMax].every(x=>n(x)>0)&&s.volumeMax>=s.volumeMin&&Number.isInteger(s.stopLevel)&&s.stopLevel>=0&&Number.isInteger(s.freezeLevel)&&s.freezeLevel>=0&&Number.isInteger(s.digits)&&s.digits>=0&&s.digits<=10;}
const PERIODS=Object.freeze({M1:60000,M5:300000,M15:900000,H1:3600000,H4:14400000});
export function signalWindow(plan,now){
 const timeframe=plan?.timeframe??"M5",period=PERIODS[timeframe],bar=Date.parse(plan?.signal);
 if(!period||!Number.isSafeInteger(bar)||bar%period!==0)return {reason:"SIGNAL_TIMEFRAME_OR_GRID",timeframe};
 const close=bar+period,expiry=close+Math.min(period,PERIODS.M5);
 if(now<close||now>=expiry)return {reason:"SIGNAL_EXPIRED",timeframe};
 return {timeframe,bar,close,expiry};
}
export function marginEvidence(proof,accountId,request,price,freeMargin,risk,now){
 if(!Number.isFinite(freeMargin)||freeMargin<=0)return {reason:"FREE_MARGIN_UNVERIFIED"};
 if(proof?.source!=="MT5_ORDER_CALC_MARGIN"||proof?.account_id!==accountId||
  proof.currency!=="EUR"||proof.symbol!==request.symbol||proof.side!==request.side||proof.volume!==request.volume||
  proof.price!==price||!Number.isSafeInteger(proof.observed_at)||proof.observed_at>now||now-proof.observed_at>10000||
  !Number.isFinite(proof.required_eur)||proof.required_eur<=0)return {reason:"BROKER_MARGIN_UNVERIFIED"};
 if(freeMargin<proof.required_eur+risk)return {reason:"INSUFFICIENT_FREE_MARGIN"};
 return {required_eur:proof.required_eur};
}
const contractKeys=["specSource","name","tickSize","tickValueAccount","point","volumeMin","volumeStep","volumeMax","stopLevel","freezeLevel","digits"];
export const executionPriceEvidence=(t,s)=>[t.bid,t.ask,...contractKeys.map(k=>s[k]),s.tickValueCurrency?.code,s.tickValueCurrency?.source];
export function requestFor(plan,symbol,tick,spec,equity,riskPct,now){
 const fail=reason=>({ok:false,reason});
 if(!SYMBOLS.includes(symbol)||!plan||![-1,1].includes(plan.side)||!tickOK(tick,symbol,now)||!contractOK(spec,symbol)||!(n(equity)>0)||!(Number(riskPct)>0&&Number(riskPct)<=0.25))return fail("UNVERIFIED_INPUT");
 const timing=signalWindow(plan,now);if(timing.reason)return fail(timing.reason);
 if(!(n(plan.atr)>0)||!(n(plan.stop)>0)||!(n(plan.target)>0)||!(n(plan.reference)>0))return fail("STRUCTURAL_TARGET_REQUIRED");
 const side=plan.side,entry=side===1?tick.ask:tick.bid,trigger=side===1?tick.bid:tick.ask,d=side*(entry-plan.stop),spread=tick.ask-tick.bid,min=Math.max(spec.stopLevel,spec.freezeLevel)*spec.point;
 if(Math.abs(entry-plan.reference)>.5*plan.atr||!(d>0)||spread>.25*d||side*(trigger-plan.stop)<=min||side*(plan.target-trigger)<=min||side*(plan.target-entry)<1.2*d)return fail("STRUCTURE_PRICE_OR_STOP_CONFLICT");
 const aligned=v=>Math.abs(v/spec.tickSize-Math.round(v/spec.tickSize))<1e-6;
 if(!aligned(plan.stop)||!aligned(plan.target))return fail("PRICE_GRID");
 const riskBudget=equity*Number(riskPct)/100,perLot=(d+2*spec.tickSize)/spec.tickSize*spec.tickValueAccount,raw=Math.min(spec.volumeMax,riskBudget/perLot);
 const volume=Number((Math.floor(raw/spec.volumeStep+1e-9)*spec.volumeStep).toFixed(8));
 if(volume<spec.volumeMin)return fail("BELOW_MIN_VOLUME");
 if(!(volume<=spec.volumeMax&&volume*perLot<=riskBudget+1e-7))return fail("RISK_OR_VOLUME");
 return {ok:true,request:{type:"market",symbol,side:side===1?"BUY":"SELL",volume,stopLoss:Number(plan.stop.toFixed(spec.digits)),takeProfit:Number(plan.target.toFixed(spec.digits))},risk_eur:volume*perLot};
}
export function ownedPosition(p,intent){return !!p&&!!intent&&/^\d{1,20}$/.test(String(p.ticket))&&String(p.ticket)===String(intent.broker_ticket)&&p.comment===intent.comment&&p.symbol===intent.symbol&&String(p.side||p.type).toUpperCase()===(Number(intent.side)===1?"BUY":"SELL");}
export function management(p,intent,bars,tick,spec,now){
 if(!ownedPosition(p,intent)||!tickOK(tick,p.symbol,now)||!contractOK(spec,p.symbol))return null;
 const opened=typeof p.openTime==="number"?(p.openTime<1e11?p.openTime*1000:p.openTime):Date.parse(p.openTime),entry=n(p.entryPrice??p.openPrice??p.priceOpen),sl=n(p.stopLoss),original=n(intent.plan?.stop),atr=n(intent.plan?.atr),side=Number(intent.side);
 if(!Number.isFinite(opened)||!(entry>0&&sl>0&&original>0&&atr>0))return null;
 const risk=side*(entry-original);if(!(risk>0))return null;
 const start=Math.ceil(opened/300000)*300000,bs=bars.filter(x=>x.t>=start&&x.t+300000<=now);
 if(!bs.length||bs[0].t!==start||bs.some((x,i)=>i>0&&x.t-bs[i-1].t!==300000)||now-bs.at(-1).t-300000>=300000)return null;
 if(bs.length>=12||bs.length>=3&&side*(bs.at(-1).c-bs.at(-3).c)<-.5*atr)return {type:"CLOSE",reason:bs.length>=12?"THESIS_TIME_EXPIRY":"MOMENTUM_FAILURE",key:hash("META_CLOSE",intent.signal_hash,p.ticket)};
 const best=Math.max(...bs.map(x=>side===1?(x.h-entry)/risk:(entry-x.l)/risk));if(bs.length<3||best<1)return null;
 const raw=side===1?Math.min(...bs.slice(-3).map(x=>x.l))-.15*atr:Math.max(...bs.slice(-3).map(x=>x.h))+.15*atr;
 const stop=Number(((side===1?Math.floor(raw/spec.tickSize):Math.ceil(raw/spec.tickSize))*spec.tickSize).toFixed(spec.digits)),trigger=side===1?tick.bid:tick.ask;
 if(side*(stop-sl)<spec.tickSize*.999||side*(trigger-stop)<=Math.max(spec.stopLevel,spec.freezeLevel)*spec.point+spec.tickSize)return null;
 return {type:"MODIFY",reason:"STRUCTURE_TRAIL",stopLoss:stop,key:hash("META_TRAIL",intent.signal_hash,p.ticket,stop)};
}

export function actionConfirmed(action,intent,position){if(!action||!intent||action.signal_hash!==intent.signal_hash)return false;if(action.type==="CLOSE")return intent.status==="CLOSED"&&typeof intent.broker_ticket==="string"&&/^\d{1,20}$/.test(intent.broker_ticket);return action.type==="MODIFY"&&ownedPosition(position,intent)&&Number.isFinite(Number(action.stop_loss))&&Number(action.stop_loss)>0&&Number(position.stopLoss)===Number(action.stop_loss);}
