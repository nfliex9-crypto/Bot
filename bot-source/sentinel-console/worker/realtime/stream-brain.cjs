"use strict";
const MIN=60000, clamp=(n,l,h)=>Math.max(l,Math.min(h,n));
const sigmoid=x=>1/(1+Math.exp(-clamp(x,-12,12)));
const finite=x=>typeof x==="number"&&Number.isFinite(x);
const iso=x=>new Date(x).toISOString();
function validTick(e,id,symbols,now){
 if(e?.type!=="tick"||e.accountId!==id||!symbols.has(e.symbol)||e.stale!==false||!finite(e.bid)||!finite(e.ask)||e.bid<=0||e.ask<=e.bid)return null;
 if(typeof e.timestamp!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(e.timestamp)||typeof e.brokerTime!=="string"||!/(Z|[+-]\d\d:\d\d)$/.test(e.brokerTime))return null;
 const t=Date.parse(e.timestamp),b=Date.parse(e.brokerTime);
 if(!Number.isSafeInteger(t)||t!==b||now-t<0||now-t>15000)return null;
 return {symbol:e.symbol,t,bid:e.bid,ask:e.ask,age:now-t,mid:(e.bid+e.ask)/2};
}
function freshModel(){return {weights:[0,0,0,0],n:0,brier:0,correct:0};}
function restoreModel(x){
 if(!x||!Array.isArray(x.weights)||x.weights.length!==4||!x.weights.every(v=>finite(v)&&Math.abs(v)<=8)||!Number.isSafeInteger(x.n)||x.n<0||!finite(x.brier)||x.brier<0||x.brier>x.n||!Number.isSafeInteger(x.correct)||x.correct<0||x.correct>x.n)return freshModel();
 return {weights:[...x.weights],n:x.n,brier:x.brier,correct:x.correct};
}
function features(b){
 const scale=Math.max(b.meanSpread,Math.abs(b.close)*1e-8);
 return [1,clamp((b.close-b.open)/scale/10,-3,3),clamp((b.up-b.down)/Math.max(1,b.up+b.down),-1,1),clamp(b.ewmaMove/scale,-3,3)];
}
function learner(model,pending,bar){
 if(!pending||bar.start!==pending.start+MIN||!bar.complete||!finite(pending.prob)||!pending.features.every(finite))return false;
 // Forecast direction of the next complete minute, evaluated out of sample before updating.
 const y=bar.close>bar.open?1:bar.close<bar.open?0:null;
 if(y===null)return false;
 const err=y-pending.prob;
 model.n++;model.brier+=err*err;model.correct+=Number((pending.prob>=.5)===Boolean(y));
 const rate=.06/Math.sqrt(1+model.n/250);
 model.weights=model.weights.map((w,i)=>clamp(w+rate*(err*pending.features[i]-.001*w),-8,8));
 return true;
}
class StreamBrain{
 constructor(symbols,models={}){this.states=new Map([...symbols].map(s=>[s,{model:restoreModel(models[s]),bar:null,pending:null,last:null,accepted:0,rejected:0,gaps:0}]));}
 disconnect(){for(const s of this.states.values()){if(s.bar)s.bar.complete=false;s.pending=null;s.last=null;}}
 reject(symbol){const s=this.states.get(symbol);if(s)s.rejected++;}
 onTick(t){
  const s=this.states.get(t.symbol);if(!s)return null;
  if(s.last&&(t.t<s.last.t||(t.t===s.last.t&&t.bid===s.last.bid&&t.ask===s.last.ask))){s.rejected++;return null;}
  s.accepted++;
  const start=Math.floor(t.t/MIN)*MIN;let closed=null;
  if(s.bar&&start>s.bar.start){
   const b=s.bar;b.complete=b.complete&&b.count>=2&&b.first-b.start<=10000&&b.start+MIN-b.last<=10000;
   if(start!==b.start+MIN){b.complete=false;s.gaps++;s.pending=null;}
   const learned=learner(s.model,s.pending,b);
   const f=features(b),prob=sigmoid(f.reduce((a,v,i)=>a+v*s.model.weights[i],0));
   s.pending=b.complete?{start:b.start,features:f,prob}:null;
   closed={symbol:t.symbol,minute:iso(b.start),complete:b.complete,ticks:b.count,open:b.open,high:b.high,low:b.low,close:b.close,spread_mean:b.meanSpread,up:b.up,down:b.down,prediction_up:prob,learned,model:{...s.model,weights:[...s.model.weights]},execution_enabled:false};
   s.bar=null;
  }
  if(!s.bar)s.bar={start,first:t.t,last:t.t,open:t.mid,high:t.mid,low:t.mid,close:t.mid,count:0,meanSpread:0,up:0,down:0,ewmaMove:0,complete:!!s.last&&start===Math.floor(s.last.t/MIN)*MIN+MIN};
  const b=s.bar,move=t.mid-b.close;
  if(t.t-b.last>15000)b.complete=false;
  b.count++;b.last=t.t;b.high=Math.max(b.high,t.mid);b.low=Math.min(b.low,t.mid);b.close=t.mid;
  b.meanSpread+=(t.ask-t.bid-b.meanSpread)/b.count;b.up+=Number(move>0);b.down+=Number(move<0);b.ewmaMove=.1*move+.9*b.ewmaMove;
  s.last=t;return closed;
 }
 snapshot(now){return [...this.states].map(([symbol,s])=>({symbol,accepted:s.accepted,rejected:s.rejected,gaps:s.gaps,last_tick:s.last?iso(s.last.t):null,age_ms:s.last?now-s.last.t:null,spread:s.last?s.last.ask-s.last.bid:null,current_minute_ticks:s.bar?.count??0,model_samples:s.model.n,brier:s.model.n?s.model.brier/s.model.n:null,accuracy:s.model.n?s.model.correct/s.model.n:null,execution_enabled:false}));}
}
module.exports={validTick,StreamBrain,restoreModel,learner};
