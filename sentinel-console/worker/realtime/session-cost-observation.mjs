// Descriptive prospective cost features; no trade selection and no estimates of missing costs.
const windows=[["TOKYO","Asia/Tokyo",9,17],["LONDON","Europe/London",8,17],["NEW_YORK","America/New_York",8,17]];
export function sessionsAt(t){
 if(!Number.isSafeInteger(t))return [];
 const a=[];for(const [name,timeZone,start,end] of windows){
 const f=new Intl.DateTimeFormat("en-GB",{timeZone,hour:"2-digit",hourCycle:"h23",weekday:"short"});
 const p=Object.fromEntries(f.formatToParts(t).map(x=>[x.type,x.value]));
 if(!["Sat","Sun"].includes(p.weekday)&&Number(p.hour)>=start&&Number(p.hour)<end)a.push(name);
 }if(a.includes("LONDON")&&a.includes("NEW_YORK"))a.push("LONDON_NY_OVERLAP");return a;
}
export function spreadObservation({scope,bars,quote,asOf}){
 const fail=reason=>({status:reason,execution_enabled:false});
 if(!scope?.account||scope.server!=="MetaQuotes-Demo"||!scope.symbol||!Number.isSafeInteger(asOf)||!Array.isArray(bars))return fail("INVALID_CONTEXT");
 if(quote?.account!==scope.account||quote?.symbol!==scope.symbol||quote?.broker_clock_verified!==true||!Number.isSafeInteger(quote.source_at)||quote.source_at>asOf||asOf-quote.source_at>10000||
 ![quote.bid,quote.ask].every(Number.isFinite)||quote.bid<=0||quote.ask<=quote.bid)return fail("FRESH_BROKER_QUOTE_REQUIRED");
 const a=bars.slice(-15),H=3600000;
 if(a.length!==15||a.some((x,i)=>x.account!==scope.account||x.server!==scope.server||x.symbol!==scope.symbol||!Number.isSafeInteger(x.t)||x.t%H||x.t+H>asOf||!Number.isSafeInteger(x.fetchedAt)||x.fetchedAt<x.t+H||x.fetchedAt>asOf||
 ![x.o,x.h,x.l,x.c].every(Number.isFinite)||x.l<=0||x.h<Math.max(x.o,x.c)||x.l>Math.min(x.o,x.c)||(i>0&&x.t-a[i-1].t!==H))||asOf-a.at(-1).t-H>=H)return fail("CAUSAL_H1_WARMUP_REQUIRED");
 const atr=a.slice(1).reduce((s,x,i)=>s+Math.max(x.h-x.l,Math.abs(x.h-a[i].c),Math.abs(x.l-a[i].c)),0)/14;
 if(!(atr>0))return fail("ATR_UNAVAILABLE");
 const spread=quote.ask-quote.bid;
 return {status:"SPREAD_ONLY_OBSERVED",account:scope.account,server:scope.server,symbol:scope.symbol,observed_at:new Date(asOf).toISOString(),sessions:sessionsAt(asOf),spread_bps:spread/((quote.bid+quote.ask)/2)*10000,atr_price:atr,spread_atr:spread/atr,commission_eur:null,slippage_eur:null,swap_eur:null,full_cost_ready:false,execution_enabled:false};
}
