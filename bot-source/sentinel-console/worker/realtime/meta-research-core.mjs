// Research only. No order path; all timestamps are UTC milliseconds.
export const MIN=60000;
const finite=Number.isFinite, clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
export function barsFrom(rows,slot){
 const map=new Map();
 for(const x of rows){const p=typeof x.payload==="string"?JSON.parse(x.payload):x.payload,t=Date.parse(x.minute);
  if(p?.source!=="TICKERALL_METAQUOTES_DEMO_M1"||!Number.isSafeInteger(t)||t%MIN||t+MIN>slot||![p.open,p.high,p.low,p.close].every(v=>typeof v==="number"&&finite(v)&&v>0)||p.high<Math.max(p.open,p.close)||p.low>Math.min(p.open,p.close))continue;
  const list=map.get(x.symbol)||[];list.push({t,o:p.open,h:p.high,l:p.low,c:p.close,p:p.prediction_up});map.set(x.symbol,list);
 }
 for(const [s,b] of map){const unique=[...new Map(b.map(x=>[x.t,x])).values()].sort((a,b)=>a.t-b.t);map.set(s,unique)}
 return map;
}
export function returns(bars,period=5*MIN){
 const by=new Map(bars.map(x=>[x.t+MIN,x.c])),out=new Map();
 for(const [t,c] of by){if(t%period)continue;const prev=by.get(t-period);if(prev>0)out.set(t,Math.log(c/prev));}
 return out;
}
export function correlation(a,b){
 const pairs=[...a].filter(([t])=>b.has(t)).map(([t,x])=>[x,b.get(t)]).slice(-288);
 if(pairs.length<30)return {n:pairs.length,r:null,status:"INSUFFICIENT_ALIGNED_RETURNS"};
 const n=pairs.length,ma=pairs.reduce((s,p)=>s+p[0],0)/n,mb=pairs.reduce((s,p)=>s+p[1],0)/n;
 let cov=0,va=0,vb=0;for(const [x,y] of pairs){cov+=(x-ma)*(y-mb);va+=(x-ma)**2;vb+=(y-mb)**2;}
 return {n,r:va>0&&vb>0?clamp(cov/Math.sqrt(va*vb),-1,1):null,status:va>0&&vb>0?"OBSERVED_NOT_CAUSAL":"ZERO_VARIANCE"};
}
const seeds=[{family:"breakout",lookback:5,reward:1.5,stop:1.2},{family:"pullback",lookback:8,reward:1.5,stop:1.2},{family:"mean_revert",lookback:8,reward:1.2,stop:1.2},{family:"model_direction",lookback:8,reward:1.5,stop:1.2}];
export function specId(s){return [s.family,s.lookback,s.reward,s.stop,s.exit].join(":")}
export function generateSpecs(parent=[]){
 const base=seeds.flatMap(s=>["fixed","breakeven","trailing"].map(exit=>({...s,exit})));
 // Bounded mutation, never change existing candidates or their recorded outcomes.
 for(const p of parent.slice(0,2)){if(!seeds.some(s=>s.family===p.family)||!["fixed","breakeven","trailing"].includes(p.exit))continue;
  base.push({...p,lookback:p.lookback===5?8:5,reward:p.reward===1.5?2:1.5,stop:p.stop===1.2?1.5:1.2});}
 return [...new Map(base.map(s=>[specId(s),s])).values()].slice(0,14);
}
export function candidate(bars,spec,slot){
 const b=bars.at(-1),n=spec.lookback;if(!b||b.t+MIN!==slot||bars.length<n+1)return null;
 const w=bars.slice(-n-1),prev=w.slice(0,-1);
 if(w.some((x,i)=>i&&x.t-w[i-1].t!==MIN))return null;
 const atr=prev.reduce((s,x)=>s+x.h-x.l,0)/n;if(!(atr>0))return null;
 const hi=Math.max(...prev.map(x=>x.h)),lo=Math.min(...prev.map(x=>x.l)),avg=prev.reduce((s,x)=>s+x.c,0)/n;
 const trend=prev.at(-1).c-prev[0].c,old=prev.at(-1);
 let side=0;
 if(spec.family==="breakout")side=b.c>hi?1:b.c<lo?-1:0;
 if(spec.family==="pullback")side=trend>atr&&old.c<avg&&b.c>avg?1:trend< -atr&&old.c>avg&&b.c<avg?-1:0;
 if(spec.family==="mean_revert")side=b.c<avg-1.3*atr?1:b.c>avg+1.3*atr?-1:0;
 if(spec.family==="model_direction")side=finite(b.p)&&b.p>=.60?1:finite(b.p)&&b.p<=.40?-1:0;
 return side?{side,distance:atr*spec.stop,reward:spec.reward,exit:spec.exit,entry:slot+MIN,signal:b.t,hold:5}:null;
}
export function outcome(t,bars,now){
 if(!t||![-1,1].includes(t.side)||!finite(t.distance)||!(t.distance>0)||!finite(t.reward)||!(t.reward>0)||!Number.isSafeInteger(t.entry)||!Number.isSafeInteger(t.hold)||t.hold<1||t.hold>20)return {status:"INVALID"};
 const by=new Map(bars.map(b=>[b.t,b])),first=by.get(t.entry);
 if(!first)return {status:now>=t.entry+(t.hold+15)*MIN?"GAP":"PENDING"};
 const side=t.side,e=first.o,d=t.distance,target=e+side*t.reward*d;let stop=e-side*d,best=0;
 if(stop<=0||target<=0)return {status:"INVALID"};
 for(let i=0;i<t.hold;i++){
  const ts=t.entry+i*MIN,b=by.get(ts);
  if(!b||ts+MIN>now)return {status:now>=t.entry+(t.hold+15)*MIN?"GAP":"PENDING"};
  const hit=side===1?b.l<=stop:b.h>=stop,win=side===1?b.h>=target:b.l<=target;
  if(hit||win||i===t.hold-1){
   const exit=hit?(side===1?Math.min(b.o,stop):Math.max(b.o,stop)):win?target:b.c;
   const gross=side*(exit-e)/d;
   return {status:"RESOLVED",gross_r:gross,stress_r:gross-.10,stress_assumption_r:.10,reason:hit?"STOP_FIRST":win?"TARGET":"TIME",ambiguous:hit&&win,exit_at:ts+MIN,execution_enabled:false};
  }
  // Update only after closed bar; new stop is active next bar, never retroactive.
  best=Math.max(best,side===1?(b.h-e)/d:(e-b.l)/d);
  if(best>=1&&t.exit==="breakeven")stop=side===1?Math.max(stop,e):Math.min(stop,e);
  if(best>=1&&t.exit==="trailing"){const next=e+side*Math.max(0,best-1)*d;stop=side===1?Math.max(stop,next):Math.min(stop,next);}
 }
 return {status:"PENDING"};
}
export function score(rows){
 const a=rows.filter(x=>x.outcome?.status==="RESOLVED"&&finite(x.outcome.stress_r)).sort((a,b)=>a.entry-b.entry);
 const n=a.length,days=new Set(a.map(x=>new Date(x.entry).toISOString().slice(0,10))).size;
 let sum=0,gain=0,loss=0,peak=0,dd=0;for(const x of a){const r=x.outcome.stress_r;sum+=r;gain+=Math.max(0,r);loss+=Math.max(0,-r);peak=Math.max(peak,sum);dd=Math.max(dd,peak-sum);}
 const pf=loss>0?gain/loss:null,mean=n?sum/n:null;
 const stage=n>=100&&days>=10?(mean>0&&pf!==null&&pf>=1.2&&dd<=15?"REVIEW_REQUIRED_COSTS_UNVERIFIED":"RETIRED_RESEARCH"):"COLLECTING";
 return {n,days,expectancy_stress_r:mean,profit_factor_stress:pf,drawdown_r:dd,stage,execution_enabled:false,costs:"HYPOTHETICAL_0.10R_NOT_BROKER_COSTS"};
}
export function forecastScore(rows){
 const a=rows.filter(x=>finite(x.p)&&x.p>=0&&x.p<=1&&[0,1].includes(x.y));
 const n=a.length;if(!n)return {n:0,brier:null,accuracy:null,stage:"COLLECTING"};
 const brier=a.reduce((s,x)=>s+(x.y-x.p)**2,0)/n,acc=a.filter(x=>(x.p>=.5)===Boolean(x.y)).length/n;
 const days=new Set(a.map(x=>new Date(x.issued).toISOString().slice(0,10))).size;
 return {n,days,brier,accuracy:acc,baseline_brier:.25,stage:n>=300&&days>=10&&brier<.25?"REVIEW_REQUIRED":"COLLECTING",execution_enabled:false};
}
export function forecastOutcome(p,bars,now){
 const b=bars.find(x=>x.t===p.target);if(!b)return now>p.target+15*MIN?{status:"GAP"}:{status:"PENDING"};
 if(b.t+MIN>now)return {status:"PENDING"};
 return b.c===p.reference?{status:"FLAT"}:{status:"RESOLVED",y:Number(b.c>p.reference)};
}
