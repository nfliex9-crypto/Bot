const SMART=Object.freeze(["XAUUSD","XAGUSD","NAS100","US500","US30","GER40","GBPUSD","USDJPY","AUDUSD","USDCAD","USDCHF","EURGBP"]);
function smartUniverse(catalog){const xs=Array.isArray(catalog)?catalog:catalog?.symbols;if(!Array.isArray(xs))return [];return SMART.filter(s=>xs.filter(x=>x===s).length===1)}

function smartRotation(symbols,scheduled){if(!Array.isArray(symbols)||!symbols.length||!Number.isSafeInteger(scheduled)||scheduled<0)return [];const offset=Math.floor(scheduled/300000)*4%symbols.length;return Array.from({length:Math.min(4,symbols.length)},(_,i)=>symbols[(offset+i)%symbols.length])}

function scoreOpportunity(x,now){
 const result={symbol:x?.symbol??null,status:"NOT_READY",score:null,components:null,side:null,family:null,bar_at:null,quote_at:null,execution_enabled:false,edge_verified:false};
 const fail=r=>({...result,status:r});
 const n=y=>typeof y==="number"&&Number.isFinite(y),clip=(v,a,b)=>Math.max(a,Math.min(b,v));
 if(!SMART.includes(x?.symbol))return fail("OUTSIDE_RESEARCH_SCOPE");
 if(!Number.isSafeInteger(now)||!x.entry?.ok||!x.context?.ok)return fail("HISTORY_NOT_READY");
 const m=x.entry.bars,h=x.context.bars;
 const strict=(b,period,min,maxAge)=>Array.isArray(b)&&b.length>=min&&b.every((v,i)=>Number.isSafeInteger(v.time)&&v.time%period===0&&v.time+period<=now&&(!i||v.time>b[i-1].time)&&[v.open,v.high,v.low,v.close].every(p=>n(p)&&p>0)&&v.high>=Math.max(v.open,v.close)&&v.low<=Math.min(v.open,v.close))&&now-b.at(-1).time-period<=maxAge;
 if(!strict(m,900000,110,960000)||!strict(h,3600000,90,7200000)||m.slice(-28).some((b,i,a)=>i>0&&b.time-a[i-1].time!==900000))return fail("CLOSED_BAR_QUALITY_GATE");
 if(!Array.isArray(x.signals)||!x.signals.length)return fail("NO_CLOSED_BAR_SIGNAL");
 const signals=x.signals.filter(s=>s&&[-1,1].includes(s.side)&&["trend_pullback","donchian_breakout","range_sweep_reclaim"].includes(s.family)&&s.bar_time===m.at(-1).time&&n(s.atr)&&s.atr>0&&n(s.stop_atr)&&s.stop_atr>0);
 if(!signals.length)return fail("INVALID_SIGNAL");
 if(x.regime==="SHOCK")return fail("SHOCK_REGIME");
 if(!x.flat_verified)return fail("EXPOSURE_NOT_FLAT_VERIFIED");
 const t=x.tick;
 if(!t||t.symbol!==x.symbol||t.broker_clock_verified!==true||!Number.isSafeInteger(t.source_at)||now-t.source_at<0||now-t.source_at>15000||!n(t.bid)||!n(t.ask)||t.bid<=0||t.ask<=t.bid)return fail("BROKER_CLOCK_REQUIRED");
 const spec=x.spec;if(!spec||spec.name!==x.symbol||spec.specSource!=="broker"||!n(spec.tickSize)||spec.tickSize<=0||!n(spec.tickValueAccount)||spec.tickValueAccount<=0||spec.tickValueCurrency?.source!=="wire"||spec.tickValueCurrency?.code!==x.currency||!n(spec.volumeMin)||spec.volumeMin<=0||!n(spec.volumeStep)||spec.volumeStep<=0||!n(spec.volumeMax)||spec.volumeMax<spec.volumeMin||!n(spec.point)||spec.point<=0||!Number.isInteger(spec.stopLevel)||spec.stopLevel<0||!Number.isInteger(spec.freezeLevel)||spec.freezeLevel<0)return fail("BROKER_CONTRACT_NOT_VERIFIED");
 const last=m.at(-1),mid=(t.ask+t.bid)/2,spread=t.ask-t.bid;
 const rows=[];
 for(const s of signals){
 if(Math.abs(mid-last.close)>3*s.atr+spread)continue;
 const friction=spread/(s.atr*s.stop_atr);
 if(!n(friction)||friction>.20)continue;
 const loc=last.high>last.low?clip(s.side*(2*(last.close-last.low)/(last.high-last.low)-1),0,1):0;
 const body=clip(s.side*(last.close-last.open)/s.atr,0,1);
 const hs=h.slice(-21),path=hs.slice(1).reduce((a,b,i)=>a+Math.abs(b.close-hs[i].close),0);
 const efficiency=path>0?clip(s.side*(hs.at(-1).close-hs[0].close)/path,0,1):0;
 const perf=(Array.isArray(x.performance)?x.performance:[]).find(p=>p.family===s.family);
 const net=perf?.net,loss=perf?.loss,gain=perf?.gain,count=perf?.count;
 const historyKnown=Number.isSafeInteger(count)&&count>=30&&n(net)&&n(loss)&&n(gain)&&loss>0;
 const comp={signal:30*(.5*loc+.5*body),momentum:25*efficiency,friction:20*clip(1-friction/.2,0,1),history:historyKnown?15*clip((gain/loss-1)/.5,0,1):null,exposure:10};
 const score=Math.round(Object.values(comp).reduce((a,b)=>a+(b??0),0)*100)/100;
 rows.push({...result,status:"RANKED_RESEARCH_ONLY",score,components:Object.fromEntries(Object.entries(comp).map(([k,v])=>[k,v===null?null:Math.round(v*100)/100])),side:s.side===1?"LONG":"SHORT",family:s.family,bar_at:new Date(s.bar_time).toISOString(),quote_at:new Date(t.source_at).toISOString(),historical_trades:Number.isSafeInteger(count)?count:null,history_supported:historyKnown,spread_to_stop:friction,execution_enabled:false});
 }
 return rows.sort((a,b)=>b.score-a.score||a.family.localeCompare(b.family)||a.side.localeCompare(b.side))[0]||fail("PRICE_OR_SPREAD_GATE");
}

function smartOrder(rows){return rows.slice().sort((a,b)=>(b.score??-1)-(a.score??-1)||SMART.indexOf(a.symbol)-SMART.indexOf(b.symbol))}
function tests(){
 let n=0;const ck=(b,s)=>{if(!b)throw Error("TEST:"+s);n++};
 const t=Date.parse("2026-12-03T05:15:00Z");
 const bars=(period,length)=>Array.from({length},(_,i)=>{const a=100+i*.01;return {time:Math.floor(t/period)*period-(length-i)*period,open:a,high:a+.02,low:a-.01,close:a+.01}});
 const m=bars(900000,120),h=bars(3600000,100),last=m.at(-1),signal={family:"trend_pullback",side:1,bar_time:last.time,atr:.1,stop_atr:1.5};
 const x={symbol:"XAUUSD",entry:{ok:true,bars:m},context:{ok:true,bars:h},signals:[signal],regime:"TREND",flat_verified:true,currency:"EUR",tick:{symbol:"XAUUSD",broker_clock_verified:true,source_at:t-1000,bid:last.close-.001,ask:last.close+.001},spec:{name:"XAUUSD",specSource:"broker",tickSize:.001,tickValueAccount:1,tickValueCurrency:{source:"wire",code:"EUR"},volumeMin:.01,volumeMax:1,volumeStep:.01,point:.001,stopLevel:0,freezeLevel:0}};
 const r=scoreOpportunity(x,t);ck(r.score!==null&&r.score<=85&&!r.history_supported&&!r.execution_enabled,"unknown history");
 ck(scoreOpportunity({...x,performance:[{family:signal.family,count:30,net:100,gain:200,loss:100}]},t).score>r.score,"history");
 for(const [changes,expected] of [[{symbol:"BTCUSD"},"OUTSIDE_RESEARCH_SCOPE"],[{symbol:"EURUSD"},"OUTSIDE_RESEARCH_SCOPE"],[{entry:{ok:false}},"HISTORY_NOT_READY"],[{signals:[]},"NO_CLOSED_BAR_SIGNAL"],[{signals:[{...signal,side:0}]},"INVALID_SIGNAL"],[{regime:"SHOCK"},"SHOCK_REGIME"],[{flat_verified:false},"EXPOSURE_NOT_FLAT_VERIFIED"],[{tick:{...x.tick,source_at:t-16000}},"BROKER_CLOCK_REQUIRED"],[{tick:{...x.tick,broker_clock_verified:false}},"BROKER_CLOCK_REQUIRED"],[{spec:{...x.spec,tickValueCurrency:{source:"override",code:"EUR"}}},"BROKER_CONTRACT_NOT_VERIFIED"],[{tick:{...x.tick,bid:last.close-.025,ask:last.close+.025}},"PRICE_OR_SPREAD_GATE"]])ck(scoreOpportunity({...x,...changes},t).status===expected,expected);
 ck(scoreOpportunity({...x,entry:{ok:true,bars:m.filter((_,i)=>i!==m.length-3)}},t).status==="CLOSED_BAR_QUALITY_GATE","gap");
 ck(smartUniverse({symbols:[...SMART,"BTCUSD","EURUSD","XAUUSD"]}).length===11,"duplicate exact");
 const seen=new Set();for(let i=0;i<3;i++)for(const s of smartRotation(SMART,t+i*300000))seen.add(s);ck(seen.size===12,"rotation");
 ck(smartOrder([{symbol:"XAGUSD",score:20},{symbol:"XAUUSD",score:10},{symbol:"NAS100",score:null}])[0].symbol==="XAGUSD","rank not asset bias");
 ck(smartRotation([],t).length===0,"empty rotation");
 ck(scoreOpportunity({...x,signals:[{...signal,family:"donchian_breakout",side:-1},signal]},t).family==="trend_pullback","best signal not alphabetical");
 return n;
}
import test from 'node:test';
import assert from 'node:assert/strict';
test('V11 bounded market ranking checks',()=>{assert.equal(tests(),19);assert.equal(tests(),19)});
