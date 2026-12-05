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
