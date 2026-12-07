// New, independent service. No shared research-worker permissions, no secrets in source.
import crypto from "node:crypto";
import {execute,reconcileCycle} from "./order-gateway.mjs";
import {inspectCutover} from "./phase-a-flat-audit.mjs";
import {normalize,setup} from "./meta-structure-paper.mjs";
import {CONFIG,inspectPage} from "./phase-a-history.mjs";
import {syncSessionHistory} from "./session-history-v2.mjs";
import {SYMBOLS,approved,identity,tickOK,contractOK,requestFor,ownedPosition,management,hash,actionConfirmed} from "./meta-demo-execution-core.mjs";
import ticks from "./broker-ticks.cjs";
const {streamProbeV2}=ticks;
const iso=t=>new Date(t).toISOString();
const MARKETS=["XAUUSD","EURUSD"];
const cfg=()=>{
 const conn=process.env.DEMO_DATABASE_URL,key=process.env.MT5_CLOUD_ENCRYPTION_KEY;
 if(!conn)return null;
 try{
  const u=new URL(conn);
  if(!u.hostname.endsWith(".neon.tech")||decodeURIComponent(u.username)!=="sentinel_demo_executor"||
   !["postgres:","postgresql:"].includes(u.protocol))return null;
  return {conn,key:/^[a-f0-9]{64}$/i.test(key??"")?key:null,host:u.hostname};
 }catch{return null;}
};
const decrypt=(cipher,key)=>{const a=String(cipher).split(".");if(a.length!==3)throw Error("INVALID_ENCRYPTED_TOKEN");const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),Buffer.from(a[0],"base64"));d.setAuthTag(Buffer.from(a[1],"base64"));return Buffer.concat([d.update(Buffer.from(a[2],"base64")),d.final()]).toString("utf8");};
async function db(c,q,params=[]){const r=await fetch("https://"+c.host+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":c.conn,"Neon-Raw-Text-Output":"false","Neon-Array-Mode":"false"},body:JSON.stringify({query:q,params}),redirect:"error",signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error("DB_UNAVAILABLE");const j=await r.json();if(!Array.isArray(j.rows))throw Error("DB_INVALID");return j.rows;}
const BASE="https://api.tickerall.com";
function api(token,id){
 if(!/^[A-Za-z0-9_-]{3,128}$/.test(id))throw Error("ACCOUNT_INVALID");
 const root="/v1/accounts/"+id,rx=/^[A-Za-z0-9._#-]{2,24}$/;
 async function call(path,method="GET",body,key){
  const u=new URL(path,BASE);if(u.origin!==BASE)throw Error("ORIGIN_INVALID");
  const headers={Authorization:"Bearer "+token,Accept:"application/json"};
  if(method!=="GET")throw Error("READ_ONLY_PROVIDER");
  const r=await fetch(u,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error("BROKER_HTTP_"+r.status);return r.json();
 }
 const ledger=(path,from,to)=>call(root+path+"?"+new URLSearchParams({from:iso(from),to:iso(to),limit:"100"}));
 const sym=s=>{if(!rx.test(s)||!SYMBOLS.includes(s))throw Error("SYMBOL_INVALID");return s;};
 const ticket=t=>{if(!/^\d{1,20}$/.test(String(t)))throw Error("TICKET_INVALID");return String(t);};
 return {roster:()=>call("/v1/accounts"),account:()=>call(root),orders:()=>call(root+"/orders"),history:()=>call(root+"/history"),
  historyRange:(from,to)=>ledger("/history",from,to),
  balanceOperations:(from,to)=>ledger("/balance-operations",from,to),catalog:()=>call(root+"/symbols"),spec:s=>call(root+"/symbols/"+sym(s)+"/spec"),quote:s=>call(root+"/symbols/"+sym(s)+"/quote"),bars:(s,tf,hours)=>call(root+"/candles?symbol="+encodeURIComponent(sym(s))+"&timeframe="+tf+"&hours="+hours),barsRange:(s,tf,from,to)=>call(root+"/candles?symbol="+encodeURIComponent(sym(s))+"&timeframe="+tf+"&from="+encodeURIComponent(iso(from))+"&to="+encodeURIComponent(iso(to)))};
}
function brokerBars(raw,tf,now){
 const n={M5:300000,M15:900000,H1:3600000}[tf];if(!n||!Array.isArray(raw?.candles)||raw.timeBasis&&String(raw.timeBasis).toLowerCase()!=="utc")return [];
 return normalize(raw.candles.map(x=>{let t=x.timestamp??x.time;if(typeof t==="number")t=t<1e11?t*1000:t;else t=Date.parse(t);return {bar_time:Number.isFinite(t)?iso(t):null,fetched_at:iso(now),open:x.open,high:x.high,low:x.low,close:x.close};}),n,now);
}
const settled=promise=>promise.catch(()=>null);
const validQuote=(q,s)=>q?.symbol===s&&Number.isFinite(q.bid)&&Number.isFinite(q.ask)&&q.bid>0&&q.ask>q.bid;
export function quoteEvidence(symbol,tick,rest,transport,now){
 if(tickOK(tick,symbol,now)&&transport?.rejected===0){
  return {status:"BROKER_CLOCK_VERIFIED",bid:tick.bid,ask:tick.ask,at:iso(tick.source_at),execution_quote_verified:true};
 }
 if(validQuote(rest,symbol))return {status:"REST_QUOTE_CLOCK_UNVERIFIED",bid:rest.bid,ask:rest.ask,at:null,execution_quote_verified:false};
 return {status:"BROKER_QUOTE_UNAVAILABLE",bid:null,ask:null,at:null,execution_quote_verified:false};
}
async function marketEvidence(read,probe,symbol,at){
 const period=CONFIG.M5.period,to=Math.floor(at/period)*period,from=to-6*period;
 const [spec,rest,page,proof]=await Promise.all([
  settled(read.spec(symbol)),settled(read.quote(symbol)),settled(read.barsRange(symbol,"M5",from,to-1)),probe
 ]);
 const candle=page&&inspectPage(page,"M5",from,to,at);
 const quote=quoteEvidence(symbol,proof?.ticks?.[symbol],rest,proof?.transport,Date.now());
 return {symbol,contract_verified:contractOK(spec?.spec,symbol),quote,candle_status:candle?.reason??"BROKER_RANGE_FAILED",closed_bars:candle?.bars?.length??0};
}
function ledgerPage(page,key){
 const rows=Array.isArray(page?.[key])?page[key]:null;
 const completePage=rows!==null&&page.hasMore===false&&page.nextCursor===null&&
  page.truncated!==true&&page.complete!==false&&(page.coverage==null||page.coverage==="complete")&&
  (page.timeBasis==null||page.timeBasis==="utc")&&Number.isSafeInteger(page.count)&&page.count===rows.length;
 return {rows,completePage,windowQualified:completePage&&page.windowed===true};
}
export function riskLedgerEvidence(trades,cash,today){
 const tradePage=ledgerPage(trades,"trades"),cashPage=ledgerPage(cash,"operations");
 const dayTrades=ledgerPage(today.trades,"trades"),dayCash=ledgerPage(today.cash,"operations");
 const view=p=>({returned_rows:p.rows?.length??null,complete_page:p.completePage,window_qualified:p.windowQualified});
 const costs=tradePage.completePage?MARKETS.map(symbol=>{
  const rows=tradePage.rows.filter(x=>x.symbol===symbol&&x.complete===true&&x.partial!==true&&
    [x.profit,x.swap,x.commission].every(Number.isFinite));
  return {symbol,complete_cost_samples:rows.length};
 }):[];
 return {today:{qualified:dayTrades.windowQualified&&dayCash.windowQualified,trades:view(dayTrades),cash:view(dayCash)},
  cost_window_qualified:tradePage.windowQualified&&cashPage.windowQualified,
  cost_ledgers:{trades:view(tradePage),cash:view(cashPage)},cost_samples:costs,
  boundary_equity_status:"DIRECT_BROKER_SNAPSHOT_REQUIRED"};
}
async function inspectActivationEvidence(read,token,id,now){
 const utcStart=Math.floor(now/86400000)*86400000,from=utcStart-30*86400000;
 const call=(op,...args)=>settled(op(...args));
 // The REST quote primes this exact symbol before its dedicated broker-clock subscription.
 const eurusd=(async()=>{
  const rest=await call(read.quote,"EURUSD");
  return {rest,stream:await settled(streamProbeV2(token,id,["EURUSD"],{budgetMs:8000}))};
 })();
 const [trades,cash,todayTrades,todayCash,specs,{stream,rest}]=await Promise.all([
  call(read.historyRange,from,now),call(read.balanceOperations,from,now),
  call(read.historyRange,utcStart,now),call(read.balanceOperations,utcStart,now),
  Promise.all(MARKETS.map(s=>call(read.spec,s))),eurusd
 ]);
 const symbol="EURUSD",quote=quoteEvidence(symbol,stream?.ticks?.[symbol],rest,stream?.transport,Date.now());
 const counts=stream?.counts?.[symbol];
 const sessionFields=["sessions","tradingSessions","tradeSessions","sessionCalendar","tradingHours","tradeHours","marketHours","calendar"];
 return {status:"BROKER_REQUIREMENTS_OBSERVED",orders_sent:0,
  activation_evidence:{
   sessions:MARKETS.map((s,i)=>({symbol:s,contract_available:!!specs[i]?.spec,
    schedule_fields:sessionFields.filter(k=>Object.hasOwn(specs[i]?.spec??{},k))})),
   eurusd_quote:quote,eurusd_contract_verified:contractOK(specs[1]?.spec,symbol),
   eurusd_stream:{status:stream?.status??"STREAM_UNAVAILABLE",frames:counts?.frames??0,
    valid:counts?.valid??0,broker_clock:counts?.broker_clock??0,stale:counts?.stale??0,invalid:counts?.invalid??0,
    reasons:counts?.reasons??{},rejected:stream?.transport?.rejected??0},
   ledger_from:iso(from),ledger_to:iso(now),...riskLedgerEvidence(trades,cash,{trades:todayTrades,cash:todayCash})
  }};
}
const approvalQ="SELECT a.provider_id,a.expected_server,a.expected_last4,a.risk_pct,a.approved,a.expires_at,a.scope FROM sentinel_stream.meta_demo_execution_approval a JOIN sentinel_stream.meta_account_binding b ON b.id=a.binding_id AND b.provider_id=a.provider_id AND b.server=a.expected_server WHERE b.id=1 AND b.server='MetaQuotes-Demo'";
async function run(c,slot,evidenceOnly=false){
 const sql=(q,p)=>db(c,q,p),report={status:"BLOCKED",orders_sent:0,scope:"METAQUOTES_DEMO_ONLY"};
 const [a]=await sql(approvalQ);if(!a||a.expected_server!=="MetaQuotes-Demo")return {...report,status:"PINNED_DEMO_REQUIRED"};
 if(!c.key)return {...report,status:"BROKER_DEMO_DECRYPTION_SECRET_REQUIRED"};
 const keys=await sql("SELECT cipher_value FROM sentinel_demo_exec.provider_config LIMIT 1");if(keys.length!==1)return {...report,status:"TICKERALL_KEY_UNAVAILABLE"};
 let token;
 try{token=decrypt(keys[0].cipher_value,c.key);}catch{return {...report,status:"BROKER_DEMO_DECRYPTION_FAILED"};}
 const read=api(token,a.provider_id);
 let audit;
 try{audit=await inspectCutover(sql,a,read);}catch(e){
  const reason=typeof e?.message==="string"&&/^BROKER_HTTP_[45]\d{2}$/.test(e.message)?e.message:"BROKER_OR_DB_READ_UNAVAILABLE";
  return {...report,status:reason};
 }
 const {roster,account,orders,history}=audit;
 report.cutover_audit=audit.report;
 if(["DEMO_IDENTITY_UNVERIFIED","BROKER_BOOK_UNVERIFIED","LEGACY_LEDGER_UNVERIFIED"].includes(audit.report.status))
  return {...report,status:audit.report.status};
 const brokerRecord=(Array.isArray(roster)?roster:roster.accounts).find(x=>x.id===a.provider_id);
 report.broker={server:"MetaQuotes-Demo",currency:account.account.currency,
  balance:Number.isFinite(account.account.balance)?account.account.balance:null,equity:account.account.equity,
  free_margin:Number.isFinite(account.account.freeMargin)?account.account.freeMargin:null,
  margin_mode:["hedging","netting","exchange"].includes(brokerRecord.marginMode)?brokerRecord.marginMode:null,
  account_verified:true,observed_at:iso(Date.now())};
 if(evidenceOnly)return {...report,...await inspectActivationEvidence(read,token,a.provider_id,Date.now())};
 const at=Date.now(),probe=settled(streamProbeV2(token,a.provider_id,MARKETS,{budgetMs:8000}));
 const inspectedMarkets=Promise.all(MARKETS.map(s=>marketEvidence(read,probe,s,at)));
 await sql("SELECT sentinel_gateway_v2.observe_equity_peak($1,$2)",[a.provider_id,account.account.equity]);
 const pending=Array.isArray(orders)?orders:orders?.orders,closed=Array.isArray(history)?history:history?.trades;
 const book=await reconcileCycle({sql,id:a.provider_id,positions:account.positions,pending,closed});
 report.reconciliation=book;
 const entryReady=audit.report.flat&&book==="RECONCILED"&&approved(a,Date.now())&&identity(a,roster,account,Date.now());
 const results=await Promise.all(MARKETS.map(async s=>{
  try{
   const at=Date.now(),deadline=at+30000;
   const [m5,m15,h1]=await Promise.all(["M5","M15","H1"].map(tf=>syncSessionHistory({sql,read,scope:{account:a.provider_id,server:a.expected_server,symbol:s},tf,asOf:at,deadline})));
   const diagnostic={symbol:s,histories:{M5:m5.reason,M15:m15.reason,H1:h1.reason}};
   if(!entryReady||![m5,m15,h1].every(x=>x.ok))return {diagnostic};
   const [sp,proof]=await Promise.all([read.spec(s),streamProbeV2(token,a.provider_id,[s],{budgetMs:8000})]);
   const now=Date.now(),spec=sp?.spec,tick=proof.ticks?.[s];
   if(!contractOK(spec,s)||!tickOK(tick,s,now)||proof.transport?.rejected>0)return {diagnostic:{...diagnostic,status:"BROKER_CONTRACT_OR_CLOCK_UNVERIFIED"}};
   const plan=setup(m5.bars,m15.bars,h1.bars,{status:"BROKER_CONTRACT_VERIFIED",account_currency:"EUR",tick_size:spec.tickSize,tick_value_account:spec.tickValueAccount,volume_min:spec.volumeMin,volume_step:spec.volumeStep,spread_bps:10000*(tick.ask-tick.bid)/((tick.ask+tick.bid)/2)},now,.25,account.account.equity);
   return {diagnostic,plan,symbol:s};
  }catch{return {diagnostic:{symbol:s,status:"HISTORY_OR_SPEC_UNAVAILABLE"}};}
 }));
 report.markets=await inspectedMarkets;
 const diagnostics=results.map(x=>x.diagnostic);
 const plans=results.filter(x=>x.plan).sort((a,b)=>b.plan.score-a.plan.score);
 if(!entryReady)return {...report,status:!audit.report.flat?audit.report.status:book!=="RECONCILED"?book:"ACCOUNT_APPROVAL_NOT_VALID_AT_025",history:diagnostics};
 if(!plans.length)return {...report,status:"NO_VERIFIED_STRUCTURE_SETUP",history:diagnostics};
 // Review build is intentionally dry-run only. No owner approval or deployment implied.
 const r=await execute({sql,read,token,approval:a,signal:plans[0],probe:s=>streamProbeV2(token,a.provider_id,[s],{budgetMs:8000}),dryRun:true});
 return {...report,...r,history:diagnostics};
}
export function authorizedInvocation(request,body,secret,now=Date.now()){
 const native=request.headers.get("x-neon-trigger-invocation-id"),manual=request.headers.get("x-sentinel-dry-run-id");
 const mark=manual??native,header=request.headers.get("authorization");
 const type=manual?"manual-dry-run":"schedule";
 const slot=Date.parse(body?.data?.scheduled_at);
 if((manual&&native)||!/^[a-f0-9]{64}$/i.test(secret??"")||!/^Bearer [a-f0-9]{64}$/i.test(header??"")||
  !mark||mark.length<8||mark.length>256||body?.version!==1||body.invocation_id!==mark||
  body.trigger?.name!=="sentinel-meta-demo-execution"||body.trigger?.type!==type||
  !Number.isSafeInteger(slot)||slot%60000!==0||slot>now||now-slot>45000)return null;
 return crypto.timingSafeEqual(Buffer.from(header.slice(7)),Buffer.from(secret))?slot:null;
}
export default {async fetch(request){
 if(request.method!=="POST")return new Response("Method not allowed",{status:405});
 let body;try{body=await request.json();}catch{return new Response("Bad request",{status:400});}
 const slot=authorizedInvocation(request,body,process.env.SENTINEL_GATEWAY_TRIGGER_SECRET);
 if(slot===null)return new Response("Unauthorized",{status:401});
 const c=cfg();
 if(!c)return Response.json({status:"EXECUTOR_CONFIGURATION_REQUIRED",orders_sent:0},{status:503});
 let r;
 try{
  const claimed=await db(c,"INSERT INTO sentinel_demo_exec.cycles(slot,status,payload,gateway_account_id) SELECT $1,'RUNNING','{}'::jsonb,provider_id FROM sentinel_stream.meta_account_binding WHERE id=1 AND server='MetaQuotes-Demo' ON CONFLICT DO NOTHING RETURNING slot",[iso(slot)]);
  if(claimed.length!==1)return Response.json({status:"SLOT_ALREADY_CLAIMED",orders_sent:0});
  try{r=await run(c,slot,body?.trigger?.type==="manual-dry-run"&&body?.data?.evidence==="activation");}catch{r={status:"EXECUTOR_DB_OR_RUNTIME_ERROR",orders_sent:0};}
  await db(c,"UPDATE sentinel_demo_exec.cycles SET status=$2,payload=$3::jsonb WHERE slot=$1 AND status='RUNNING'",[iso(slot),r.status,JSON.stringify(r)]);
 }catch{r={status:"EXECUTOR_DB_OR_RUNTIME_ERROR",orders_sent:0};}
 console.info(JSON.stringify({event:"SENTINEL_META_DEMO",status:r.status,orders_sent:r.orders_sent,reconciliation:r.reconciliation}));
 return Response.json(r,r.status==="EXECUTOR_DB_OR_RUNTIME_ERROR"?{status:503}:{});
}};
