"use strict";
const {neon}=require("@neondatabase/serverless");
const {pooledEvidence,lifecycleReadiness}=require("../lib/nexus-evidence.cjs");
const SYMBOLS=new Set("XAUUSD BTCUSD NAS100 EURUSD XAGUSD US500 US30 GER40 UK100 USOIL UKOIL USDJPY GBPUSD AUDUSD USDCAD USDCHF EURGBP ETHUSD SOLUSD DXY".split(" "));
const clean=(x,n=120)=>typeof x==="string"?x.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g," ").slice(0,n):null;
const num=x=>typeof x==="number"&&Number.isFinite(x)?x:typeof x==="string"&&/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(x)&&Number.isFinite(Number(x))?Number(x):null;
const stamp=x=>Number.isFinite(Date.parse(x))?new Date(x).toISOString():null;
const metric=x=>({trades:num(x?.trades),expectancy_r:num(x?.expectancy_r),drawdown_r:num(x?.drawdown_r)});
function candidate(x){
 const spec={};for(const k of ["fast","slow","hold","rsi","rewardR","stopATR","lookback","atrTrigger","threshold","period","atrMult"]){const v=num(x.spec?.[k]);if(v!==null)spec[k]=v}
 return {id:clean(x.candidate_id,100),symbol:clean(x.symbol,24),tf:clean(x.timeframe,8),family:clean(x.family,64),status:clean(x.status,64),created_at:stamp(x.created_at),evaluated_at:stamp(x.last_evaluated_at),cycles:num(x.evaluated_cycles),reward:num(x.reward_points),spec,validation:metric(x.metrics?.validation),holdout:metric(x.metrics?.holdout),robustness:{status:clean(x.metrics?.robustness?.status,70),lower_bound_r:num(x.metrics?.robustness?.lower_bound_r)},execution_enabled:false};
}
function radar(x){
 if(!x||!Array.isArray(x.markets))return null;
 const market=m=>({symbol:clean(m.symbol,24),status:clean(m.status,64),return_24h_pct:num(m.return_24h_pct),hourly_vol_pct:num(m.hourly_vol_pct),momentum_z:num(m.momentum_z),return_samples:num(m.return_samples),last_closed_at:stamp(m.last_closed_at)});
 const stat=m=>({n:num(m?.n),r:num(m?.r)});
 return {as_of:stamp(x.as_of),markets:x.markets.slice(0,30).map(market),universe:(Array.isArray(x.universe)?x.universe:[]).slice(0,30).map(m=>({symbol:clean(m.symbol,24),native:clean(m.native,24)})),links:(Array.isArray(x.links)?x.links:[]).slice(0,200).map(m=>({a:clean(m.a,24),b:clean(m.b,24),same_hour:stat(m.same_hour),lead:stat(m.a_then_b_next_hour),reverse:stat(m.b_then_a_next_hour)})),execution_enabled:false};
}
function send(res,code,body){res.setHeader("Cache-Control","private, no-store, max-age=0");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Cross-Origin-Resource-Policy","same-origin");return res.status(code).json(body)}
function allowed(req,env){return req.method==="GET"&&env.SENTINEL_VERCEL_SSO==="enabled"&&/^sentinel-mt5-console(?:-[a-z0-9-]+)?\.vercel\.app$/.test(String(req.headers.host||"").toLowerCase())&&req.headers["sec-fetch-site"]!=="cross-site"}
function labView(cycle,states,summary,parity){
 const p=summary?.payload||{},latest=cycle?.payload||{},arr=x=>Array.isArray(x)?x:[];
 const fresh=stamp(cycle?.finished_at),researchAt=stamp(summary?.observed_at);
 return {execution_enabled:false,minute:{status:clean(cycle?.status,64),at:fresh,markets:arr(latest.rows).filter(x=>SYMBOLS.has(x.symbol)).map(x=>({symbol:x.symbol,status:clean(x.status,64),bars:num(x.closed_bars),samples:num(x.samples),latest:stamp(x.latest_bar),prospective:x.prospective===true})),models:arr(states).filter(x=>SYMBOLS.has(x.symbol)).slice(0,20).map(x=>({symbol:x.symbol,at:stamp(x.bar_time),samples:num(x.samples)}))},
 lab:{status:clean(p.status,64),at:researchAt,markets:num(p.markets),specs:num(p.generated_specs),new_trials:num(p.new_trials),forecasts:arr(p.forecasts).slice(0,20).filter(x=>SYMBOLS.has(x.symbol)).map(x=>({symbol:x.symbol,n:num(x.n),days:num(x.days),brier:num(x.brier),accuracy:num(x.accuracy),stage:clean(x.stage,80)})),
 strategies:arr(p.strategies).slice(0,100).filter(x=>SYMBOLS.has(x.symbol)).map(x=>({symbol:x.symbol,candidate:clean(x.candidate,80),n:num(x.n),days:num(x.days),expectancy:num(x.expectancy_stress_r),pf:num(x.profit_factor_stress),drawdown:num(x.drawdown_r),stage:clean(x.stage,80)})),
 correlations:arr(p.correlations).slice(0,20).filter(x=>SYMBOLS.has(x.a)&&SYMBOLS.has(x.b)).map(x=>({a:x.a,b:x.b,n:num(x.n),r:num(x.r),status:clean(x.status,80)})),
 providers:Object.entries(p.external||{}).filter(([k])=>["coinbase","ecb","fed"].includes(k)).map(([k,x])=>({name:k,status:clean(x.status,80),at:stamp(x.observed_at),bars:num(x.bars)})),
 decision_matches:arr(p.decision_matches).slice(0,30).filter(x=>SYMBOLS.has(x.symbol)).map(x=>({symbol:x.symbol,side:clean(x.side,12),family:clean(x.family,64),observed_at:stamp(x.observed_at),issued:stamp(x.issued),probability:num(x.probability),alignment:clean(x.alignment,30)})),
 calendar_status:clean(p.calendar?.status,80),events:arr(p.calendar?.events).slice(0,20).map(x=>({title:clean(x.title,180),at:stamp(x.at),date:clean(x.date,30),impact:clean(x.impact,20)})),
 news:arr(p.external?.fed?.items).slice(0,10).map(x=>({title:clean(x.title,240),at:stamp(x.at)})),
 parity:arr(parity).filter(x=>SYMBOLS.has(x.symbol)).map(x=>({symbol:x.symbol,matched:num(x.matched),within:num(x.within),max_bps:num(x.max_bps),at:stamp(x.latest)}))}};
}
async function researchView(sql){
 try{const [cycle,states,summary,parity]=await Promise.all([
 sql`SELECT status,finished_at,payload FROM sentinel_stream.meta_m1_cycles ORDER BY slot DESC LIMIT 1`,
 sql`SELECT symbol,bar_time,model->>'n' AS samples FROM sentinel_stream.meta_m1_state ORDER BY symbol LIMIT 20`,
 sql`SELECT observed_at,payload FROM sentinel_stream.meta_lab_summary WHERE id=1`,
 sql`SELECT symbol,count(*)::int AS matched,count(*) FILTER(WHERE within_tolerance)::int AS within,max(max_bps) AS max_bps,max(observed_at) AS latest FROM sentinel_stream.meta_m5_parity WHERE minute>now()-interval '7 days' GROUP BY symbol`
 ]);return labView(cycle[0],states,summary[0],parity);}catch(_){return null;}
}
function researchCycle(x,maxAgeMs,now=Date.now()){
 if(!x)return null;
 const at=stamp(x.finished_at),time=Date.parse(at);
 return {slot:stamp(x.slot),at,status:code(x.status),reason:code(x.payload?.reason),
  stale:!at||time>now||now-time>maxAgeMs};
}
async function researchOperations(sql){
 const [learning,lab,daily,markets]=await Promise.allSettled([
  sql`SELECT slot,status,finished_at,payload FROM sentinel_stream.meta_m1_cycles ORDER BY slot DESC LIMIT 1`,
  sql`SELECT slot,status,finished_at,payload FROM sentinel_stream.meta_lab_cycles ORDER BY slot DESC LIMIT 1`,
  sql`SELECT slot,status,finished_at,payload FROM sentinel_stream.datahub_daily_cycles ORDER BY slot DESC LIMIT 1`,
  sql`SELECT DISTINCT ON (symbol) symbol,observed_at,payload FROM sentinel_stream.meta_contract_audit
   WHERE symbol IN ('XAUUSD','EURUSD') ORDER BY symbol,observed_at DESC`
 ]).then(results=>results.map(x=>x.status==="fulfilled"?x.value:[]));
 const rows=Array.isArray(daily[0]?.payload?.sources)?daily[0].payload.sources:[];
 const boundary=learning[0]?.payload?.boundary_equity;
 return {execution_enabled:false,learning:researchCycle(learning[0],35*60000),lab:researchCycle(lab[0],35*60000),references:researchCycle(daily[0],72*3600000),
  utc_equity_observation:boundary?.source==="PINNED_TICKERALL_ACCOUNT"?{
   at:stamp(boundary.observed_at),currency:clean(boundary.currency,4),equity:num(boundary.equity)}:null,
  providers:rows.filter(x=>["ECB","BANK_OF_CANADA"].includes(x.provider)).map(x=>({
   provider:x.provider,status:code(x.status),reason:code(x.reason),date:clean(x.date,10)})),
  markets:markets.map(x=>({symbol:x.symbol,status:code(x.payload?.status),observed_at:stamp(x.observed_at),
   clock_verified:x.payload?.quote_timestamp_verified===true,broker_quote_at:stamp(x.payload?.broker_quote_at),
   stream_status:code(x.payload?.stream_status),spread_bps:num(x.payload?.spread_bps)}))
 };
}
function demoContext(a){return a.length===1&&a[0].pinned_server==="MetaQuotes-Demo"&&["SHADOW_ONLY","UNVERIFIED_DEMO_TRIAL","DEMO_EXECUTION","VERIFIED_DEMO"].includes(a[0].mode);}
function metaSnapshot(summary,totals,marketRows,dnaRows,paperRows,cfRows,approval,now=Date.now()){
 const s=summary?.payload||{},t=totals||{},a=approval||{},at=stamp(summary?.observed_at),status=clean(s.v151?.status,70);
 const strategies=(Array.isArray(s.strategies)?s.strategies:[]).slice(0,200).map(x=>({symbol:clean(x.symbol,24),id:clean(x.candidate,100),family:clean(x.spec?.family,50),exit:clean(x.spec?.exit,30),stage:clean(x.stage,70),trades:num(x.n),days:num(x.days),expectancy_r:num(x.expectancy_stress_r),profit_factor:num(x.profit_factor_stress),drawdown_r:num(x.drawdown_r),execution_enabled:false}));
 return {version:"V15.1",as_of:at,stale:!at||now<Date.parse(at)||now-Date.parse(at)>35*60000,status:status||"AWAITING_EVIDENCE",paper_status:clean(s.paper?.status,80),risk_pct:num(a.risk_pct),demo_approved:a.approved===true&&a.scope==="DEMO_TRIAL_ONLY"&&num(a.risk_pct)>0&&num(a.risk_pct)<=.25&&Date.parse(a.expires_at)>now+30000,broker_execution_enabled:false,observations:num(t.observations),trials:num(t.trials),cf_resolved:num(t.cf_resolved),forecasts:num(t.forecasts),correct:num(t.correct),paper_closed:num(t.paper_closed),paper_net_proxy:num(t.paper_net_proxy),dna_ready:num(s.v151?.dna_ready),dna_stale:num(s.v151?.dna_stale),dna_warmup:num(s.v151?.dna_warmup),markets:marketRows.map(x=>({symbol:clean(x.symbol,24),bars:num(x.n),at:stamp(x.last)})),dna:dnaRows.map(x=>({symbol:clean(x.symbol,24),status:clean(x.payload?.status,70),bars:num(x.payload?.bars),at:stamp(x.payload?.latest_closed),persistence:num(x.payload?.persistence),efficiency:num(x.payload?.efficiency),breakout:num(x.payload?.trueBreakoutRate)})),strategies,cf:cfRows.map(x=>({symbol:clean(x.symbol,24),candidate:clean(x.candidate,100),at:stamp(x.observed_at),status:clean(x.status,40),attribution:clean(x.payload?.attribution,70)})),paper:paperRows.map(x=>({symbol:clean(x.symbol,24),status:clean(x.status,40),at:stamp(x.issued_at),entry_at:stamp(x.entry_at),exit_at:stamp(x.outcome?.exit_at),side:x.plan?.side===1?"BUY":x.plan?.side===-1?"SELL":null,volume:num(x.plan?.volume),risk_eur:num(x.plan?.risk_budget_eur),stop:num(x.plan?.stop),target:num(x.plan?.target),entry:num(x.outcome?.entry_price),exit:num(x.outcome?.exit_price),net_proxy:num(x.outcome?.net_eur_proxy),reason:clean(x.outcome?.reason,80),source:"SIMULATED_PAPER_ONLY"}))};
}
async function loadMeta(sql){
 const [s,t,m,d,p,c,a]=await Promise.all([
 sql`SELECT observed_at,payload FROM sentinel_stream.meta_lab_summary WHERE id=1`,
 sql`SELECT (SELECT count(*) FROM sentinel_stream.meta_m1_observations) AS observations,(SELECT count(*) FROM sentinel_stream.meta_lab_trials WHERE status='RESOLVED') AS trials,(SELECT count(*) FROM sentinel_stream.meta_v151_cf WHERE status='RESOLVED') AS cf_resolved,(SELECT count(*) FROM sentinel_stream.meta_forecasts WHERE status='RESOLVED') AS forecasts,(SELECT count(*) FROM sentinel_stream.meta_forecasts WHERE status='RESOLVED' AND ((payload->>'p')::numeric>=0.5)=((outcome->>'y')::int=1)) AS correct,(SELECT count(*) FROM sentinel_stream.meta_paper_positions WHERE status='CLOSED') AS paper_closed,(SELECT sum((outcome->>'net_eur_proxy')::numeric) FROM sentinel_stream.meta_paper_positions WHERE status='CLOSED') AS paper_net_proxy`,
 sql`SELECT symbol,count(*) AS n,max(minute) AS last FROM sentinel_stream.meta_m1_observations GROUP BY symbol ORDER BY symbol LIMIT 30`,
 sql`SELECT symbol,payload FROM sentinel_stream.meta_v151_dna WHERE slot=(SELECT max(slot) FROM sentinel_stream.meta_v151_dna) ORDER BY symbol LIMIT 30`,
 sql`SELECT symbol,status,issued_at,entry_at,plan,outcome FROM sentinel_stream.meta_paper_positions ORDER BY issued_at DESC LIMIT 50`,
 sql`SELECT symbol,candidate,status,payload,observed_at FROM sentinel_stream.meta_v151_cf ORDER BY observed_at DESC LIMIT 24`,
 sql`SELECT a.approved,a.risk_pct,a.expires_at,a.scope FROM sentinel_stream.meta_demo_execution_approval a JOIN sentinel_stream.meta_account_binding b ON b.id=a.binding_id AND b.provider_id=a.provider_id AND b.server=a.expected_server WHERE b.id=1 AND b.server='MetaQuotes-Demo'`
 ]);
 return metaSnapshot(s[0],t[0],m,d,p,c,a[0]);
}
const code=x=>typeof x==="string"&&/^[A-Z][A-Z0-9_]{0,89}$/.test(x)?x:null;
const brokerTicket=x=>typeof x==="string"&&/^\d{1,20}$/.test(x)?x:null;
async function loadGateway(sql){
 const [cycles,intents,decisions,fills,totals,memory]=await Promise.all([
  sql`SELECT slot,status,reconciliation,history,preflight,broker,markets FROM sentinel_gateway_v2.dashboard_cycles ORDER BY slot DESC LIMIT 20`,
  sql`SELECT symbol,side,strategy_id,status,broker_ticket,updated_at FROM sentinel_gateway_v2.dashboard_intents ORDER BY updated_at DESC LIMIT 30`,
  sql`SELECT observed_at,stage,reason FROM sentinel_gateway_v2.dashboard_decisions ORDER BY observed_at DESC LIMIT 25`,
  sql`SELECT symbol,side,strategy_id,broker_ticket,closed_at,profit,swap,commission,currency,net FROM sentinel_gateway_v2.dashboard_fills ORDER BY closed_at DESC LIMIT 30`,
  sql`SELECT currency,count(*)::int AS n,sum(net) AS net FROM sentinel_gateway_v2.dashboard_fills GROUP BY currency`,
  sql`SELECT symbol,strategy_id AS family,currency,count(*)::int AS n,count(*) FILTER(WHERE net<0)::int AS losses,avg(net) AS expectancy,max(closed_at) FILTER(WHERE net<0) AS last_loss FROM sentinel_gateway_v2.dashboard_fills WHERE closed_at>=now()-interval '30 days' GROUP BY symbol,strategy_id,currency ORDER BY last_loss DESC NULLS LAST LIMIT 30`
 ]);
 return {
  status:"DRY_RUN_ONLY",execution_enabled:false,
  cycles:cycles.map(x=>({at:stamp(x.slot),status:code(x.status),reconciliation:code(x.reconciliation),
   broker:x.broker?.account_verified===true&&x.broker.server==="MetaQuotes-Demo"?{
    currency:clean(x.broker.currency,4),balance:num(x.broker.balance),equity:num(x.broker.equity),free_margin:num(x.broker.free_margin),
    margin_mode:clean(x.broker.margin_mode,12),at:stamp(x.broker.observed_at)}:null,
   markets:(Array.isArray(x.markets)?x.markets:[]).filter(y=>SYMBOLS.has(y.symbol)).slice(0,2).map(y=>({
    symbol:y.symbol,contract_verified:y.contract_verified===true,quote_status:code(y.quote?.status),
    bid:num(y.quote?.bid),ask:num(y.quote?.ask),at:stamp(y.quote?.at),closed_bars:num(y.closed_bars),candle_status:code(y.candle_status)})),
   preflight:x.preflight&&SYMBOLS.has(x.preflight.symbol)?{symbol:x.preflight.symbol,side:Number(x.preflight.side)===1?"BUY":"SELL",
    risk_pct:num(x.preflight.risk_pct),risk_eur:num(x.preflight.risk_eur),volume:num(x.preflight.volume),spread_bps:num(x.preflight.spread_bps),
    quote_at:stamp(x.preflight.quote_at)}:null,
   history:(Array.isArray(x.history)?x.history:[]).filter(y=>SYMBOLS.has(y.symbol)).slice(0,11).map(y=>({symbol:y.symbol,status:code(y.status),m5:code(y.histories?.M5),m15:code(y.histories?.M15),h1:code(y.histories?.H1)}))})),
  intents:intents.map(x=>({symbol:clean(x.symbol,24),side:Number(x.side)===1?"BUY":"SELL",family:clean(x.strategy_id,100),status:code(x.status),ticket:brokerTicket(x.broker_ticket),at:stamp(x.updated_at)})),
  decisions:decisions.map(x=>({at:stamp(x.observed_at),stage:code(x.stage),reason:code(x.reason)})),
  fills:fills.map(x=>({symbol:clean(x.symbol,24),side:Number(x.side)===1?"BUY":"SELL",family:clean(x.strategy_id,100),
   ticket:brokerTicket(x.broker_ticket),closed_at:stamp(x.closed_at),net:num(x.net),gross:num(x.profit),swap:num(x.swap),commission:num(x.commission),currency:clean(x.currency,4)})),
  totals:totals.map(x=>({currency:clean(x.currency,4),n:num(x.n),net:num(x.net)})),
  memory:failureRows(memory,"GATEWAY_V2")
 };
}
const failureRows=(rows,source)=>rows.map(x=>({symbol:clean(x.symbol,24),family:clean(x.family,64),currency:clean(x.currency,4),n:num(x.n),losses:num(x.losses),expectancy:num(x.expectancy),last_loss:stamp(x.last_loss),source}));
async function loadBroker(sql,id){
 const [fills,totals,memory]=await Promise.all([
  sql`SELECT f.symbol,f.family,i.side,f.close_time,f.broker_ticket,f.profit,f.swap,f.commission,f.currency,(f.profit+f.swap+f.commission) AS net FROM public.sentinel_cloud_trader_fills f JOIN public.sentinel_cloud_trader_intents i USING(account_id,signal_hash) WHERE f.account_id=${id} AND i.comment ~ '^(SG2-|SMD-|STC-|SV12)' ORDER BY f.close_time DESC LIMIT 30`,
  sql`SELECT f.currency,count(*)::int AS n,sum(f.profit+f.swap+f.commission) AS net FROM public.sentinel_cloud_trader_fills f JOIN public.sentinel_cloud_trader_intents i USING(account_id,signal_hash) WHERE f.account_id=${id} AND i.comment ~ '^(SG2-|SMD-|STC-|SV12)' GROUP BY f.currency`,
  sql`WITH fills AS (
    SELECT f.symbol,f.family,f.currency,f.close_time,(f.profit+f.swap+f.commission) AS net FROM public.sentinel_cloud_trader_fills f
    JOIN public.sentinel_cloud_trader_intents i USING(account_id,signal_hash)
    WHERE f.account_id=${id} AND i.comment ~ '^(SG2-|SMD-|STC-|SV12)' AND f.close_time>=now()-interval '30 days'
   ) SELECT symbol,family,currency,count(*)::int AS n,count(*) FILTER(WHERE net<0)::int AS losses,avg(net) AS expectancy,max(close_time) FILTER(WHERE net<0) AS last_loss FROM fills GROUP BY symbol,family,currency ORDER BY last_loss DESC NULLS LAST LIMIT 30`
 ]);
 return {
  fills:fills.map(x=>({symbol:clean(x.symbol,24),family:clean(x.family,64),side:code(x.side),ticket:brokerTicket(x.broker_ticket),closed_at:stamp(x.close_time),gross:num(x.profit),swap:num(x.swap),commission:num(x.commission),net:num(x.net),currency:clean(x.currency,4)})),
  totals:totals.map(x=>({currency:clean(x.currency,4),n:num(x.n),net:num(x.net)})),
  memory:failureRows(memory,"LEGACY_BROKER_LEDGER")
 };
}
const RESEARCH_REFERENCE="pullback:8:1.5:1.2:fixed";
async function loadComparisons(sql){
 const rows=await sql`WITH resolved AS (
   SELECT DISTINCT ON (symbol,candidate,entry_at) symbol,candidate,entry_at,(outcome->>'stress_r')::numeric AS r
   FROM sentinel_stream.meta_lab_trials WHERE status='RESOLVED' AND issued<entry_at AND entry_at>=now()-interval '30 days'
    AND jsonb_typeof(outcome->'stress_r')='number' ORDER BY symbol,candidate,entry_at,issued
 ) SELECT c.symbol,c.candidate,count(*)::int AS n, count(DISTINCT (c.entry_at AT TIME ZONE 'UTC')::date)::int AS days,
    avg(c.r) AS candidate_r,avg(b.r) AS reference_r,avg(c.r-b.r) AS delta_r
   FROM resolved c JOIN resolved b ON c.symbol=b.symbol AND c.entry_at=b.entry_at AND b.candidate=${RESEARCH_REFERENCE}
   WHERE c.candidate<>${RESEARCH_REFERENCE} GROUP BY c.symbol,c.candidate ORDER BY c.symbol,n DESC,c.candidate LIMIT 120`;
 return rows.filter(x=>SYMBOLS.has(x.symbol)).map(x=>({symbol:x.symbol,candidate:clean(x.candidate,100),n:num(x.n),days:num(x.days),candidate_r:num(x.candidate_r),reference_r:num(x.reference_r),delta_r:num(x.delta_r)}));
}
function intelligenceView(radar,meta,comparisons,broker,gateway){
 const momentum=(radar?.markets||[]).filter(x=>SYMBOLS.has(x.symbol)&&x.status==="RESEARCH_READY"&&Number.isFinite(x.momentum_z))
  .sort((a,b)=>Math.abs(b.momentum_z)-Math.abs(a.momentum_z)||a.symbol.localeCompare(b.symbol));
 const memory=[...(gateway?.memory||[]),...(broker?.memory||[])];
 const specialists=(meta?.dna||[]).filter(x=>SYMBOLS.has(x.symbol)).map(x=>({
  ...x,strategies:(meta.strategies||[]).filter(y=>y.symbol===x.symbol).length
 }));
 return {execution_enabled:false,momentum,specialists,
  champion_challenger:{reference:RESEARCH_REFERENCE,status:comparisons===null?"DATA_UNAVAILABLE":comparisons.length?"PAIRED_RESEARCH_ONLY":"NO_MATCHED_TRIALS",
   rows:comparisons||[],promotion_enabled:false},
  failure_memory:{status:!broker&&!gateway?"DATA_UNAVAILABLE":memory.length?"BROKER_OUTCOMES_RECORDED":"NO_VERIFIED_BOT_FILLS",rows:memory}
 };
}
async function handler(req,res){
 if(req.method!=="GET")return send(res,405,{ok:false,error:"READ_ONLY"});
 if(!allowed(req,process.env))return send(res,403,{ok:false,error:"PRIVATE_SSO_REQUIRED"});
 const symbol=req.query?.symbol||"XAUUSD",tf=req.query?.tf||"M15";
 if(!SYMBOLS.has(symbol)||!["M5","M15","H1"].includes(tf))return send(res,400,{ok:false,error:"INVALID_MARKET"});
 try{
 const sql=neon(process.env.DATABASE_URL);
 const a=await sql`SELECT c.account_id,c.mode,c.status,c.observed_at,m.server AS pinned_server FROM sentinel_cloud_trader_cycles c JOIN sentinel_stream.meta_account_binding m ON m.id=1 AND m.server='MetaQuotes-Demo' AND c.account_id=m.provider_id ORDER BY c.observed_at DESC LIMIT 1`;
 if(!demoContext(a))return send(res,409,{ok:false,error:"DEMO_CONTEXT_UNAVAILABLE"});
 const id=a[0].account_id;
 const [rows,counts,shadow,history,papers,bars,learn]=await Promise.all([
 sql`SELECT candidate_id,symbol,timeframe,family,status,spec,metrics,created_at,last_evaluated_at,reward_points,evaluated_cycles FROM sentinel_autonomy_candidates WHERE account_id=${id} ORDER BY created_at DESC,candidate_id LIMIT 500`,
 sql`SELECT status,count(*)::int AS n FROM sentinel_autonomy_candidates WHERE account_id=${id} GROUP BY status ORDER BY status`,
 sql`SELECT observed_at,status,observations FROM sentinel_v3_shadow_cycles WHERE observations->0->>'account_scope'=${id} AND execution_enabled=false ORDER BY observed_at DESC LIMIT 1`,
 sql`SELECT observed_at,status,observations->0->'market_radar' AS radar FROM sentinel_v3_shadow_cycles WHERE observed_at>now()-interval '12 hours' AND observations->0->>'account_scope'=${id} AND execution_enabled=false AND observations->0->'market_radar' IS NOT NULL ORDER BY observed_at DESC LIMIT 150`,
 sql`SELECT title,topic,published_year,doi,last_seen_at FROM sentinel_autonomy_papers ORDER BY last_seen_at DESC LIMIT 24`,
 sql`SELECT bar_time,open,high,low,close FROM sentinel_brain_candles WHERE account_id=${id} AND symbol=${symbol} AND timeframe=${tf} AND bar_time+CASE WHEN ${tf}='H1' THEN interval '1 hour' WHEN ${tf}='M5' THEN interval '5 minutes' ELSE interval '15 minutes' END<=now() ORDER BY bar_time DESC LIMIT 96`,
 sql`SELECT symbol,timeframe,candle_count,generated_at,reward_points FROM sentinel_autonomy_broker_hypotheses WHERE account_id=${id} ORDER BY generated_at DESC LIMIT 24`
 ]);
 const s=shadow[0],obs=Array.isArray(s?.observations)?s.observations:[],r=radar(obs[0]?.market_radar);
 const seen=new Map();for(const h of history){const rr=radar(h.radar);for(const m of rr?.markets||[]){if(!seen.has(m.symbol))seen.set(m.symbol,{...m,observed_at:stamp(h.observed_at)})}}
 const rec=obs[0]?.broker_reconciliation;
 const evidence=rec?{status:clean(rec.status,80),positions:num(rec.positions),closed:num(rec.confirmed_closed),matched:num(rec.matching_fill_amounts),pending:num(rec.pending_orders),mismatches:num(rec.fill_mismatches),unknown:num(rec.unknown)}:null;
 const now=Date.now();
 const aligned=r?await sql`SELECT symbol,symbol AS native_symbol,bar_time,close FROM sentinel_brain_candles WHERE account_id=${id} AND symbol IN ('XAUUSD','BTCUSD','NAS100','EURUSD') AND timeframe='H1' AND bar_time>=now()-interval '8 days' AND bar_time+interval '1 hour'<=now() UNION ALL SELECT symbol,native_symbol,bar_time,close FROM sentinel_nexus_market_candles WHERE account_id=${id} AND timeframe='H1' AND bar_time>=now()-interval '8 days' AND bar_time+interval '1 hour'<=now()`:[]; 
 const pooled=pooledEvidence(aligned,r?.universe||[],now);
 if(r){r.links=pooled.links;r.window_hours=pooled.window_hours;r.pooled_at=pooled.as_of}
 const quoteRows=obs.filter(x=>x.tf==="M1").map(x=>({symbol:clean(x.symbol,24),verified:x.quote_timestamp_verified===true,source_at:stamp(x.stream_source_at),reason:clean(x.rest_quote_status,70),stream_status:clean(x.stream_status,80),diagnostic:x.stream_diagnostics?{frames:num(x.stream_diagnostics.frames),valid:num(x.stream_diagnostics.valid),stale:num(x.stream_diagnostics.stale),invalid:num(x.stream_diagnostics.invalid),broker_clock:num(x.stream_diagnostics.broker_clock),reasons:Object.fromEntries(Object.entries(x.stream_diagnostics.reasons||{}).filter(([k,v])=>/^[A-Z_]{1,60}$/.test(k)&&typeof v==="number"&&Number.isFinite(v)).slice(0,20))}:null,transport:x.stream_transport?{opened:x.stream_transport.opened===true,subscribed:x.stream_transport.subscribed===true,messages:num(x.stream_transport.messages),unmatched:num(x.stream_transport.unmatched),malformed:num(x.stream_transport.malformed),rejected:num(x.stream_transport.rejected)}:null,bid:x.quote_timestamp_verified===true?num(x.sample_bid):null,ask:x.quote_timestamp_verified===true?num(x.sample_ask):null}));
 const lifecycle=lifecycleReadiness(evidence,a[0].observed_at,now,quoteRows);
 const v=obs[0]?.v11_position_evidence;
 const v11=v&&v.version==="SENTINEL_V11"?{version:v.version,mode:"SHADOW_EVIDENCE",status:clean(v.status,64),execution_enabled:false,cutover_authorized:false,reasons:(Array.isArray(v.reasons)?v.reasons:[]).slice(0,20).map(x=>clean(x,90)),positions:(Array.isArray(v.positions)?v.positions:[]).slice(0,20).map(p=>({symbol:clean(p.symbol,24),side:clean(p.side,12),opened_at:stamp(p.opened_at),age_minutes:num(p.age_minutes),entry:num(p.entry),sl:num(p.sl),tp:num(p.tp),volume:num(p.volume),original_sl:num(p.original_sl),initial_volume:num(p.initial_volume),gross_r:num(p.gross_r),open_profit:num(p.booked_open_profit),original_risk_verified:p.original_risk_verified===true,clock_verified:p.clock_verified===true,spec_verified:p.spec_verified===true,reasons:(Array.isArray(p.reasons)?p.reasons:[]).slice(0,20).map(x=>clean(x,90)),proposal:null})),read_status:{deals:clean(v.read_status?.deals,60),specs:clean(v.read_status?.specs,60)}}:null;
 const sm=obs[0]?.smart_market;
 const smart=sm&&sm.version==="V11_SMART_MARKET"?{version:sm.version,mode:"SHADOW_ONLY",execution_enabled:false,status:clean(sm.status,64),as_of:stamp(sm.as_of),universe:(Array.isArray(sm.universe)?sm.universe:[]).filter(s=>SYMBOLS.has(s)).slice(0,20),selected:(Array.isArray(sm.selected)?sm.selected:[]).filter(s=>SYMBOLS.has(s)).slice(0,4),winner:SYMBOLS.has(sm.winner)?sm.winner:null,rows:(Array.isArray(sm.rows)?sm.rows:[]).slice(0,4).filter(x=>SYMBOLS.has(x.symbol)).map(x=>({symbol:x.symbol,status:clean(x.status,64),score:num(x.score),side:clean(x.side,12),family:clean(x.family,64),bar_at:stamp(x.bar_at),quote_at:stamp(x.quote_at),historical_trades:num(x.historical_trades),history_supported:x.history_supported===true,spread_to_stop:num(x.spread_to_stop),components:{signal:num(x.components?.signal),momentum:num(x.components?.momentum),friction:num(x.components?.friction),history:num(x.components?.history),exposure:num(x.components?.exposure)},execution_enabled:false}))}:null;
 const native=r?.universe?.find(x=>x.symbol===symbol)?.native;
 const extra=typeof native==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(native)&&tf==="H1"?await sql`SELECT bar_time,open,high,low,close FROM sentinel_nexus_market_candles WHERE account_id=${id} AND symbol=${symbol} AND native_symbol=${native} AND timeframe=${tf} AND bar_time+interval '1 hour'<=now() ORDER BY bar_time DESC LIMIT 96`:null;
 const verified=await sql`SELECT bar_time,open,high,low,close FROM sentinel_gateway_v2.dashboard_bars WHERE symbol=${symbol} AND timeframe=${tf} ORDER BY bar_time DESC LIMIT 96`.catch(()=>[]);
 const selected=verified.length?verified:extra===null?bars:extra;
 const chartSource=verified.length?"SCOPED_SESSION_HISTORY":extra===null?"BRAIN_CANDLES":"BROKER_MARKET_CACHE";
 const data=selected.slice().reverse().map(b=>({at:stamp(b.bar_time),o:num(b.open),h:num(b.high),l:num(b.low),c:num(b.close)})).filter(b=>b.at&&[b.o,b.h,b.l,b.c].every(v=>v!==null&&v>0)&&b.h>=Math.max(b.o,b.c)&&b.l<=Math.min(b.o,b.c));
 const [minute_research,meta,gateway,broker,comparisons,research_ops,readiness,journal,halt]=await Promise.all([
  researchView(sql),loadMeta(sql).catch(()=>null),loadGateway(sql).catch(()=>null),
  loadBroker(sql,id).catch(()=>null),loadComparisons(sql).catch(()=>null),researchOperations(sql).catch(()=>null),
  sql`SELECT enabled,daily_loss_pct,max_trades,peak_equity,cutover_ready,account_approved,risk_pct,utc_equity_verified,
    current_calendar_revisions,cost_policies,strategy_approvals FROM sentinel_gateway_v2.dashboard_readiness`.then(rows=>rows[0]??null).catch(()=>null),
  sql`SELECT event_at,symbol,strategy,status,mode,source FROM sentinel_gateway_v2.dashboard_journal ORDER BY event_at DESC LIMIT 50`.catch(()=>[]),
  sql`SELECT emergency_halt FROM sentinel_gateway_v2.dashboard_halt`.then(rows=>rows[0]?.emergency_halt??null).catch(()=>null)
 ]);
 const intelligence=intelligenceView(r,meta,comparisons,broker,gateway);

 return send(res,200,{ok:true,minute_research,meta_v151:meta,broker,gateway,intelligence,research_ops,readiness,emergency_halt:halt,
  journal:journal.map(x=>({at:stamp(x.event_at),symbol:clean(x.symbol,24),strategy:clean(x.strategy,100),status:code(x.status),mode:code(x.mode),source:code(x.source)})),as_of:new Date().toISOString(),trader_at:stamp(a[0].observed_at),shadow_at:stamp(s?.observed_at),shadow_status:clean(s?.status),scope:"DEMO_READ_ONLY",execution_enabled:false,candidates:rows.map(candidate),counts:counts.map(x=>({status:clean(x.status,64),n:num(x.n)})),truncated:counts.reduce((sum,x)=>sum+Number(x.n),0)>rows.length,radar:r,market_memory:pooled.markets.map(m=>({...m,observed_at:seen.get(m.symbol)?.observed_at||null})),reconciliation:evidence,lifecycle,v11,smart_market:smart,versions:{target:"V11",native:"V11_OFFLINE_TESTED",cloud_lifecycle:v11?"V11_SHADOW_EVIDENCE":"PENDING_V11_SHADOW_CYCLE",execution:"GATEWAY_V2_DRY_RUN_ONLY",interface:"NEXUS"},quotes:quoteRows,cache:obs[0]?.market_cache?{status:clean(obs[0].market_cache.status,60),received:num(obs[0].market_cache.received),inserted:num(obs[0].market_cache.inserted)}:null,papers:papers.map(x=>({title:clean(x.title,240),topic:clean(x.topic,60),year:num(x.published_year),doi:/^10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]{3,190}$/i.test(x.doi||"")?x.doi:null,at:stamp(x.last_seen_at)})),learnings:learn.map(x=>({symbol:clean(x.symbol,24),tf:clean(x.timeframe,8),bars:num(x.candle_count),reward:num(x.reward_points),at:stamp(x.generated_at)})),chart:{symbol,tf,source:chartSource,bars:data}});
 }catch(_){return send(res,503,{ok:false,error:"NEXUS_DATA_UNAVAILABLE"})}
}
module.exports=handler;module.exports._test={allowed,candidate,radar,num,clean,labView,demoContext,metaSnapshot,intelligenceView,loadGateway,loadBroker,researchCycle};
