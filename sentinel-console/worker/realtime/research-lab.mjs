import {MIN,barsFrom,returns,correlation,generateSpecs,specId,candidate,outcome,score,forecastScore,forecastOutcome} from "./research-core.mjs";
import {coinbase,economic,ecb,fedNews,eventResponse} from "./public-context.mjs";
const iso=t=>new Date(t).toISOString(), obj=v=>typeof v==="string"?JSON.parse(v):v;
async function sql(q,params=[]){
 const conn=process.env.STREAM_DATABASE_URL,u=new URL(conn);
 if(!u.hostname.endsWith(".neon.tech")||decodeURIComponent(u.username)!=="sentinel_stream_worker")throw Error("ISOLATED_ROLE_REQUIRED");
 const r=await fetch("https://"+u.hostname+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":conn,"Neon-Raw-Text-Output":"false","Neon-Array-Mode":"false"},body:JSON.stringify({query:q,params}),redirect:"error",signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error("DB_UNAVAILABLE");const j=await r.json();if(!Array.isArray(j.rows))throw Error("DB_INVALID");return j.rows;
}
async function run(slot){
 const slotIso=iso(slot),now=Date.now();
 if(!(await sql("INSERT INTO sentinel_stream.lab_cycles(slot,status) VALUES($1,'RUNNING') ON CONFLICT DO NOTHING RETURNING slot",[slotIso])).length)return {status:"DUPLICATE",execution_enabled:false};
 let report={status:"BLOCKED",execution_enabled:false};
 try{
  // Restrict data to confirmed closed M1 bars. Bounded query window includes pending outcomes.
  const [raw,forecasts,trials,prior]=await Promise.all([
   sql("SELECT symbol,minute,payload FROM sentinel_stream.m1_observations WHERE minute>=$1 AND minute<$2 ORDER BY minute,symbol LIMIT 7000",[iso(slot-360*MIN),slotIso]),
   sql("SELECT symbol,issued,payload FROM sentinel_stream.lab_forecasts WHERE status='PENDING' ORDER BY issued LIMIT 500"),
   sql("SELECT symbol,candidate,issued,payload FROM sentinel_stream.lab_trials WHERE status='PENDING' ORDER BY issued LIMIT 1000"),
   sql("SELECT payload FROM sentinel_stream.lab_summary WHERE id=1")]);
  const bars=barsFrom(raw,slot);
  const forecastUpdates=forecasts.map(x=>({symbol:x.symbol,issued:x.issued,outcome:forecastOutcome(obj(x.payload),bars.get(x.symbol)||[],slot)})).filter(x=>x.outcome.status!=="PENDING");
  const trialUpdates=trials.map(x=>({symbol:x.symbol,candidate:x.candidate,issued:x.issued,outcome:outcome(obj(x.payload),bars.get(x.symbol)||[],slot)})).filter(x=>x.outcome.status!=="PENDING");
  if(forecastUpdates.length)await sql("UPDATE sentinel_stream.lab_forecasts t SET status=x.outcome->>'status',outcome=x.outcome FROM jsonb_to_recordset($1::jsonb) AS x(symbol text,issued timestamptz,outcome jsonb) WHERE t.symbol=x.symbol AND t.issued=x.issued AND t.status='PENDING'",[JSON.stringify(forecastUpdates)]);
  if(trialUpdates.length)await sql("UPDATE sentinel_stream.lab_trials t SET status=x.outcome->>'status',outcome=x.outcome FROM jsonb_to_recordset($1::jsonb) AS x(symbol text,candidate text,issued timestamptz,outcome jsonb) WHERE t.symbol=x.symbol AND t.candidate=x.candidate AND t.issued=x.issued AND t.status='PENDING'",[JSON.stringify(trialUpdates)]);
  const previous=obj(prior[0]?.payload)||{};
  const readyParents=(previous.strategies||[]).filter(x=>x.stage==="REVIEW_REQUIRED_COSTS_UNVERIFIED").slice(0,2).map(x=>x.spec);
  const retired=new Set((previous.strategies||[]).filter(x=>x.stage==="RETIRED_RESEARCH").map(x=>x.symbol+"|"+x.candidate));
  const specs=generateSpecs(readyParents),newForecasts=[],newTrials=[];
  // Actual issue time precedes target bar start; late jobs don't claim forward forecasts.
  if(now<slot+MIN){
   for(const [symbol,series] of bars){
    const last=series.at(-1),decisionSlot=last.t+MIN;if(slot-decisionSlot<0||slot-decisionSlot>MIN)continue;
    for(const spec of specs){const id=specId(spec);if(retired.has(symbol+"|"+id))continue;
     const c=candidate(series,spec,decisionSlot);if(c){c.entry=slot+MIN;newTrials.push({symbol,candidate:id,issued:iso(now),entry_at:iso(c.entry),spec,payload:c});}}
   }
  }
  if(Date.now()>=slot+MIN){newForecasts.length=0;newTrials.length=0;}
  if(newForecasts.length)await sql("INSERT INTO sentinel_stream.lab_forecasts(symbol,issued,target,payload) SELECT symbol,issued,target,payload FROM jsonb_to_recordset($1::jsonb) AS x(symbol text,issued timestamptz,target timestamptz,payload jsonb) ON CONFLICT DO NOTHING",[JSON.stringify(newForecasts)]);
  if(newTrials.length&&Date.now()<slot+MIN)await sql("INSERT INTO sentinel_stream.lab_trials(symbol,candidate,issued,entry_at,spec,payload) SELECT symbol,candidate,issued,entry_at,spec,payload FROM jsonb_to_recordset($1::jsonb) AS x(symbol text,candidate text,issued timestamptz,entry_at timestamptz,spec jsonb,payload jsonb) WHERE now()<entry_at ON CONFLICT DO NOTHING",[JSON.stringify(newTrials)]);
  // SQL summaries avoid sending all stored outcomes back to the function.
  const [fStats,tStats]=await Promise.all([
   sql("SELECT symbol,count(*)::int AS n,count(DISTINCT (issued AT TIME ZONE 'UTC')::date)::int AS days,avg(power((payload->>'p')::double precision-(outcome->>'y')::double precision,2)) AS brier,avg((CASE WHEN ((payload->>'p')::double precision>=.5)=((outcome->>'y')::int=1) THEN 1 ELSE 0 END)::float) AS accuracy FROM sentinel_stream.lab_forecasts WHERE status='RESOLVED' AND issued>=now()-interval '30 days' GROUP BY symbol"),
   sql("WITH a AS (SELECT symbol,candidate,spec,entry_at,(outcome->>'stress_r')::float AS r FROM sentinel_stream.lab_trials WHERE status='RESOLVED' AND issued>=now()-interval '30 days'), b AS (SELECT *,sum(r) OVER(PARTITION BY symbol,candidate ORDER BY entry_at ROWS UNBOUNDED PRECEDING) AS equity FROM a), c AS (SELECT *,greatest(0,max(equity) OVER(PARTITION BY symbol,candidate ORDER BY entry_at ROWS UNBOUNDED PRECEDING))-equity AS dd FROM b) SELECT symbol,candidate,spec,count(*)::int AS n,count(DISTINCT (entry_at AT TIME ZONE 'UTC')::date)::int AS days,avg(r) AS expectancy_stress_r,sum(greatest(r,0))/nullif(sum(greatest(-r,0)),0) AS profit_factor_stress,max(dd) AS drawdown_r FROM c GROUP BY symbol,candidate,spec ORDER BY count(*) DESC LIMIT 300")]);
  const forecastsSummary=fStats.map(x=>({...x,stage:x.n>=300&&x.days>=10&&x.brier<.25?"REVIEW_REQUIRED":"COLLECTING",baseline_brier:.25,execution_enabled:false}));
  const strategies=tStats.map(x=>({...x,spec:obj(x.spec),stage:x.n>=100&&x.days>=10?(x.expectancy_stress_r>0&&x.profit_factor_stress!==null&&x.profit_factor_stress>=1.2&&x.drawdown_r<=15?"REVIEW_REQUIRED_COSTS_UNVERIFIED":"RETIRED_RESEARCH"):"COLLECTING",costs:"HYPOTHETICAL_0.10R_NOT_BROKER_COSTS",execution_enabled:false}));
  const pairs=[["XAUUSD","EURUSD"],["XAUUSD","USDJPY"],["XAUUSD","NAS100"],["NAS100","US500"],["BTCUSD","NAS100"],["XAUUSD","XAGUSD"]].map(([a,b])=>({a,b,...correlation(returns(bars.get(a)||[]),returns(bars.get(b)||[]))}));
  // Independent public market context once per 15 min, official calendar once per six hours.
  let external=previous.external||{},calendar=previous.calendar||null;
  if(!external.coinbase||new Date(slot).getUTCMinutes()%15===0){const value=await coinbase(slot,bars.get("BTCUSD")||[]);external={...external,coinbase:{...value,observed_at:slotIso}};await sql("INSERT INTO sentinel_stream.external_context(provider,observed_at,payload) VALUES('COINBASE_SPOT',$1,$2::jsonb) ON CONFLICT DO NOTHING",[slotIso,JSON.stringify(value)]);}
  if(!calendar||slot-Date.parse(calendar.observed_at)>=6*3600000){calendar={...(await economic(slot)),observed_at:slotIso};await sql("INSERT INTO sentinel_stream.external_context(provider,observed_at,payload) VALUES('BLS_FED_CALENDAR',$1,$2::jsonb) ON CONFLICT DO NOTHING",[slotIso,JSON.stringify(calendar)]);}
  if(!external.ecb||slot-Date.parse(external.ecb.observed_at)>=6*3600000){const value=await ecb(slot);external={...external,ecb:{...value,observed_at:slotIso}};await sql("INSERT INTO sentinel_stream.external_context(provider,observed_at,payload) VALUES('ECB_DAILY',$1,$2::jsonb) ON CONFLICT DO NOTHING",[slotIso,JSON.stringify(value)]);}
  if(!external.fed||slot-Date.parse(external.fed.observed_at)>=15*MIN){const value=await fedNews(slot);external={...external,fed:{...value,observed_at:slotIso}};await sql("INSERT INTO sentinel_stream.external_context(provider,observed_at,payload) VALUES('FED_RSS',$1,$2::jsonb) ON CONFLICT DO NOTHING",[slotIso,JSON.stringify(value)]);}
  const events=(calendar?.events||[]).filter(e=>e.at&&Date.parse(e.at)>=slot-30*MIN&&Date.parse(e.at)<=slot+7*86400000);
  const event_studies=(calendar?.events||[]).filter(e=>e.at&&Date.parse(e.at)<=slot-15*MIN&&Date.parse(e.at)>=slot-360*MIN).flatMap(e=>["XAUUSD","NAS100","EURUSD"].map(symbol=>({symbol,title:e.title,at:e.at,...eventResponse(e,bars.get(symbol)||[],slot)})));
  // Match a broker's recorded signal only to forecasts actually issued before it.
  // Never backfill agreement or change the incumbent order path.
  const decisions=await sql("SELECT d.symbol,d.side,d.family,d.timeframe,d.decision_status,d.observed_at,f.issued,(f.payload->>'p')::double precision AS probability,f.status AS forecast_status FROM sentinel_stream.demo_decision_evidence d JOIN LATERAL (SELECT issued,payload,status FROM sentinel_stream.lab_forecasts WHERE symbol=d.symbol AND issued<=d.observed_at AND target+interval '1 minute'>d.observed_at ORDER BY issued DESC LIMIT 1) f ON true WHERE d.observed_at>=now()-interval '7 days' ORDER BY d.observed_at DESC LIMIT 100").catch(()=>[]);
  const decision_matches=decisions.map(x=>({...x,alignment:Number(x.probability)===.5?"NEUTRAL":((Number(x.probability)>.5)===(x.side==="LONG")?"AGREES":"DISAGREES"),execution_enabled:false}));
  const decision_research=forecastsSummary.map(x=>({symbol:x.symbol,status:x.stage==="REVIEW_REQUIRED"?"REVIEW_REQUIRED_NO_AUTOMATIC_EXECUTION":"NOT_ENOUGH_FORWARD_EVIDENCE",samples:x.n,brier:x.brier,execution_enabled:false}));
  report={status:"RESEARCH_ACTIVE",as_of:slotIso,markets:bars.size,generated_specs:specs.length,new_forecasts:newForecasts.length,new_trials:newTrials.length,evaluated_forecasts:forecastUpdates.length,evaluated_trials:trialUpdates.length,forecasts:forecastsSummary,strategies,correlations:pairs,external,calendar,event_studies,decision_research,decision_matches,upcoming_events:events,news_window:events.some(e=>Math.abs(Date.parse(e.at)-slot)<=30*MIN),execution_enabled:false,orders_sent:0};
  await sql("INSERT INTO sentinel_stream.lab_summary(id,observed_at,payload) VALUES(1,$1,$2::jsonb) ON CONFLICT(id) DO UPDATE SET observed_at=EXCLUDED.observed_at,payload=EXCLUDED.payload WHERE sentinel_stream.lab_summary.observed_at<EXCLUDED.observed_at",[slotIso,JSON.stringify(report)]);
  if(new Date(slot).getUTCMinutes()===0){await sql("DELETE FROM sentinel_stream.lab_cycles WHERE slot<now()-interval '7 days'").catch(()=>[]);await sql("DELETE FROM sentinel_stream.external_context WHERE observed_at<now()-interval '7 days'").catch(()=>[]);await sql("DELETE FROM sentinel_stream.lab_forecasts WHERE issued<now()-interval '30 days'").catch(()=>[]);await sql("DELETE FROM sentinel_stream.lab_trials WHERE issued<now()-interval '30 days'").catch(()=>[]);}
 }catch(_){report={status:"RESEARCH_BLOCKED",execution_enabled:false,orders_sent:0};}
 await sql("UPDATE sentinel_stream.lab_cycles SET status=$2,payload=$3::jsonb,finished_at=now() WHERE slot=$1",[slotIso,report.status,JSON.stringify({status:report.status,markets:report.markets,new_forecasts:report.new_forecasts,new_trials:report.new_trials,evaluated_trials:report.evaluated_trials,execution_enabled:false})]);
 return report;
}
export default {async fetch(req){
 const marker=req.headers.get("x-neon-trigger-invocation-id");if(req.method!=="POST"||!marker)return new Response("Not authorized",{status:401});
 let b;try{b=await req.json()}catch(_){return new Response("Bad request",{status:400})}
 const slot=Date.parse(b?.data?.scheduled_at);
 if(b?.version!==1||b?.invocation_id!==marker||b?.trigger?.name!=="sentinel-research-lab"||b?.trigger?.type!=="schedule"||!Number.isSafeInteger(slot)||slot%MIN||Date.now()-slot<0||Date.now()-slot>45000)return new Response("Not authorized",{status:401});
 try{const r=await run(slot);console.log(JSON.stringify({event:"SENTINEL_RESEARCH_LAB",status:r.status,markets:r.markets,new_forecasts:r.new_forecasts,new_trials:r.new_trials,evaluated_trials:r.evaluated_trials,execution_enabled:false}));return Response.json({status:r.status,execution_enabled:false});}catch(_){return Response.json({status:"ERROR",execution_enabled:false},{status:503});}
}};
