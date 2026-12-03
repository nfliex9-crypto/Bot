// Causal H1 context for future model evaluation, not a reconstruction of A1/A2.
const H=3600000,DAY=24*H;
export function normalizeH1(rows,now){
 const by=new Map();for(const x of rows){const t=Date.parse(x.bar_time),f=Date.parse(x.fetched_at),raw=[x.open,x.high,x.low,x.close];
 if(!Number.isSafeInteger(t)||t%H||t+H>now||!Number.isFinite(f)||f>now||f<t+H||raw.some(v=>v==null||typeof v==="boolean"||typeof v==="string"&&!v.trim()))continue;
 const [o,h,l,c]=raw.map(Number);if(![o,h,l,c].every(Number.isFinite)||l<=0||h<Math.max(o,c)||l>Math.min(o,c))continue;by.set(t,{t,o,h,l,c});}
 return [...by.values()].sort((a,b)=>a.t-b.t);
}
export function aggregate(bars,period){
 const n=period/H;if(!Number.isInteger(n)||n<1)return [];
 const groups=new Map();for(const b of bars){const k=Math.floor(b.t/period)*period;const a=groups.get(k)||[];a.push(b);groups.set(k,a);}
 return [...groups].filter(([t,a])=>a.length===n&&a.every((b,i)=>b.t===t+i*H)).map(([t,a])=>({t,o:a[0].o,h:Math.max(...a.map(b=>b.h)),l:Math.min(...a.map(b=>b.l)),c:a.at(-1).c})).sort((a,b)=>a.t-b.t);
}
function ema(bars,n){if(bars.length<n)return null;let e=bars.slice(0,n).reduce((s,b)=>s+b.c,0)/n;for(const b of bars.slice(n))e+=(b.c-e)*2/(n+1);return e;}
export function snapshot(rows,now){
 const bars=normalizeH1(rows,now),b=bars.at(-1),r=bars.slice(-15);
 if(!b||now-b.t-H<0||now-b.t-H>=H||r.length!==15||r.some((x,i)=>i&&x.t-r[i-1].t!==H))return null;
 const atr=r.slice(1).reduce((s,x,i)=>s+Math.max(x.h-x.l,Math.abs(x.h-r[i].c),Math.abs(x.l-r[i].c)),0)/14;if(!(atr>0))return null;
 const h4=aggregate(bars,4*H),daily=aggregate(bars,DAY),prev=daily.filter(x=>x.t+DAY<=b.t).at(-1),h4e=ema(h4,20),de=ema(daily,20),e=ema(bars,20);
 const payload={schema:"META_H1_CONTEXT_V1_NOT_A2_MODEL_FEATURES",source:"METAQUOTES_BROKER_H1",bar_open:new Date(b.t).toISOString(),bar_close:new Date(b.t+H).toISOString(),atr14:atr,atr_pct:atr/b.c,h1_ema20:e,h1_distance_ema20_atr:e===null?null:(b.c-e)/atr,h4_ema20:h4e,h4_last_complete:h4.length?new Date(h4.at(-1).t).toISOString():null,h4_distance_ema20_atr:h4e===null?null:(h4.at(-1).c-h4e)/atr,d1_ema20:de,d1_last_complete:daily.length?new Date(daily.at(-1).t).toISOString():null,prior_utc_day_high:prev?.h??null,prior_utc_day_low:prev?.l??null,close:b.c,available_h1:bars.length,available_h4:h4.length,available_d1:daily.length,day_basis:"UTC_COMPLETE_HOURS_ONLY",model_prediction:null,execution_enabled:false};
 return {bar_time:new Date(b.t).toISOString(),features:payload};
}
export async function collectH1(sql,slot){
 const rows=await sql("WITH x AS (SELECT *,row_number() OVER(PARTITION BY symbol ORDER BY bar_time DESC) rn FROM sentinel_stream.meta_higher_bars WHERE timeframe='H1' AND bar_time+interval '1 hour'<=$1 AND fetched_at<=$1) SELECT symbol,bar_time,open,high,low,close,fetched_at FROM x WHERE rn<=720 ORDER BY symbol,bar_time",[new Date(slot).toISOString()]);
 const groups=new Map();for(const r of rows){const a=groups.get(r.symbol)||[];a.push(r);groups.set(r.symbol,a);}
 const ready=[];for(const [symbol,series] of groups){const s=snapshot(series,slot);if(s)ready.push({symbol,...s});}
 const result=ready.length?await sql("INSERT INTO sentinel_stream.meta_ml_features(symbol,bar_time,issued_at,features) SELECT symbol,bar_time,now(),features FROM jsonb_to_recordset($1::jsonb) AS x(symbol text,bar_time timestamptz,features jsonb) WHERE now()>=bar_time+interval '1 hour' AND now()<bar_time+interval '2 hours' ON CONFLICT DO NOTHING RETURNING symbol",[JSON.stringify(ready)]):[];
 const watchlist=await sql("SELECT candidate,status,evidence FROM sentinel_stream.meta_ml_watchlist ORDER BY candidate");
 return {status:ready.length?"FEATURE_CONTEXT_READY":"WARMUP_OR_STALE_H1",markets:groups.size,ready:ready.length,new_snapshots:result.length,watchlist,model_artifacts_loaded:0,execution_enabled:false};
}
