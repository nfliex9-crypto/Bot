"use strict";
const TF={"M5":300000,"M15":900000},HOLD={"M5":12,"M15":8};
function forwardOutcome(trial,bars,now,quotes=[]){
 const p=TF[trial?.timeframe],hold=HOLD[trial?.timeframe],entryTime=Date.parse(trial?.entry_at),dist=Number(trial?.distance),reward=Number(trial?.reward_r),side=Number(trial?.side);
 if(!p||!Number.isSafeInteger(entryTime)||entryTime%p!==0||!Number.isSafeInteger(now)||!(dist>0)||!Number.isFinite(dist)||!(reward>0)||!Number.isFinite(reward)||![1,-1].includes(side)||!Array.isArray(bars))return {status:"INVALID_EVIDENCE"};
 const by=new Map();let last=-Infinity;
 for(const b of bars){if(!Number.isSafeInteger(b?.time)||b.time%p!==0||b.time+p>now||b.time<=last||![b.open,b.high,b.low,b.close].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>0)||b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close))return {status:"INVALID_EVIDENCE"};by.set(b.time,b);last=b.time}
 if(now<entryTime+p)return {status:"PENDING"};
 const first=by.get(entryTime);
 if(!first)return {status:last>=entryTime?"GAP_UNRESOLVED":"PENDING"};
 const stop=first.open-side*dist,target=first.open+side*reward*dist;
 if(stop<=0||target<=0)return {status:"INVALID_EVIDENCE"};
 const prior=time=>{for(let i=quotes.length-1;i>=0;i--){const q=quotes[i];if(q.time<=time)return time-q.time<=p&&Number.isFinite(q.spread)&&q.spread>0?q.spread:null}return null};
 for(let i=0;i<hold;i++){
  const t=entryTime+i*p,b=by.get(t);if(!b)return {status:last>=t?"GAP_UNRESOLVED":"PENDING"};
  const sh=side===1?b.low<=stop:b.high>=stop,th=side===1?b.high>=target:b.low<=target;
  if(sh||th||i===hold-1){
   const exit=sh?(side===1?Math.min(stop,b.open):Math.max(stop,b.open)):th?target:b.close,gross=side*(exit-first.open)/dist,es=prior(entryTime),xs=prior(t);
   return {status:"RESOLVED",entry:first.open,exit,exit_at:new Date(t+p).toISOString(),gross_r:gross,spread_stress_r:es===null||xs===null?null:gross-1.5*(es+xs)/(2*dist),reason:sh?"STOP_FIRST":th?"TARGET":"TIME",ambiguous:sh&&th,costs:"SPREAD_PROXY_ONLY_COMMISSION_SLIPPAGE_UNVERIFIED",execution_enabled:false};
  }
 }
 return {status:"PENDING"};
}

function forwardStart(signal,tf,now){
 const p=TF[tf];
 if(!p||!signal||!["trend_pullback","donchian_breakout","range_sweep_reclaim"].includes(signal.family)||![-1,1].includes(signal.side)||!Number.isSafeInteger(now)||!Number.isSafeInteger(signal.bar_time)||signal.bar_time%p!==0||now<signal.bar_time+p||now-signal.bar_time-p>p||!Number.isFinite(signal.atr)||!Number.isFinite(signal.stop_atr)||!(signal.atr*signal.stop_atr>0)||!Number.isFinite(signal.reward_r)||signal.reward_r<=0)return null;
 return {signal_bar:new Date(signal.bar_time).toISOString(),entry_at:new Date((Math.floor(now/p)+1)*p).toISOString(),side:signal.side,distance:signal.atr*signal.stop_atr,reward_r:signal.reward_r,family:signal.family};
}

const market=require("./market-v3.js");
async function collectResearch(sql,accountId,symbol,histories,now){
 const summary={stored:0,new_trials:0,resolved:0,unresolved:0,execution_enabled:false};
 const valid=Object.entries(histories).filter(([tf,h])=>["M5","M15","H1"].includes(tf)&&h?.ok===true&&Array.isArray(h.bars));
 const recent=await sql`SELECT timeframe,max(bar_time) AS latest FROM sentinel_brain_candles WHERE account_id=${accountId} AND symbol=${symbol} GROUP BY timeframe`;
 const latest=new Map(recent.map(x=>[x.timeframe,Date.parse(x.latest)]));
 const periods={M5:300000,M15:900000,H1:3600000};
 const rows=valid.flatMap(([tf,h])=>h.bars.slice(-320).filter(b=>Number.isSafeInteger(b.time)&&b.time%periods[tf]===0&&b.time+periods[tf]<=now&&b.time>(latest.get(tf)??-Infinity)&&[b.open,b.high,b.low,b.close].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>0)&&b.high>=Math.max(b.open,b.close)&&b.low<=Math.min(b.open,b.close)).map(b=>({tf,at:new Date(b.time).toISOString(),o:b.open,h:b.high,l:b.low,c:b.close})));
 if(rows.length){
  const inserted=await sql`WITH ins AS (INSERT INTO sentinel_brain_candles(account_id,symbol,timeframe,bar_time,open,high,low,close)
   SELECT ${accountId},${symbol},r.tf,r.at,r.o,r.h,r.l,r.c FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r(tf text,at timestamptz,o numeric,h numeric,l numeric,c numeric)
   ON CONFLICT(account_id,symbol,timeframe,bar_time) DO NOTHING RETURNING 1) SELECT count(*)::int AS n FROM ins`;
  summary.stored=Number(inserted[0]?.n??0);
 }
 const raw=await sql`SELECT observed_at,spread FROM sentinel_autonomy_spread_observations WHERE account_id=${accountId} AND symbol=${symbol} AND observed_at>now()-interval '48 hours' AND spread>0 ORDER BY observed_at LIMIT 5000`;
 const quotes=raw.map(x=>({time:Date.parse(x.observed_at),spread:Number(x.spread)})).filter(x=>Number.isSafeInteger(x.time)&&Number.isFinite(x.spread)&&x.spread>0);
 const old=await sql`SELECT timeframe,family,side,signal_bar,entry_at,distance,reward_r FROM sentinel_v11_forward_trials WHERE account_id=${accountId} AND symbol=${symbol} AND status='PENDING' ORDER BY entry_at LIMIT 24`;
 for(const t of old){
  const h=histories[t.timeframe];if(!h?.ok)continue;const r=forwardOutcome(t,h.bars,now,quotes);
  if(!["RESOLVED","GAP_UNRESOLVED","INVALID_EVIDENCE"].includes(r.status))continue;
  const updated=await sql`UPDATE sentinel_v11_forward_trials SET status=${r.status},outcome=${JSON.stringify(r)}::jsonb,evaluated_at=now() WHERE account_id=${accountId} AND symbol=${symbol} AND timeframe=${t.timeframe} AND family=${t.family} AND side=${t.side} AND signal_bar=${t.signal_bar} AND status='PENDING' RETURNING status`;
  if(updated.length===1){if(r.status==="RESOLVED")summary.resolved++;else summary.unresolved++}
 }
 if(!histories.H1?.ok)return summary;
 for(const tf of ["M5","M15"]){
  const h=histories[tf];if(!h?.ok)continue;const r=market.candidates(h.bars.slice(-160),histories.H1.bars.slice(-120),tf,"H1",now);
  for(const s of r.signals){
   const a=forwardStart(s,tf,now);if(!a)continue;
   const ins=await sql`INSERT INTO sentinel_v11_forward_trials(account_id,symbol,timeframe,family,side,signal_bar,entry_at,distance,reward_r,detected_at)
    SELECT ${accountId},${symbol},${tf},${a.family},${a.side},${a.signal_bar},${a.entry_at},${a.distance},${a.reward_r},${new Date(now).toISOString()}
    WHERE NOT EXISTS(SELECT 1 FROM sentinel_v11_forward_trials WHERE account_id=${accountId} AND symbol=${symbol} AND timeframe=${tf} AND family=${a.family} AND status='PENDING')
    ON CONFLICT DO NOTHING RETURNING status`;
   summary.new_trials+=ins.length;
  }
 }
 return summary;
}

module.exports={forwardOutcome,forwardStart,collectResearch};
