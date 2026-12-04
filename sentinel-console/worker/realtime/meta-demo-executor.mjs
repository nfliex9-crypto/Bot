// New, independent service. No shared research-worker permissions, no secrets in source.
import crypto from "node:crypto";
import {normalize,setup} from "./meta-structure-paper.mjs";
import {SYMBOLS,approved,identity,tickOK,contractOK,requestFor,ownedPosition,management,hash,actionConfirmed} from "./meta-demo-execution-core.mjs";
import ticks from "./broker-ticks.cjs";
const {streamProbeV2}=ticks;
const iso=t=>new Date(t).toISOString(),safe=s=>String(s||"").replace(/[^A-Z0-9_]/gi,"_").slice(0,90);
const cfg=()=>{const conn=process.env.DEMO_DATABASE_URL,key=process.env.MT5_CLOUD_ENCRYPTION_KEY;if(!conn||!key)return null;try{const u=new URL(conn);if(!u.hostname.endsWith(".neon.tech")||decodeURIComponent(u.username)!=="sentinel_demo_executor"||!["postgres:","postgresql:"].includes(u.protocol)||!/^[a-f0-9]{64}$/i.test(key))return null;return {conn,key,host:u.hostname};}catch{return null;}};
const decrypt=(cipher,key)=>{const a=String(cipher).split(".");if(a.length!==3)throw Error("INVALID_ENCRYPTED_TOKEN");const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),Buffer.from(a[0],"base64"));d.setAuthTag(Buffer.from(a[1],"base64"));return Buffer.concat([d.update(Buffer.from(a[2],"base64")),d.final()]).toString("utf8");};
async function db(c,q,params=[]){const r=await fetch("https://"+c.host+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":c.conn,"Neon-Raw-Text-Output":"false","Neon-Array-Mode":"false"},body:JSON.stringify({query:q,params}),redirect:"error",signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error("DB_UNAVAILABLE");const j=await r.json();if(!Array.isArray(j.rows))throw Error("DB_INVALID");return j.rows;}
const BASE="https://api.tickerall.com";
function api(token,id){
 if(!/^[A-Za-z0-9_-]{3,128}$/.test(id))throw Error("ACCOUNT_INVALID");
 const root="/v1/accounts/"+id,rx=/^[A-Za-z0-9._#-]{2,24}$/;
 async function call(path,method="GET",body,key){
  const u=new URL(path,BASE);if(u.origin!==BASE)throw Error("ORIGIN_INVALID");
  const headers={Authorization:"Bearer "+token,Accept:"application/json"};
  if(method!=="GET"){if(!/^[a-f0-9]{64}$/.test(key||""))throw Error("IDEMPOTENCY_REQUIRED");headers["Idempotency-Key"]=key;if(body!==undefined)headers["Content-Type"]="application/json";}
  const r=await fetch(u,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error("BROKER_HTTP_"+r.status);return r.json();
 }
 const sym=s=>{if(!rx.test(s)||!SYMBOLS.includes(s))throw Error("SYMBOL_INVALID");return s;};
 const ticket=t=>{if(!/^\d{1,20}$/.test(String(t)))throw Error("TICKET_INVALID");return String(t);};
 return {roster:()=>call("/v1/accounts"),account:()=>call(root),orders:()=>call(root+"/orders"),history:()=>call(root+"/history"),catalog:()=>call(root+"/symbols"),spec:s=>call(root+"/symbols/"+sym(s)+"/spec"),bars:(s,tf,hours)=>call(root+"/candles?symbol="+encodeURIComponent(sym(s))+"&timeframe="+tf+"&hours="+hours),submit:(r,k)=>call(root+"/orders","POST",r,k),modify:(t,r,k)=>call(root+"/positions/"+ticket(t),"PATCH",r,k),close:(t,k)=>call(root+"/positions/"+ticket(t),"DELETE",undefined,k)};
}
function brokerBars(raw,tf,now){
 const n={M5:300000,M15:900000,H1:3600000}[tf];if(!n||!Array.isArray(raw?.candles)||raw.timeBasis&&String(raw.timeBasis).toLowerCase()!=="utc")return [];
 return normalize(raw.candles.map(x=>{let t=x.timestamp??x.time;if(typeof t==="number")t=t<1e11?t*1000:t;else t=Date.parse(t);return {bar_time:Number.isFinite(t)?iso(t):null,fetched_at:iso(now),open:x.open,high:x.high,low:x.low,close:x.close};}),n,now);
}
const approvalQ="SELECT a.provider_id,a.expected_server,a.expected_last4,a.risk_pct,a.approved,a.expires_at,a.scope FROM sentinel_stream.meta_demo_execution_approval a JOIN sentinel_stream.meta_account_binding b ON b.id=a.binding_id AND b.provider_id=a.provider_id AND b.server=a.expected_server WHERE b.id=1 AND b.server='MetaQuotes-Demo'";
async function run(c,slot){
 const sql=(q,p)=>db(c,q,p),owner=crypto.randomUUID();
 const lease=await sql("INSERT INTO sentinel_demo_exec.lease(id,owner,expires_at) VALUES(1,$1,now()+interval '3 minutes') ON CONFLICT(id) DO UPDATE SET owner=EXCLUDED.owner,expires_at=EXCLUDED.expires_at WHERE sentinel_demo_exec.lease.expires_at<now() RETURNING owner",[owner]);if(!lease.length)return {status:"LEASE_BUSY",orders_sent:0};
 let report={status:"BLOCKED",orders_sent:0,management_sent:0,scope:"METAQUOTES_DEMO_ONLY"};
 const fence=async()=>{const [a]=await sql(approvalQ),l=await sql("SELECT owner FROM sentinel_demo_exec.lease WHERE id=1 AND owner=$1 AND expires_at>now()+interval '20 seconds'",[owner]);if(!approved(a,Date.now())||!l.length)throw Error("AUTH_OR_LEASE_EXPIRED");return a;};
 try{
  const a=await fence(),keys=await sql("SELECT cipher_value FROM public.sentinel_mt5_cloud_config WHERE config_key='tickerall_api_token' LIMIT 1");if(keys.length!==1)throw Error("TICKERALL_KEY_UNAVAILABLE");
  const token=decrypt(keys[0].cipher_value,c.key),read=api(token,a.provider_id);
  const [roster,account,orders,history]=await Promise.all([read.roster(),read.account(),read.orders(),read.history()]);
  if(!identity(a,roster,account,Date.now()))throw Error("DEMO_IDENTITY_UNVERIFIED");
  const pending=Array.isArray(orders)?orders:orders?.orders,closed=Array.isArray(history)?history:history?.trades;if(!Array.isArray(pending)||!Array.isArray(closed))throw Error("BROKER_BOOK_UNKNOWN");
  const intents=await sql("SELECT signal_hash,comment,symbol,side,status,broker_ticket,plan FROM sentinel_demo_exec.intents WHERE status IN ('SUBMITTING','UNKNOWN','ACK','OPEN') ORDER BY issued_at LIMIT 100");
  // Acknowledgments and network ambiguities are reconciled by exact comment/symbol/side and ticket.
  for(const i of intents){
   const matches=[...account.positions,...closed].filter(x=>x.comment===i.comment&&x.symbol===i.symbol&&String(x.side||x.type).toUpperCase()===(Number(i.side)===1?"BUY":"SELL")&&/^\d{1,20}$/.test(String(x.ticket))&&(!i.broker_ticket||String(x.ticket)===String(i.broker_ticket)));
   if(matches.length!==1)continue;const x=matches[0],open=account.positions.includes(x);
   if(open)await sql("UPDATE sentinel_demo_exec.intents SET status='OPEN',broker_ticket=$2,updated_at=now() WHERE signal_hash=$1",[i.signal_hash,String(x.ticket)]);
   else if(x.complete===true&&x.partial!==true&&[x.profit,x.swap,x.commission].every(v=>typeof v==="number"&&Number.isFinite(v))&&Number.isFinite(Date.parse(x.closeTime)))await sql("UPDATE sentinel_demo_exec.intents SET status='CLOSED',broker_ticket=$2,net_eur=$3,closed_at=$4,updated_at=now() WHERE signal_hash=$1",[i.signal_hash,String(x.ticket),x.profit+x.swap+x.commission,iso(Date.parse(x.closeTime))]);
  }
  const actions=await sql("SELECT a.action_key,a.signal_hash,a.type,a.stop_loss,i.status AS intent_status,i.symbol,i.side,i.comment,i.broker_ticket FROM sentinel_demo_exec.actions a JOIN sentinel_demo_exec.intents i USING(signal_hash) WHERE a.status IN ('SUBMITTING','UNKNOWN','ACK') LIMIT 100");
  for(const x of actions){const i={...x,status:x.intent_status},p=account.positions.find(z=>ownedPosition(z,i));if(actionConfirmed(x,i,p))await sql("UPDATE sentinel_demo_exec.actions SET status='CONFIRMED',updated_at=now() WHERE action_key=$1 AND status IN ('SUBMITTING','UNKNOWN','ACK')",[x.action_key]);}
  const remaining=await sql("SELECT signal_hash,comment,symbol,side,status,broker_ticket,plan FROM sentinel_demo_exec.intents WHERE status IN ('SUBMITTING','UNKNOWN','ACK','OPEN') LIMIT 100");
  if(remaining.some(x=>x.status!=="OPEN"))return {...report,status:"BROKER_RECONCILIATION_REQUIRED"};
  if(account.positions.length){
   // Never modify manual or other engine's positions.
   const i=remaining.length===1?remaining[0]:null,p=i&&account.positions.find(x=>ownedPosition(x,i));if(!p||account.positions.length!==1)return {...report,status:"UNOWNED_OR_MULTIPLE_POSITIONS"};
   const unresolved=await sql("SELECT action_key FROM sentinel_demo_exec.actions WHERE signal_hash=$1 AND status IN ('SUBMITTING','UNKNOWN','ACK') LIMIT 1",[i.signal_hash]);
   if(unresolved.length)return {...report,status:"MANAGEMENT_RECONCILIATION_REQUIRED"};
   const [sp,raw,proof]=await Promise.all([read.spec(p.symbol),read.bars(p.symbol,"M5",12),streamProbeV2(token,a.provider_id,[p.symbol],{budgetMs:8000})]);
   const now=Date.now(),tick=proof.ticks?.[p.symbol],action=management(p,i,brokerBars(raw,"M5",now),tick,sp?.spec,now);
   if(!action||proof.transport?.rejected>0)return {...report,status:"MANAGING_WAIT",symbol:p.symbol};
   const fresh=await fence(),[rr,dd]=await Promise.all([read.roster(),read.account()]);
   if(fresh.provider_id!==a.provider_id||!identity(fresh,rr,dd,Date.now())||!dd.positions.some(x=>ownedPosition(x,i)&&x.stopLoss===p.stopLoss)||!tickOK(tick,p.symbol,Date.now()))return {...report,status:"MANAGEMENT_PREFLIGHT_CHANGED"};
   const res=await sql("INSERT INTO sentinel_demo_exec.actions(action_key,signal_hash,type,status,stop_loss) SELECT $1,$2,$3,'SUBMITTING',$4 WHERE EXISTS(SELECT 1 FROM sentinel_demo_exec.lease WHERE id=1 AND owner=$5 AND expires_at>now()+interval '20 seconds') AND EXISTS(SELECT 1 FROM sentinel_stream.meta_demo_execution_approval a JOIN sentinel_stream.meta_account_binding b ON b.id=a.binding_id AND b.provider_id=a.provider_id AND b.server=a.expected_server WHERE b.id=1 AND b.server='MetaQuotes-Demo' AND a.provider_id=$6 AND a.approved=true AND a.expires_at>now()+interval '30 seconds' AND a.scope='DEMO_TRIAL_ONLY') AND EXISTS(SELECT 1 FROM sentinel_demo_exec.intents WHERE signal_hash=$2 AND status='OPEN') AND NOT EXISTS(SELECT 1 FROM sentinel_demo_exec.actions WHERE signal_hash=$2 AND status IN ('SUBMITTING','UNKNOWN','ACK')) ON CONFLICT DO NOTHING RETURNING action_key",[action.key,i.signal_hash,action.type,action.stopLoss??null,owner,a.provider_id]);if(!res.length)return {...report,status:"MANAGEMENT_DUPLICATE"};
   try{if(action.type==="CLOSE")await read.close(p.ticket,action.key);else await read.modify(p.ticket,{stopLoss:action.stopLoss},action.key);await sql("UPDATE sentinel_demo_exec.actions SET status='ACK',updated_at=now() WHERE action_key=$1",[action.key]);return {...report,status:"MANAGEMENT_ACK_PENDING",management_sent:1,symbol:p.symbol};}catch{await sql("UPDATE sentinel_demo_exec.actions SET status='UNKNOWN',updated_at=now() WHERE action_key=$1",[action.key]);return {...report,status:"MANAGEMENT_UNKNOWN"};}
  }
  if(pending.length||remaining.length)return {...report,status:"BROKER_BOOK_NOT_FLAT"};
  const catalog=await read.catalog(),names=Array.isArray(catalog)?catalog:catalog?.symbols;if(!Array.isArray(names))throw Error("CATALOG_UNKNOWN");
  const rot=SYMBOLS.filter(s=>s!=="XAUUSD"&&names.filter(x=>x===s).length===1),i=Math.floor(slot/120000)%Math.max(1,rot.length);
  const symbols=[...(names.filter(x=>x==="XAUUSD").length===1?["XAUUSD"]:[]),...rot.slice(i,i+1)];
  const plans=[];
  for(const s of symbols){try{
    const [sp,m5,m15,h1,proof]=await Promise.all([read.spec(s),read.bars(s,"M5",12),read.bars(s,"M15",48),read.bars(s,"H1",96),streamProbeV2(token,a.provider_id,[s],{budgetMs:8000})]);
    const now=Date.now(),spec=sp?.spec,tick=proof.ticks?.[s];if(!contractOK(spec,s)||!tickOK(tick,s,now)||proof.transport?.rejected>0)continue;
    const plan=setup(brokerBars(m5,"M5",now),brokerBars(m15,"M15",now),brokerBars(h1,"H1",now),{status:"BROKER_CONTRACT_VERIFIED",account_currency:"EUR",tick_size:spec.tickSize,tick_value_account:spec.tickValueAccount,volume_min:spec.volumeMin,volume_step:spec.volumeStep,spread_bps:10000*(tick.ask-tick.bid)/((tick.ask+tick.bid)/2)},now,Number(a.risk_pct),account.account.equity);
    const req=requestFor(plan,s,tick,spec,account.account.equity,a.risk_pct,now);if(req.ok)plans.push({s,plan,score:plan.score});
   }catch{/* No signal from missing or stale data. */}}
  plans.sort((a,b)=>b.score-a.score);if(!plans.length)return {...report,status:"NO_VERIFIED_STRUCTURE_SETUP",markets:symbols.length};
  const best=plans[0],fresh=await fence(),[rr,dd,oo,ss,proof]=await Promise.all([read.roster(),read.account(),read.orders(),read.spec(best.s),streamProbeV2(token,a.provider_id,[best.s],{budgetMs:8000})]);
  const tick=proof.ticks?.[best.s],ord=Array.isArray(oo)?oo:oo?.orders;
  if(fresh.provider_id!==a.provider_id||!identity(fresh,rr,dd,Date.now())||dd.positions.length!==0||!Array.isArray(ord)||ord.length!==0||proof.transport?.rejected>0)return {...report,status:"FINAL_BROKER_STATE_CHANGED"};
  const req=requestFor(best.plan,best.s,tick,ss?.spec,dd.account.equity,fresh.risk_pct,Date.now());if(!req.ok)return {...report,status:req.reason};
  const key=hash("META_DEMO_V1",a.provider_id,best.s,best.plan.signal,best.plan.side),comment="SMD-"+key.slice(0,20);
  const reservation=await sql("INSERT INTO sentinel_demo_exec.intents(signal_hash,symbol,side,comment,status,plan,risk_eur) SELECT $1,$2,$3,$4,'SUBMITTING',$5::jsonb,$6 WHERE EXISTS(SELECT 1 FROM sentinel_demo_exec.lease WHERE id=1 AND owner=$7 AND expires_at>now()+interval '20 seconds') AND EXISTS(SELECT 1 FROM sentinel_stream.meta_demo_execution_approval a JOIN sentinel_stream.meta_account_binding b ON b.id=a.binding_id AND b.provider_id=a.provider_id AND b.server=a.expected_server WHERE b.id=1 AND b.server='MetaQuotes-Demo' AND a.provider_id=$8 AND a.approved=true AND a.expires_at>now()+interval '30 seconds' AND a.risk_pct=$9::numeric AND a.scope='DEMO_TRIAL_ONLY') AND NOT EXISTS(SELECT 1 FROM sentinel_demo_exec.intents WHERE status IN ('SUBMITTING','UNKNOWN','ACK','OPEN')) ON CONFLICT DO NOTHING RETURNING signal_hash",[key,best.s,best.plan.side,comment,JSON.stringify(best.plan),req.risk_eur,owner,a.provider_id,fresh.risk_pct]);
  if(!reservation.length)return {...report,status:"RESERVATION_BLOCKED"};
  if(!tickOK(tick,best.s,Date.now())){await sql("UPDATE sentinel_demo_exec.intents SET status='NOT_SENT',updated_at=now() WHERE signal_hash=$1",[key]);return {...report,status:"QUOTE_EXPIRED_NOT_SENT"};}
  try{const response=await read.submit({...req.request,comment},key);const ticket=/^\d{1,20}$/.test(String(response?.ticket))?String(response.ticket):null;await sql("UPDATE sentinel_demo_exec.intents SET status='ACK',broker_ticket=$2,updated_at=now() WHERE signal_hash=$1",[key,ticket]);return {...report,status:"ORDER_ACK_PENDING_RECONCILIATION",orders_sent:1,symbol:best.s,risk_eur:req.risk_eur};}
  catch{await sql("UPDATE sentinel_demo_exec.intents SET status='UNKNOWN',updated_at=now() WHERE signal_hash=$1",[key]);return {...report,status:"BROKER_ORDER_UNKNOWN"};}
 }catch(e){return {...report,status:safe(e.message)};}
 finally{await sql("UPDATE sentinel_demo_exec.lease SET expires_at=now() WHERE id=1 AND owner=$1",[owner]).catch(()=>{});}
}
export default {async fetch(request){
 if(request.method!=="POST")return new Response("Method not allowed",{status:405});
 const mark=request.headers.get("x-neon-trigger-invocation-id");let x;try{x=await request.json();}catch{return new Response("Bad request",{status:400});}
 if(!mark||mark.length<8||mark.length>256||x?.version!==1||x.invocation_id!==mark||x.trigger?.name!=="sentinel-meta-demo-execution"||x.trigger?.type!=="schedule")return new Response("Unauthorized",{status:401});
 const c=cfg();if(!c){const r={status:"EXECUTOR_CONFIGURATION_REQUIRED",orders_sent:0,scope:"METAQUOTES_DEMO_ONLY"};console.info(JSON.stringify({event:"SENTINEL_META_DEMO",...r}));return Response.json(r);}
 const slot=Math.floor(Date.now()/60000)*60000;let r;try{r=await run(c,slot);await db(c,"INSERT INTO sentinel_demo_exec.cycles(slot,status,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING",[iso(slot),r.status,JSON.stringify(r)]);}catch{r={status:"EXECUTOR_DB_OR_RUNTIME_ERROR",orders_sent:0};}
 console.info(JSON.stringify({event:"SENTINEL_META_DEMO",...r}));return Response.json(r);
}};
