// Sole TickerAll order writer. No position modifications or closes.
import {hash,identity,requestFor,tickOK} from "./meta-demo-execution-core.mjs";
const tag=x=>typeof x?.comment==="string"&&/^(SG2-|SMD-|STC-|SV12)/.test(x.comment);
const ticket=x=>/^\d{1,20}$/.test(String(x?.ticket));
const match=(p,i)=>tag(p)&&ticket(p)&&p.comment===i.comment&&p.symbol===i.symbol&&String(p.side||p.type).toUpperCase()===(Number(i.side)===1?"BUY":"SELL")&&(!i.broker_ticket||String(p.ticket)===String(i.broker_ticket));
export function reconciliation(positions,orders,intents,symbol){
 if(![positions,orders,intents].every(Array.isArray))return "BROKER_BOOK_UNKNOWN";
 if(positions.some(p=>tag(p)&&!intents.some(i=>match(p,i)))||orders.some(tag))return "RECONCILIATION_MISMATCH";
 if(intents.some(i=>i.status!=="OPEN"||positions.filter(p=>match(p,i)).length!==1))return "RECONCILIATION_MISMATCH";
 if(intents.length)return "ACTIVE_BOT_POSITION";
 // A same-symbol manual position could be netted by a new order. Never touch it.
 if([...positions,...orders].some(p=>p.symbol===symbol))return "MANUAL_SYMBOL_OCCUPIED";
 return "RECONCILED";
}
export async function reconcileCycle({sql,id,positions,pending,closed,symbol=null,excludeHash=null}){
 if(![positions,pending,closed].every(Array.isArray))return "BROKER_BOOK_UNKNOWN";
  let intents=await sql("SELECT * FROM sentinel_gateway_v2.intents WHERE account_id=$1 AND status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN') AND ($2::text IS NULL OR signal_hash<>$2)",[id,excludeHash]);
  for(const i of intents){
   const open=positions.filter(x=>match(x,i)),done=closed.filter(x=>match(x,i)&&x.complete===true&&x.partial!==true);
   if(open.length===1&&done.length===0)await sql("UPDATE sentinel_gateway_v2.intents SET status='OPEN',broker_ticket=$2,updated_at=now() WHERE signal_hash=$1 AND status IN ('SUBMITTING','UNKNOWN','ACK','OPEN')",[i.signal_hash,String(open[0].ticket)]);
   else if(open.length===0&&done.length===1)await sql("UPDATE sentinel_gateway_v2.intents SET status='CLOSED',broker_ticket=$2,updated_at=now() WHERE signal_hash=$1 AND status IN ('SUBMITTING','UNKNOWN','ACK','OPEN')",[i.signal_hash,String(done[0].ticket)]);
  }
  intents=await sql("SELECT * FROM sentinel_gateway_v2.intents WHERE account_id=$1 AND status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN') AND ($2::text IS NULL OR signal_hash<>$2)",[id,excludeHash]);
  return reconciliation(positions,pending,intents,symbol);
}
export async function execute({sql,read,token,approval,signal,probe,fetcher=fetch,clock=Date.now,dryRun=true}){
 const result=(status,extra={})=>({status,orders_sent:0,...extra});
 const s=signal?.symbol,p=signal?.plan,strategy=p?.strategy;
 if(typeof strategy!=="string"||!s||![-1,1].includes(p?.side)||!Number.isFinite(Date.parse(p.signal)))return result("INVALID_SIGNAL");
 const key=hash(strategy,s,new Date(p.signal).toISOString(),p.side),comment="SG2-"+key.slice(0,24),id=approval?.provider_id;
 const log=async(reason)=>{await sql("INSERT INTO sentinel_gateway_v2.decisions(account_id,signal_hash,stage,reason) VALUES($1,$2,'PREFLIGHT',$3)",[id,key,reason]);return result(reason);};
 const inspect=async()=>{
  const [roster,account,orders,history,sp,proof]=await Promise.all([read.roster(),read.account(),read.orders(),read.history(),read.spec(s),probe(s)]);
  const now=clock(),tick=proof?.ticks?.[s],spec=sp?.spec;
  if(!identity(approval,roster,account,now))return {reason:"DEMO_IDENTITY_UNVERIFIED"};
  const pending=Array.isArray(orders)?orders:orders?.orders,closed=Array.isArray(history)?history:history?.trades;
  if(!Array.isArray(pending)||!Array.isArray(closed))return {reason:"BROKER_BOOK_UNKNOWN"};
  const book=await reconcileCycle({sql,id,positions:account.positions,pending,closed,symbol:s,excludeHash:key});if(book!=="RECONCILED")return {reason:book};
  if(!tickOK(tick,s,now)||proof.transport?.rejected>0)return {reason:"BROKER_CLOCK_REQUIRED"};
  const [policy]=await sql("SELECT max_spread_bps,cost_buffer_eur_per_lot FROM sentinel_gateway_v2.symbol_policy WHERE symbol=$1",[s]);
  const [ap]=await sql("SELECT risk_pct FROM sentinel_gateway_v2.strategy_approval WHERE strategy_id=$1 AND symbol=$2 AND revoked_at IS NULL AND expires_at>now() ORDER BY approved_at DESC LIMIT 1",[strategy,s]);
  if(!policy)return {reason:"SPREAD_POLICY_MISSING"};
  const risk=Math.min(.25,Number(approval.risk_pct),Number(ap?.risk_pct??.25)),eq=account.account.equity;
  const req=requestFor(p,s,tick,spec,eq,risk,now);if(!req.ok)return {reason:req.reason};
  const cost=Number(policy.cost_buffer_eur_per_lot),perLot=req.risk_eur/req.request.volume+cost,raw=eq*risk/100/perLot;
  const volume=Number((Math.floor(Math.min(raw,req.request.volume)/spec.volumeStep)*spec.volumeStep).toFixed(8));
  if(!(volume>=spec.volumeMin&&volume*perLot<=eq*risk/100))return {reason:"BELOW_MIN_VOLUME"};
  const spread=10000*(tick.ask-tick.bid)/((tick.ask+tick.bid)/2);if(spread>Number(policy.max_spread_bps))return {reason:"SPREAD_POLICY"};
  return {request:{...req.request,volume,comment},risk,eq,riskEur:volume*perLot,spread,tick};
 };
 const gate=async(stage,x)=>{const a=await sql("SELECT sentinel_gateway_v2.gate($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS result",[stage,id,key,strategy,s,new Date(p.signal).toISOString(),p.side,x.eq,x.risk,x.riskEur,x.request.volume,x.request.stopLoss,x.request.takeProfit,x.spread,true,new Date(x.tick.source_at).toISOString()]);return a[0]?.result;};
 const first=await inspect();if(first.reason)return log(first.reason);
 if(dryRun)return log("DRY_RUN_NO_ORDER");
 const reserved=await gate("RESERVE",first);if(reserved!=="RESERVED")return result(reserved||"RESERVATION_FAILED");
 const cancel=async(reason)=>{await sql("UPDATE sentinel_gateway_v2.intents SET status='NOT_SENT',updated_at=now() WHERE signal_hash=$1 AND status='RESERVED'",[key]);return log(reason);};
 let final;try{final=await inspect();}catch{return cancel("FINAL_PREFLIGHT_FAILED");}
 if(final.reason)return cancel(final.reason);
 if(JSON.stringify(first.request)!==JSON.stringify(final.request))return cancel("FINAL_ORDER_CHANGED");
 const armed=await gate("ARM",final);if(armed!=="SUBMITTING")return result(armed||"ARM_FAILED");
 if(!tickOK(final.tick,s,clock())){await sql("UPDATE sentinel_gateway_v2.intents SET status='NOT_SENT',updated_at=now() WHERE signal_hash=$1 AND status='SUBMITTING'",[key]);return log("FINAL_QUOTE_EXPIRED");}
 try{
  const response=await fetcher("https://api.tickerall.com/v1/accounts/"+id+"/orders",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json","Idempotency-Key":key},body:JSON.stringify(final.request),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error("BROKER_OUTCOME_UNKNOWN");
  const x=await response.json();if(!ticket(x))throw Error("BROKER_OUTCOME_UNKNOWN");
  await sql("UPDATE sentinel_gateway_v2.intents SET status='ACK',broker_ticket=$2,updated_at=now() WHERE signal_hash=$1 AND status='SUBMITTING'",[key,String(x.ticket)]);
  return result("ACK_PENDING_RECONCILIATION",{orders_sent:1,broker_ticket:String(x.ticket)});
 }catch{await sql("UPDATE sentinel_gateway_v2.intents SET status='UNKNOWN',updated_at=now() WHERE signal_hash=$1 AND status='SUBMITTING'",[key]);return result("BROKER_OUTCOME_UNKNOWN");}
}
