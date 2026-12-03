// Prospective simulated paper portfolio; never sends broker orders. M5 structure, M15 regime, broker H1 direction.
const M=60000,F=5*M,H=60*M,iso=t=>new Date(t).toISOString(),num=x=>x==null||x===""?NaN:Number(x),ok=Number.isFinite,obj=x=>typeof x==="string"?JSON.parse(x):x;
export function normalize(rows,tf,now){
 const by=new Map();for(const x of rows){const t=Date.parse(x.bar_time),f=Date.parse(x.fetched_at),[o,h,l,c]=[x.open,x.high,x.low,x.close].map(num);if(ok(t)&&t%tf===0&&t+tf<=now&&ok(f)&&f>=t+tf&&f<=now&&[o,h,l,c].every(ok)&&l>0&&h>=Math.max(o,c)&&l<=Math.min(o,c))by.set(t,{t,o,h,l,c});}return [...by.values()].sort((a,b)=>a.t-b.t);
}
const avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
const atr=a=>a.length<15?NaN:avg(a.slice(-14).map((b,i)=>Math.max(b.h-b.l,Math.abs(b.h-a.at(i-15).c),Math.abs(b.l-a.at(i-15).c))));
function ema(a,n){if(a.length<n)return NaN;let e=avg(a.slice(0,n).map(x=>x.c));for(const x of a.slice(n))e+=(x.c-e)*2/(n+1);return e}
const contiguous=(a,n,tf)=>a.length>=n&&a.slice(-n).every((x,i,z)=>i===0||x.t-z[i-1].t===tf);
export function setup(m5,m15,h1,spec,slot,riskPct,equity){
 const last=m5.at(-1),a=m15.at(-1),h=h1.at(-1);
 if(!last||!a||!h||slot-last.t-F>=F||slot-a.t-15*M>=15*M||slot-h.t-H>=H||!contiguous(m5,24,F)||!contiguous(m15,20,15*M)||!contiguous(h1,20,H))return null;
 const atr5=atr(m5),trend=ema(h1,20),trendOld=ema(h1.slice(0,-3),20),mid=ema(m15,20);if(![atr5,trend,trendOld,mid].every(ok)||atr5<=0)return null;
 const tick=num(spec?.tick_size),value=num(spec?.tick_value_account),min=num(spec?.volume_min),step=num(spec?.volume_step),bps=num(spec?.spread_bps);
 if(spec?.status!=="BROKER_CONTRACT_VERIFIED"||spec.account_currency!=="EUR"||![tick,value,min,step,bps].every(ok)||Math.min(tick,value,min,step)<=0||bps<0)return null;
 const prev=m5.at(-2),pull=m5.slice(-6,-1),zone=m5.slice(-24,-6),side=h.c>trend&&trend>trendOld&&a.c>mid?1:h.c<trend&&trend<trendOld&&a.c<mid?-1:0;if(!side)return null;
 const ema5=ema(m5.slice(0,-1),12),pullTouch=side===1?Math.min(...pull.map(x=>x.l))<=ema5:Math.max(...pull.map(x=>x.h))>=ema5;
 const reclaim=side===1?last.c>prev.h&&last.c>last.o:last.c<prev.l&&last.c<last.o;
 if(!pullTouch||!reclaim)return null;
 const stop=side===1?Math.floor((Math.min(...pull.map(x=>x.l),last.l)-.2*atr5)/tick)*tick:Math.ceil((Math.max(...pull.map(x=>x.h),last.h)+.2*atr5)/tick)*tick;
 const dist=side*(last.c-stop),cost=last.c*bps/10000+2*tick;
 if(!(dist>=.75*atr5&&dist<=3*atr5&&cost<=.25*dist))return null;
 // Target exists only if a prior structural level is far enough ahead; otherwise trail.
 const level=side===1?Math.max(...zone.map(x=>x.h)):Math.min(...zone.map(x=>x.l));
 const target=side*(level-last.c)>=1.5*dist?level:null;
 const risk=equity*riskPct/100,volume=Math.floor((risk/(dist+cost)*tick/value)/step+1e-10)*step;
 if(!ok(volume)||volume<min||volume<=0)return null;
 return {strategy:"MTF_STRUCTURE_PULLBACK_V1",side,signal:iso(last.t),entry_at:iso(Math.ceil((slot+M)/F)*F),reference:last.c,stop,target,atr:atr5,tick,tick_value_eur:value,volume,spread_proxy_bps:bps,cost_price_proxy:cost,risk_budget_eur:risk,estimated_stop_risk_eur:(dist+cost)/tick*value*volume,max_bars:12,score:Math.abs(h.c-trend)/atr5,reason:"H1 trend + M15 alignment + M5 pullback reclaim",execution_enabled:false,costs:"SPREAD_PROXY_PLUS_2_TICKS_NOT_BROKER_COMMISSION_OR_FINANCING"};
}
export function replay(plan,bars,now){
 const t=Date.parse(plan.entry_at),map=new Map(bars.map(x=>[x.t,x])),first=map.get(t);
 if(!first)return {status:now>=t+3*F?"DATA_GAP":"PENDING",reason:"AWAITING_ENTRY_BAR",execution_enabled:false};
 const side=plan.side,e=first.o,d=side*(e-plan.stop),risk=(d+plan.cost_price_proxy)/plan.tick*plan.tick_value_eur*plan.volume;
 if(!(d>0)||Math.abs(e-plan.reference)>.5*plan.atr||risk>plan.risk_budget_eur+1e-8||plan.target!==null&&side*(plan.target-e)<=0)return {status:"SKIPPED",reason:"ENTRY_GAP_OR_RISK",execution_enabled:false};
 let stop=plan.stop,best=0,exitNext=null;const seen=[];
 const finish=(price,reason,ts)=>({status:"CLOSED",entry_price:e,exit_price:price,exit_at:iso(ts),reason,net_eur_proxy:(side*(price-e)-plan.cost_price_proxy)/plan.tick*plan.tick_value_eur*plan.volume,net_r_proxy:(side*(price-e)-plan.cost_price_proxy)/d,initial_risk_eur:risk,execution_enabled:false});
 for(let i=0;i<plan.max_bars+1;i++){
  const ts=t+i*F,b=map.get(ts);
  if(!b||ts+F>now){if(now>=ts+3*F)return {status:"DATA_GAP",reason:"MISSING_MANAGEMENT_BAR",entry_price:e,stop,execution_enabled:false};return {status:"OPEN",entry_price:e,stop,initial_risk_eur:risk,execution_enabled:false};}
  if(exitNext)return finish(b.o,exitNext,ts);
  const hit=side===1?b.l<=stop:b.h>=stop,win=plan.target!==null&&(side===1?b.h>=plan.target:b.l<=plan.target);
  if(hit)return finish(side===1?Math.min(b.o,stop):Math.max(b.o,stop),win?"STOP_FIRST_AMBIGUOUS":"STRUCTURE_STOP",ts+F);
  if(win)return finish(plan.target,"PRIOR_STRUCTURE_TARGET",ts+F);
  seen.push(b);best=Math.max(best,side===1?(b.h-e)/d:(e-b.l)/d);
  if(i>=2&&best>=1){const swing=side===1?Math.min(...seen.slice(-3).map(x=>x.l))-.15*plan.atr:Math.max(...seen.slice(-3).map(x=>x.h))+.15*plan.atr;
   const candidate=side===1?Math.floor(swing/plan.tick)*plan.tick:Math.ceil(swing/plan.tick)*plan.tick;
   if(side*(b.c-candidate)>0)stop=side===1?Math.max(stop,candidate):Math.min(stop,candidate);}
  if(seen.length>=3&&side*(b.c-seen.at(-3).c)<-.5*plan.atr)exitNext="MOMENTUM_FAILURE_NEXT_OPEN";
  if(i===plan.max_bars-1)exitNext="THESIS_TIME_EXPIRY_NEXT_OPEN";
 }
 return {status:"OPEN",entry_price:e,stop,execution_enabled:false};
}
export async function paperCycle(sql,slot){
 const [policy]=await sql("SELECT risk_pct,scope FROM sentinel_stream.meta_demo_risk_policy WHERE binding_id=1 AND server='MetaQuotes-Demo' AND execution_enabled=false");
 if(!policy||policy.scope!=="SHADOW_ONLY"||num(policy.risk_pct)<=0||num(policy.risk_pct)>2)return {status:"POLICY_BLOCK",execution_enabled:false};
 const [active]=await sql("SELECT id,symbol,status,plan FROM sentinel_stream.meta_paper_positions WHERE status IN ('PENDING','OPEN','DATA_GAP') ORDER BY issued_at LIMIT 1");
 if(active){
  if(active.status==="DATA_GAP")return {status:"GAP_REVIEW_REQUIRED",execution_enabled:false};
  const plan=obj(active.plan),raw=await sql("SELECT bar_time,open,high,low,close,fetched_at FROM sentinel_stream.meta_higher_bars WHERE symbol=$1 AND timeframe='M5' AND bar_time>=$2 AND bar_time+interval '5 minutes'<=$3 AND fetched_at<=$3 ORDER BY bar_time LIMIT 20",[active.symbol,plan.entry_at,iso(slot)]);
  const result=replay(plan,normalize(raw,F,slot),slot);
  await sql("UPDATE sentinel_stream.meta_paper_positions SET status=$2,outcome=$3::jsonb,updated_at=now() WHERE id=$1 AND status IN ('PENDING','OPEN')",[active.id,result.status,JSON.stringify(result)]);
  return {status:result.status,symbol:active.symbol,reason:result.reason??null,execution_enabled:false};
 }
 const [equity]=await sql("SELECT 3000+coalesce(sum((outcome->>'net_eur_proxy')::numeric) FILTER(WHERE status='CLOSED'),0) AS balance,count(*) FILTER(WHERE issued_at>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')) AS today,coalesce(sum((outcome->>'net_eur_proxy')::numeric) FILTER(WHERE status='CLOSED' AND (outcome->>'exit_at')::timestamptz>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')),0) AS today_pnl FROM sentinel_stream.meta_paper_positions");
 if(num(equity.balance)<=0||num(equity.today)>=2||num(equity.today_pnl)<=-0.04*num(equity.balance))return {status:"PAPER_DAILY_LIMIT",execution_enabled:false};
 const rows=await sql("WITH x AS (SELECT *,row_number() OVER(PARTITION BY symbol,timeframe ORDER BY bar_time DESC) rn FROM sentinel_stream.meta_higher_bars WHERE bar_time+CASE timeframe WHEN 'M5' THEN interval '5 minutes' WHEN 'M15' THEN interval '15 minutes' ELSE interval '1 hour' END<=$1 AND fetched_at<=$1) SELECT symbol,timeframe,bar_time,open,high,low,close,fetched_at FROM x WHERE rn<=64 ORDER BY symbol,timeframe,bar_time",[iso(slot)]);
 const audits=await sql("SELECT DISTINCT ON(symbol) symbol,payload FROM sentinel_stream.meta_contract_audit WHERE observed_at<=$1 AND observed_at>=$1::timestamptz-interval '90 minutes' ORDER BY symbol,observed_at DESC",[iso(slot)]);
 const map=new Map();for(const r of rows){const x=map.get(r.symbol)||{};(x[r.timeframe]??=[]).push(r);map.set(r.symbol,x);}
 const choices=[];for(const audit of audits){const x=map.get(audit.symbol);if(!x)continue;const plan=setup(normalize(x.M5||[],F,slot),normalize(x.M15||[],15*M,slot),normalize(x.H1||[],H,slot),obj(audit.payload),slot,num(policy.risk_pct),num(equity.balance));if(plan)choices.push({symbol:audit.symbol,plan});}
 choices.sort((a,b)=>b.plan.score-a.plan.score||a.symbol.localeCompare(b.symbol));const best=choices[0];
 if(!best)return {status:"NO_VALID_STRUCTURE_SETUP",markets:map.size,execution_enabled:false};
 const inserted=await sql("INSERT INTO sentinel_stream.meta_paper_positions(symbol,issued_at,entry_at,status,plan) SELECT $1,now(),$2,'PENDING',$3::jsonb WHERE now()<$2::timestamptz AND NOT EXISTS(SELECT 1 FROM sentinel_stream.meta_paper_positions WHERE status IN ('PENDING','OPEN','DATA_GAP')) ON CONFLICT DO NOTHING RETURNING id",[best.symbol,best.plan.entry_at,JSON.stringify(best.plan)]);
 return {status:inserted.length?"PAPER_PLAN_REGISTERED":"NOT_REGISTERED",symbol:best.symbol,risk_budget_eur:best.plan.risk_budget_eur,execution_enabled:false};
}
