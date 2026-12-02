function validateStreamTick(event,id,symbols,receivedAt,maxAge=15000){
 if(!event||event.type!=="tick"||event.accountId!==id||!symbols.includes(event.symbol)||!Number.isSafeInteger(receivedAt)||!Number.isSafeInteger(maxAge)||maxAge<0||typeof event.bid!=="number"||typeof event.ask!=="number"||!Number.isFinite(event.bid)||!Number.isFinite(event.ask)||!(event.bid>0&&event.ask>event.bid)||("stale" in event&&event.stale!==false)||typeof event.timestamp!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(event.timestamp))return null;
 const t=Date.parse(event.timestamp),age=receivedAt-t,canonical=event.timestamp.length===20?event.timestamp.slice(0,-1)+".000Z":event.timestamp;
 if(!Number.isSafeInteger(t)||new Date(t).toISOString()!==canonical||age<0||age>maxAge)return null;
 return {symbol:event.symbol,source_at:t,received_at:receivedAt,bid:event.bid,ask:event.ask};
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
async function tests(){
 let n=0;const ck=(x,msg)=>{if(!x)throw Error("FAIL:"+msg);n++};
 const hash="a".repeat(64),comment="STC-"+hash.slice(0,16),id="acc_test";
 const j={signal_hash:hash,comment,symbol:"XAUUSD",side:"LONG",broker_ticket:"10",status:"BROKER_POSITION_OR_HISTORY_CONFIRMED"};
 const pos={ticket:"10",symbol:"XAUUSD",side:"BUY",volume:.1,comment};
 const closed={...pos,complete:true,profit:10,swap:0,commission:-1};
 const order={orderTicket:"10",positionId:"10",symbol:"XAUUSD",type:"BUY",comment,state:"FILLED",dealCount:1};
 const fill={signal_hash:hash,broker_ticket:"10",symbol:"XAUUSD",profit:"10.00",swap:"0",commission:"-1"};
 const make=()=>({id,positions:{accountId:id,positions:[]},orders:{orders:[]},history:{trades:[closed],hasMore:false},orderHistory:{orders:[order],hasMore:false},journal:[j],ledgerFills:[fill]});
 let a=reconcileEvidence(make());ck(a.status==="MATCHED_READ_ONLY"&&a.confirmed_closed===1&&a.matching_fill_amounts===1&&a.flat_observed&&!a.cutover_authorized,"closed verified");
 a=reconcileEvidence({...make(),positions:{positions:[pos]},history:{trades:[],hasMore:false},ledgerFills:[]});ck(a.confirmed_open===1&&a.status==="MATCHED_READ_ONLY"&&!a.flat_observed,"open");
 a=reconcileEvidence({...make(),history:{trades:[{...closed,comment:"",ticket:"11"}],hasMore:false},orderHistory:{orders:[{...order,positionId:"11"}],hasMore:false},ledgerFills:[{...fill,broker_ticket:"11"}]});ck(a.confirmed_closed===1&&a.matching_fill_amounts===1,"order to position mapping");
 for(const [label,patch] of Object.entries({noPositions:{positions:null},wrongAccount:{positions:{accountId:"other",positions:[]}},malformed:{positions:{positions:[{}]}},duplicateBook:{positions:{positions:[pos,pos]}},partialCoverage:{history:{trades:[closed],coverage:"partial",hasMore:false}},paged:{orderHistory:{orders:[order],hasMore:true}},missingPageFlag:{history:{trades:[closed]}},noJournal:{journal:null},noLedger:{ledgerFills:null}})){
  a=reconcileEvidence({...make(),...patch});ck(a.status==="INCOMPLETE_EVIDENCE"&&!a.cutover_authorized,label);
 }
 a=reconcileEvidence({...make(),history:{trades:[{...closed,partial:true,complete:false}],hasMore:false}});ck(a.confirmed_closed===0&&a.partial_or_ambiguous===1,"partial");
 a=reconcileEvidence({...make(),history:{trades:[{...closed,comment:"foreign"}],hasMore:false},orderHistory:{orders:[],hasMore:false}});ck(a.partial_or_ambiguous===1,"ownership");
 a=reconcileEvidence({...make(),ledgerFills:[{...fill,commission:"0"}]});ck(a.fill_mismatches===1&&a.status==="REVIEW_REQUIRED","money mismatch");
 a=reconcileEvidence({...make(),journal:[{...j,status:"UNKNOWN"}]});ck(a.unknown===1,"unknown");
 a=reconcileEvidence({...make(),positions:{positions:[{...pos,ticket:"99",comment:"manual"}]}});ck(a.unowned_positions===1,"foreign open");
 a=reconcileEvidence({...make(),orders:{orders:[{...pos,ticket:"99"}]}});ck(a.issues.includes("PENDING_ORDERS_PRESENT"),"pending");
 a=reconcileEvidence({...make(),history:{trades:[{...closed,profit:null}],hasMore:false}});ck(a.confirmed_closed===0,"null profit");
 const now=Date.parse("2026-12-02T18:57:00.000Z"),tick={type:"tick",accountId:id,symbol:"EURUSD",bid:1.1,ask:1.1001,stale:false,timestamp:"2026-12-02T18:56:59.000Z",brokerTime:"2026-12-02T20:56:59+02:00"};
 ck(brokerClock(tick),"offset verified");ck(!brokerClock({...tick,brokerTime:null}),"no offset");ck(!brokerClock({...tick,brokerTime:"2026-12-02T20:56:58+02:00"}),"mismatch");ck(!brokerClock({...tick,stale:true}),"stale");
 ck(quoteDiagnostic({symbol:"EURUSD",bid:null,ask:null},"EURUSD")==="NO_LIVE_BID_ASK","quote null");ck(quoteDiagnostic({symbol:"EURUSD",bid:1.1,ask:1.2},"EURUSD")==="REST_QUOTE_RECEIVED_NO_TIMESTAMP","quote fine");ck(quoteDiagnostic({symbol:"XAUUSD",bid:1,ask:2},"EURUSD")==="QUOTE_SYMBOL_MISMATCH","wrong quote");ck(quoteDiagnostic({symbol:"EURUSD",bid:2,ask:1},"EURUSD")==="QUOTE_PRICE_INVALID","cross");
 let handlers={},timer,closedN=0,sendN=0;const p=streamProbeV2("test-token-not-a-secret",id,["EURUSD"],{clock:()=>now,socketFactory:()=>({addEventListener:(k,fn)=>handlers[k]=fn,send:s=>{if(JSON.parse(s).type==="subscribe")sendN++},close:()=>closedN++}),setTimer:fn=>{timer=fn;return 1},clearTimer(){}});
 handlers.open();handlers.message({data:JSON.stringify({...tick,brokerTime:null})});handlers.message({data:JSON.stringify({...tick,stale:true})});handlers.message({data:JSON.stringify(tick)});const out=await p;
 ck(out.status==="ALL_BROKER_CLOCKS_OBSERVED"&&out.counts.EURUSD.frames===3&&out.counts.EURUSD.stale===1&&out.counts.EURUSD.broker_clock===1,"stream telemetry");timer();ck(closedN===1&&sendN===1,"cleanup");
 const rr=applyProofV2([{symbol:"EURUSD",quote_ready:false}],{EURUSD:"EURUSD"},out,null,{watched:["EURUSD"]},{EURUSD:"NO_LIVE_BID_ASK"},now)[0];ck(rr.quote_timestamp_verified&&rr.catalog_watched&&rr.execution_enabled===false,"proof");
 ck(!applyProofV2([{symbol:"EURUSD"}],{EURUSD:"EURUSD"},out,null,{}, {},now+16000)[0].quote_timestamp_verified,"aged");
 let end;const p2=streamProbeV2("test-token-not-a-secret",id,["EURUSD"],{clock:()=>now,socketFactory:()=>({addEventListener(){},close(){}}),setTimer:f=>{end=f;return 1},clearTimer(){}});end();ck((await p2).status==="PROBE_WINDOW_COMPLETE","timeout");
 return n;
}
console.log(JSON.stringify({first:await tests(),second:await tests()}));
