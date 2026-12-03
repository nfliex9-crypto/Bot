import crypto from "node:crypto";
const history=(()=>{const module={exports:{}};"use strict";
/** Adaptive Execution V3: shadow-only history diagnostics and independent
 * candidate evaluation. No provider writes, position sizing or order API.
 * Candle request sizes are HOURS, not numbers of bars. */
const CONFIG=Object.freeze({
 M1:Object.freeze({period:60000,min:110,maxAge:120000,base:4,expand:8,compact:3}),
 M5:Object.freeze({period:300000,min:110,maxAge:600000,base:16,expand:36,compact:12}),
 M15:Object.freeze({period:900000,min:110,maxAge:16*60000,base:40,expand:72,compact:36}),
 H1:Object.freeze({period:3600000,min:90,maxAge:4*3600000,base:100,expand:168,compact:96})
});
function timestamp(value){
 if(typeof value==="number")return value<1e11?value*1000:value;
 return typeof value==="string"&&value.trim()?Date.parse(value):NaN;
}
function inspectBatch(payload,tf,now){
 const cfg=CONFIG[tf];
 if(!cfg||!Number.isSafeInteger(now))throw Error("INVALID_HISTORY_CONTEXT");
 const input=Array.isArray(payload?.candles)?payload.candles:[];
 const meta={coverage:typeof payload?.coverage==="string"?payload.coverage.slice(0,40):"unknown",
  truncated:payload?.truncated===true,stop_reason:typeof payload?.stopReason==="string"?payload.stopReason.replace(/[^A-Za-z0-9 _.-]/g,"").slice(0,80):null,
  received:input.length,closed:0,open_excluded:0,last_closed_age_ms:null,gaps:0,spread_verified_rows:0};
 let prev=-Infinity;
 const bars=[];
 const fail=reason=>({ok:false,reason,meta,bars:[]});
 if(!Array.isArray(payload?.candles))return fail("MALFORMED_HISTORY");
 if(payload.timeBasis&&payload.timeBasis!=="utc"&&payload.timeBasis!=="UTC")return fail("NON_UTC_HISTORY");
 if(input.length>10000)return fail("OVERSIZED_HISTORY");
 for(const b of input){
  const t=timestamp(b?.timestamp??b?.time);
  const fields=[b?.open,b?.high,b?.low,b?.close];
  if(!Number.isSafeInteger(t)||t<Date.UTC(1990,0,1)||t>now||t<=prev||
     fields.some(x=>x===null||x===undefined||typeof x==="boolean"||typeof x==="string"&&!x.trim()))return fail("INVALID_OR_NONMONOTONIC_BARS");
  const [open,high,low,close]=fields.map(Number);
  if(![open,high,low,close].every(Number.isFinite)||low<=0||high<Math.max(open,close)||low>Math.min(open,close))return fail("INVALID_OHLC");
  prev=t;
  if(t+cfg.period>now){meta.open_excluded++;continue}
  const spread=typeof b.spread==="number"&&Number.isFinite(b.spread)&&b.spread>0?b.spread:null;
  if(spread!==null)meta.spread_verified_rows++;
  bars.push({time:t,open,high,low,close,spread});
 }
 meta.closed=bars.length;
 if(bars.length){meta.last_closed_age_ms=now-bars.at(-1).time-cfg.period;
  const window=bars.slice(-cfg.min);
  meta.gaps=window.slice(1).filter((b,i)=>b.time-window[i].time!==cfg.period).length;
 }
 if(meta.coverage!=="complete"||meta.truncated)return fail("HISTORY_NOT_COMPLETE");
 if(bars.length<cfg.min)return fail("INSUFFICIENT_CLOSED_BARS");
 if(meta.last_closed_age_ms>cfg.maxAge)return fail("STALE_CLOSED_BARS");
 return {ok:true,reason:"HISTORY_READY",meta,bars};
}
async function loadHistory(read,account,symbol,tf,now,{allowRetry=true,deadline=Infinity,clock=Date.now}={}){
 const cfg=CONFIG[tf];if(!cfg)throw Error("INVALID_TIMEFRAME");
 const attempts=[];
 async function one(hours){
  let x;
  try{x=inspectBatch(await read.candles(account,symbol,tf,hours),tf,now)}
  catch(_){x={ok:false,reason:"HISTORY_REQUEST_FAILED",meta:{},bars:[]}}
  attempts.push({hours,reason:x.reason,...x.meta});
  return x;
 }
 let result=await one(cfg.base);
 if(!result.ok&&allowRetry&&clock()+25000<=deadline){
  // Never synthesize missing bars or relax coverage/freshness checks.
  const next=result.reason==="INSUFFICIENT_CLOSED_BARS"?cfg.expand:
    result.reason==="HISTORY_NOT_COMPLETE"?cfg.compact:null;
  if(next!==null)result=await one(next);
 }
 return {...result,attempts};
}
function evaluateShadow(core,symbol,m15,h1,now,priorities={}){
 if(!m15?.ok||!h1?.ok)return {mode:"SHADOW_ONLY",execution_enabled:false,
  reason:"HISTORY_NOT_READY",signals:[]};
 const signals=[];
 for(const mode of ["source_only","baseline"]){
  const x=core.decide(symbol,m15.bars,h1.bars,now,mode,priorities);
  if(x)signals.push({mode,family:x.family,side:x.side,bar_time:x.bar_time,
    evidence:mode==="source_only"?"SOURCE_OHLC_HYPOTHESIS":"BASELINE_OHLC_HYPOTHESIS"});
 }
 return {mode:"SHADOW_ONLY",execution_enabled:false,
  reason:signals.length?"SHADOW_CANDIDATES":"NO_CANDIDATE",signals};
}
module.exports={CONFIG,inspectBatch,loadHistory,evaluateShadow};

return module.exports})();
const market=(()=>{const module={exports:{}};"use strict";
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

return module.exports})();
function resolveNativeSymbols(catalog,requested){
 const raw=Array.isArray(catalog)?catalog:catalog?.symbols;
 const result=Object.create(null);
 if(!Array.isArray(raw))return result;
 const names=[...new Set(raw.filter(x=>typeof x==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(x)))];
 const aliases={XAUUSD:["XAUUSD","GOLD"],BTCUSD:["BTCUSD"],NAS100:["NAS100","USTECH100M"],EURUSD:["EURUSD"]};
 for(const symbol of requested){
  const bases=aliases[symbol];if(!bases)continue;
  const exact=names.filter(x=>x.toUpperCase()===symbol);
  const candidates=exact.length?exact:names.filter(x=>bases.some(b=>x.toUpperCase().startsWith(b)&&x.length<=b.length+6));
  if(candidates.length===1)result[symbol]=candidates[0];
 }
 if(new Set(Object.values(result)).size!==Object.keys(result).length)return Object.create(null);
 return result;
}

function validateStreamTick(event,id,symbols,receivedAt,maxAge=15000){
 if(!event||event.type!=="tick"||event.accountId!==id||!symbols.includes(event.symbol)||
 !Number.isSafeInteger(receivedAt)||!Number.isSafeInteger(maxAge)||maxAge<0||
 typeof event.bid!=="number"||typeof event.ask!=="number"||!Number.isFinite(event.bid)||!Number.isFinite(event.ask)||
 !(event.bid>0&&event.ask>event.bid)||("stale" in event&&event.stale!==false)||
 typeof event.timestamp!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(event.timestamp))return null;
 const t=Date.parse(event.timestamp),age=receivedAt-t;
 const canonical=event.timestamp.length===20?event.timestamp.slice(0,-1)+".000Z":event.timestamp;
 if(!Number.isSafeInteger(t)||new Date(t).toISOString()!==canonical||age<0||age>maxAge)return null;
 return {symbol:event.symbol,source_at:t,received_at:receivedAt,bid:event.bid,ask:event.ask};
}

function collectStreamEvidence(token,id,symbols,{budgetMs=8000,clock=Date.now,socketFactory=url=>new WebSocket(url),setTimer=(fn,ms)=>setTimeout(fn,ms),clearTimer=x=>clearTimeout(x)}={}){
 if(typeof token!=="string"||token.length<12||!/^[A-Za-z0-9_-]{3,128}$/.test(id)||!Array.isArray(symbols)||symbols.length<1||symbols.length>4||new Set(symbols).size!==symbols.length||symbols.some(s=>typeof s!=="string"||!/^[A-Za-z0-9._#-]{2,24}$/.test(s))||!Number.isSafeInteger(budgetMs)||budgetMs<1000||budgetMs>8000)
 return Promise.resolve({status:"PROBE_CONTEXT_UNAVAILABLE",ticks:Object.create(null)});
 return new Promise(resolve=>{
  let socket,timer,done=false,frames=0;
  const ticks=Object.create(null);
  function finish(status){
   if(done)return;done=true;
   if(timer!==undefined)clearTimer(timer);
   try{socket?.close()}catch(_){}
   resolve({status,ticks});
  }
  try{
   socket=socketFactory("wss://api.tickerall.com/v1/stream?token="+encodeURIComponent(token));
   timer=setTimer(()=>finish("PROBE_WINDOW_COMPLETE"),budgetMs);
   socket.addEventListener("open",()=>{
    if(done)return;
    try{socket.send(JSON.stringify({type:"subscribe",channels:[{kind:"ticks",accountId:id,symbols}],correlationId:"sentinel-tick-proof"}))}catch(_){finish("SUBSCRIBE_FAILED")}
   });
   socket.addEventListener("message",e=>{
    if(done)return;
    if(++frames>4096){finish("FRAME_BUDGET_EXHAUSTED");return}
    if(typeof e.data!=="string"||e.data.length>65536)return;
    let x;try{x=JSON.parse(e.data)}catch(_){return}
    if(x?.type==="error"||(x?.type==="subscribed"&&Array.isArray(x.rejected)&&x.rejected.length)){
     finish("STREAM_SUBSCRIPTION_ERROR");return;
    }
    if(x?.type==="tick"&&x.accountId===id&&symbols.includes(x.symbol)&&x.stale===true){delete ticks[x.symbol];return}
    const tick=validateStreamTick(x,id,symbols,clock());
    if(tick&&(!ticks[tick.symbol]||tick.source_at>ticks[tick.symbol].source_at))ticks[tick.symbol]=tick;
    if(symbols.every(s=>Object.hasOwn(ticks,s)))finish("ALL_SYMBOLS_OBSERVED");
   });
   socket.addEventListener("error",()=>finish("STREAM_UNAVAILABLE"));
   socket.addEventListener("close",()=>finish("STREAM_CLOSED"));
  }catch(_){finish("STREAM_UNAVAILABLE")}
 });
}

function applyStreamEvidence(observations,mapping,result,now){
 for(const row of observations){
  const name=mapping[row.symbol];
  const tick=name?result.ticks[name]:null;
  const age=tick?now-tick.source_at:null;
  const ready=!!(tick&&Number.isSafeInteger(age)&&age>=0&&age<=15000);
  row.rest_quote_ready=row.quote_ready===true;
  row.stream_quote_ready=ready;
  row.stream_symbol=name||null;
  row.stream_status=name?result.status:"SYMBOL_NOT_CONFIRMED_IN_CATALOG";
  row.stream_source_at=tick?new Date(tick.source_at).toISOString():null;
  row.stream_received_at=tick?new Date(tick.received_at).toISOString():null;
  row.stream_age_ms=age;
  row.quote_ready=row.rest_quote_ready||ready;
  row.quote_timestamp_verified=ready;
  row.quote_timestamp_evidence=ready?"TICKERALL_STREAM_TIMESTAMP_REPORTED":"NOT_VERIFIED";
  row.execution_enabled=false;
 }
 return observations;
}
function brokerClock(event){
 if(event?.stale!==false||typeof event.brokerTime!=="string"||! /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(event.brokerTime))return false;
 const a=Date.parse(event.timestamp),b=Date.parse(event.brokerTime);
 return Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a===b;
}

function quoteDiagnostic(q,symbol){
 if(!q||typeof q!=="object"||Array.isArray(q))return "QUOTE_RESPONSE_INVALID";
 if(q.symbol!==symbol)return "QUOTE_SYMBOL_MISMATCH";
 if(q.bid===null||q.ask===null)return "NO_LIVE_BID_ASK";
 if(typeof q.bid!=="number"||typeof q.ask!=="number"||!Number.isFinite(q.bid)||!Number.isFinite(q.ask)||!(q.bid>0&&q.ask>q.bid))return "QUOTE_PRICE_INVALID";
 return "REST_QUOTE_RECEIVED_NO_TIMESTAMP";
}

async function inspectRead(read,path,query){
 try{return {ok:true,value:await read(path,query)}}catch(e){const code=String(e?.message||"");return {ok:false,reason:/^BROKER_HTTP_[1-5]\d\d$/.test(code)?code:"READ_UNAVAILABLE"}}
}

function normalizeTicket(x){
 if(typeof x==="number")return Number.isSafeInteger(x)&&x>0?String(x):null;
 return typeof x==="string"&&/^[1-9]\d{0,19}$/.test(x)?x:null;
}

function validBrokerRows(envelope,key,{paged=false,id=null}={}){
 if(!envelope||typeof envelope!=="object"||Array.isArray(envelope)||!Array.isArray(envelope[key])||envelope[key].length>5000)return null;
 if(Object.hasOwn(envelope,"accountId")&&envelope.accountId!==id)return null;
 if(envelope.coverage!==undefined&&envelope.coverage!=="complete")return null;
 if(envelope.truncated===true||envelope.hasMore===true||envelope.nextCursor!=null)return null;
 if(paged&&envelope.hasMore!==false)return null;
 return envelope[key];
}

function journalSide(x){return x==="LONG"?"BUY":x==="SHORT"?"SELL":null}

function validSymbol(x){return typeof x==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(x)}

function verifyBookRows(rows){
 if(!Array.isArray(rows))return false;
 const ids=new Set();
 for(const x of rows){const t=normalizeTicket(x?.ticket);if(!t||ids.has(t)||!validSymbol(x.symbol)||!["BUY","SELL"].includes(x.side)||typeof x.volume!=="number"||!Number.isFinite(x.volume)||x.volume<=0)return false;ids.add(t)}
 return true;
}

function validMoney(n){return typeof n==="number"&&Number.isFinite(n)}

function dbNumber(n){if(typeof n==="number")return Number.isFinite(n)?n:NaN;return typeof n==="string"&&/^-?\d+(?:\.\d+)?$/.test(n)?Number(n):NaN}

function reconcileEvidence(input){
 const {id,positions:pe,orders:oe,history:he,orderHistory:oh,journal,ledgerFills}=input;
 const positions=validBrokerRows(pe,"positions",{id}),orders=validBrokerRows(oe,"orders",{id}),history=validBrokerRows(he,"trades",{id,paged:true}),orderHistory=validBrokerRows(oh,"orders",{id,paged:true});
 const bookOk=verifyBookRows(positions)&&verifyBookRows(orders);
 const issues=new Set();
 if(!bookOk)issues.add("OPEN_BOOK_UNVERIFIED");
 if(!history||!verifyBookRows(history))issues.add("POSITION_HISTORY_UNVERIFIED");
 if(!orderHistory)issues.add("ORDER_HISTORY_UNVERIFIED");
 const jOk=Array.isArray(journal)&&journal.length<=500&&new Set(journal.map(x=>x.signal_hash)).size===journal.length&&journal.every(x=>typeof x.signal_hash==="string"&&/^[a-f0-9]{64}$/.test(x.signal_hash)&&validSymbol(x.symbol)&&journalSide(x.side));
 if(!jOk)issues.add("JOURNAL_UNVERIFIED");
 const fillOk=Array.isArray(ledgerFills)&&ledgerFills.length<=500&&new Set(ledgerFills.map(x=>x.signal_hash)).size===ledgerFills.length&&ledgerFills.every(x=>typeof x.signal_hash==="string"&&/^[a-f0-9]{64}$/.test(x.signal_hash)&&normalizeTicket(x.broker_ticket)&&validSymbol(x.symbol));
 if(!fillOk)issues.add("FILL_LEDGER_UNVERIFIED");
 const report={version:"broker-reconciliation-v1",execution_enabled:false,cutover_authorized:false,book_verified:bookOk,positions:bookOk?positions.length:null,pending_orders:bookOk?orders.length:null,flat_observed:bookOk&&positions.length===0&&orders.length===0,journal_count:jOk?journal.length:null,confirmed_open:0,confirmed_closed:0,partial_or_ambiguous:0,unknown:0,matching_fill_amounts:0,fill_mismatches:0,unowned_positions:bookOk?positions.length:null,history_complete:!issues.has("POSITION_HISTORY_UNVERIFIED"),order_history_complete:!!orderHistory};
 if(!jOk||!bookOk||issues.has("POSITION_HISTORY_UNVERIFIED")||!orderHistory||!fillOk){report.status="INCOMPLETE_EVIDENCE";report.issues=[...issues];return report}
 const owned=new Set(),used=new Set();
 const bySignal=new Map(ledgerFills.map(x=>[x.signal_hash,x]));
 const statusCounts={};
 for(const j of journal){
  statusCounts[j.status]=(statusCounts[j.status]||0)+1;
  if(j.status==="NOT_SENT")continue;
  if(j.status!=="BROKER_POSITION_OR_HISTORY_CONFIRMED"){report.unknown++;continue}
  const ticket=normalizeTicket(j.broker_ticket),side=journalSide(j.side);
  if(!ticket||typeof j.comment!=="string"||!/^STC-[a-f0-9]{16}$/.test(j.comment)||j.comment!=="STC-"+j.signal_hash.slice(0,16)){report.unknown++;continue}
  const lineage=orderHistory.filter(x=>normalizeTicket(x.orderTicket)===ticket&&x.symbol===j.symbol&&x.type===side&&x.comment===j.comment&&x.state==="FILLED"&&Number.isSafeInteger(x.dealCount)&&x.dealCount>0&&normalizeTicket(x.positionId));
  const candidates=new Set([ticket,...lineage.map(x=>normalizeTicket(x.positionId))]);
  const open=positions.filter(x=>candidates.has(normalizeTicket(x.ticket))&&x.symbol===j.symbol&&x.side===side);
  const closed=history.filter(x=>candidates.has(normalizeTicket(x.ticket))&&x.symbol===j.symbol&&x.side===side);
  // A direct position-ticket hit must also have the exact unique strategy comment
  // on the position, or corroborating order-history lineage/entry order.
  const ownership=x=>x.comment===j.comment||orderHistory.some(o=>normalizeTicket(o.positionId)===normalizeTicket(x.ticket)&&o.symbol===j.symbol&&o.type===side&&o.comment===j.comment&&o.state==="FILLED"&&Number.isSafeInteger(o.dealCount)&&o.dealCount>0);
  const rows=[...open.map(x=>({x,kind:"open"})),...closed.map(x=>({x,kind:"closed"}))];
  if(rows.length!==1||!ownership(rows[0]?.x)){report.partial_or_ambiguous++;continue}
  const {x,kind}=rows[0],positionId=normalizeTicket(x.ticket);
  if(used.has(positionId)){issues.add("DUPLICATE_JOURNAL_POSITION");report.partial_or_ambiguous++;continue}
  used.add(positionId);
  if(kind==="open"){
   owned.add(positionId);report.confirmed_open++;continue;
  }
  if(x.complete!==true||x.partial===true||![x.profit,x.swap,x.commission].every(validMoney)){report.partial_or_ambiguous++;continue}
  report.confirmed_closed++;
  const fill=bySignal.get(j.signal_hash);
  if(fill&&normalizeTicket(fill.broker_ticket)===positionId&&fill.symbol===x.symbol&&["profit","swap","commission"].every(k=>Number.isFinite(dbNumber(fill[k]))&&Math.abs(dbNumber(fill[k])-x[k])<=1e-8))report.matching_fill_amounts++;
  else report.fill_mismatches++;
 }
 report.unowned_positions=positions.length-owned.size;
 if(report.unknown)issues.add("UNRESOLVED_INTENTS");
 if(report.partial_or_ambiguous)issues.add("AMBIGUOUS_OR_PARTIAL_POSITIONS");
 if(report.fill_mismatches)issues.add("BROKER_FILL_LEDGER_DIFFERENCE");
 if(report.unowned_positions)issues.add("UNOWNED_OPEN_POSITIONS");
 if(orders.length)issues.add("PENDING_ORDERS_PRESENT");
 if(ledgerFills.length!==report.matching_fill_amounts)issues.add("FILL_LEDGER_COUNT_DIFFERENCE");
 report.issues=[...issues];report.status=issues.size?"REVIEW_REQUIRED":"MATCHED_READ_ONLY";return report;
}

function tickFailure(e,now){
 if(e?.stale===true)return "STALE_FLAG";
 if(e?.stale!==undefined&&e.stale!==false)return "INVALID_STALE_FLAG";
 if(e?.bid===null||e?.ask===null||e?.bid===undefined||e?.ask===undefined)return "MISSING_PRICE";
 if(typeof e.bid!=="number"||typeof e.ask!=="number"||!Number.isFinite(e.bid)||!Number.isFinite(e.ask))return "NON_NUMERIC_PRICE";
 if(e.bid<=0||e.ask<=0)return "NON_POSITIVE_PRICE";
 if(e.ask<=e.bid)return "INVERTED_OR_ZERO_SPREAD";
 if(typeof e.timestamp!=="string"||!e.timestamp)return "MISSING_TIMESTAMP";
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(e.timestamp))return "TIMESTAMP_FORMAT";
 const t=Date.parse(e.timestamp),canonical=e.timestamp.length===20?e.timestamp.slice(0,-1)+".000Z":e.timestamp;
 if(!Number.isSafeInteger(t)||new Date(t).toISOString()!==canonical)return "INVALID_TIMESTAMP";
 if(t>now)return "FUTURE_TIMESTAMP";if(now-t>15000)return "OLD_TIMESTAMP";
 return "VALID_PRICE_TIME";
}

function transportState(status,transport,counts){
 if(status!=="PROBE_WINDOW_COMPLETE")return status;
 if(!transport.opened)return "STREAM_OPEN_TIMEOUT";
 if(Object.values(counts).every(x=>x.frames===0))return transport.subscribed?"SUBSCRIBED_NO_TICKS":transport.messages===0?"OPEN_NO_MESSAGES":"NO_MATCHED_TICK_FRAMES";
 return status;
}

function lifecycleGuard(audit,account){
 const reasons=[];
 if(account?.isDemo!==true||account?.account?.accountType!=="demo"||account?.status!=="online")reasons.push("DEMO_ACCOUNT_NOT_VERIFIED");
 if(audit?.status!=="MATCHED_READ_ONLY")reasons.push("BROKER_RECONCILIATION_REQUIRED");
 if(!Array.isArray(account?.positions)||account.positions.length!==0||audit?.positions!==0)reasons.push("OPEN_OR_UNKNOWN_POSITIONS");
 if(audit?.pending_orders!==0)reasons.push("PENDING_OR_UNKNOWN_ORDERS");
 // Shadow never adopts positions managed by another engine.
 reasons.push("INCUMBENT_EXECUTION_OWNER_NOT_TRANSFERRED","V11_NATIVE_PARITY_NOT_VERIFIED");
 return {status:"SHADOW_BLOCKED_FOR_EXECUTION",reasons,execution_enabled:false,cutover_authorized:false};
}

function streamProbeV2(token,id,symbols,{budgetMs=8000,clock=Date.now,socketFactory=url=>new WebSocket(url),setTimer=(fn,ms)=>setTimeout(fn,ms),clearTimer=x=>clearTimeout(x)}={}){
 const ticks=Object.create(null),counts=Object.create(null),transport={opened:false,subscribed:false,messages:0,unmatched:0,malformed:0,rejected:0};
 if(!Array.isArray(symbols)||symbols.length<1||symbols.length>4||new Set(symbols).size!==symbols.length||symbols.some(s=>!validSymbol(s))||typeof token!=="string"||token.length<12||!/^[A-Za-z0-9_-]{3,128}$/.test(id)||!Number.isSafeInteger(budgetMs)||budgetMs<1000||budgetMs>8000)return Promise.resolve({status:"PROBE_CONTEXT_UNAVAILABLE",ticks,counts,transport});
 for(const s of symbols)counts[s]={frames:0,valid:0,stale:0,invalid:0,broker_clock:0,reasons:{}};
 return new Promise(resolve=>{
  let socket,timer,done=false,frames=0;
  function finish(status){if(done)return;done=true;if(timer!==undefined)clearTimer(timer);try{socket?.close()}catch(_){}resolve({status:transportState(status,transport,counts),ticks,counts,transport})}
  try{
   socket=socketFactory("wss://api.tickerall.com/v1/stream?token="+encodeURIComponent(token));timer=setTimer(()=>finish("PROBE_WINDOW_COMPLETE"),budgetMs);
   socket.addEventListener("open",()=>{if(done)return;transport.opened=true;try{socket.send(JSON.stringify({type:"subscribe",channels:[{kind:"ticks",accountId:id,symbols}],correlationId:"sentinel-quote-diagnostic-v2"}))}catch(_){finish("SUBSCRIBE_FAILED")}});
   socket.addEventListener("message",e=>{
    if(done)return;transport.messages++;if(++frames>4096){finish("FRAME_BUDGET_EXHAUSTED");return}
    if(typeof e.data!=="string"||e.data.length>65536){transport.malformed++;return}
    let x;try{x=JSON.parse(e.data)}catch(_){transport.malformed++;return}
    if(x?.type==="subscribed"){transport.subscribed=true;transport.rejected=Array.isArray(x.rejected)?Math.min(x.rejected.length,4096):0}if(x?.type==="error"||transport.rejected>0){finish("STREAM_SUBSCRIPTION_ERROR");return}
    if(x?.type!=="tick")return;if(x.accountId!==id||!Object.hasOwn(counts,x.symbol)){transport.unmatched++;return}
    const c=counts[x.symbol];c.frames++;
    if(x.stale===true){c.stale++;c.reasons.STALE_FLAG=(c.reasons.STALE_FLAG||0)+1;delete ticks[x.symbol];return}
    const t=validateStreamTick(x,id,symbols,clock());
    if(!t){c.invalid++;const why=tickFailure(x,clock());c.reasons[why]=(c.reasons[why]||0)+1;return}
    c.valid++;t.broker_clock_verified=brokerClock(x);if(t.broker_clock_verified)c.broker_clock++;
    if(!ticks[x.symbol]||t.source_at>=ticks[x.symbol].source_at)ticks[x.symbol]=t;
    if(symbols.every(s=>ticks[s]?.broker_clock_verified))finish("ALL_BROKER_CLOCKS_OBSERVED");
   });
   socket.addEventListener("error",()=>finish("STREAM_UNAVAILABLE"));socket.addEventListener("close",()=>finish("STREAM_CLOSED"));
  }catch(_){finish("STREAM_UNAVAILABLE")}
 });
}

function applyProofV2(rows,mapping,proof,retry,catalog,restDiagnostics,now){
 for(const row of rows){
  const symbol=mapping[row.symbol];
  const initial=symbol?proof.ticks[symbol]:null;
  const second=symbol?retry?.ticks[symbol]:null;
  const tick=second&&(!initial||second.source_at>=initial.source_at)?second:initial;
  const age=tick?now-tick.source_at:null;
  const ready=!!(tick&&Number.isSafeInteger(age)&&age>=0&&age<=15000);
  row.rest_quote_ready=row.quote_ready===true;
  row.rest_quote_status=restDiagnostics[row.symbol]||"NOT_OBSERVED";
  row.stream_quote_ready=ready;
  row.stream_symbol=symbol||null;
  row.stream_status=symbol?proof.status:"SYMBOL_NOT_CONFIRMED_IN_CATALOG";
  row.stream_retry_status=row.symbol==="EURUSD"?retry?.status||"NOT_NEEDED_OR_BUDGET_UNAVAILABLE":null;
  row.stream_diagnostics=symbol?proof.counts[symbol]||null:null;
  row.stream_transport=proof.transport||null;
  row.stream_retry_transport=row.symbol==="EURUSD"?retry?.transport||null:null;
  row.stream_retry_diagnostics=row.symbol==="EURUSD"&&symbol?retry?.counts[symbol]||null:null;
  row.catalog_watched=Array.isArray(catalog?.watched)&&symbol?catalog.watched.includes(symbol):null;
  row.stream_source_at=tick?new Date(tick.source_at).toISOString():null;
  row.stream_received_at=tick?new Date(tick.received_at).toISOString():null;
  row.stream_age_ms=age;
  row.quote_ready=row.rest_quote_ready||ready;
  row.quote_timestamp_verified=ready&&tick.broker_clock_verified===true;
  row.sample_bid=row.quote_timestamp_verified&&typeof tick.bid==="number"?tick.bid:null;
  row.sample_ask=row.quote_timestamp_verified&&typeof tick.ask==="number"?tick.ask:null;
  row.quote_timestamp_evidence=row.quote_timestamp_verified?"BROKER_CLOCK_OFFSET_CONFIRMED":ready?"STREAM_TIME_ONLY_NOT_BROKER_CLOCK":"NOT_VERIFIED";
  row.execution_enabled=false;
 }
 return rows;
}

async function collectLedgerAudit(read,sql,id){
 const [p,o,h,oh,j,lf]=await Promise.all([
  inspectRead(read,"/positions"),inspectRead(read,"/orders",{waitMs:"2000"}),
  inspectRead(read,"/history",{limit:"500",waitMs:"0"}),inspectRead(read,"/orders-history",{limit:"500",waitMs:"0"}),
  sql("SELECT signal_hash,broker_ticket,symbol,side,comment,status FROM sentinel_cloud_trader_intents WHERE account_id=$1 ORDER BY created_at DESC LIMIT 501",[id]).catch(()=>null),
  sql("SELECT signal_hash,broker_ticket,symbol,profit,swap,commission FROM sentinel_cloud_trader_fills WHERE account_id=$1 LIMIT 501",[id]).catch(()=>null)
 ]);
 const report=reconcileEvidence({id,positions:p.value,orders:o.value,history:h.value,orderHistory:oh.value,journal:j,ledgerFills:lf});
 report.read_status={positions:p.ok?"RECEIVED":p.reason,orders:o.ok?"RECEIVED":o.reason,history:h.ok?"RECEIVED":h.reason,order_history:oh.ok?"RECEIVED":oh.reason};
 return {report,positions:p.value,orders:o.value,orderHistory:oh.value,journal:j};
}
const MARKET_GROUPS=[["XAGUSD"],["US500","SPX500","SP500"],["US30","DJ30"],["GER40","DAX40","DE40"],["UK100","FTSE100"],["USOIL","WTI","XTIUSD"],["UKOIL","BRENT","XBRUSD"],["USDJPY"],["GBPUSD"],["AUDUSD"],["USDCAD"],["USDCHF"],["EURGBP"],["ETHUSD"],["SOLUSD"],["VIX","VOLX"],["DXY","USDX"]];
function discoverUniverse(catalog,groups){
 const raw=Array.isArray(catalog)?catalog:catalog?.symbols;
 if(!Array.isArray(raw))return [];
 const names=[...new Set(raw.filter(x=>typeof x==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(x)))];
 const out=[];
 for(const aliases of groups){
  let candidates=names.filter(x=>aliases.includes(x.toUpperCase()));
  if(!candidates.length)candidates=names.filter(x=>aliases.some(a=>x.toUpperCase().startsWith(a)&&x.length<=a.length+4));
  if(candidates.length===1&&!out.some(x=>x.native===candidates[0]))out.push({symbol:aliases[0],native:candidates[0]});
 }
 return out;
}
function rotateUniverse(xs,now,limit=3){
 if(!Array.isArray(xs)||!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(limit)||limit<1||limit>3)return [];
 if(xs.length<=limit)return xs.slice();
 const offset=(Math.floor(now/300000)*limit)%xs.length;
 return Array.from({length:limit},(_,i)=>xs[(offset+i)%xs.length]);
}
function hourlyReturns(bars,now){
 const hour=3600000;
 if(!Array.isArray(bars)||!Number.isSafeInteger(now)||bars.length<2||bars.length>10000)return null;
 let prev=null;const out=[];
 for(const b of bars){
  if(!Number.isSafeInteger(b?.time)||b.time%hour!==0||b.time+hour>now||typeof b.close!=="number"||!Number.isFinite(b.close)||b.close<=0||prev&&b.time<=prev.time)return null;
  if(prev&&b.time-prev.time===hour){const value=Math.log(b.close)-Math.log(prev.close);if(!Number.isFinite(value))return null;out.push({time:b.time+hour,value})}
  prev=b;
 }
 return out;
}
function pearson(a,b){
 if(a.length!==b.length||a.length<48)return null;
 const n=a.length,am=a.reduce((s,v)=>s+v,0)/n,bm=b.reduce((s,v)=>s+v,0)/n;
 let ab=0,aa=0,bb=0;
 for(let i=0;i<n;i++){const x=a[i]-am,y=b[i]-bm;ab+=x*y;aa+=x*x;bb+=y*y}
 if(!(aa>1e-18&&bb>1e-18))return null;
 const r=ab/Math.sqrt(aa*bb);return Number.isFinite(r)?Math.max(-1,Math.min(1,r)):null;
}
function linkStats(a,b,lag=0){
 if(!Array.isArray(a)||!Array.isArray(b)||![0,1,-1].includes(lag))return {n:0,r:null};
 const map=new Map(b.map(x=>[x.time,x.value]));const aa=[],bb=[];
 for(const x of a){const y=map.get(x.time+lag*3600000);if(Number.isFinite(y)){aa.push(x.value);bb.push(y)}}
 return {n:aa.length,r:pearson(aa,bb)};
}
function momentumStats(r,now){
 if(!Array.isArray(r)||r.length<24)return {status:"INSUFFICIENT_RETURNS"};
 const recent=r.slice(-24),last=recent.at(-1),age=now-last.time;
 if(age<0||age>2*3600000)return {status:"STALE"};
 if(recent.some((x,i)=>i>0&&x.time-recent[i-1].time!==3600000))return {status:"GAPPED_WINDOW"};
 const sum=recent.reduce((s,x)=>s+x.value,0),avg=sum/24;
 const sd=Math.sqrt(recent.reduce((s,x)=>s+(x.value-avg)**2,0)/23);
 return {status:"RESEARCH_READY",last_closed_at:new Date(last.time).toISOString(),return_24h_pct:100*Math.expm1(sum),hourly_vol_pct:100*sd,momentum_z:sd>1e-9?sum/(sd*Math.sqrt(24)):null};
}
function radarSnapshot(entries,now,universe,chosen){
 const output={version:"cross-market-v1",as_of:new Date(now).toISOString(),scope:"H1_BROKER_RESEARCH_ONLY",execution_enabled:false,auto_promotion:false,universe,selected:chosen,markets:[],links:[]};
 const series=new Map();
 for(const x of entries){
  const rr=x.history?.ok===true?hourlyReturns(x.history.bars,now):null;
  const stats=rr?momentumStats(rr,now):{status:x.history?.ok===true?"INVALID_HOURLY_BARS":x.history?.reason||"DATA_UNAVAILABLE"};
  output.markets.push({symbol:x.symbol,native:x.native,return_samples:rr?.length||0,...stats});
  if(rr&&rr.length>=48&&rr.at(-1).time>=now-2*3600000)series.set(x.symbol,rr);
 }
 const names=[...series.keys()].sort();
 for(let i=0;i<names.length;i++)for(let j=i+1;j<names.length;j++){
  const a=names[i],b=names[j],r=linkStats(series.get(a),series.get(b)),lead=linkStats(series.get(a),series.get(b),1),reverse=linkStats(series.get(b),series.get(a),1);
  output.links.push({a,b,same_hour:r,a_then_b_next_hour:lead,b_then_a_next_hour:reverse,interpretation:"EXPLORATORY_NOT_VALIDATED"});
 }
 return output;
}
async function collectRadar(read,id,catalog,core,now,deadline,clock=Date.now){
 const universe=discoverUniverse(catalog,MARKET_GROUPS),selected=rotateUniverse(universe,now,3),extra=[];
 if(clock()+18000<=deadline){
  await Promise.all(selected.map(async x=>{
   let h;
   try{h=await read(id,x.native)}catch(_){h={ok:false,reason:"HISTORY_REQUEST_FAILED"}}
   extra.push({...x,history:h});
  }));
 }else for(const x of selected)extra.push({...x,history:{ok:false,reason:"BUDGET_EXHAUSTED"}});
 return radarSnapshot([...core,...extra.sort((a,b)=>a.symbol.localeCompare(b.symbol))],clock(),universe,selected);
}
function closedDisplayBars(payload,tf,now){
 const p={H1:3600000,M15:900000}[tf];
 if(!p||!Number.isSafeInteger(now)||!payload||payload.coverage!=="complete"||payload.truncated===true||!Array.isArray(payload.candles)||payload.candles.length>1500||(payload.timeBasis!==undefined&&!["UTC","utc"].includes(payload.timeBasis)))return null;
 const n=v=>typeof v==="number"?v:typeof v==="string"&&/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v)?Number(v):NaN;
 const ts=v=>{if(typeof v==="number")return v<1e11?v*1000:v;if(typeof v!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(v))return NaN;const t=Date.parse(v);if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,19)!==v.slice(0,19))return NaN;return t};
 let prev=-Infinity;const bars=[];
 for(const x of payload.candles){const t=ts(x?.timestamp??x?.time),[o,h,l,c]=[x?.open,x?.high,x?.low,x?.close].map(n);if(!Number.isSafeInteger(t)||t<Date.UTC(1990,0,1)||t%p!==0||t>now||t<=prev||![o,h,l,c].every(x=>Number.isFinite(x)&&x>0)||h<Math.max(o,c)||l>Math.min(o,c))return null;prev=t;if(t+p<=now)bars.push({at:new Date(t).toISOString(),o,h,l,c})}
 return bars.slice(-320);
}

function displayBatchRows(batch){
 if(!Array.isArray(batch)||batch.length>3)return [];
 const out=new Map(),sym=x=>typeof x==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(x);
 for(const x of batch){if(!sym(x.symbol)||!sym(x.native)||x.tf!=="H1"||!Array.isArray(x.bars))continue;for(const b of x.bars){const row={symbol:x.symbol,native:x.native,tf:x.tf,...b};out.set([row.symbol,row.native,row.tf,row.at].join("|"),row)}}
 return [...out.values()].slice(0,960);
}

async function persistDisplayBars(sql,id,batch,deadline,clock=Date.now){
 const rows=displayBatchRows(batch);
 if(!rows.length)return {status:"NO_VALID_BARS",received:0};
 if(deadline-clock()<6500)return {status:"BUDGET_EXHAUSTED",received:rows.length};
 try{const x=await sql("WITH inserted AS (INSERT INTO sentinel_nexus_market_candles(account_id,symbol,native_symbol,timeframe,bar_time,open,high,low,close) SELECT $1,x.symbol,x.native,x.tf,x.at,x.o,x.h,x.l,x.c FROM jsonb_to_recordset($2::jsonb) AS x(symbol text,native text,tf text,at timestamptz,o numeric,h numeric,l numeric,c numeric) ON CONFLICT(account_id,symbol,native_symbol,timeframe,bar_time) DO NOTHING RETURNING 1) SELECT count(*)::int AS inserted FROM inserted",[id,JSON.stringify(rows)],5000);return {status:"STORED",received:rows.length,inserted:Number(x[0]?.inserted??0)}}catch(_){return {status:"CACHE_WRITE_UNAVAILABLE",received:rows.length}}
}
function planV11(s,state={},policy={partial_r:"1",partial_fraction:"0.5",trail_atr:"1.5"}){
 // Decimal fixed point, at most eight fractional places. No floating point order arithmetic.
 const Q=100000000n,Z=0n,initial={sequence:-1,phase:"INITIAL",expected_volume:"0",expected_sl:"0",expected_tp:"0",last_bar:-1,fingerprint:"",pending_sequence:-1,protected_volume:"0",protection_target:"0"};
 const st={...initial,...state};
 const wait=(reason,next=st)=>({state:next,intent:{kind:"WAIT",reason,volume:"0",sl:"0",tp:"0"}});
 const d=x=>{if(typeof x!=="string"&&typeof x!=="number")throw Error("NUM");const m=/^(-?)(\d{1,15})(?:\.(\d{1,8}))?$/.exec(String(x));if(!m)throw Error("NUM");return (m[1]? -1n:1n)*(BigInt(m[2])*Q+BigInt((m[3]||"").padEnd(8,"0")))};
 const str=x=>{const a=x<Z?-x:x;return (x<Z?"-":"")+String(a/Q)+(a%Q?"."+String(a%Q).padStart(8,"0").replace(/0+$/,""):"")};
 const grid=(numer,den,step,ceil)=>{if(den<=Z||step<=Z)throw Error("GRID");const div=den*step;let units=numer/div;const r=numer%div;if(ceil&&r>Z)units++;if(!ceil&&r<Z)units--;return units*step};
 const min=(...x)=>x.reduce((a,b)=>a<b?a:b);
 try{
  if(!s||s.fresh!==true||s.owned!==true||typeof s.identity!=="string"||!s.identity||!Number.isSafeInteger(s.sequence)||s.sequence<=st.sequence||!Number.isSafeInteger(s.closed_bar)||s.closed_bar<0||![1,-1].includes(s.side))return wait("STALE_OR_UNOWNED");
  const [v,entry,sl0,v0,sl,tp,bid,ask,tick,vmin,step,dist,cost,close,atr]=["volume","entry","initial_sl","initial_volume","sl","tp","bid","ask","tick_size","volume_min","volume_step","min_distance","cost_distance","close","atr"].map(k=>d(s[k]));
  const [trigger,frac,k]=[policy.partial_r,policy.partial_fraction,policy.trail_atr].map(d),side=BigInt(s.side),px=side===1n?bid:ask;
  if(min(v,entry,sl0,v0,bid,ask,tick,vmin,step,close,atr,trigger,k)<=Z||sl<=Z||min(tp,dist,cost)<Z||ask<bid||v>v0||v<vmin||v0<vmin||frac<=Z||frac>=Q||v%step!==Z||v0%step!==Z||(entry-sl0)*side<=Z)return wait("INVALID_SNAPSHOT");
  const fingerprint=JSON.stringify([s.identity,s.side,str(entry),str(sl0),str(v0)]);if(st.fingerprint&&st.fingerprint!==fingerprint)return wait("IDENTITY_OR_ORIGINAL_RISK_CHANGED");
  const be=st.protection_target!=="0"?d(st.protection_target):grid(entry+side*cost,1n,tick,side===1n);
  if(be<=Z||be%tick!==Z)return wait("INVALID_PROTECTION_TARGET");
  let current=st;let phase=st.phase;
  const at=(phase,extra={})=>({...current,phase,sequence:s.sequence,fingerprint,...extra});
  const protectedAt=target=>(sl-target)*side>=Z;
  const validStop=target=>target>Z&&(px-target)*side>dist&&(target-sl)*side>Z;
  const modify=(target,phase)=>({state:at(phase,{expected_sl:str(target),expected_tp:str(tp),last_bar:s.closed_bar,protected_volume:str(v),protection_target:str(be),pending_sequence:s.sequence}),intent:{kind:"MODIFY_SL",reason:"PROPOSAL_ONLY",volume:"0",sl:str(target),tp:str(tp)}});
  if(phase==="PARTIAL_PENDING"){
   if(v!==d(st.expected_volume)||!Number.isSafeInteger(s.confirmed_partial_sequence)||s.confirmed_partial_sequence!==st.pending_sequence)return wait("PARTIAL_OUTCOME_UNCONFIRMED",at(phase));
   current=at("PROTECT",{protected_volume:str(v),protection_target:str(be)});phase="PROTECT";
  }else if(phase==="BE_PENDING"||phase==="TRAIL_PENDING"){
   if(v!==d(st.protected_volume))return wait("VOLUME_CHANGED_DURING_STOP_UPDATE",at("REVIEW"));
   if(sl!==d(st.expected_sl)||tp!==d(st.expected_tp))return wait("STOP_OUTCOME_UNCONFIRMED",at(phase));
   return wait("STOP_CONFIRMED",at("PROTECTED",{last_bar:Math.max(st.last_bar,s.closed_bar)}));
  }else if(phase==="INITIAL"){
   if(v<v0)return wait("UNATTRIBUTED_VOLUME_REDUCTION",at("REVIEW"));
   if((px-entry)*side*Q<trigger*(entry-sl0)*side)return wait("TARGET_NOT_REACHED",at("INITIAL"));
   const amount=grid(v0*frac,Q,step,false);
   if(amount>=vmin&&v-amount>=vmin)return {state:at("PARTIAL_PENDING",{expected_volume:str(v-amount),pending_sequence:s.sequence,protection_target:str(be)}),intent:{kind:"PARTIAL_CLOSE",reason:"PROPOSAL_ONLY",volume:str(amount),sl:"0",tp:"0"}};
   current=at("PROTECT",{protected_volume:str(v),protection_target:str(be)});phase="PROTECT";
  }else if(!["PROTECT","PROTECTED"].includes(phase))return wait("MANUAL_REVIEW_REQUIRED",at("REVIEW"));
  if(v!==d(current.protected_volume))return wait("UNATTRIBUTED_VOLUME_CHANGE",at("REVIEW"));
  if(phase==="PROTECT"){
   if(protectedAt(be))return wait("PROTECTION_OBSERVED",at("PROTECTED",{last_bar:s.closed_bar}));
   if(validStop(be))return modify(be,"BE_PENDING");
   return wait("WAIT_VALID_PROTECTION_PRICE",at("PROTECT"));
  }
  if(!protectedAt(be))return wait("PROTECTION_LOST",at("REVIEW"));
  if(s.closed_bar<=current.last_bar)return wait("NO_NEW_CLOSED_BAR",at("PROTECTED"));
  const candidate=grid(side===1n?close*Q-k*atr:(close+ask-bid)*Q+k*atr,Q,tick,side===-1n);
  if((candidate-be)*side>=Z&&validStop(candidate))return modify(candidate,"TRAIL_PENDING");
  return wait("NO_SAFE_TRAIL",at("PROTECTED",{last_bar:s.closed_bar}));
 }catch(_){return wait("INVALID_SNAPSHOT")}
}

function v11PositionEvidence({id,account,positions,orders,orderHistory,deals,journal,audit,quoteRows,specs,now}){
 // Only evidence for the existing Demo owner. No trade commands or adoption.
 const out={version:"SENTINEL_V11",mode:"SHADOW_EVIDENCE",execution_enabled:false,cutover_authorized:false,status:"BLOCKED",positions:[],reasons:[]};
 const number=x=>typeof x==="number"&&Number.isFinite(x)?x:null;
 const positive=x=>number(x)!==null&&x>0;
 const ticket=x=>typeof x==="string"&&/^[1-9]\d{0,19}$/.test(x)?x:typeof x==="number"&&Number.isSafeInteger(x)&&x>0?String(x):null;
 const time=x=>typeof x==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x)&&Number.isFinite(Date.parse(x))?Date.parse(x):null;
 function envelope(x,key,paged=false){return x&&typeof x==="object"&&!Array.isArray(x)&&(!Object.hasOwn(x,"accountId")||x.accountId===id)&&Array.isArray(x[key])&&x[key].length<=5000&&x.coverage!=="partial"&&x.truncated!==true&&x.hasMore!==true&&x.nextCursor==null&&(!paged||x.hasMore===false)?x[key]:null}
 if(!Number.isSafeInteger(now)||account?.id!==id||account?.broker!=="mt5"||account?.isDemo!==true||account?.account?.accountType!=="demo"||account?.status!=="online"){out.reasons.push("DEMO_IDENTITY_REQUIRED");return out}
 const ps=envelope(positions,"positions"),os=envelope(orders,"orders"),oh=envelope(orderHistory,"orders",true),ds=envelope(deals,"deals",true),ss=envelope(specs,"specs");
 if(audit?.status!=="MATCHED_READ_ONLY"||!ps||!os||!oh||!Array.isArray(journal)||ps.length!==audit.positions||os.length!==audit.pending_orders){out.reasons.push("BROKER_BOOK_RECONCILIATION_REQUIRED");return out}
 if(!ds)out.reasons.push("COMPLETE_DEAL_HISTORY_REQUIRED");
 if(!ss)out.reasons.push("BROKER_SPECS_REQUIRED");
 if(os.length)out.reasons.push("PENDING_ORDERS_PRESENT");
 if(ps.length>20){out.reasons.push("POSITION_BUDGET_EXCEEDED");return out}
 const qMap=new Map((Array.isArray(quoteRows)?quoteRows:[]).filter(x=>x.tf==="M1").map(x=>[x.symbol,x]));
 for(const p of ps){
  const symbol=typeof p.symbol==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(p.symbol)?p.symbol:"UNKNOWN",pt=ticket(p.ticket),side=p.side==="BUY"?1:p.side==="SELL"?-1:0,opened=time(p.openTime);
  const x={symbol,side:side===1?"LONG":side===-1?"SHORT":"UNKNOWN",opened_at:opened!==null?new Date(opened).toISOString():null,age_minutes:opened!==null&&opened<=now?Math.floor((now-opened)/60000):null,entry:positive(p.entryPrice)?p.entryPrice:null,sl:positive(p.stopLoss)?p.stopLoss:null,tp:number(p.takeProfit),volume:positive(p.volume)?p.volume:null,original_sl:null,initial_volume:null,gross_r:null,booked_open_profit:number(p.profit),original_risk_verified:false,clock_verified:false,spec_verified:false,proposal:null,reasons:[]};
  out.positions.push(x);
  if(!pt||!side||opened===null||opened>now||!positive(p.entryPrice)||!positive(p.volume)||!positive(p.stopLoss)||number(p.takeProfit)===null||p.takeProfit<0){x.reasons.push("INVALID_POSITION_SNAPSHOT");continue}
  const link=oh.filter(o=>ticket(o.positionId)===pt&&o.symbol===symbol&&o.state==="FILLED"&&o.type===p.side&&o.dealCount===1&&o.comment===p.comment&&o.magic===p.magic&&ticket(o.orderTicket));
  const owned=journal.filter(j=>j.symbol===symbol&&j.side===x.side&&j.status==="BROKER_POSITION_OR_HISTORY_CONFIRMED"&&typeof j.signal_hash==="string"&&/^[a-f0-9]{64}$/.test(j.signal_hash)&&j.comment==="STC-"+j.signal_hash.slice(0,16)&&j.comment===p.comment&&(ticket(j.broker_ticket)===pt||link.some(o=>ticket(o.orderTicket)===ticket(j.broker_ticket))));
  if(owned.length!==1||link.length!==1){x.reasons.push("ORIGINAL_ORDER_OWNERSHIP_UNVERIFIED");continue}
  const o=link[0],fills=ds?.filter(d=>ticket(d.positionId)===pt)||[];
  const d=fills.length===1&&fills[0].entry==="IN"?fills[0]:null;
  if(!d||!ticket(d.ticket)||d.symbol!==symbol||d.side!==p.side||time(d.time)!==opened||!positive(d.stopLoss)||!positive(d.volume)||d.volume!==p.volume||d.price!==p.entryPrice||o.volume!==d.volume||o.stopLoss!==d.stopLoss||(p.entryPrice-d.stopLoss)*side<=0){x.reasons.push("SINGLE_ENTRY_AND_ORIGINAL_STOP_UNVERIFIED");continue}
  x.original_sl=d.stopLoss;x.initial_volume=d.volume;x.original_risk_verified=true;
  const q=qMap.get(symbol),qt=time(q?.stream_source_at);const px=side===1?q?.sample_bid:q?.sample_ask;
  x.clock_verified=q?.quote_timestamp_verified===true&&qt!==null&&qt<=now&&now-qt<=15000&&positive(q.sample_bid)&&positive(q.sample_ask)&&q.sample_ask>q.sample_bid;
  if(x.clock_verified)x.gross_r=(px-p.entryPrice)*side/Math.abs(p.entryPrice-d.stopLoss);
  else x.reasons.push("FRESH_BROKER_CLOCK_REQUIRED");
  const sp=ss?.filter(z=>z.name===symbol)||[],v=sp.length===1?sp[0]:null,ccy=account.account?.currency;
  x.spec_verified=!!(v&&v.specSource==="broker"&&positive(v.tickSize)&&positive(v.point)&&positive(v.volumeMin)&&positive(v.volumeStep)&&positive(v.volumeMax)&&positive(v.tickValueAccount)&&v.tickValueCurrency?.source==="wire"&&v.tickValueCurrency?.code===ccy&&Number.isInteger(v.stopLevel)&&v.stopLevel>=0&&Number.isInteger(v.freezeLevel)&&v.freezeLevel>=0);
  if(!x.spec_verified)x.reasons.push("BROKER_PRICE_VOLUME_OR_COST_SPEC_UNVERIFIED");
  // No fabricated cost buffer, no default policy for an inherited cloud position.
  x.reasons.push("APPROVED_V11_SLOT_POLICY_AND_COST_MODEL_REQUIRED","INCUMBENT_POSITION_NOT_ADOPTED");
  x.status=x.original_risk_verified?"ORIGINAL_RISK_VERIFIED":"EVIDENCE_INCOMPLETE";
 }
 out.reasons.push("EXCLUSIVE_EXECUTION_OWNER_NOT_TRANSFERRED","NATIVE_CLOUD_PARITY_NOT_PROVEN");
 out.status=ps.length?"EXISTING_POSITION_REVIEW":"FLAT_OBSERVED_NO_CUTOVER";
 return out;
}

const SMART=Object.freeze(["XAUUSD","XAGUSD","NAS100","US500","US30","GER40","GBPUSD","USDJPY","AUDUSD","USDCAD","USDCHF","EURGBP"]);
function smartUniverse(catalog){const xs=Array.isArray(catalog)?catalog:catalog?.symbols;if(!Array.isArray(xs))return [];return SMART.filter(s=>xs.filter(x=>x===s).length===1)}

function smartRotation(symbols,scheduled){if(!Array.isArray(symbols)||!symbols.length||!Number.isSafeInteger(scheduled)||scheduled<0)return [];const offset=Math.floor(scheduled/300000)*4%symbols.length;return Array.from({length:Math.min(4,symbols.length)},(_,i)=>symbols[(offset+i)%symbols.length])}

function scoreOpportunity(x,now){
 const result={symbol:x?.symbol??null,status:"NOT_READY",score:null,components:null,side:null,family:null,bar_at:null,quote_at:null,execution_enabled:false,edge_verified:false};
 const fail=r=>({...result,status:r});
 const n=y=>typeof y==="number"&&Number.isFinite(y),clip=(v,a,b)=>Math.max(a,Math.min(b,v));
 if(!SMART.includes(x?.symbol))return fail("OUTSIDE_RESEARCH_SCOPE");
 if(!Number.isSafeInteger(now)||!x.entry?.ok||!x.context?.ok)return fail("HISTORY_NOT_READY");
 const m=x.entry.bars,h=x.context.bars;
 const strict=(b,period,min,maxAge)=>Array.isArray(b)&&b.length>=min&&b.every((v,i)=>Number.isSafeInteger(v.time)&&v.time%period===0&&v.time+period<=now&&(!i||v.time>b[i-1].time)&&[v.open,v.high,v.low,v.close].every(p=>n(p)&&p>0)&&v.high>=Math.max(v.open,v.close)&&v.low<=Math.min(v.open,v.close))&&now-b.at(-1).time-period<=maxAge;
 if(!strict(m,900000,110,960000)||!strict(h,3600000,90,7200000)||m.slice(-28).some((b,i,a)=>i>0&&b.time-a[i-1].time!==900000))return fail("CLOSED_BAR_QUALITY_GATE");
 if(!Array.isArray(x.signals)||!x.signals.length)return fail("NO_CLOSED_BAR_SIGNAL");
 const signals=x.signals.filter(s=>s&&[-1,1].includes(s.side)&&["trend_pullback","donchian_breakout","range_sweep_reclaim"].includes(s.family)&&s.bar_time===m.at(-1).time&&n(s.atr)&&s.atr>0&&n(s.stop_atr)&&s.stop_atr>0);
 if(!signals.length)return fail("INVALID_SIGNAL");
 if(x.regime==="SHOCK")return fail("SHOCK_REGIME");
 if(!x.flat_verified)return fail("EXPOSURE_NOT_FLAT_VERIFIED");
 const t=x.tick;
 if(!t||t.symbol!==x.symbol||t.broker_clock_verified!==true||!Number.isSafeInteger(t.source_at)||now-t.source_at<0||now-t.source_at>15000||!n(t.bid)||!n(t.ask)||t.bid<=0||t.ask<=t.bid)return fail("BROKER_CLOCK_REQUIRED");
 const spec=x.spec;if(!spec||spec.name!==x.symbol||spec.specSource!=="broker"||!n(spec.tickSize)||spec.tickSize<=0||!n(spec.tickValueAccount)||spec.tickValueAccount<=0||spec.tickValueCurrency?.source!=="wire"||spec.tickValueCurrency?.code!==x.currency||!n(spec.volumeMin)||spec.volumeMin<=0||!n(spec.volumeStep)||spec.volumeStep<=0||!n(spec.volumeMax)||spec.volumeMax<spec.volumeMin||!n(spec.point)||spec.point<=0||!Number.isInteger(spec.stopLevel)||spec.stopLevel<0||!Number.isInteger(spec.freezeLevel)||spec.freezeLevel<0)return fail("BROKER_CONTRACT_NOT_VERIFIED");
 const last=m.at(-1),mid=(t.ask+t.bid)/2,spread=t.ask-t.bid;
 const rows=[];
 for(const s of signals){
 if(Math.abs(mid-last.close)>3*s.atr+spread)continue;
 const friction=spread/(s.atr*s.stop_atr);
 if(!n(friction)||friction>.20)continue;
 const loc=last.high>last.low?clip(s.side*(2*(last.close-last.low)/(last.high-last.low)-1),0,1):0;
 const body=clip(s.side*(last.close-last.open)/s.atr,0,1);
 const hs=h.slice(-21),path=hs.slice(1).reduce((a,b,i)=>a+Math.abs(b.close-hs[i].close),0);
 const efficiency=path>0?clip(s.side*(hs.at(-1).close-hs[0].close)/path,0,1):0;
 const perf=(Array.isArray(x.performance)?x.performance:[]).find(p=>p.family===s.family);
 const net=perf?.net,loss=perf?.loss,gain=perf?.gain,count=perf?.count;
 const historyKnown=Number.isSafeInteger(count)&&count>=30&&n(net)&&n(loss)&&n(gain)&&loss>0;
 const comp={signal:30*(.5*loc+.5*body),momentum:25*efficiency,friction:20*clip(1-friction/.2,0,1),history:historyKnown?15*clip((gain/loss-1)/.5,0,1):null,exposure:10};
 const score=Math.round(Object.values(comp).reduce((a,b)=>a+(b??0),0)*100)/100;
 rows.push({...result,status:"RANKED_RESEARCH_ONLY",score,components:Object.fromEntries(Object.entries(comp).map(([k,v])=>[k,v===null?null:Math.round(v*100)/100])),side:s.side===1?"LONG":"SHORT",family:s.family,bar_at:new Date(s.bar_time).toISOString(),quote_at:new Date(t.source_at).toISOString(),historical_trades:Number.isSafeInteger(count)?count:null,history_supported:historyKnown,spread_to_stop:friction,execution_enabled:false});
 }
 return rows.sort((a,b)=>b.score-a.score||a.family.localeCompare(b.family)||a.side.localeCompare(b.side))[0]||fail("PRICE_OR_SPREAD_GATE");
}

function smartOrder(rows){return rows.slice().sort((a,b)=>(b.score??-1)-(a.score??-1)||SMART.indexOf(a.symbol)-SMART.indexOf(b.symbol))}
const SYMBOLS=["XAUUSD","BTCUSD","NAS100","EURUSD"];
const FRAMES=["M1","M5","M15","H1"];
async function sql(query,params=[],timeoutMs=12000){
 const conn=process.env.DATABASE_URL,u=new URL(conn);
 if(!u.hostname.endsWith(".neon.tech"))throw Error("DATABASE_HOST");
 const r=await fetch("https://"+u.hostname+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":conn,"Neon-Raw-Text-Output":"true","Neon-Array-Mode":"false"},body:JSON.stringify({query,params}),redirect:"error",signal:AbortSignal.timeout(timeoutMs)});
 if(!r.ok)throw Error("DATABASE_HTTP_"+r.status);
 const b=await r.json();if(!Array.isArray(b.rows))throw Error("DATABASE_RESPONSE");return b.rows;
}
function decrypt(cipher,key){
 if(!/^[a-f0-9]{64}$/i.test(key||""))throw Error("KEY_UNAVAILABLE");
 const [iv,tag,data]=String(cipher).split(".").map(x=>Buffer.from(x,"base64"));
 const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),iv);d.setAuthTag(tag);
 return Buffer.concat([d.update(data),d.final()]).toString("utf8");
}
async function broker(token,id,path,query){
 if(!/^[A-Za-z0-9_-]{3,128}$/.test(id)||!(path===""||path==="/candles"||path==="/symbols"||path==="/positions"||path==="/orders"||path==="/history"||path==="/orders-history"||path==="/deals-history"||path==="/symbol-specs"||/^\/symbols\/(XAUUSD|BTCUSD|NAS100|EURUSD)\/quote$/.test(path)))throw Error("READ_ROUTE_ONLY");
 const u=new URL("https://api.tickerall.com/v1/accounts/"+id+path);
 if(query)u.search=new URLSearchParams(query);
 const r=await fetch(u,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error("BROKER_HTTP_"+r.status);return r.json();
}
async function scanSmartMarket({token,id,catalog,account,ledger,specs,deadline,scheduled}){
 const universe=smartUniverse(catalog),selected=smartRotation(universe,scheduled),base={version:"V11_SMART_MARKET",mode:"SHADOW_ONLY",execution_enabled:false,universe,selected,as_of:new Date().toISOString(),rows:[],winner:null};
 if(!selected.length)return {...base,status:"NO_EXACT_SYMBOLS"};
 if(Date.now()+22000>deadline)return {...base,status:"TIME_BUDGET_EXHAUSTED"};
 const specRows=Array.isArray(specs?.specs)?specs.specs:[];
 const perf=await sql("SELECT symbol,family,count(*)::int AS count,sum(profit+swap+commission)::float8 AS net,coalesce(sum(greatest(profit+swap+commission,0)),0)::float8 AS gain,coalesce(sum(greatest(-(profit+swap+commission),0)),0)::float8 AS loss FROM sentinel_cloud_trader_fills WHERE account_id=$1 AND currency=$2 AND close_time>now()-interval '90 days' GROUP BY symbol,family",[id,account.account?.currency],5000).catch(()=>[]);
 const read=async s=>{const [m,h]=await Promise.all([broker(token,id,"/candles",{symbol:s,timeframe:"M15",hours:"48"}),broker(token,id,"/candles",{symbol:s,timeframe:"H1",hours:"168"})]);const captured=Date.now();const entry=history.inspectBatch(m,"M15",captured),context=history.inspectBatch(h,"H1",captured),research=entry.ok&&context.ok?market.candidates(entry.bars,context.bars,"M15","H1",captured):{signals:[],regime:"DATA_NOT_READY"};return {symbol:s,entry,context,signals:research.signals,regime:research.regime}};
 const checked=await Promise.all(selected.map(s=>read(s).catch(()=>({symbol:s,entry:{ok:false},context:{ok:false},signals:[]}))));
 const budgetMs=Math.min(8000,deadline-Date.now()-1000);
 const proof=await streamProbeV2(token,id,selected,{budgetMs});
 const audit=ledger?.report,flat=audit?.status==="MATCHED_READ_ONLY"&&audit.positions===0&&audit.pending_orders===0&&audit.unknown===0;
 const capture=Date.now();
 const rows=smartOrder(checked.map(x=>{const spec=specRows.filter(s=>s.name===x.symbol);return scoreOpportunity({...x,tick:proof.ticks[x.symbol],spec:spec.length===1?spec[0]:null,currency:account.account?.currency,flat_verified:flat,performance:perf.filter(p=>p.symbol===x.symbol)},capture)}));
 return {...base,status:"SCAN_COMPLETED",as_of:new Date(capture).toISOString(),rows,winner:rows.find(x=>x.score!==null)?.symbol??null};
}
async function run(scheduled){
 const now=Date.now(),deadline=now+80000;
 const [a,k]=await Promise.all([sql("SELECT account_id FROM sentinel_cloud_trader_cycles WHERE account_id IS NOT NULL ORDER BY observed_at DESC LIMIT 1"),sql("SELECT cipher_value FROM sentinel_mt5_cloud_config WHERE config_key='tickerall_api_token' LIMIT 1")]);
 if(a.length!==1||k.length!==1)throw Error("CONFIG_UNAVAILABLE");
 const id=a[0].account_id,token=decrypt(k[0].cipher_value,process.env.MT5_CLOUD_ENCRYPTION_KEY);
 const account=await broker(token,id,"");
 if(account.id!==id||account.broker!=="mt5"||account.isDemo!==true||account.status!=="online"||account.account?.accountType!=="demo")throw Error("DEMO_NOT_VERIFIED");
 const read={candles:(a,s,t,h)=>{if(!SYMBOLS.includes(s)||!FRAMES.includes(t)||!Number.isInteger(h)||h<1||h>400)throw Error("INVALID_HISTORY");return broker(token,a,"/candles",{symbol:s,timeframe:t,hours:String(h)})}};
 const catalogPromise=broker(token,id,"/symbols").catch(()=>null);
 const ledgerPromise=collectLedgerAudit((p,q)=>broker(token,id,p,q),sql,id).catch(()=>({report:{status:"AUDIT_UNAVAILABLE",execution_enabled:false,cutover_authorized:false}}));
 const detailPromise=Promise.all([inspectRead((p,q)=>broker(token,id,p,q),"/deals-history",{limit:"500",waitMs:"0"}),inspectRead((p,q)=>broker(token,id,p,q),"/symbol-specs")]);
 const smartPromise=Promise.all([catalogPromise,ledgerPromise,detailPromise]).then(([catalog,ledger,details])=>scanSmartMarket({token,id,catalog,account,ledger,specs:details[1]?.value,deadline,scheduled:Date.parse(scheduled)})).catch(()=>({version:"V11_SMART_MARKET",mode:"SHADOW_ONLY",execution_enabled:false,status:"SCAN_UNAVAILABLE",rows:[]}));
 const restDiagnostics=Object.create(null);
 const coreH1=[];
 const observations=[];
 for(const symbol of SYMBOLS){
  if(Date.now()>deadline){observations.push({symbol,status:"BUDGET_EXHAUSTED"});continue}
  const [frames,quoteResult]=await Promise.all([Promise.all(FRAMES.map(async tf=>[tf,await history.loadHistory(read,id,symbol,tf,now,{deadline})])),inspectRead((p,q)=>broker(token,id,p,q),"/symbols/"+symbol+"/quote")]);
  const quote=quoteResult.value;restDiagnostics[symbol]=quoteResult.ok?quoteDiagnostic(quote,symbol):quoteResult.reason;
  const by=Object.fromEntries(frames);
  coreH1.push({symbol,native:symbol,history:by.H1});
  const quoteReady=restDiagnostics[symbol]==="REST_QUOTE_RECEIVED_NO_TIMESTAMP";
  for(const tf of ["M1","M5","M15"]){
   const context=tf==="M15"?"H1":"M15",e=by[tf],h=by[context];
   const research=e.ok&&h.ok?market.candidates(e.bars,h.bars,tf,context,now):{regime:"DATA_NOT_READY",signals:[]};
   observations.push({symbol,tf,context_tf:context,entry_ready:e.ok,context_ready:h.ok,entry_reason:e.reason,context_reason:h.reason,entry_attempts:e.attempts,context_attempts:h.attempts,quote_ready:quoteReady,quote_timestamp_verified:false,regime:research.regime,higher_regime:research.higher_regime||null,signals:research.signals.map(s=>({...s,execution_enabled:false})),execution_enabled:false});
  }
 }
 const catalog=await catalogPromise,mapping=resolveNativeSymbols(catalog,SYMBOLS);
 const budgetMs=Math.min(8000,deadline-Date.now()-8000);
 const proof=await streamProbeV2(token,id,Object.values(mapping),{budgetMs});
 const retryBudget=Math.min(5000,deadline-Date.now()-2000);
 const retry=mapping.EURUSD&&!proof.ticks[mapping.EURUSD]?.broker_clock_verified&&retryBudget>=1000?await streamProbeV2(token,id,[mapping.EURUSD],{budgetMs:retryBudget}):null;
 const rows=applyProofV2(observations,mapping,proof,retry,catalog,restDiagnostics,Date.now());
 const ledger=await ledgerPromise,audit=ledger.report;
 const [dealRead,specRead]=await detailPromise;
 if(rows.length){
  rows[0].account_scope=id;
  rows[0].broker_reconciliation=audit;
  rows[0].lifecycle_guard=lifecycleGuard(audit,account);
  rows[0].v11_position_evidence=v11PositionEvidence({id,account,positions:ledger.positions,orders:ledger.orders,orderHistory:ledger.orderHistory,deals:dealRead.value,journal:ledger.journal,audit,quoteRows:rows,specs:specRead.value,now:Date.now()});
  rows[0].v11_position_evidence.read_status={deals:dealRead.ok?"RECEIVED":dealRead.reason,specs:specRead.ok?"RECEIVED":specRead.reason};
  const displayBatch=[],nativeToSymbol=new Map(discoverUniverse(catalog,MARKET_GROUPS).map(x=>[x.native,x.symbol]));
  try{rows[0].market_radar=await collectRadar(async(a,s)=>{
   if(!validSymbol(s)||!nativeToSymbol.has(s))throw Error("INVALID_SYMBOL");
   const raw=await broker(token,a,"/candles",{symbol:s,timeframe:"H1",hours:"240"});
   const captured=Date.now(),bars=closedDisplayBars(raw,"H1",captured);
   if(bars?.length)displayBatch.push({symbol:nativeToSymbol.get(s),native:s,tf:"H1",bars});
   return history.inspectBatch(raw,"H1",captured)
  },id,catalog,coreH1,now,deadline)}catch(_){rows[0].market_radar={status:"RESEARCH_UNAVAILABLE",execution_enabled:false,auto_promotion:false}}
  rows[0].market_cache=await persistDisplayBars(sql,id,displayBatch,deadline);
  rows[0].smart_market=await smartPromise;
 }
 return rows;
}
export default {async fetch(req){
 const invocation=req.headers.get("x-neon-trigger-invocation-id");
 if(req.method!=="POST"||!invocation)return new Response("Not authorized",{status:401});
 let scheduled;
 try{const b=await req.json();scheduled=b.data?.scheduled_at;if(typeof scheduled!=="string"||!Number.isFinite(Date.parse(scheduled))||Math.abs(Date.now()-Date.parse(scheduled))>600000)throw Error("BAD_SCHEDULE");
 if((await sql("SELECT 1 FROM sentinel_v3_shadow_cycles WHERE scheduled_at=$1",[scheduled])).length)return Response.json({ok:true,duplicate:true});
 let observations,status;
 try{observations=await run(scheduled);status=observations.some(x=>x.entry_ready&&x.context_ready)?"COMPLETED":"DATA_BLOCKED"}catch(e){observations=[{error:/^(KEY_UNAVAILABLE|CONFIG_UNAVAILABLE|DEMO_NOT_VERIFIED|BROKER_HTTP_[0-9]+|DATABASE_HTTP_[0-9]+)$/.test(e.message)?e.message:"RESEARCH_FAILED"}];status="ERROR"}
 await sql("INSERT INTO sentinel_v3_shadow_cycles(scheduled_at,status,observations) VALUES($1,$2,$3::jsonb) ON CONFLICT(scheduled_at) DO NOTHING",[scheduled,status,JSON.stringify(observations)]);
 console.log(JSON.stringify({service:"sentinel-v3-shadow",status,scheduled,observations:observations.length,execution_enabled:false}));
 return Response.json({ok:status!=="ERROR",status,execution_enabled:false});
 }catch(e){console.error("V3_SHADOW_CYCLE_FAILED");return Response.json({ok:false,execution_enabled:false},{status:503})}
}};
