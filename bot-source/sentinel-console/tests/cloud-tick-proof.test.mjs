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

async function selftest(){
 let passed=0;
 function check(c,label){if(!c)throw Error("TEST_FAILED:"+label);passed++}
 const now=Date.parse("2026-12-02T12:40:00.000Z"),id="acc_test",syms=["XAUUSD","EURUSD"];
 const t={type:"tick",accountId:id,symbol:"XAUUSD",bid:2000,ask:2000.1,timestamp:new Date(now-1000).toISOString()};
 check(!!validateStreamTick(t,id,syms,now),"valid");
 check(!!validateStreamTick({...t,timestamp:"2026-12-02T12:39:59Z"},id,syms,now),"seconds-only ISO");
 for(const [label,x] of Object.entries({wrongAccount:{accountId:"acc_other"},wrongSymbol:{symbol:"BTCUSD"},stale:{stale:true},badStale:{stale:"false"},future:{timestamp:new Date(now+100).toISOString()},old:{timestamp:new Date(now-16000).toISOString()},missing:{timestamp:null},timezone:{timestamp:"2026-12-02T13:39:59+01:00"},invalidDate:{timestamp:"2026-11-31T12:39:59Z"},cross:{ask:1999},stringBid:{bid:"2000"},zero:{bid:0},inf:{ask:Infinity},equal:{ask:2000}}))
 check(validateStreamTick({...t,...x},id,syms,now)===null,label);
 const m=resolveNativeSymbols({symbols:["XAUUSD","EURUSDm","EURUSD.pro","USTECH100M","BTCUSD"]},["XAUUSD","EURUSD","NAS100","BTCUSD"]);
 check(m.XAUUSD==="XAUUSD","exact");check(!m.EURUSD,"ambiguous");check(m.NAS100==="USTECH100M","alias");check(m.BTCUSD==="BTCUSD","btc");
 check(resolveNativeSymbols({symbols:["EURUSDm"]},["EURUSD"]).EURUSD==="EURUSDm","unique suffix");
 check(!resolveNativeSymbols(null,["EURUSD"]).EURUSD,"missing catalog");
 check(resolveNativeSymbols({symbols:["EURUSD","EURUSDm"]},["EURUSD"]).EURUSD==="EURUSD","prefer exact");
 const handlers={},sent=[];let closed=0,cleared=0,timeout;
 const p=collectStreamEvidence("test-token-not-a-secret",id,syms,{clock:()=>now,socketFactory:url=>{check(url.startsWith("wss://api.tickerall.com/v1/stream?token="),"fixed host");return {addEventListener:(k,fn)=>{handlers[k]=fn},send:s=>sent.push(JSON.parse(s)),close:()=>closed++}},setTimer:fn=>{timeout=fn;return 7},clearTimer:()=>cleared++});
 handlers.open();check(sent.length===1&&sent[0].channels[0].kind==="ticks"&&sent[0].type==="subscribe","read-only subscription");
 handlers.message({data:JSON.stringify(t)});
 handlers.message({data:JSON.stringify({...t,stale:true})});
 handlers.message({data:JSON.stringify({...t,symbol:"EURUSD",bid:1,ask:1.01})});
 handlers.message({data:JSON.stringify(t)});
 const out=await p;
 check(out.status==="ALL_SYMBOLS_OBSERVED"&&Object.keys(out.ticks).length===2,"two symbols");
 check(closed===1&&cleared===1,"cleanup");
 timeout();check(closed===1,"idempotent cleanup");
 const rows=applyStreamEvidence([{symbol:"XAUUSD",quote_ready:false},{symbol:"EURUSD",quote_ready:true}],{XAUUSD:"XAUUSD",EURUSD:"EURUSD"},out,now);
 check(rows[0].quote_timestamp_verified&&rows[0].quote_ready&&rows[0].execution_enabled===false,"new stream proof");
 check(!applyStreamEvidence([{symbol:"XAUUSD",quote_ready:true}],{XAUUSD:"XAUUSD"},out,now+16000)[0].quote_timestamp_verified,"aged proof blocked");
 let end;const p2=collectStreamEvidence("test-token-not-a-secret",id,["XAUUSD"],{clock:()=>now,socketFactory:()=>({addEventListener(){},close(){}}),setTimer:fn=>{end=fn;return 1},clearTimer(){}});
 end();check((await p2).status==="PROBE_WINDOW_COMPLETE","timeout");
 check((await collectStreamEvidence("invalid",id,syms)).status==="PROBE_CONTEXT_UNAVAILABLE","invalid context");
 return passed;
}
console.log(JSON.stringify({first:await selftest(),second:await selftest()}));
