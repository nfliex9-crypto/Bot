"use strict";
function pooledEvidence(rows,universe,now){
 const hour=3600000,window=168*hour,core=["XAUUSD","BTCUSD","NAS100","EURUSD"],expected=new Map(core.map(s=>[s,s]));
 for(const x of Array.isArray(universe)?universe:[])if(/^[A-Z0-9]{2,16}$/.test(x?.symbol||"")&&/^[A-Za-z0-9._#-]{2,24}$/.test(x?.native||"")&&!expected.has(x.symbol)&&expected.size<24)expected.set(x.symbol,x.native);
 const end=Math.floor(now/hour)*hour,start=end-window;
 const buckets=new Map([...expected.keys()].map(s=>[s,new Map()])),invalid=new Set();
 const positive=x=>(typeof x==="number"||typeof x==="string"&&/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(x))&&Number.isFinite(Number(x))&&Number(x)>0?Number(x):null;
 if(!Number.isSafeInteger(now)||!Array.isArray(rows)||rows.length>15000)return {window_hours:168,markets:[],links:[],as_of:null,scope:"INSUFFICIENT_EVIDENCE",execution_enabled:false};
 for(const x of rows){
  if(!expected.has(x.symbol)||expected.get(x.symbol)!==x.native_symbol)continue;
  const t=Date.parse(x.bar_time),c=positive(x.close);
  if(!Number.isSafeInteger(t)||t%hour!==0||c===null){invalid.add(x.symbol);continue}
  if(t<start||t+hour>end)continue;
  const b=buckets.get(x.symbol);if(b.has(t)&&b.get(t)!==c){invalid.add(x.symbol);continue}b.set(t,c);
 }
 const series=new Map(),markets=[];
 for(const [symbol,b] of buckets){const bars=[...b].sort((a,b)=>a[0]-b[0]),rr=[];
  if(!invalid.has(symbol))for(let i=1;i<bars.length;i++)if(bars[i][0]-bars[i-1][0]===hour){const value=Math.log(bars[i][1])-Math.log(bars[i-1][1]);if(Number.isFinite(value))rr.push({t:bars[i][0]+hour,v:value})}
  const last=bars.length?bars.at(-1)[0]+hour:null;const last24=rr.slice(-24),contiguous=last24.length===24&&last24.every((x,i)=>i===0||x.t-last24[i-1].t===hour)&&last24.at(-1).t===last;
  const age=last===null?null:now-last;const fresh=age!==null&&age>=0&&age<=2*hour;
  const status=invalid.has(symbol)?"INVALID_HISTORY":!bars.length?"NO_HISTORY":rr.length<48?"INSUFFICIENT_ALIGNED_RETURNS":!fresh?"HISTORICAL_ONLY":!contiguous?"GAPPED_WINDOW":"RESEARCH_READY";
  const sum=last24.reduce((a,x)=>a+x.v,0),mean=sum/24,sd=contiguous?Math.sqrt(last24.reduce((a,x)=>a+(x.v-mean)**2,0)/24):null;
  markets.push({symbol,native:expected.get(symbol),status,available_bars:bars.length,return_samples:rr.length,last_closed_at:last===null?null:new Date(last).toISOString(),return_24h_pct:status==="RESEARCH_READY"?(Math.exp(sum)-1)*100:null,hourly_vol_pct:status==="RESEARCH_READY"&&sd!==null?sd*100:null});
  if(rr.length>=48)series.set(symbol,rr);
 }
 function corr(a,b,lag=0){const lookup=new Map(b.map(x=>[x.t,x.v])),pairs=a.flatMap(x=>lookup.has(x.t+lag*hour)?[[x.v,lookup.get(x.t+lag*hour)]]:[]),n=pairs.length;if(n<48)return {n,r:null};const ma=pairs.reduce((s,x)=>s+x[0],0)/n,mb=pairs.reduce((s,x)=>s+x[1],0)/n;let aa=0,bb=0,ab=0;for(const [x,y] of pairs){const dx=x-ma,dy=y-mb;aa+=dx*dx;bb+=dy*dy;ab+=dx*dy}const r=aa>1e-18&&bb>1e-18?ab/Math.sqrt(aa*bb):null;return {n,r:Number.isFinite(r)?Math.max(-1,Math.min(1,r)):null}}
 const symbols=[...series.keys()].sort(),links=[];for(let i=0;i<symbols.length;i++)for(let j=i+1;j<symbols.length;j++){const a=symbols[i],b=symbols[j],left=series.get(a),right=series.get(b),same=corr(left,right);if(same.r!==null)links.push({a,b,same_hour:same,lead:corr(left,right,1),reverse:corr(right,left,1),interpretation:"EXPLORATORY_NOT_VALIDATED"})}
 return {window_hours:168,as_of:new Date(end).toISOString(),scope:"ALIGNED_CLOSED_H1_RETURNS_RESEARCH_ONLY",markets,links,execution_enabled:false};
}

function lifecycleReadiness(reconciliation,traderAt,now,quoteRows){
 const reasons=[];
 if(!reconciliation||reconciliation.status!=="MATCHED_READ_ONLY")reasons.push("BROKER_RECONCILIATION_REQUIRED");
 if(!reconciliation||reconciliation.positions!==0)reasons.push("EXISTING_POSITION_OR_UNKNOWN");
 if(!reconciliation||reconciliation.pending!==0)reasons.push("PENDING_ORDER_OR_UNKNOWN");
 if(!Number.isFinite(Date.parse(traderAt))||now-Date.parse(traderAt)>480000)reasons.push("INCUMBENT_HEARTBEAT_UNKNOWN");else reasons.push("INCUMBENT_TRADER_ACTIVE");
 if(!Array.isArray(quoteRows)||quoteRows.length===0||quoteRows.some(x=>x.verified!==true||!Number.isFinite(Date.parse(x.source_at))||now-Date.parse(x.source_at)<0||now-Date.parse(x.source_at)>15000))reasons.push("FRESH_BROKER_CLOCK_REQUIRED");
 reasons.push("V11_NATIVE_BROKER_PARITY_NOT_PROVEN","EXCLUSIVE_EXECUTION_LEASE_NOT_TRANSFERRED");
 return {status:"SHADOW_READINESS_ONLY",reasons,execution_enabled:false,cutover_authorized:false};
}
module.exports={pooledEvidence,lifecycleReadiness};
