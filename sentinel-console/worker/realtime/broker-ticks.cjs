"use strict";
function validSymbol(x){return typeof x==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(x)}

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

function brokerClock(event){
 if(event?.stale!==false||typeof event.brokerTime!=="string"||! /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(event.brokerTime))return false;
 const a=Date.parse(event.timestamp),b=Date.parse(event.brokerTime);
 return Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a===b;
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
    if(!t){delete ticks[x.symbol];c.invalid++;const why=tickFailure(x,clock());c.reasons[why]=(c.reasons[why]||0)+1;return}
    c.valid++;t.broker_clock_verified=brokerClock(x);if(t.broker_clock_verified)c.broker_clock++;
    if(!ticks[x.symbol]||t.source_at>=ticks[x.symbol].source_at)ticks[x.symbol]=t;
    if(symbols.every(s=>ticks[s]?.broker_clock_verified))finish("ALL_BROKER_CLOCKS_OBSERVED");
   });
   socket.addEventListener("error",()=>finish("STREAM_UNAVAILABLE"));socket.addEventListener("close",()=>finish("STREAM_CLOSED"));
  }catch(_){finish("STREAM_UNAVAILABLE")}
 });
}
module.exports={validateStreamTick,brokerClock,streamProbeV2};
