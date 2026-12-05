"use strict";
/* Sentinel's broker-connected cloud DEMO engine. Uses EXISTING encrypted
 * TickerAll token and already connected MT5 DEMO account(s).
 * Research-only by default. No browser or public trading endpoint.
 * Every ambiguous provider outcome is permanently held for reconciliation.
 */
const crypto=require("node:crypto");
const {provider}=require("./provider.js");
const c=require("./core.js");
const weekly=require("./weekly-selector.js");
const adaptive=require("./adaptive-v3.js");
const {SMART,smartUniverse,fastRotation}=require("../../lib/v11-smart-market.cjs");
const source=require("./source-signals.js");
const {collectResearch}=require("./v11-forward-research.js");
const {streamProbeV2}=require("./broker-ticks.js");
const {validProofTick,flatAudit,rankTrial,finalRiskCheck}=require("./smart-entry.js");
function decrypt(cipher,key){
 if(!/^[0-9a-f]{64}$/i.test(key||""))throw Error("CLOUD_ENCRYPTION_KEY_REQUIRED");
 const parts=String(cipher||"").split(".");
 if(parts.length!==3)throw Error("INVALID_ENCRYPTED_TOKEN");
 const [iv,tag,data]=parts.map(x=>Buffer.from(x,"base64"));
 const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),iv);
 d.setAuthTag(tag);
 return Buffer.concat([d.update(data),d.final()]).toString("utf8");
}
const SERVICE="sentinel-cloud-trader";
/** Monday 23 Nov 2026 at 00:00 Europe/Brussels (CET = UTC+1).
 * Fail-closed gate for EVERY new broker demo order on the scheduled backend.
 * This timestamp is independent of the user's client clock and cannot be
 * bypassed by an earlier DB approval or the internal demo env override.
 */
const FIRST_DEMO_ENTRY_UTC="2026-11-22T23:00:00.000Z";
function mondayDemoEntryWindow(now){return Number.isFinite(now)&&now>=Date.parse(FIRST_DEMO_ENTRY_UTC)}

const FOREX=Object.freeze(["GBPUSD","USDJPY","AUDUSD","USDCAD","USDCHF","EURGBP"]);
function pickForexSymbols(raw){
 const names=Array.isArray(raw)?raw:raw?.symbols;
 if(!Array.isArray(names))return [];
 // Exact broker catalog names only. Do not guess suffixes or choose ambiguous aliases.
 return FOREX.filter(s=>names.filter(x=>x===s).length===1);
}
function forexEntryAllowed(symbol,request,catalog){
 return typeof symbol==="string"&&request?.symbol===symbol&&pickForexSymbols(catalog).includes(symbol);
}
const PRIORITY=[["XAUUSD","GOLD"],["BTCUSD","BTCUSDT"],["USTECH100M","NAS100"],["EURUSD"]];
const clean=s=>String(s||"").replace(/[\x00-\x1F]/g," ").slice(0,100);
function pickSymbols(raw){
 const names=(Array.isArray(raw)?raw:raw?.symbols||[]).filter(x=>typeof x==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(x));
 const found=[];
 for(const group of PRIORITY){
  let match=null;
  for(const base of group){
   match=names.find(s=>s.toUpperCase()===base)||names.find(s=>s.toUpperCase().startsWith(base)&&s.length<=base.length+3);
   if(match)break;
  }
  if(match&&!found.includes(match))found.push(match);
 }
 return found.slice(0,4);
}
// Prefer an existing linked Fusion MT5 Demo for shadow-only comparison after
// the owner securely links it in TickerAll. Never silently switch execution
// to a different account; demo orders still require an explicit exact ID.
function shadowPreferredDemo(roster,incumbent,env={}){
 if(env.SENTINEL_CLOUD_MODE==="demo_execution"||env.SENTINEL_CLOUD_ACCOUNT_ID)return incumbent;
 const accounts=Array.isArray(roster)?roster:(Array.isArray(roster?.accounts)?roster.accounts:[]);
 const matches=accounts.filter(a=>a?.broker==="mt5"&&a.isDemo===true&&a.hot===true&&
   a.readOnly!==true&&/fusion/i.test(String(a.server||"")+" "+String(a.name||"")));
 return matches.length===1?matches[0].id:incumbent;
}
async function tokenFromExistingSettings(sql,env){
 const keys=await sql`SELECT cipher_value FROM sentinel_mt5_cloud_config WHERE config_key='tickerall_api_token' LIMIT 1`;
 if(keys.length!==1)throw Error("EXISTING_TICKERALL_KEY_NOT_PRESENT");
 return decrypt(keys[0].cipher_value,env.MT5_CLOUD_ENCRYPTION_KEY);
}
function strictPositions(raw){if(!Array.isArray(raw))throw Error("BROKER_POSITIONS_UNKNOWN");return raw}
function strictOrders(raw){const xs=Array.isArray(raw)?raw:raw?.orders;if(!Array.isArray(xs))throw Error("BROKER_PENDING_ORDERS_UNKNOWN");return xs}
async function reconcile(sql,api,accountId,positions,knownHistory=null){
 const pending=await sql`SELECT signal_hash,comment,broker_ticket FROM sentinel_cloud_trader_intents
  WHERE account_id=${accountId} AND status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK_PENDING_RECONCILIATION')
  ORDER BY created_at DESC LIMIT 50`;
 if(!pending.length)return {blocked:false,matched:0};
 let history=knownHistory;
 if(history===null)try{const h=await api.history(accountId);history=Array.isArray(h)?h:h?.trades}
 catch(_){} // Still block; inability to fetch history is NOT evidence of non-execution.
 let matched=0;
 for(const p of pending){
  const row=[...positions,...(Array.isArray(history)?history:[])].find(x=>
   x&&String(x.ticket||"").length>0&&(
      String(x.comment||"")===String(p.comment||"")||
      (p.broker_ticket&&String(x.ticket)===String(p.broker_ticket))));
  if(row){await sql`UPDATE sentinel_cloud_trader_intents
     SET status='BROKER_POSITION_OR_HISTORY_CONFIRMED',broker_ticket=${String(row.ticket)},updated_at=NOW()
     WHERE signal_hash=${p.signal_hash} AND account_id=${accountId}`;matched++}
 }
 // After a confirmed order, max-position guard is still necessary. No automatic re-entry
 // on the same signal due to UNIQUE(account_id,signal_hash) journal entry.
 return {blocked:pending.length>matched,matched};
}
async function syncClosedFills(sql,accountId,accountCurrency,history){
 if(!Array.isArray(history)||!/^[A-Z]{3}$/.test(String(accountCurrency||"")))return 0;
 const owned=await sql`SELECT signal_hash,broker_ticket,symbol,family FROM sentinel_cloud_trader_intents
    WHERE account_id=${accountId} AND broker_ticket IS NOT NULL AND broker_ticket<>'' LIMIT 200`;
 const byTicket=new Map(owned.map(x=>[String(x.broker_ticket),x]));
 let recorded=0;
 for(const row of history){
  const mine=byTicket.get(String(row?.ticket||""));
  if(!mine||row.complete!==true||row.partial===true||String(row.symbol)!==mine.symbol)continue;
  const value=Number(row.profit),swap=Number(row.swap),commission=Number(row.commission);
  const date=Date.parse(String(row.closeTime||""));
  if([row.profit,row.swap,row.commission].some(x=>x===null||x===undefined)||
     ![value,swap,commission].every(Number.isFinite)||!Number.isFinite(date))continue;
  await sql`INSERT INTO sentinel_cloud_trader_fills
    (account_id,signal_hash,broker_ticket,symbol,family,close_time,currency,profit,swap,commission,verified_at)
    VALUES(${accountId},${mine.signal_hash},${String(row.ticket)},${mine.symbol},${mine.family},
    ${new Date(date).toISOString()},${accountCurrency},${value},${swap},${commission},NOW())
    ON CONFLICT(account_id,broker_ticket) DO UPDATE SET
     profit=EXCLUDED.profit,swap=EXCLUDED.swap,commission=EXCLUDED.commission,
     verified_at=NOW()`;
  recorded++;
 }
 return recorded;
}
async function recordCycle(sql,record){
 await sql`INSERT INTO sentinel_cloud_trader_cycles
  (cycle_id,account_id,account_last4,mode,status,reason,observations,orders_sent,observed_at)
  VALUES(${record.cycle_id},${record.account_id||null},${record.account_last4||null},
   ${record.mode},${record.status},${record.reason},${JSON.stringify(record.observations||[])}::jsonb,
   ${record.orders_sent||0},NOW())`;
}
async function runCloudCycle(sql,{now=Date.now(),env=process.env,fetcher=fetch,providerFactory=provider}={}){
 const cycle_id=crypto.randomUUID(),owner=crypto.randomUUID();
 const historyDeadline=Date.now()+110000;
 const report={cycle_id,account_id:null,account_last4:null,mode:"SHADOW_ONLY",status:"COLLECTING",reason:"",observations:[],orders_sent:0};
 const tables=await sql`SELECT to_regclass('public.sentinel_cloud_trader_cycles') AS cycles,
  to_regclass('public.sentinel_cloud_trader_intents') AS intents,
  to_regclass('public.sentinel_cloud_trader_fills') AS fills,
  to_regclass('public.sentinel_cloud_trader_lease') AS lease`;
 if(!tables[0]?.cycles||!tables[0]?.intents||!tables[0]?.lease||!tables[0]?.fills)return {...report,status:"MIGRATION_REQUIRED"};
 const lease=await sql`INSERT INTO sentinel_cloud_trader_lease(worker_name,lease_owner,lease_until)
 VALUES(${SERVICE},${owner},NOW()+INTERVAL '5 minutes') ON CONFLICT(worker_name) DO UPDATE SET
 lease_owner=EXCLUDED.lease_owner,lease_until=EXCLUDED.lease_until
 WHERE sentinel_cloud_trader_lease.lease_until<NOW() RETURNING lease_owner`;
 if(!lease.length)return {...report,status:"LEASE_BUSY"};
 try{
  const token=await tokenFromExistingSettings(sql,env);
  // Even when local flags are set, provider permits writes only after verifying
  // a specific HOT MT5 DEMO account against the already established connection.
  const read=providerFactory(token,{fetcher,allowWrites:false});
  const roster=await read.accounts();
  const recent=await sql`SELECT account_id FROM sentinel_autonomy_cycles WHERE account_id IS NOT NULL
    ORDER BY started_at DESC LIMIT 1`;
  const explicit=env.SENTINEL_CLOUD_ACCOUNT_ID||"";
  const preferred=shadowPreferredDemo(roster,recent[0]?.account_id||"",env);
  const chosen=c.selectAccount(roster,explicit,preferred);
  if(!chosen.account){report.status="BLOCKED";report.reason=chosen.status;return report}
  const a=chosen.account;
  report.account_id=a.id;report.account_last4=String(a.accountNumber||"").slice(-4);
  const account=await read.account(a.id);
  if(account?.id!==a.id||account.broker!=="mt5"||account.isDemo!==true||account.status!=="online"||account.account?.accountType!=="demo"||account.readOnly===true||a.readOnly===true){
   report.status="BLOCKED";report.reason="BROKER_DEMO_ACCOUNT_VALIDATION_FAILED";return report
  }
  if(account.server&&String(account.server)!==String(a.server||"")){
   report.status="BLOCKED";report.reason="ACCOUNT_SERVER_CHANGED";return report
  }
  const equity=Number(account.account?.equity);
  if(!Number.isFinite(equity)||equity<=0){report.status="BLOCKED";report.reason="EQUITY_NOT_AVAILABLE";return report}
  const positions=strictPositions(account.positions),orders=strictOrders(await read.orders(a.id));
  let brokerHistory=null;
  try{const h=await read.history(a.id);brokerHistory=Array.isArray(h)?h:h?.trades}catch(_){}
  const unresolved=await reconcile(sql,read,a.id,positions,brokerHistory);
  if(Array.isArray(brokerHistory)){
   try{report.fills_verified=await syncClosedFills(sql,a.id,account.account.currency,brokerHistory)}
   catch(e){report.fill_sync_error=clean(e.message)}
  }
  if(unresolved.blocked){report.status="BLOCKED";report.reason="UNKNOWN_ORDER_REQUIRES_RECONCILIATION";return report}
  const utcDay=new Date(now).toISOString().slice(0,10);
  const baseline=await sql`INSERT INTO sentinel_cloud_trader_daily(account_id,utc_day,start_equity)
   VALUES(${a.id},${utcDay},${equity}) ON CONFLICT(account_id,utc_day) DO UPDATE SET
   start_equity=sentinel_cloud_trader_daily.start_equity RETURNING start_equity`;
  const start=Number(baseline[0]?.start_equity);
  if(!(start>0)||equity<start*.99){report.status="BLOCKED";report.reason="DAILY_LOSS_LIMIT";return report}
  const catalog=await read.symbols(a.id),universe=smartUniverse(catalog),symbols=fastRotation(universe,now);
  if(!symbols.length){report.status="BLOCKED";report.reason="BROKER_SYMBOLS_NOT_FOUND";return report}
  // Broker account identity and the database's time-limited DEMO-only
  // authorization must BOTH match. This is an unverified trial, not alpha.
  // The legacy private-worker environment flags remain supported and gated.
  const approvals=await sql`SELECT account_id,expected_last4,expected_server,enabled,expires_at,risk_pct
     FROM sentinel_cloud_trader_authorizations WHERE account_id=${a.id} LIMIT 1`;
  const permission=approvals[0]||null;
  const databaseApproved=c.authorizedFusionDemo(permission,a,now);
  const armedEnv=databaseApproved?{...env,
    SENTINEL_CLOUD_MODE:"demo_execution",
    SENTINEL_CLOUD_ENABLE_DEMO:"YES_I_AUTHORIZE_SENTINEL_DEMO_ONLY",
    SENTINEL_CLOUD_UNVERIFIED_TRIAL:"YES_EXPLICIT_DEMO_TRIAL",
    SENTINEL_CLOUD_ACCOUNT_ID:a.id}:env;
  const enabled=databaseApproved&&mondayDemoEntryWindow(now)&&c.demoExecutionAllowed(armedEnv,a);
  report.start_not_before_utc=FIRST_DEMO_ENTRY_UTC;
  report.monday_gate_open=mondayDemoEntryWindow(now);
  report.mode=enabled?"UNVERIFIED_DEMO_TRIAL":databaseApproved&&!mondayDemoEntryWindow(now)?"SCHEDULED_DEMO":"SHADOW_ONLY";
  if(enabled&&!(databaseApproved||explicit===a.id)){
    report.status="BLOCKED";report.reason="ACCOUNT_ID_NOT_EXPLICITLY_SELECTED";return report
  }
  const riskPct=databaseApproved?Number(permission.risk_pct):.25;
  const write=enabled?providerFactory(token,{fetcher,allowWrites:true}):null;
  const ranked=[],researchQueue=[];
  let freshAudit=null;
  if(enabled){
   const audits=await sql`SELECT observed_at,observations->0->'broker_reconciliation' AS audit FROM sentinel_v3_shadow_cycles WHERE execution_enabled=false AND observations->0->>'account_scope'=${a.id} ORDER BY observed_at DESC LIMIT 1`;
   freshAudit=audits[0];
  }
  if(enabled){
    // Cap the controlled unverified trial at four new signal entries per UTC
    // day, independently of its 1% daily equity-loss guard.
    const daily=await sql`SELECT COUNT(*)::int AS entries
      FROM sentinel_cloud_trader_intents
      WHERE account_id=${a.id} AND created_at>=DATE_TRUNC('day',NOW())
      AND status<>'NOT_SENT'`;
    if(!daily.length||!Number.isSafeInteger(Number(daily[0].entries))||
       Number(daily[0].entries)>=4){
      report.status="BLOCKED";report.reason="DAILY_DEMO_ENTRY_CAP";return report;
    }
  }
  // Sample only closed broker bars. Never substitute stored partial research bars
  // for an unavailable broker feed when deciding a live DEMO entry.
  for(const symbol of symbols){
   const row={symbol,status:"NO_SIGNAL_OR_UNAVAILABLE",trades_submitted:0,entry_scope:"SMART_12_EX_BTC_EURUSD",executor_release:"V11_FAST_M5_M15_TRIAL",universe_size:universe.length,batch_size:symbols.length};
   report.observations.push(row);
   try{
    // Keep diagnostic quotes independent from candle coverage. Bound recovery
    // so the existing lease and submission safeguards are not weakened.
    if(Date.now()+25000>historyDeadline){row.status="HISTORY_BUDGET_EXHAUSTED";continue}
    const pendingHistory=Promise.all([
      adaptive.loadHistory(read,a.id,symbol,"M15",now,{deadline:historyDeadline}),
      adaptive.loadHistory(read,a.id,symbol,"H1",now,{deadline:historyDeadline}),
      adaptive.loadHistory(read,a.id,symbol,"M5",now,{deadline:historyDeadline})
    ]);
    let quote=null,specResult=null;
    try{
      [quote,specResult]=await Promise.all([read.quote(a.id,symbol),read.spec(a.id,symbol)]);
      const contract=c.verifyContract(specResult?.spec,account.account?.currency);
      row.contract_status=contract.reason;
      const bid=Number(quote?.bid),ask=Number(quote?.ask);
      row.quote_ready=Number.isFinite(bid)&&Number.isFinite(ask)&&bid>0&&ask>bid;
      // Store actual current bid/ask snapshots; never backfill fabricated
      // spreads onto older bid-only candle history.
      if(row.quote_ready){
        const spread=ask-bid;
        row.spread_bps=Number((spread/((bid+ask)/2)*10000).toFixed(4));
        // Compute the exact decimal difference in SQL: JS float subtraction
        // can violate the existing spread=ask-bid numeric check constraint.
        // Telemetry failure must not corrupt independent broker safety checks.
        try{
          await sql`INSERT INTO sentinel_autonomy_spread_observations
             (account_id,symbol,observed_at,bid,ask,spread,source)
             VALUES(${a.id},${symbol},${new Date(now).toISOString()},
               ${bid},${ask},(${ask}::numeric-${bid}::numeric),'TICKERALL_FUSION_MT5_QUOTE')
             ON CONFLICT(account_id,symbol,observed_at) DO NOTHING`;
        }catch(e){row.spread_record_error=clean(e.message)}
      }
    }catch(e){row.contract_status="BROKER_CONTRACT_READ_FAILED";row.contract_error=clean(e.message)}
    const [entryHistory,contextHistory,fastHistory]=await pendingHistory;
    researchQueue.push({symbol,row,histories:{M5:fastHistory,M15:entryHistory,H1:contextHistory}});
    row.history_diagnostics={M15:{ok:entryHistory.ok,reason:entryHistory.reason,attempts:entryHistory.attempts},H1:{ok:contextHistory.ok,reason:contextHistory.reason,attempts:contextHistory.attempts}};
    row.history_diagnostics.M5={ok:fastHistory.ok,reason:fastHistory.reason,attempts:fastHistory.attempts};
    if(!contextHistory.ok||(!entryHistory.ok&&!fastHistory.ok)){row.status="HISTORY_NOT_COMPLETE";row.history_failure=[entryHistory.reason,contextHistory.reason,fastHistory.reason];continue}
    const m15=entryHistory.bars,h1=contextHistory.bars,m5=fastHistory.bars;
    const contiguous=(b,p)=>b.length>=110&&b.slice(-28).every((x,i,a)=>x.time%p===0&&(!i||x.time-a[i-1].time===p));
    const slowReady=entryHistory.ok&&contiguous(m15,900000),fastReady=fastHistory.ok&&contiguous(m5,300000);
    if(!slowReady&&!fastReady){row.status="RECENT_BAR_GAP";continue}
    // This isolated branch evaluates ONLY owner-PDF-derived setup families.
    // Brokerage writes still require independent DEMO account authorizations.
    // Run idempotent last-completed-week review from verified broker fills.
    // A missing weekly table or bad data blocks this strategy's new entry.
    let weeklyScore;
    try{
      weeklyScore=await weekly.ensureSnapshot(sql,a.id,symbol,now);
      row.weekly_review_start=weeklyScore.weekStart;
      row.strategy_priority=weeklyScore.policies;
    }catch(e){
      row.status="WEEKLY_STRATEGY_GATE_UNAVAILABLE";
      row.error_code=clean(e?.message||"WEEKLY_REVIEW_FAILED");continue;
    }
    // Alternative families remain diagnostics only; never used for order selection.
    row.adaptive_shadow=adaptive.evaluateShadow(c,symbol,entryHistory,contextHistory,now,weeklyScore.policies);
    const slowSignal=slowReady?c.decide(symbol,m15,h1,now,"source_only",weeklyScore.policies):null;
    const fastSignal=fastReady?source.researchSignal(symbol,m5,h1,now,weeklyScore.policies,"M5"):null;
    row.timeframe_signals={M15:slowSignal?.family??null,M5:fastSignal?.family??null};
    // Aggregated bars are research evidence until independently validated
    // against direct broker bars. Never let a recovery path arm a new order.
    row.recovered_history={M5:fastHistory.provenance??null,M15:entryHistory.provenance??null,execution_enabled:false};
    const signal=(entryHistory.provenance?null:slowSignal)||(fastHistory.provenance?null:fastSignal);
    if(!signal&&(slowSignal||fastSignal)){row.status="RECOVERED_HISTORY_RESEARCH_ONLY";continue}
    row.timeframe=signal?.timeframe??"M15";
    if(!signal){row.status="NO_VALID_CLOSED_BAR_SIGNAL";continue}
    row.signal_hash=c.keyFor(a.id,signal).slice(0,20);
    // Actual Sentinel brain research registry is consulted, but an
    // OHLC hypothesis or paper candidate is NEVER self-approved as alpha.
    const candidates=await sql`SELECT candidate_id,status FROM sentinel_autonomy_candidates
      WHERE account_id=${a.id} AND symbol=${symbol} AND timeframe=${row.timeframe} AND family=${signal.family}
      ORDER BY last_evaluated_at DESC LIMIT 3`;
    row.brain_status=candidates.length?"RESEARCH_CANDIDATE_UNVERIFIED":"NO_VERIFIED_BRAIN_EVIDENCE";
    row.side=signal.side===1?"LONG":"SHORT";row.strategy=signal.family;
    row.source_pdf=signal.source_pdf||null;
    row.source_pages=signal.source_pages||[];
    row.source_evidence=signal.evidence||"UNVERIFIED_SOURCE_HYPOTHESIS";
    row.edge_verified=false;
    row.weekly_priority=signal.weekly_priority;
    if(!enabled){row.status="SHADOW_SIGNAL_RESEARCH_NOT_APPROVED";continue}
    if(positions.length!==0||orders.length!==0||!flatAudit(freshAudit,Date.now())){row.status="FLAT_BROKER_AUDIT_REQUIRED";continue}
    if(!specResult?.spec){row.status="BROKER_CONTRACT_UNAVAILABLE";continue}
    if(!universe.includes(symbol)){row.status="SMART_SCOPE_BLOCKED";continue}
    const policy=await sql`SELECT public.sentinel_demo_entry_allowed(${a.id},${symbol}) AS allowed`;
    if(policy[0]?.allowed!==true){row.status="DB_ENTRY_POLICY_BLOCKED";continue}
    row.status="SOURCE_SIGNAL_CANDIDATE";
    ranked.push({symbol,row,signal,m15:row.timeframe==="M5"?m5:m15,h1,spec:specResult.spec});
   }catch(e){row.status="DATA_OR_PREFLIGHT_ERROR";row.error_code=clean(e.message)}
  }
  if(enabled&&ranked.length&&Date.now()+22000<historyDeadline){
   const perf=await sql`SELECT symbol,family,count(*)::int AS count,count(DISTINCT (close_time AT TIME ZONE 'UTC')::date)::int AS days,coalesce(sum(greatest(profit+swap+commission,0)),0)::float8 AS gain,coalesce(sum(greatest(-(profit+swap+commission),0)),0)::float8 AS loss FROM sentinel_cloud_trader_fills WHERE account_id=${a.id} AND currency=${account.account?.currency} AND close_time>now()-interval '90 days' GROUP BY symbol,family`;
   const proof=await streamProbeV2(token,a.id,ranked.map(x=>x.symbol),{budgetMs:8000});
   const at=Date.now(),eligible=[];
   for(const x of ranked){
    const tick=validProofTick(proof,x.symbol,at),r=rankTrial({...x,tick,currency:account.account?.currency,performance:perf.find(p=>p.symbol===x.symbol&&p.family===x.signal.family),now:at});
    x.row.stream_status=proof.status;
    if(!r.ok){x.row.status=r.reason;continue}
    const pre=c.preflight({signal:x.signal,quote:tick,spec:x.spec,equity,accountCurrency:account.account?.currency,riskPct,now:at});
    if(!pre.ok){x.row.status=pre.reason;continue}
    const safety=finalRiskCheck(pre.request,tick,x.spec,equity,riskPct);
    if(!safety.ok){x.row.status=safety.reason;continue}
    x.row.opportunity_score=r.score;x.row.score_components=r.components;x.row.historical_trades=r.historical_trades;x.row.history_supported=r.history_supported;x.row.status="RANKED_ELIGIBLE_DEMO";
    eligible.push({...x,score:r.score});
   }
   eligible.sort((a,b)=>b.score-a.score||SMART.indexOf(a.symbol)-SMART.indexOf(b.symbol));
   const best=eligible[0];
   if(best){
    const {symbol,row,signal}=best;
    for(const x of eligible.slice(1))x.row.status="LOWER_RANKED_OPPORTUNITY";
    const [latestAccount,latestOrders,latestSpec,latestCatalog]=await Promise.all([read.account(a.id),read.orders(a.id),read.spec(a.id,symbol),read.symbols(a.id)]);
    const approval=await sql`SELECT account_id,expected_last4,expected_server,enabled,expires_at,risk_pct FROM sentinel_cloud_trader_authorizations WHERE account_id=${a.id} LIMIT 1`;
    const q=await sql`SELECT observed_at,observations->0->'broker_reconciliation' AS audit FROM sentinel_v3_shadow_cycles WHERE execution_enabled=false AND observations->0->>'account_scope'=${a.id} ORDER BY observed_at DESC LIMIT 1`;
    const finalEquity=Number(latestAccount?.account?.equity),riskNow=Number(approval[0]?.risk_pct);
    const stillSafe=latestAccount?.id===a.id&&latestAccount?.broker==="mt5"&&latestAccount?.isDemo===true&&latestAccount?.status==="online"&&latestAccount?.account?.accountType==="demo"&&latestAccount?.readOnly!==true&&(!latestAccount.server||String(latestAccount.server)===String(a.server||""))&&latestAccount.account.currency===account.account.currency&&strictPositions(latestAccount.positions).length===0&&strictOrders(latestOrders).length===0&&smartUniverse(latestCatalog).includes(symbol)&&Number.isFinite(finalEquity)&&finalEquity>=start*.99&&riskNow>0&&riskNow<=riskPct&&c.authorizedFusionDemo(approval[0],a,Date.now())&&flatAudit(q[0],Date.now())&&Date.now()+15000<historyDeadline;
    if(!stillSafe)row.status="FINAL_DEMO_STATE_CHANGED";
    else {
     const verified=await streamProbeV2(token,a.id,[symbol],{budgetMs:8000});
     const checkedAt=Date.now(),tick=validProofTick(verified,symbol,checkedAt),spec=latestSpec?.spec;
     const reRank=rankTrial({...best,tick,spec,currency:latestAccount.account.currency,performance:perf.find(p=>p.symbol===symbol&&p.family===signal.family),now:checkedAt});
     const ready=reRank.ok?c.preflight({signal,quote:tick,spec,equity:finalEquity,accountCurrency:latestAccount.account.currency,riskPct:riskNow,now:checkedAt}):{ok:false,reason:reRank.reason};
     const safety=ready.ok?finalRiskCheck(ready.request,tick,spec,finalEquity,riskNow):ready;
     if(!ready.ok||!safety.ok)row.status=safety.reason||ready.reason;
     else {
      const digest=c.keyFor(a.id,signal),comment="STC-"+digest.slice(0,16);
      const reserved=await sql`INSERT INTO sentinel_cloud_trader_intents(account_id,signal_hash,symbol,family,side,bar_time,comment,status)
       SELECT ${a.id},${digest},${symbol},${signal.family},${row.side},${new Date(signal.bar_time).toISOString()},${comment},'RESERVED'
       WHERE public.sentinel_demo_entry_allowed(${a.id},${symbol})
       AND EXISTS(SELECT 1 FROM sentinel_cloud_trader_lease WHERE worker_name=${SERVICE} AND lease_owner=${owner} AND lease_until>NOW()+INTERVAL '30 seconds')
       AND EXISTS(SELECT 1 FROM sentinel_cloud_trader_authorizations WHERE account_id=${a.id} AND enabled=true AND expires_at>NOW()+INTERVAL '30 seconds' AND risk_pct>=${riskNow} AND risk_pct<=0.25)
       AND NOT EXISTS(SELECT 1 FROM sentinel_cloud_trader_intents WHERE account_id=${a.id} AND status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK_PENDING_RECONCILIATION'))
       AND (SELECT count(*) FROM sentinel_cloud_trader_intents WHERE account_id=${a.id} AND created_at>=DATE_TRUNC('day',NOW()) AND status<>'NOT_SENT')<4
       ON CONFLICT(account_id,signal_hash) DO NOTHING RETURNING signal_hash`;
      if(reserved.length!==1)row.status="RESERVATION_OR_LEASE_BLOCKED";
      else {
       const cancel=async()=>sql`UPDATE sentinel_cloud_trader_intents SET status='NOT_SENT',updated_at=NOW() WHERE account_id=${a.id} AND signal_hash=${digest} AND status IN ('RESERVED','SUBMITTING')`;
       if(!validProofTick(verified,symbol,Date.now(),10000)||Date.now()+12000>=historyDeadline){row.status="FINAL_QUOTE_EXPIRED_NOT_SENT";await cancel()}
       else {
        const armed=await sql`UPDATE sentinel_cloud_trader_intents SET status='SUBMITTING',updated_at=NOW()
         WHERE account_id=${a.id} AND signal_hash=${digest} AND status='RESERVED'
         AND public.sentinel_demo_entry_allowed(${a.id},${symbol})
         AND EXISTS(SELECT 1 FROM sentinel_cloud_trader_lease WHERE worker_name=${SERVICE} AND lease_owner=${owner} AND lease_until>NOW()+INTERVAL '25 seconds')
         AND EXISTS(SELECT 1 FROM sentinel_cloud_trader_authorizations WHERE account_id=${a.id} AND enabled=true AND expires_at>NOW()+INTERVAL '25 seconds' AND risk_pct>=${riskNow} AND risk_pct<=0.25)
         RETURNING signal_hash`;
        if(armed.length!==1||!validProofTick(verified,symbol,Date.now(),10000)){row.status="FINAL_FENCE_OR_QUOTE_BLOCKED_NOT_SENT";await cancel()}
        else {
         row.risk_at_stop=Number(safety.risk.toFixed(2));row.opportunity_score=reRank.score;
         try {
          const placed=await write.submit(a.id,{...ready.request,comment},digest);
          row.status="ACK_PENDING_RECONCILIATION";row.trades_submitted=1;report.orders_sent++;
          await sql`UPDATE sentinel_cloud_trader_intents SET status='ACK_PENDING_RECONCILIATION',broker_ticket=${String(placed?.ticket||"")},updated_at=NOW() WHERE account_id=${a.id} AND signal_hash=${digest} AND status='SUBMITTING'`;
         }catch(e){
          row.status="BROKER_OUTCOME_UNKNOWN";
          await sql`UPDATE sentinel_cloud_trader_intents SET status='UNKNOWN',updated_at=NOW(),error_code=${clean(e.message)} WHERE account_id=${a.id} AND signal_hash=${digest} AND status='SUBMITTING'`;
         }
        }
       }
      }
     }
    }
   }
  }else if(ranked.length){for(const x of ranked)x.row.status="FINAL_RANK_BUDGET_EXHAUSTED"}
  // Research is subordinate to actual entry; no speculative signal may reserve an order.
  for(const x of researchQueue){
   if(Date.now()+15000>=historyDeadline){x.row.forward_research={status:"BUDGET_DEFERRED"};continue}
   try{x.row.forward_research=await collectResearch(sql,a.id,x.symbol,x.histories,Date.now())}catch(e){x.row.forward_research={status:"RESEARCH_UNAVAILABLE",reason:clean(e?.message)}}
  }
  // A successful account login does not mean market-data requests succeeded.
  // Surface a degraded condition when all eligible broker candle requests fail.
  if(report.observations.length>0&&report.observations.every(x=>x.status==="DATA_OR_PREFLIGHT_ERROR")){
    report.status="MARKET_DATA_UNAVAILABLE";
    report.reason="ALL_BROKER_CANDLE_REQUESTS_FAILED";
    return report;
  }
  if(report.observations.length>0&&report.observations.every(x=>["DATA_OR_PREFLIGHT_ERROR","HISTORY_NOT_COMPLETE"].includes(x.status))){
    report.status="MARKET_HISTORY_INCOMPLETE";
    report.reason="CLOSED_BAR_HISTORY_NOT_READY";
    return report;
  }
  report.status="COMPLETED";report.reason=enabled?"V11_FAST_M5_M15_DEMO_TRIAL":"BROKER_SHADOW_RESEARCH_ONLY";
  return report;
 }catch(e){report.status="ERROR";report.reason=clean(e.message);return report}
 finally{
  try{await recordCycle(sql,report)}catch(e){console.error("sentinel_cloud_trader_record_failure",clean(e.message))}
  try{await sql`UPDATE sentinel_cloud_trader_lease SET lease_until=NOW()
   WHERE worker_name=${SERVICE} AND lease_owner=${owner}`}catch(_){}
 }
}
module.exports={FIRST_DEMO_ENTRY_UTC,mondayDemoEntryWindow,runCloudCycle,pickSymbols,pickForexSymbols,forexEntryAllowed,shadowPreferredDemo,strictPositions,strictOrders,reconcile,syncClosedFills};