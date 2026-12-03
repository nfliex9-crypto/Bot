// V15.1 reviewed Market DNA and counterfactual diagnostics, adapted to pinned MetaQuotes data.
// Monitoring and research only. Never generate an order, approve a candidate, or treat OHLC as order flow.
const M=60000,TF=15*M,iso=t=>new Date(t).toISOString(),num=x=>x==null||x===""?NaN:Number(x),finite=Number.isFinite,obj=x=>typeof x==="string"?JSON.parse(x):x;
const session=h=>h<7?"ASIA":h<12?"LONDON":h<16?"OVERLAP":h<21?"NY_LATE":"OFF";
class Ewm {constructor(hl){this.d=Math.exp(-Math.LN2/hl);this.n=0;this.sum=0;this.den=0;} push(x){if(finite(x)){this.sum=this.sum*this.d+x;this.den=this.den*this.d+1;this.n++;}} get value(){return this.n?this.sum/this.den:null;}}
export function fingerprint(raw,slot){
 const by=new Map();for(const x of raw){const t=Date.parse(x.bar_time),f=Date.parse(x.fetched_at),[o,h,l,c]=[x.open,x.high,x.low,x.close].map(num);if(!finite(t)||t%TF||t+TF>slot||!finite(f)||f<t+TF||f>slot||![o,h,l,c].every(finite)||l<=0||h<Math.max(o,c)||l>Math.min(o,c))continue;by.set(t,{t,o,h,l,c});}
 const bars=[...by.values()].sort((a,b)=>a.t-b.t);
 if(bars.length<300)return {status:"WARMUP",bars:bars.length,required:300,execution_enabled:false};
 const traits={},ew=(k,hl=2000)=>(traits[k]??=new Ewm(hl)),v=k=>traits[k]?.value??null,hours={},ss={};let prev=null,lastR=null,openSession=null,window=[],pending=[],gaps=0;
 for(const bar of bars){
  if(prev&&bar.t-prev.t!==TF){gaps++;prev=null;lastR=null;openSession=null;window=[];pending=[];}
  const hr=new Date(bar.t).getUTCHours(),s=session(hr),prior=prev?session(new Date(prev.t).getUTCHours()):null,r=prev?Math.log(bar.c/prev.c):null;
  const tr=prev?Math.max(bar.h-bar.l,Math.abs(bar.h-prev.c),Math.abs(bar.l-prev.c)):bar.h-bar.l;
  ew("atr",14).push(tr);if(bar.h>bar.l)ew("efficiency").push(Math.abs(bar.c-bar.o)/(bar.h-bar.l));
  if(finite(r)){ew("speed").push(Math.abs(r));if(finite(lastR)&&r!==0&&lastR!==0)ew("persistence").push(Math.sign(r)===Math.sign(lastR)?1:0);
   (hours[hr]??=new Ewm(2000/24)).push(Math.abs(r));}
  if(prev&&prior!=="OFF"&&s!==prior&&openSession?.s===prior){ew("follow_"+prior).push(Math.sign(prev.c-openSession.price)===openSession.dir?1:0);}
  if(prev&&s!=="OFF"&&s!==prior){ew("open_"+s).push(finite(r)?Math.abs(r):NaN);openSession={s,price:bar.o,dir:Math.sign(bar.c-bar.o)};}
  else if(s!=="OFF"&&openSession?.s===s&&finite(r))ew("later_"+s).push(Math.abs(r));
  const remain=[];for(const e of pending){e.age++;if(e.age<e.horizon)remain.push(e);else ew(e.kind).push(e.kind==="breakout"?Number(e.dir*(bar.c-e.price)>=.5*e.atr):Number(Math.sign(bar.c-e.price)===e.dir));}pending=remain;
  if(window.length>=20){const w=window.slice(-20),hi=Math.max(...w.map(x=>x.c)),lo=Math.min(...w.map(x=>x.c)),dir=bar.c>hi?1:bar.c<lo?-1:0;if(dir&&v("atr")>0)pending.push({kind:"breakout",dir,price:bar.c,atr:v("atr"),age:0,horizon:10});}
  const variance=v("r2");if(finite(r)&&variance>0&&traits.r2?.n>60&&Math.abs(r)>2*Math.sqrt(variance))pending.push({kind:"shock",dir:Math.sign(r),price:bar.c,age:0,horizon:3});if(finite(r))ew("r2",100).push(r*r);
  window.push(bar);if(window.length>20)window.shift();prev=bar;lastR=r;
 }
 for(const s of ["ASIA","LONDON","OVERLAP","NY_LATE"]){const a=v("open_"+s),l=v("later_"+s);ss[s]={openMoveVsLater:finite(a)&&l>0?a/l:null,openFollowThrough:v("follow_"+s)};}
 const last=bars.at(-1),age=slot-last.t-TF;
 return {status:age<TF?"DNA_READY":"DNA_HISTORICAL_STALE",bars:bars.length,gaps,latest_closed:iso(last.t+TF),age_ms:age,speed:v("speed"),efficiency:v("efficiency"),persistence:v("persistence"),trueBreakoutRate:v("breakout"),shockContinuationRate:v("shock"),sessions:ss,hours:Object.fromEntries(Object.entries(hours).map(([k,x])=>[k,{absMove:x.value,spread:null,volume:null}])),sample_counts:Object.fromEntries(Object.entries(traits).map(([k,x])=>[k,x.n])),newsResponse:null,links:{},source:"PINNED_METAQUOTES_M15",execution_enabled:false,decision_use:false};
}
export function cfTrial(trial,bars,slot){
 const plan=obj(trial.payload),entry=Date.parse(trial.entry_at),issued=Date.parse(trial.issued),d=num(plan?.distance),reward=num(plan?.reward),hold=num(plan?.hold),side=num(plan?.side);
 if(![entry,issued,d,reward,hold,side].every(finite)||issued>=entry||entry%M||d<=0||reward<=0||!Number.isInteger(hold)||hold<1||hold>20||![-1,1].includes(side))return {status:"INVALID"};
 const map=new Map(bars.map(x=>[x.t,x])),needed=Array.from({length:hold+1},(_,i)=>map.get(entry+i*M));
 if(needed.some((x,i)=>!x||entry+(i+1)*M>slot))return {status:slot>entry+(hold+30)*M?"DATA_GAP":"PENDING"};
 const run=(i,s,mult)=>{const e=needed[i].o,stop=e-s*d,target=mult===null?null:e+s*d*mult;
 for(let j=i;j<i+hold;j++){const b=needed[j];if(s===1?b.l<=stop:b.h>=stop)return s*((s===1?Math.min(b.o,stop):Math.max(b.o,stop))-e)/d-.10;if(target!==null&&(s===1?b.h>=target:b.l<=target))return mult-.10;}
 return s*(needed[i+hold-1].c-e)/d-.10;};
 const variants={};for(const [k,i,s] of [["NOW",0,side],["WAIT1",1,side],["OPPOSITE",0,-side]]){variants[k]={PLAN_FIXED:run(i,s,reward),TP1R:run(i,s,1),TP2R:run(i,s,2),TIME_WITH_STOP:run(i,s,null)};}
 const actual=obj(trial.outcome);const base=actual?.status==="RESOLVED"?num(actual.stress_r):NaN;
 const label=!finite(base)?"ALTERNATIVES_ONLY":base>0?"SUCCESS":variants.WAIT1.PLAN_FIXED>0?"TIMING_HYPOTHESIS":variants.NOW.TP1R>0||variants.NOW.TP2R>0||variants.NOW.TIME_WITH_STOP>0?"EXIT_HYPOTHESIS":variants.OPPOSITE.PLAN_FIXED>0?"DIRECTION_HYPOTHESIS":"NO_POSITIVE_ALTERNATIVE";
 return {status:"RESOLVED",variants,actual_trial_stress_r:finite(base)?base:null,attribution:label,friction_assumption_r:.1,execution_enabled:false,diagnostic_only:true};
}
export async function v151Cycle(sql,slot,bars){
 const rows=await sql("WITH x AS (SELECT symbol,bar_time,open,high,low,close,fetched_at,row_number() OVER(PARTITION BY symbol ORDER BY bar_time DESC) rn FROM sentinel_stream.meta_higher_bars WHERE timeframe='M15' AND bar_time+interval '15 minutes'<=$1 AND fetched_at<=$1) SELECT symbol,bar_time,open,high,low,close,fetched_at FROM x WHERE rn<=600 ORDER BY symbol,bar_time",[iso(slot)]);
 const groups=new Map();for(const r of rows){const a=groups.get(r.symbol)||[];a.push(r);groups.set(r.symbol,a);}
 const dna=[];for(const [symbol,series] of groups){const result=fingerprint(series,slot);dna.push({symbol,result});}
 if(dna.length)await sql("INSERT INTO sentinel_stream.meta_v151_dna(slot,symbol,payload) SELECT $1,symbol,result FROM jsonb_to_recordset($2::jsonb) AS x(symbol text,result jsonb) ON CONFLICT DO NOTHING",[iso(slot),JSON.stringify(dna)]);
 const trials=await sql("SELECT t.symbol,t.candidate,t.issued,t.entry_at,t.payload,t.outcome FROM sentinel_stream.meta_lab_trials t LEFT JOIN sentinel_stream.meta_v151_cf c ON c.symbol=t.symbol AND c.candidate=t.candidate AND c.issued=t.issued WHERE c.issued IS NULL AND t.issued>=$1::timestamptz-interval '6 hours' AND t.issued<$1 ORDER BY t.issued LIMIT 200",[iso(slot)]);
 const results=[];for(const t of trials){const res=cfTrial(t,bars.get(t.symbol)||[],slot);if(res.status!=="PENDING")results.push({symbol:t.symbol,candidate:t.candidate,issued:t.issued,status:res.status,result:res});}
 if(results.length)await sql("INSERT INTO sentinel_stream.meta_v151_cf(symbol,candidate,issued,status,payload,observed_at) SELECT symbol,candidate,issued,status,result,$1 FROM jsonb_to_recordset($2::jsonb) AS x(symbol text,candidate text,issued timestamptz,status text,result jsonb) ON CONFLICT DO NOTHING",[iso(slot),JSON.stringify(results)]);
 return {status:"V151_MONITORING_ACTIVE",markets:dna.length,dna_ready:dna.filter(x=>x.result.status==="DNA_READY").length,dna_stale:dna.filter(x=>x.result.status==="DNA_HISTORICAL_STALE").length,dna_warmup:dna.filter(x=>x.result.status==="WARMUP").length,cf_resolved:results.filter(x=>x.status==="RESOLVED").length,cf_gaps:results.filter(x=>x.status==="DATA_GAP").length,execution_enabled:false};
}