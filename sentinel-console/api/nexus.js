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
function demoContext(a){return a.length===1&&a[0].pinned_server==="MetaQuotes-Demo"&&["SHADOW_ONLY","UNVERIFIED_DEMO_TRIAL","DEMO_EXECUTION","VERIFIED_DEMO"].includes(a[0].mode);}
function metaSnapshot(summary,totals,marketRows,dnaRows,paperRows,cfRows,approval,now=Date.now()){
 const s=summary?.payload||{},t=totals||{},a=approval||{},at=stamp(summary?.observed_at),status=clean(s.v151?.status,70);
 const strategies=(Array.isArray(s.strategies)?s.strategies:[]).slice(0,200).map(x=>({symbol:clean(x.symbol,24),id:clean(x.candidate,100),family:clean(x.spec?.family,50),exit:clean(x.spec?.exit,30),stage:clean(x.stage,70),trades:num(x.n),days:num(x.days),expectancy_r:num(x.expectancy_stress_r),profit_factor:num(x.profit_factor_stress),drawdown_r:num(x.drawdown_r),execution_enabled:false}));
 return {version:"V15.1",as_of:at,stale:!at||now-Date.parse(at)>600000,status:status||"AWAITING_EVIDENCE",paper_status:clean(s.paper?.status,80),risk_pct:num(a.risk_pct),demo_approved:a.approved===true&&Date.parse(a.expires_at)>now,broker_execution_enabled:false,observations:num(t.observations),trials:num(t.trials),cf_resolved:num(t.cf_resolved),forecasts:num(t.forecasts),correct:num(t.correct),paper_closed:num(t.paper_closed),paper_net_proxy:num(t.paper_net_proxy),dna_ready:num(s.v151?.dna_ready),dna_stale:num(s.v151?.dna_stale),dna_warmup:num(s.v151?.dna_warmup),markets:marketRows.map(x=>({symbol:clean(x.symbol,24),bars:num(x.n),at:stamp(x.last)})),dna:dnaRows.map(x=>({symbol:clean(x.symbol,24),status:clean(x.payload?.status,70),bars:num(x.payload?.bars),at:stamp(x.payload?.latest_closed),persistence:num(x.payload?.persistence),efficiency:num(x.payload?.efficiency),breakout:num(x.payload?.trueBreakoutRate)})),strategies,cf:cfRows.map(x=>({symbol:clean(x.symbol,24),candidate:clean(x.candidate,100),at:stamp(x.observed_at),status:clean(x.status,40),attribution:clean(x.payload?.attribution,70)})),paper:paperRows.map(x=>({symbol:clean(x.symbol,24),status:clean(x.status,40),at:stamp(x.issued_at),entry_at:stamp(x.entry_at),exit_at:stamp(x.outcome?.exit_at),side:x.plan?.side===1?"BUY":x.plan?.side===-1?"SELL":null,volume:num(x.plan?.volume),risk_eur:num(x.plan?.risk_budget_eur),stop:num(x.plan?.stop),target:num(x.plan?.target),entry:num(x.outcome?.entry_price),exit:num(x.outcome?.exit_price),net_proxy:num(x.outcome?.net_eur_proxy),reason:clean(x.outcome?.reason,80),source:"SIMULATED_PAPER_ONLY"}))};
}
async function loadMeta(sql){
 const [s,t,m,d,p,c,a]=await Promise.all([
 sql`SELECT observed_at,payload FROM sentinel_stream.meta_lab_summary WHERE id=1`,
 sql`SELECT (SELECT count(*) FROM sentinel_stream.meta_m1_observations) AS observations,(SELECT count(*) FROM sentinel_stream.meta_lab_trials WHERE status='RESOLVED') AS trials,(SELECT count(*) FROM sentinel_stream.meta_v151_cf WHERE status='RESOLVED') AS cf_resolved,(SELECT count(*) FROM sentinel_stream.meta_forecasts WHERE status='RESOLVED') AS forecasts,(SELECT count(*) FROM sentinel_stream.meta_forecasts WHERE status='RESOLVED' AND ((payload->>'p')::numeric>=0.5)=((outcome->>'y')::int=1)) AS correct,(SELECT count(*) FROM sentinel_stream.meta_paper_positions WHERE status='CLOSED') AS paper_closed,(SELECT sum((outcome->>'net_eur_proxy')::numeric) FROM sentinel_stream.meta_paper_positions WHERE status='CLOSED') AS paper_net_proxy`,
 sql`SELECT symbol,count(*) AS n,max(minute) AS last FROM sentinel_stream.meta_m1_observations GROUP BY symbol ORDER BY symbol LIMIT 30`,
 sql`SELECT symbol,payload FROM sentinel_stream.meta_v151_dna WHERE slot=(SELECT max(slot) FROM sentinel_stream.meta_v151_dna) ORDER BY symbol LIMIT 30`,
 sql`SELECT symbol,status,issued_at,entry_at,plan,outcome FROM sentinel_stream.meta_paper_positions ORDER BY issued_at DESC LIMIT 50`,
 sql`SELECT symbol,candidate,status,payload,observed_at FROM sentinel_stream.meta_v151_cf ORDER BY observed_at DESC LIMIT 24`,
 sql`SELECT a.approved,a.risk_pct,a.expires_at FROM sentinel_stream.meta_demo_execution_approval a JOIN sentinel_stream.meta_account_binding b ON b.id=a.binding_id AND b.provider_id=a.provider_id AND b.server=a.expected_server WHERE b.id=1 AND b.server='MetaQuotes-Demo'`
 ]);
 return metaSnapshot(s[0],t[0],m,d,p,c,a[0]);
}
async function handler(req,res){
 if(req.method!=="GET")return send(res,405,{ok:false,error:"READ_ONLY"});
 if(!allowed(req,process.env))return send(res,403,{ok:false,error:"PRIVATE_SSO_REQUIRED"});
 const symbol=req.query?.symbol||"XAUUSD",tf=req.query?.tf||"M15";
 if(!SYMBOLS.has(symbol)||!["M15","H1"].includes(tf))return send(res,400,{ok:false,error:"INVALID_MARKET"});
 try{
 const sql=neon(process.env.DATABASE_URL);
 const a=await sql`SELECT c.account_id,c.mode,c.status,c.observed_at,m.server AS pinned_server FROM sentinel_cloud_trader_cycles c JOIN sentinel_stream.meta_account_binding m ON m.id=1 AND m.server='MetaQuotes-Demo' AND c.account_id=m.provider_id ORDER BY c.observed_at DESC LIMIT 1`;
 if(!demoContext(a))return send(res,409,{ok:false,error:"DEMO_CONTEXT_UNAVAILABLE"});
 const id=a[0].account_id;
 const meta=await loadMeta(sql).catch(()=>({version:"V15.1",status:"DATA_UNAVAILABLE",broker_execution_enabled:false}));
 const [rows,counts,shadow,history,papers,bars,learn]=await Promise.all([
 sql`SELECT candidate_id,symbol,timeframe,family,status,spec,metrics,created_at,last_evaluated_at,reward_points,evaluated_cycles FROM sentinel_autonomy_candidates WHERE account_id=${id} ORDER BY created_at DESC,candidate_id LIMIT 500`,
 sql`SELECT status,count(*)::int AS n FROM sentinel_autonomy_candidates WHERE account_id=${id} GROUP BY status ORDER BY status`,
 sql`SELECT observed_at,status,observations FROM sentinel_v3_shadow_cycles WHERE observations->0->>'account_scope'=${id} AND execution_enabled=false ORDER BY observed_at DESC LIMIT 1`,
 sql`SELECT observed_at,status,observations->0->'market_radar' AS radar FROM sentinel_v3_shadow_cycles WHERE observed_at>now()-interval '12 hours' AND observations->0->>'account_scope'=${id} AND execution_enabled=false AND observations->0->'market_radar' IS NOT NULL ORDER BY observed_at DESC LIMIT 150`,
 sql`SELECT title,topic,published_year,doi,last_seen_at FROM sentinel_autonomy_papers ORDER BY last_seen_at DESC LIMIT 24`,
 sql`SELECT bar_time,open,high,low,close FROM sentinel_brain_candles WHERE account_id=${id} AND symbol=${symbol} AND timeframe=${tf} AND bar_time+CASE WHEN ${tf}='H1' THEN interval '1 hour' ELSE interval '15 minutes' END<=now() ORDER BY bar_time DESC LIMIT 96`,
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
 const selected=extra===null?bars:extra;
 const chartSource=extra===null?"BRAIN_CANDLES":"BROKER_MARKET_CACHE";
 const data=selected.slice().reverse().map(b=>({at:stamp(b.bar_time),o:num(b.open),h:num(b.high),l:num(b.low),c:num(b.close)})).filter(b=>b.at&&[b.o,b.h,b.l,b.c].every(v=>v!==null&&v>0)&&b.h>=Math.max(b.o,b.c)&&b.l<=Math.min(b.o,b.c));
 return send(res,200,{ok:true,as_of:new Date().toISOString(),trader_at:stamp(a[0].observed_at),shadow_at:stamp(s?.observed_at),shadow_status:clean(s?.status),scope:"DEMO_READ_ONLY",meta_v151:meta,execution_enabled:false,candidates:rows.map(candidate),counts:counts.map(x=>({status:clean(x.status,64),n:num(x.n)})),truncated:counts.reduce((sum,x)=>sum+Number(x.n),0)>rows.length,radar:r,market_memory:pooled.markets.map(m=>({...m,observed_at:seen.get(m.symbol)?.observed_at||null})),reconciliation:evidence,lifecycle,v11,smart_market:smart,versions:{target:"V11",native:"V11_OFFLINE_TESTED",cloud_lifecycle:v11?"V11_SHADOW_EVIDENCE":"PENDING_V11_SHADOW_CYCLE",execution:"INCUMBENT_DEMO_UNVERIFIED_TRIAL",interface:"NEXUS"},quotes:quoteRows,cache:obs[0]?.market_cache?{status:clean(obs[0].market_cache.status,60),received:num(obs[0].market_cache.received),inserted:num(obs[0].market_cache.inserted)}:null,papers:papers.map(x=>({title:clean(x.title,240),topic:clean(x.topic,60),year:num(x.published_year),doi:/^10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]{3,190}$/i.test(x.doi||"")?x.doi:null,at:stamp(x.last_seen_at)})),learnings:learn.map(x=>({symbol:clean(x.symbol,24),tf:clean(x.timeframe,8),bars:num(x.candle_count),reward:num(x.reward_points),at:stamp(x.generated_at)})),chart:{symbol,tf,source:chartSource,bars:data}});
 }catch(_){return send(res,503,{ok:false,error:"NEXUS_DATA_UNAVAILABLE"})}
}
module.exports=handler;module.exports._test={allowed,candidate,radar,num,clean,demoContext,metaSnapshot};
