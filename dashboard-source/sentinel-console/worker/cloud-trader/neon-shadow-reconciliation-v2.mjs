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

function streamProbeV2(token,id,symbols,{budgetMs=8000,clock=Date.now,socketFactory=url=>new WebSocket(url),setTimer=(fn,ms)=>setTimeout(fn,ms),clearTimer=x=>clearTimeout(x)}={}){
 const ticks=Object.create(null),counts=Object.create(null);
 if(!Array.isArray(symbols)||symbols.length<1||symbols.length>4||new Set(symbols).size!==symbols.length||symbols.some(s=>!validSymbol(s))||typeof token!=="string"||token.length<12||!/^[A-Za-z0-9_-]{3,128}$/.test(id)||!Number.isSafeInteger(budgetMs)||budgetMs<1000||budgetMs>8000)return Promise.resolve({status:"PROBE_CONTEXT_UNAVAILABLE",ticks,counts});
 for(const s of symbols)counts[s]={frames:0,valid:0,stale:0,invalid:0,broker_clock:0};
 return new Promise(resolve=>{
  let socket,timer,done=false,frames=0;
  function finish(status){if(done)return;done=true;if(timer!==undefined)clearTimer(timer);try{socket?.close()}catch(_){}resolve({status,ticks,counts})}
  try{
   socket=socketFactory("wss://api.tickerall.com/v1/stream?token="+encodeURIComponent(token));timer=setTimer(()=>finish("PROBE_WINDOW_COMPLETE"),budgetMs);
   socket.addEventListener("open",()=>{if(done)return;try{socket.send(JSON.stringify({type:"subscribe",channels:[{kind:"ticks",accountId:id,symbols}],correlationId:"sentinel-quote-diagnostic-v2"}))}catch(_){finish("SUBSCRIBE_FAILED")}});
   socket.addEventListener("message",e=>{
    if(done)return;if(++frames>4096){finish("FRAME_BUDGET_EXHAUSTED");return}
    if(typeof e.data!=="string"||e.data.length>65536)return;
    let x;try{x=JSON.parse(e.data)}catch(_){return}
    if(x?.type==="error"||(x?.type==="subscribed"&&Array.isArray(x.rejected)&&x.rejected.length)){finish("STREAM_SUBSCRIPTION_ERROR");return}
    if(x?.type!=="tick"||x.accountId!==id||!Object.hasOwn(counts,x.symbol))return;
    const c=counts[x.symbol];c.frames++;
    if(x.stale===true){c.stale++;delete ticks[x.symbol];return}
    const t=validateStreamTick(x,id,symbols,clock());
    if(!t){c.invalid++;return}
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
  row.stream_retry_diagnostics=row.symbol==="EURUSD"&&symbol?retry?.counts[symbol]||null:null;
  row.catalog_watched=Array.isArray(catalog?.watched)&&symbol?catalog.watched.includes(symbol):null;
  row.stream_source_at=tick?new Date(tick.source_at).toISOString():null;
  row.stream_received_at=tick?new Date(tick.received_at).toISOString():null;
  row.stream_age_ms=age;
  row.quote_ready=row.rest_quote_ready||ready;
  row.quote_timestamp_verified=ready&&tick.broker_clock_verified===true;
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
 return report;
}
const SYMBOLS=["XAUUSD","BTCUSD","NAS100","EURUSD"];
const FRAMES=["M1","M5","M15","H1"];
async function sql(query,params=[]){
 const conn=process.env.DATABASE_URL,u=new URL(conn);
 if(!u.hostname.endsWith(".neon.tech"))throw Error("DATABASE_HOST");
 const r=await fetch("https://"+u.hostname+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":conn,"Neon-Raw-Text-Output":"true","Neon-Array-Mode":"false"},body:JSON.stringify({query,params}),redirect:"error",signal:AbortSignal.timeout(12000)});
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
 if(!/^[A-Za-z0-9_-]{3,128}$/.test(id)||!(path===""||path==="/candles"||path==="/symbols"||path==="/positions"||path==="/orders"||path==="/history"||path==="/orders-history"||/^\/symbols\/(XAUUSD|BTCUSD|NAS100|EURUSD)\/quote$/.test(path)))throw Error("READ_ROUTE_ONLY");
 const u=new URL("https://api.tickerall.com/v1/accounts/"+id+path);
 if(query)u.search=new URLSearchParams(query);
 const r=await fetch(u,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error("BROKER_HTTP_"+r.status);return r.json();
}
async function run(){
 const now=Date.now(),deadline=now+80000;
 const [a,k]=await Promise.all([sql("SELECT account_id FROM sentinel_cloud_trader_cycles WHERE account_id IS NOT NULL ORDER BY observed_at DESC LIMIT 1"),sql("SELECT cipher_value FROM sentinel_mt5_cloud_config WHERE config_key='tickerall_api_token' LIMIT 1")]);
 if(a.length!==1||k.length!==1)throw Error("CONFIG_UNAVAILABLE");
 const id=a[0].account_id,token=decrypt(k[0].cipher_value,process.env.MT5_CLOUD_ENCRYPTION_KEY);
 const account=await broker(token,id,"");
 if(account.id!==id||account.broker!=="mt5"||account.isDemo!==true||account.status!=="online"||account.account?.accountType!=="demo")throw Error("DEMO_NOT_VERIFIED");
 const read={candles:(a,s,t,h)=>{if(!SYMBOLS.includes(s)||!FRAMES.includes(t)||!Number.isInteger(h)||h<1||h>400)throw Error("INVALID_HISTORY");return broker(token,a,"/candles",{symbol:s,timeframe:t,hours:String(h)})}};
 const catalogPromise=broker(token,id,"/symbols").catch(()=>null);
 const ledgerPromise=collectLedgerAudit((p,q)=>broker(token,id,p,q),sql,id).catch(()=>({status:"AUDIT_UNAVAILABLE",execution_enabled:false,cutover_authorized:false}));
 const restDiagnostics=Object.create(null);
 const observations=[];
 for(const symbol of SYMBOLS){
  if(Date.now()>deadline){observations.push({symbol,status:"BUDGET_EXHAUSTED"});continue}
  const [frames,quoteResult]=await Promise.all([Promise.all(FRAMES.map(async tf=>[tf,await history.loadHistory(read,id,symbol,tf,now,{deadline})])),inspectRead((p,q)=>broker(token,id,p,q),"/symbols/"+symbol+"/quote")]);
  const quote=quoteResult.value;restDiagnostics[symbol]=quoteResult.ok?quoteDiagnostic(quote,symbol):quoteResult.reason;
  const by=Object.fromEntries(frames);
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
 const audit=await ledgerPromise;
 if(rows.length)rows[0].broker_reconciliation=audit;
 return rows;
}
export default {async fetch(req){
 const invocation=req.headers.get("x-neon-trigger-invocation-id");
 if(req.method!=="POST"||!invocation)return new Response("Not authorized",{status:401});
 let scheduled;
 try{const b=await req.json();scheduled=b.data?.scheduled_at;if(typeof scheduled!=="string"||!Number.isFinite(Date.parse(scheduled))||Math.abs(Date.now()-Date.parse(scheduled))>600000)throw Error("BAD_SCHEDULE");
 if((await sql("SELECT 1 FROM sentinel_v3_shadow_cycles WHERE scheduled_at=$1",[scheduled])).length)return Response.json({ok:true,duplicate:true});
 let observations,status;
 try{observations=await run();status=observations.some(x=>x.entry_ready&&x.context_ready)?"COMPLETED":"DATA_BLOCKED"}catch(e){observations=[{error:/^(KEY_UNAVAILABLE|CONFIG_UNAVAILABLE|DEMO_NOT_VERIFIED|BROKER_HTTP_[0-9]+|DATABASE_HTTP_[0-9]+)$/.test(e.message)?e.message:"RESEARCH_FAILED"}];status="ERROR"}
 await sql("INSERT INTO sentinel_v3_shadow_cycles(scheduled_at,status,observations) VALUES($1,$2,$3::jsonb) ON CONFLICT(scheduled_at) DO NOTHING",[scheduled,status,JSON.stringify(observations)]);
 console.log(JSON.stringify({service:"sentinel-v3-shadow",status,scheduled,observations:observations.length,execution_enabled:false}));
 return Response.json({ok:status!=="ERROR",status,execution_enabled:false});
 }catch(e){console.error("V3_SHADOW_CYCLE_FAILED");return Response.json({ok:false,execution_enabled:false},{status:503})}
}};
