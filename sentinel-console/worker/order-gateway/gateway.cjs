"use strict";
// Sole TickerAll order transport in this candidate source. No close or modify endpoint.
const crypto=require("node:crypto");
const strictNum=v=>typeof v==="number"&&Number.isFinite(v);
const ACCOUNT=/^[A-Za-z0-9_-]{3,128}$/;
const SYMBOL=/^[A-Za-z0-9._#-]{2,24}$/;
const TAG=/^(?:STC-[a-f0-9]{16}|SMD-[a-f0-9]{20}|SG-[a-f0-9]{24}|SV1[2-9][A-Z]?[12]-[a-f0-9]{12,14})$/;
const signalHash=s=>crypto.createHash("sha256").update(JSON.stringify([s.strategy_id,s.symbol,new Date(s.bar_time).toISOString(),s.side])).digest("hex");
function verifiedDemo(policy,roster,detail){
 const list=Array.isArray(roster)?roster:roster?.accounts;
 const rows=Array.isArray(list)?list.filter(x=>x.id===policy?.account_id):[];
 const r=rows[0];
 return !!(policy?.enabled===true&&ACCOUNT.test(policy.account_id)&&policy.server==="MetaQuotes-Demo"&&rows.length===1&&r.broker==="mt5"&&r.isDemo===true&&r.hot===true&&r.readOnly===false&&r.server===policy.server&&String(r.accountNumber).endsWith(policy.expected_last4)&&detail?.id===r.id&&detail.broker==="mt5"&&detail.server===policy.server&&detail.isDemo===true&&detail.status==="online"&&detail.readOnly===false&&String(detail.accountNumber).endsWith(policy.expected_last4)&&detail.account?.accountType==="demo"&&detail.account.currency==="EUR"&&strictNum(detail.account.equity)&&detail.account.equity>0&&Array.isArray(detail.positions));
}
function validSignal(s,now){
 const t=Date.parse(s?.bar_time),tf=Number(s?.period_ms);
 return !!(s&&/^[A-Za-z0-9_.:-]{1,120}$/.test(s.strategy_id)&&SYMBOL.test(s.symbol)&&[-1,1].includes(s.side)&&[60000,300000,900000,3600000].includes(tf)&&Number.isSafeInteger(t)&&t%tf===0&&t+tf<=now&&now<t+2*tf&&strictNum(s.stop)&&s.stop>0&&strictNum(s.target)&&s.target>0);
}
function tickOK(t,s,now){return t?.symbol===s&&t.broker_clock_verified===true&&Number.isSafeInteger(t.source_at)&&t.source_at<=now&&now-t.source_at<=10000&&strictNum(t.bid)&&strictNum(t.ask)&&t.bid>0&&t.ask>t.bid;}
function buildOrder(s,t,sp,equity,riskPct,maxSpread,now){
 const no=reason=>({ok:false,reason});
 if(!validSignal(s,now)||!tickOK(t,s.symbol,now))return no("STALE_OR_INVALID_SIGNAL_QUOTE");
 if(!strictNum(equity)||equity<=0||!strictNum(riskPct)||riskPct<=0||riskPct>0.25)return no("RISK_LIMIT");
 if(sp?.specSource!=="broker"||(sp.name!==undefined&&sp.name!==s.symbol)||sp.tickValueCurrency?.source!=="wire"||sp.tickValueCurrency?.code!=="EUR"||![sp.tickSize,sp.tickValueAccount,sp.point,sp.volumeMin,sp.volumeStep,sp.volumeMax].every(x=>strictNum(x)&&x>0)||sp.volumeMax<sp.volumeMin||!Number.isInteger(sp.stopLevel)||sp.stopLevel<0||!Number.isInteger(sp.freezeLevel)||sp.freezeLevel<0||!Number.isInteger(sp.digits)||sp.digits<0||sp.digits>10)return no("BROKER_SPEC_UNVERIFIED");
 const spread=10000*(t.ask-t.bid)/((t.ask+t.bid)/2);
 if(!strictNum(maxSpread)||maxSpread<=0||spread>maxSpread)return no("SPREAD_POLICY");
 const entry=s.side===1?t.ask:t.bid,trigger=s.side===1?t.bid:t.ask,min=Math.max(sp.stopLevel,sp.freezeLevel)*sp.point;
 const aligned=v=>Math.abs(v/sp.tickSize-Math.round(v/sp.tickSize))<1e-6;
 if(!aligned(s.stop)||!aligned(s.target)||s.side*(trigger-s.stop)<=min||s.side*(s.target-trigger)<=min||s.side*(s.target-entry)<=0)return no("STOP_TARGET_GRID");
 const perLot=(s.side*(entry-s.stop)+2*sp.tickSize)/sp.tickSize*sp.tickValueAccount;
 const budget=equity*riskPct/100;
 if(!strictNum(perLot)||perLot<=0||sp.volumeMin*perLot>budget)return no("BELOW_MIN_VOLUME");
 const raw=Math.min(sp.volumeMax,budget/perLot);
 const volume=Number((Math.floor(raw/sp.volumeStep+1e-10)*sp.volumeStep).toFixed(8));
 const riskEur=volume*perLot;
 if(volume<sp.volumeMin||volume>sp.volumeMax||riskEur>budget)return no("BELOW_MIN_VOLUME_OR_RISK");
 return {ok:true,request:{type:"market",symbol:s.symbol,side:s.side===1?"BUY":"SELL",volume,stopLoss:s.stop,takeProfit:s.target},riskEur,spread,perLot};
}
function match(p,i){return TAG.test(String(p?.comment))&&p.comment===i.comment&&p.symbol===i.symbol&&String(p.side??p.type).toUpperCase()===(Number(i.side)===1?"BUY":"SELL")&&/^\d{1,20}$/.test(String(p.ticket))&&(!i.broker_ticket||String(p.ticket)===String(i.broker_ticket));}
async function reconcile(sql,accountId,positions,orders,history){
 const rows=await sql("SELECT * FROM sentinel_gateway.intent WHERE account_id=$1 AND status IN('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN')",[accountId]);
 const report={blocked:false,manual:0,orphans:0,unresolved:0,owned:0};
 if(!Array.isArray(positions)||!Array.isArray(orders)||!Array.isArray(history))report.blocked=true;
 else {
  for(const p of [...positions,...orders]){
   if(!TAG.test(String(p?.comment))){report.manual++;continue;}
   if(rows.filter(i=>match(p,i)).length!==1){report.orphans++;report.blocked=true;}else report.owned++;
  }
  for(const i of rows){
   const ps=positions.filter(p=>match(p,i)),hs=history.filter(p=>match(p,i)&&p.complete===true&&p.partial!==true&&[p.profit,p.swap,p.commission].every(strictNum)&&Number.isFinite(Date.parse(p.closeTime)));
   if(ps.length===1&&hs.length===0){await sql("UPDATE sentinel_gateway.intent SET status='OPEN',broker_ticket=$3,updated_at=now() WHERE account_id=$1 AND signal_hash=$2",[accountId,i.signal_hash,String(ps[0].ticket)]);}
   else if(ps.length===0&&hs.length===1){const h=hs[0];await sql("UPDATE sentinel_gateway.intent SET status='CLOSED',broker_ticket=$3,net_eur=$4,closed_at=$5,updated_at=now() WHERE account_id=$1 AND signal_hash=$2",[accountId,i.signal_hash,String(h.ticket),h.profit+h.swap+h.commission,new Date(h.closeTime).toISOString()]);}
   else{report.unresolved++;report.blocked=true;}
  }
 }
 await sql("INSERT INTO sentinel_gateway.reconciliation(account_id,observed_at,blocked,detail) VALUES($1,clock_timestamp(),$2,$3::jsonb) ON CONFLICT(account_id) DO UPDATE SET observed_at=EXCLUDED.observed_at,blocked=EXCLUDED.blocked,detail=EXCLUDED.detail",[accountId,report.blocked,JSON.stringify(report)]);
 if(report.blocked)await sql("INSERT INTO sentinel_gateway.decision(account_id,reason,status) VALUES($1,'RECONCILIATION_MISMATCH','ALERT')",[accountId]);
 return report;
}
async function recordProposal(sql,accountId,s,source){
 if(!ACCOUNT.test(accountId)||!["CLOUD","BRAIN_V12","META"].includes(source)||!validSignal(s,Date.now()))return false;
 await sql("INSERT INTO sentinel_gateway.proposal(account_id,strategy_id,symbol,signal_hash,bar_time,side,plan,source) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8) ON CONFLICT DO NOTHING",[accountId,s.strategy_id,s.symbol,signalHash(s),s.bar_time,s.side,JSON.stringify(s),source]);return true;
}
async function execute(options){
 const {sql,accountId,signal}=options;
 if(!ACCOUNT.test(accountId)||!validSignal(signal,(options.clock||Date.now)()))return {status:"NOT_SENT",reason:"INVALID_SIGNAL",orders_sent:0};
 const owner=crypto.randomUUID();
 const lease=await sql("INSERT INTO sentinel_gateway.execution_lease(account_id,owner,expires_at) SELECT $1,$2,now()+interval '2 minutes' WHERE EXISTS(SELECT 1 FROM sentinel_gateway.account_policy WHERE account_id=$1) ON CONFLICT(account_id) DO UPDATE SET owner=EXCLUDED.owner,expires_at=EXCLUDED.expires_at WHERE sentinel_gateway.execution_lease.expires_at<=clock_timestamp() RETURNING owner",[accountId,owner]);
 if(lease.length!==1){await sql("INSERT INTO sentinel_gateway.decision(account_id,signal_hash,reason,status) VALUES($1,$2,'ACCOUNT_POLICY_OR_LEASE_BLOCKED','NOT_SENT')",[accountId,signalHash(signal)]);return {status:"NOT_SENT",reason:"ACCOUNT_POLICY_OR_LEASE_BLOCKED",orders_sent:0};}
 try{return await executeOnce({...options,leaseOwner:owner});}
 finally{await sql("UPDATE sentinel_gateway.execution_lease SET expires_at=clock_timestamp()-interval '1 second' WHERE account_id=$1 AND owner=$2",[accountId,owner]).catch(()=>{});}
}
async function executeOnce({sql,read,quote,token,accountId,signal,fetcher=fetch,clock=Date.now,dryRun=true,env=process.env,leaseOwner}){
 const log=async reason=>{await sql("INSERT INTO sentinel_gateway.decision(account_id,signal_hash,reason,status) VALUES($1,$2,$3,'NOT_SENT')",[accountId,key,reason]);return {status:"NOT_SENT",reason,orders_sent:0};};
 let key=null;
 if(!ACCOUNT.test(accountId)||!validSignal(signal,clock()))return {status:"NOT_SENT",reason:"INVALID_SIGNAL",orders_sent:0};
 key=signalHash(signal);
 // No live flags, and never allow external request parameters to override the mode.
 if(["SENTINEL_LIVE_TRADING","SENTINEL_ALLOW_LIVE","ALLOW_LIVE_TRADING","LIVE_TRADING"].some(k=>!["","0","false","no","off"].includes(String(env[k]??"").toLowerCase()))||String(env.TRADING_MODE??"").toLowerCase()==="live"||!["","shadow","research","demo_execution"].includes(String(env.SENTINEL_CLOUD_MODE??"")))return log("LIVE_FLAG_BLOCKED");
 async function snapshot(){
  const [pol]=await sql("SELECT * FROM sentinel_gateway.account_policy WHERE account_id=$1",[accountId]);
  const [apr]=await sql("SELECT risk_pct FROM sentinel_gateway.strategy_approval WHERE account_id=$1 AND strategy_id=$2 AND symbol=$3 AND revoked_at IS NULL AND approved_at<=now() AND expires_at>now()+interval '20 seconds'",[accountId,signal.strategy_id,signal.symbol]);
  const [spol]=await sql("SELECT max_spread_bps FROM sentinel_gateway.symbol_policy WHERE account_id=$1 AND symbol=$2",[accountId,signal.symbol]);
  if(!pol?.enabled)return {reason:"ACCOUNT_POLICY_DISABLED"};
  if(!apr)return {reason:"STRATEGY_NOT_APPROVED"};
  if(!spol)return {reason:"SPREAD_POLICY"};
  const [roster,detail,oo,hh,sp,t]=await Promise.all([read.accounts(),read.account(accountId),read.orders(accountId),read.history(accountId),read.spec(accountId,signal.symbol),quote(accountId,signal.symbol)]);
  if(!verifiedDemo(pol,roster,detail))return {reason:"DEMO_IDENTITY_UNVERIFIED"};
  const orders=Array.isArray(oo)?oo:oo?.orders,history=Array.isArray(hh)?hh:hh?.trades;
  const rec=await reconcile(sql,accountId,detail.positions,orders,history);
  if(rec.blocked||rec.owned)return {reason:"RECONCILIATION_OR_ACTIVE_POSITION"};
  const equity=detail.account.equity,riskPct=Math.min(Number(pol.risk_pct),Number(apr.risk_pct),0.25);
  const x=buildOrder(signal,t,sp?.spec,equity,riskPct,Number(spol.max_spread_bps),clock());
  return x.ok?{...x,equity,riskPct,t,spec:sp.spec}:{reason:x.reason};
 }
 let first;try{first=await snapshot()}catch{return log("PREFLIGHT_UNAVAILABLE");}
 if(first.reason)return log(first.reason);
 if(dryRun){const [x]=await sql("SELECT sentinel_gateway.entry_reason($1,$2,$3,$4,$5,$6,$7) AS reason",[accountId,signal.strategy_id,signal.symbol,first.equity,first.riskPct,first.riskEur,first.spread]);return log(x?.reason==="OK"?"DRY_RUN_WOULD_RESERVE":x?.reason||"DRY_RUN_GATE_UNAVAILABLE");}
 if(typeof token!=="string"||token.length<12)return log("TOKEN_UNAVAILABLE");
 const comment="SG-"+key.slice(0,24),req={...first.request,comment};
 const [r]=await sql("SELECT sentinel_gateway.reserve($1,$2,$3,$4,$5,$6::smallint,$7,$8,$9,$10,$11,$12::jsonb,$13) AS reason",[accountId,key,signal.strategy_id,signal.symbol,signal.bar_time,signal.side,comment,first.equity,first.riskPct,first.riskEur,first.spread,JSON.stringify(req),leaseOwner]);
 if(r?.reason!=="OK")return {status:"NOT_SENT",reason:r?.reason||"RESERVE_FAILED",orders_sent:0};
 const cancel=async reason=>{await sql("UPDATE sentinel_gateway.intent SET status='NOT_SENT',updated_at=now() WHERE account_id=$1 AND signal_hash=$2 AND status IN('RESERVED','SUBMITTING')",[accountId,key]);return log(reason);};
 // Second broker read, without reconciling our own freshly RESERVED row as if it were already submitted.
 let final;try{
  const [pol]=await sql("SELECT * FROM sentinel_gateway.account_policy WHERE account_id=$1",[accountId]);
  const [roster,detail,oo,sp,t]=await Promise.all([read.accounts(),read.account(accountId),read.orders(accountId),read.spec(accountId,signal.symbol),quote(accountId,signal.symbol)]);
  const orders=Array.isArray(oo)?oo:oo?.orders;
  if(!verifiedDemo(pol,roster,detail)||!Array.isArray(orders)||[...detail.positions,...orders].some(p=>TAG.test(String(p?.comment))))return cancel("FINAL_BROKER_STATE_CHANGED");
  const [spol]=await sql("SELECT max_spread_bps FROM sentinel_gateway.symbol_policy WHERE account_id=$1 AND symbol=$2",[accountId,signal.symbol]);
  final=buildOrder(signal,t,sp?.spec,detail.account.equity,first.riskPct,Number(spol?.max_spread_bps),clock());
  if(!final.ok||req.volume>final.request.volume)return cancel(final.reason||"FINAL_RISK_CHANGED");
  final.riskEur=req.volume*final.perLot;final.equity=detail.account.equity;final.t=t;
 }catch{return cancel("FINAL_PREFLIGHT_UNAVAILABLE");}
 const [armed]=await sql("SELECT sentinel_gateway.arm($1,$2,$3,$4,$5,$6) AS reason",[accountId,key,final.equity,final.riskEur,final.spread,leaseOwner]);
 if(armed?.reason!=="OK")return {status:"NOT_SENT",reason:armed?.reason||"ARM_FAILED",orders_sent:0};
 if(!tickOK(final.t,signal.symbol,clock()))return cancel("QUOTE_EXPIRED");
 // The SQL arm is the last DB fence; revocation before arm blocks. An HTTP side effect cannot be atomic with PostgreSQL.
 try{
  const response=await fetcher("https://api.tickerall.com/v1/accounts/"+accountId+"/orders",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json","Idempotency-Key":key},body:JSON.stringify(req),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw Error("BROKER_REPLY_UNCERTAIN");
  const j=await response.json();if(!/^\d{1,20}$/.test(String(j?.ticket)))throw Error("BROKER_TICKET_UNKNOWN");
  await sql("UPDATE sentinel_gateway.intent SET status='ACK',broker_ticket=$3,updated_at=now() WHERE account_id=$1 AND signal_hash=$2 AND status='SUBMITTING'",[accountId,key,String(j.ticket)]);
  return {status:"ACK_PENDING_RECONCILIATION",orders_sent:1,ticket:String(j.ticket)};
 }catch{
  // SUBMITTING itself blocks if the database is unavailable while recording UNKNOWN.
  await sql("UPDATE sentinel_gateway.intent SET status='UNKNOWN',updated_at=now() WHERE account_id=$1 AND signal_hash=$2 AND status='SUBMITTING'",[accountId,key]).catch(()=>{});
  return {status:"UNKNOWN",reason:"BROKER_OUTCOME_UNCERTAIN",orders_sent:0};
 }
}
module.exports={signalHash,verifiedDemo,validSignal,buildOrder,reconcile,recordProposal,execute,TAG};
