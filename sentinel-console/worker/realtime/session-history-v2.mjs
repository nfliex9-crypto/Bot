import {CONFIG,cacheRows,inspectPage} from "./phase-a-history.mjs";
// Research-only calendar-aware selection. Never infer closure from missing data.
const validInt=Number.isSafeInteger;
export function expectedSlots({scope,schedule,period,from,to,asOf}){
 const fail=reason=>({ok:false,reason,slots:[],execution_enabled:false});
 if(!scope||typeof scope.account!=="string"||!scope.account||scope.server!=="MetaQuotes-Demo"||typeof scope.symbol!=="string"||!scope.symbol||
 !validInt(period)||period<=0||![from,to,asOf].every(validInt)||from%period||to%period||from>=to||to>asOf||(to-from)/period>10000)return fail("INVALID_CONTEXT");
 if(schedule?.source!=="BROKER_SYMBOL_SESSION_VERIFIED"||schedule.account!==scope.account||schedule.server!==scope.server||schedule.symbol!==scope.symbol||
 !validInt(schedule.issuedAt)||schedule.issuedAt>asOf||!validInt(schedule.from)||!validInt(schedule.to)||schedule.from>from||schedule.to<to||!Array.isArray(schedule.intervals))return fail("SESSION_CALENDAR_UNVERIFIED");
 let cursor=schedule.from;
 for(const x of schedule.intervals){
 if(!validInt(x.from)||!validInt(x.to)||x.from!==cursor||x.to<=x.from||!["OPEN","CLOSED"].includes(x.state))return fail("SESSION_CALENDAR_GAP");
 cursor=x.to;
 }
 if(cursor!==schedule.to)return fail("SESSION_CALENDAR_GAP");
 const slots=[];let i=0;
 for(let t=from;t<to;t+=period){
 while(i<schedule.intervals.length&&schedule.intervals[i].to<=t)i++;
 const x=schedule.intervals[i];
 if(!x||x.from>t||x.to<t+period)return fail("SESSION_BOUNDARY_PARTIAL_BAR");
 if(x.state==="OPEN")slots.push(t);
 }
 return {ok:true,reason:slots.length?"SESSION_SLOTS_VERIFIED":"MARKET_CLOSED",slots,execution_enabled:false};
}
export function selectSessionWindow(rows,args,minBars){
 const e=expectedSlots(args),fail=reason=>({ok:false,reason,bars:[],execution_enabled:false});
 if(!e.ok)return fail(e.reason);
 if(!Number.isSafeInteger(minBars)||minBars<1)return fail("INVALID_BAR_COUNT");
 if(!e.slots.length)return fail("MARKET_CLOSED");
 if(e.slots.length<minBars)return fail("INSUFFICIENT_SESSION_WARMUP");
 const expected=e.slots.slice(-minBars),by=new Map();
 for(const b of rows){
 if(b.account!==args.scope.account||b.server!==args.scope.server||b.symbol!==args.scope.symbol)continue;
 if(!validInt(b.t)||b.t%args.period||!validInt(b.fetchedAt)||b.fetchedAt>args.asOf||b.fetchedAt<b.t+args.period||
 ![b.o,b.h,b.l,b.c].every(Number.isFinite)||b.l<=0||b.h<Math.max(b.o,b.c)||b.l>Math.min(b.o,b.c))return fail("INVALID_SCOPED_BAR");
 if(by.has(b.t))return fail("DUPLICATE_SCOPED_BAR");by.set(b.t,b);
 }
 if(expected.some(t=>!by.has(t)))return fail("OPEN_SESSION_DATA_GAP");
 return {ok:true,reason:"SESSION_WINDOW_VERIFIED",bars:expected.map(t=>by.get(t)),execution_enabled:false};
}

const iso=t=>new Date(t).toISOString();
export async function brokerSessionCalendar(sql,scope,to,asOf){
 const [row]=await sql(
  "SELECT issued_at,starts_at,ends_at,intervals FROM sentinel_history_v2.calendars WHERE account_id=$1 AND server=$2 AND symbol=$3 AND issued_at<=$4 AND starts_at<$5 AND ends_at>=$5 ORDER BY issued_at DESC LIMIT 1",
  [scope.account,scope.server,scope.symbol,iso(asOf),iso(to)]);
 if(!row)return null;
 return {...scope,source:"BROKER_SYMBOL_SESSION_VERIFIED",issuedAt:Date.parse(row.issued_at),from:Date.parse(row.starts_at),to:Date.parse(row.ends_at),intervals:row.intervals};
}

export async function syncSessionHistory({sql,read,scope,tf,asOf,clock=Date.now,deadline=asOf+30000}){
 const cfg=CONFIG[tf],attempts=[],fail=reason=>({ok:false,reason,bars:[],attempts,execution_enabled:false});
 if(!cfg||!Number.isSafeInteger(asOf))return fail("INVALID_HISTORY_CONTEXT");
 const to=Math.floor(asOf/cfg.period)*cfg.period;
 const schedule=await brokerSessionCalendar(sql,scope,to,asOf);
 if(!schedule)return fail("SESSION_CALENDAR_UNVERIFIED");
 // Seven days is sufficient for a 64-bar H1 window across ordinary closures.
 const from=Math.max(to-7*86400000,Math.ceil(schedule.from/cfg.period)*cfg.period);
 const args={scope,schedule,period:cfg.period,from,to,asOf};
 const expected=expectedSlots(args);
 if(!expected.ok||!expected.slots.length)return fail(expected.reason);
 if(expected.slots.length<cfg.min)return fail("INSUFFICIENT_SESSION_WARMUP");
 const slots=expected.slots.slice(-cfg.min);
 const load=async()=>await sql(
  "SELECT bar_time,open,high,low,close,fetched_at FROM sentinel_history_v2.session_bars WHERE account_id=$1 AND server=$2 AND symbol=$3 AND timeframe=$4 AND bar_time IN (SELECT value::timestamptz FROM jsonb_array_elements_text($5::jsonb))",
  [scope.account,scope.server,scope.symbol,tf,JSON.stringify(slots.map(iso))]);
 const cached=new Set((await load()).map(x=>Date.parse(x.bar_time)));
 const ranges=[];
 for(const t of slots){
  if(cached.has(t))continue;
  const last=ranges.at(-1);
  if(last&&last.to===t&&(last.to-last.from)/cfg.period<cfg.pageBars)last.to+=cfg.period;
  else ranges.push({from:t,to:t+cfg.period});
 }
 if(ranges.length>8)return fail("HISTORY_PAGE_BUDGET_EXHAUSTED");
 const pages=await Promise.all(ranges.map(async range=>{
  if(clock()+8000>deadline)return {...range,reason:"HISTORY_BUDGET_EXHAUSTED"};
  let page;
  try{page=inspectPage(await read.barsRange(scope.symbol,tf,range.from,range.to-1),tf,range.from,range.to,asOf);}
  catch{return {...range,reason:"BROKER_RANGE_FAILED"};}
  if(!page.ok)return {...range,reason:page.reason==="MISSING_CLOSED_BARS"?"OPEN_SESSION_DATA_GAP":page.reason};
  const rows=cacheRows(scope.symbol,tf,page,clock());
  const [stored]=await sql("SELECT * FROM sentinel_history_v2.record_session_page($1,$2,$3,$4,$5::jsonb)",
   [scope.account,scope.server,scope.symbol,tf,JSON.stringify(rows)]);
  return {...range,reason:stored?.status??"SESSION_PAGE_WRITE_UNCONFIRMED",stored:Number(stored?.stored??0)};
 }));
 attempts.push(...pages);
 const failed=pages.find(p=>p.reason!=="SESSION_PAGE_VERIFIED");
 if(failed)return fail(failed.reason);
 if(clock()>deadline)return fail("HISTORY_BUDGET_EXHAUSTED");
 const rows=(await load()).map(b=>({...scope,t:Date.parse(b.bar_time),fetchedAt:Date.parse(b.fetched_at),
  o:Number(b.open),h:Number(b.high),l:Number(b.low),c:Number(b.close)}));
 const selected=selectSessionWindow(rows,{...args,asOf:clock()},cfg.min);
 return {...selected,attempts};
}
