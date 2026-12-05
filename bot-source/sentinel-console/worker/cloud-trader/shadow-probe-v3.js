"use strict";
/** Read-only V3 broker probe. Separate from the running trading worker.
 * A caller must supply a provider created with allowWrites:false.
 * No SQL writes, order reservation, submission or promotion. */
const adaptive=require("./adaptive-v3.js");
const core=require("./core.js");
async function runShadowProbe(read,{accountId,symbols,priorities={},clock=Date.now,budgetMs=180000}={}){
 if(typeof accountId!=="string"||!accountId||!Array.isArray(symbols)||
    symbols.length<1||symbols.length>4||new Set(symbols).size!==symbols.length||
    symbols.some(x=>typeof x!=="string"||!/^[A-Za-z0-9._#-]{2,24}$/.test(x))||
    !Number.isSafeInteger(budgetMs)||budgetMs<30000||budgetMs>240000)throw Error("INVALID_PROBE_CONTEXT");
 const started=clock(),deadline=started+budgetMs;
 const report={version:"adaptive-v3-shadow",execution_enabled:false,mode:"SHADOW_ONLY",observations:[]};
 const account=await read.account(accountId);
 if(account?.id!==accountId||account.broker!=="mt5"||account.isDemo!==true||
    account.status!=="online"||account.account?.accountType!=="demo"){
  return {...report,status:"DEMO_ACCOUNT_NOT_VERIFIED"};
 }
 for(const symbol of symbols){
  if(clock()+25000>deadline){report.observations.push({symbol,status:"BUDGET_EXHAUSTED"});continue}
  const now=clock();
  // Quote and history are independent. Missing candles must not suppress the
  // quote-readiness observation. Quotes are not substituted for bar spread.
  const [m,h,q]=await Promise.all([
   adaptive.loadHistory(read,accountId,symbol,"M15",now,{clock,deadline}),
   adaptive.loadHistory(read,accountId,symbol,"H1",now,{clock,deadline}),
   Promise.resolve().then(()=>read.quote(accountId,symbol)).then(x=>({ok:true,value:x,received_at:clock()}),()=>({ok:false}))
  ]);
  const bid=q.value?.bid,ask=q.value?.ask;
  const quoteOk=q.ok&&typeof bid==="number"&&typeof ask==="number"&&
   Number.isFinite(bid)&&Number.isFinite(ask)&&bid>0&&ask>bid;
  const shadow=adaptive.evaluateShadow(core,symbol,m,h,now,priorities[symbol]||{});
  report.observations.push({symbol,status:shadow.reason,history:{M15:{ok:m.ok,reason:m.reason,attempts:m.attempts},
    H1:{ok:h.ok,reason:h.reason,attempts:h.attempts}},
   quote_observation:quoteOk?{status:"OBSERVED_BID_ASK",received_at:new Date(q.received_at).toISOString(),
    bid,ask,spread:ask-bid,source_timestamp_verified:false}:
    {status:"QUOTE_UNAVAILABLE"},
   signals:shadow.signals,execution_enabled:false});
 }
 return {...report,status:"COMPLETED_READ_ONLY",duration_ms:clock()-started};
}
module.exports={runShadowProbe};
