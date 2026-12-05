// Read-only exact-range broker history recovery. No price synthesis or execution transport.
const MIN=60000, H=60*MIN;
export const CONFIG=Object.freeze({
 M5:Object.freeze({period:5*MIN,min:64,pageBars:32}),
 M15:Object.freeze({period:15*MIN,min:64,pageBars:32}),
 H1:Object.freeze({period:H,min:64,pageBars:32})
});
const number=x=>typeof x==="number"?x:typeof x==="string"&&x.trim()?Number(x):NaN;
const timestamp=x=>typeof x==="number"?(x<1e11?x*1000:x):Date.parse(x);
export function expectedWeekend(now){const d=new Date(now);return d.getUTCDay()===6?"WEEKEND_EXPECTED_NO_FRESH_FX_DATA":null;}
export function inspectPage(payload,tf,from,end,asOf){
 const cfg=CONFIG[tf],fail=reason=>({ok:false,reason,bars:[]});
 if(!cfg||!Number.isSafeInteger(from)||!Number.isSafeInteger(end)||!Number.isSafeInteger(asOf)||from%cfg.period||end%cfg.period||from>=end||end>asOf)return fail("INVALID_RANGE");
 if(payload?.coverage!=="complete"||(payload.truncated!==undefined&&payload.truncated!==false))return fail("HISTORY_NOT_COMPLETE");
 if(payload.timeBasis!==undefined&&(typeof payload.timeBasis!=="string"||payload.timeBasis.toLowerCase()!=="utc"))return fail("TIME_BASIS_UNVERIFIED");
 if(!Array.isArray(payload.candles)||payload.candles.length>(end-from)/cfg.period)return fail("INVALID_PAGE_LENGTH");
 const bars=[];let previous=-Infinity;
 for(const x of payload.candles){
  const rawTime=x?.timestamp??x?.time;
  if(typeof rawTime!=="number"&&!(typeof rawTime==="string"&&/(?:Z|[+-]00:00)$/i.test(rawTime)))return fail("TIME_BASIS_UNVERIFIED");
  const t=timestamp(rawTime),[o,h,l,c]=[x?.open,x?.high,x?.low,x?.close].map(number);
  if(!Number.isSafeInteger(t)||t%cfg.period||t<from||t+cfg.period>end||t<=previous||![o,h,l,c].every(Number.isFinite)||l<=0||h<Math.max(o,c)||l>Math.min(o,c))return fail("INVALID_OR_NONMONOTONIC_BARS");
  previous=t;bars.push({t,o,h,l,c});
 }
 if(bars.length!==(end-from)/cfg.period||bars.some((b,i)=>b.t!==from+i*cfg.period))return fail("MISSING_CLOSED_BARS");
 return {ok:true,reason:"PAGE_COMPLETE",bars};
}
export async function recoverWindow(read,symbol,tf,asOf,{clock=Date.now,deadline=asOf+25000}={}){
 const cfg=CONFIG[tf],attempts=[],fail=reason=>({ok:false,reason,bars:[],attempts,execution_enabled:false});
 if(!cfg||!Number.isSafeInteger(asOf)||typeof read?.barsRange!=="function")return fail("INVALID_HISTORY_CONTEXT");
 const weekend=expectedWeekend(asOf);if(weekend)return fail(weekend);
 const end=Math.floor(asOf/cfg.period)*cfg.period,from=end-cfg.min*cfg.period;
 const fetchPage=async(a,b)=>{
  if(clock()+8000>deadline)return {ok:false,reason:"HISTORY_BUDGET_EXHAUSTED",bars:[]};
  let r;try{r=inspectPage(await read.barsRange(symbol,tf,a,b-1),tf,a,b,asOf);}catch{r={ok:false,reason:"BROKER_RANGE_FAILED",bars:[]};}
  attempts.push({from:new Date(a).toISOString(),to:new Date(b-1).toISOString(),reason:r.reason,count:r.bars.length});
  return r;
 };
 const pages=[];const ranges=[];
 for(let a=from;a<end;a+=cfg.pageBars*cfg.period)ranges.push([a,Math.min(end,a+cfg.pageBars*cfg.period)]);
 // Bounded parallel requests. No recursive fan-out, retry or partial reuse.
 const results=await Promise.all(ranges.map(([a,b])=>fetchPage(a,b)));
 for(const r of results){if(!r.ok)return fail(r.reason);pages.push(...r.bars);}
 if(pages.length!==cfg.min||pages.some((b,i)=>b.t!==from+i*cfg.period))return fail("WINDOW_NOT_CONTIGUOUS");
 if(clock()>deadline)return fail("HISTORY_BUDGET_EXHAUSTED");
 return {ok:true,reason:"HISTORY_READY_EXACT_RANGE",source:"METAQUOTES_DIRECT_CLOSED_RANGE",bars:pages,attempts,execution_enabled:false};
}
export function cacheRows(symbol,tf,r,observedAt){
 if(!r?.ok||!CONFIG[tf]||!Number.isSafeInteger(observedAt)||r.bars.some(b=>b.t+CONFIG[tf].period>observedAt))return [];
 return r.bars.map(b=>({symbol,timeframe:tf,bar_time:new Date(b.t).toISOString(),open:b.o,high:b.h,low:b.l,close:b.c,fetched_at:new Date(observedAt).toISOString()}));
}
export function cacheMatches(previous,incoming){
 const by=new Map(previous.map(b=>[Date.parse(b.bar_time),b]));
 return incoming.every(b=>{const p=by.get(Date.parse(b.bar_time));return !p||["open","high","low","close"].every(k=>number(p[k])===number(b[k]));});
}
export async function persistWindow(sql,symbol,tf,r,observedAt){
 const rows=cacheRows(symbol,tf,r,observedAt);if(!rows.length)return {status:"NO_COMPLETE_WINDOW",stored:0};
 const [x]=await sql("SELECT * FROM sentinel_history_v2.record_window($1,$2,$3::jsonb)",[symbol,tf,JSON.stringify(rows)]);
 return {status:x?.status??"CACHE_WRITE_UNCONFIRMED",stored:Number(x?.stored??0)};
}
