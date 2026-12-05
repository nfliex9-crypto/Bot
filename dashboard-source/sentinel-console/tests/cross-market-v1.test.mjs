const MARKET_GROUPS=[["XAGUSD"],["US500","SPX500","SP500"],["US30","DJ30"],["GER40","DAX40","DE40"],["UK100","FTSE100"],["USOIL","WTI","XTIUSD"],["UKOIL","BRENT","XBRUSD"],["USDJPY"],["GBPUSD"],["AUDUSD"],["USDCAD"],["USDCHF"],["EURGBP"],["ETHUSD"],["SOLUSD"],["VIX","VOLX"],["DXY","USDX"]];
function discoverUniverse(catalog,groups){
 const raw=Array.isArray(catalog)?catalog:catalog?.symbols;
 if(!Array.isArray(raw))return [];
 const names=[...new Set(raw.filter(x=>typeof x==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(x)))];
 const out=[];
 for(const aliases of groups){
  let candidates=names.filter(x=>aliases.includes(x.toUpperCase()));
  if(!candidates.length)candidates=names.filter(x=>aliases.some(a=>x.toUpperCase().startsWith(a)&&x.length<=a.length+4));
  if(candidates.length===1&&!out.some(x=>x.native===candidates[0]))out.push({symbol:aliases[0],native:candidates[0]});
 }
 return out;
}
function rotateUniverse(xs,now,limit=3){
 if(!Array.isArray(xs)||!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(limit)||limit<1||limit>3)return [];
 if(xs.length<=limit)return xs.slice();
 const offset=(Math.floor(now/300000)*limit)%xs.length;
 return Array.from({length:limit},(_,i)=>xs[(offset+i)%xs.length]);
}
function hourlyReturns(bars,now){
 const hour=3600000;
 if(!Array.isArray(bars)||!Number.isSafeInteger(now)||bars.length<2||bars.length>10000)return null;
 let prev=null;const out=[];
 for(const b of bars){
  if(!Number.isSafeInteger(b?.time)||b.time%hour!==0||b.time+hour>now||typeof b.close!=="number"||!Number.isFinite(b.close)||b.close<=0||prev&&b.time<=prev.time)return null;
  if(prev&&b.time-prev.time===hour){const value=Math.log(b.close)-Math.log(prev.close);if(!Number.isFinite(value))return null;out.push({time:b.time+hour,value})}
  prev=b;
 }
 return out;
}
function pearson(a,b){
 if(a.length!==b.length||a.length<48)return null;
 const n=a.length,am=a.reduce((s,v)=>s+v,0)/n,bm=b.reduce((s,v)=>s+v,0)/n;
 let ab=0,aa=0,bb=0;
 for(let i=0;i<n;i++){const x=a[i]-am,y=b[i]-bm;ab+=x*y;aa+=x*x;bb+=y*y}
 if(!(aa>1e-18&&bb>1e-18))return null;
 const r=ab/Math.sqrt(aa*bb);return Number.isFinite(r)?Math.max(-1,Math.min(1,r)):null;
}
function linkStats(a,b,lag=0){
 if(!Array.isArray(a)||!Array.isArray(b)||![0,1,-1].includes(lag))return {n:0,r:null};
 const map=new Map(b.map(x=>[x.time,x.value]));const aa=[],bb=[];
 for(const x of a){const y=map.get(x.time+lag*3600000);if(Number.isFinite(y)){aa.push(x.value);bb.push(y)}}
 return {n:aa.length,r:pearson(aa,bb)};
}
function momentumStats(r,now){
 if(!Array.isArray(r)||r.length<24)return {status:"INSUFFICIENT_RETURNS"};
 const recent=r.slice(-24),last=recent.at(-1),age=now-last.time;
 if(age<0||age>2*3600000)return {status:"STALE"};
 if(recent.some((x,i)=>i>0&&x.time-recent[i-1].time!==3600000))return {status:"GAPPED_WINDOW"};
 const sum=recent.reduce((s,x)=>s+x.value,0),avg=sum/24;
 const sd=Math.sqrt(recent.reduce((s,x)=>s+(x.value-avg)**2,0)/23);
 return {status:"RESEARCH_READY",last_closed_at:new Date(last.time).toISOString(),return_24h_pct:100*Math.expm1(sum),hourly_vol_pct:100*sd,momentum_z:sd>1e-9?sum/(sd*Math.sqrt(24)):null};
}
function radarSnapshot(entries,now,universe,chosen){
 const output={version:"cross-market-v1",as_of:new Date(now).toISOString(),scope:"H1_BROKER_RESEARCH_ONLY",execution_enabled:false,auto_promotion:false,universe,selected:chosen,markets:[],links:[]};
 const series=new Map();
 for(const x of entries){
  const rr=x.history?.ok===true?hourlyReturns(x.history.bars,now):null;
  const stats=rr?momentumStats(rr,now):{status:x.history?.ok===true?"INVALID_HOURLY_BARS":x.history?.reason||"DATA_UNAVAILABLE"};
  output.markets.push({symbol:x.symbol,native:x.native,return_samples:rr?.length||0,...stats});
  if(rr&&rr.length>=48&&rr.at(-1).time>=now-2*3600000)series.set(x.symbol,rr);
 }
 const names=[...series.keys()].sort();
 for(let i=0;i<names.length;i++)for(let j=i+1;j<names.length;j++){
  const a=names[i],b=names[j],r=linkStats(series.get(a),series.get(b)),lead=linkStats(series.get(a),series.get(b),1),reverse=linkStats(series.get(b),series.get(a),1);
  output.links.push({a,b,same_hour:r,a_then_b_next_hour:lead,b_then_a_next_hour:reverse,interpretation:"EXPLORATORY_NOT_VALIDATED"});
 }
 return output;
}
async function collectRadar(read,id,catalog,core,now,deadline,clock=Date.now){
 const universe=discoverUniverse(catalog,MARKET_GROUPS),selected=rotateUniverse(universe,now,3),extra=[];
 if(clock()+18000<=deadline){
  await Promise.all(selected.map(async x=>{
   let h;
   try{h=await read(id,x.native)}catch(_){h={ok:false,reason:"HISTORY_REQUEST_FAILED"}}
   extra.push({...x,history:h});
  }));
 }else for(const x of selected)extra.push({...x,history:{ok:false,reason:"BUDGET_EXHAUSTED"}});
 return radarSnapshot([...core,...extra.sort((a,b)=>a.symbol.localeCompare(b.symbol))],clock(),universe,selected);
}
async function selftest(){
 let n=0;const ck=(b,s)=>{if(!b)throw Error("TEST_FAILED:"+s);n++};
 const hour=3600000,now=Date.parse("2026-12-02T18:00:00Z");
 const mk=(direction=1,len=75)=>Array.from({length:len},(_,i)=>({time:now-(len-i)*hour,close:100*Math.exp(direction*(i*.0001+Math.sin(i*.7)*.001))}));
 const a=hourlyReturns(mk(),now),b=hourlyReturns(mk(-1),now);
 ck(a.length===74,"returns");ck(Math.abs(linkStats(a,a).r-1)<1e-12,"positive");ck(Math.abs(linkStats(a,b).r+1)<1e-12,"negative");
 ck(linkStats(a.slice(0,40),b).r===null,"minimum sample");ck(pearson(Array(50).fill(1),Array(50).fill(1))===null,"constant");
 ck(hourlyReturns([{time:now-hour,close:0},{time:now,close:1}],now)===null,"invalid close");
 ck(hourlyReturns([{time:now-hour,close:1},{time:now,close:2}],now)===null,"unclosed");
 ck(hourlyReturns([{time:now-2*hour,close:1},{time:now-2*hour,close:2}],now)===null,"duplicate");
 ck(hourlyReturns(mk().filter((_,i)=>i!==70),now).length===72,"gap not bridged");
 ck(momentumStats(a,now).status==="RESEARCH_READY","momentum");
 ck(momentumStats(hourlyReturns(mk().filter((_,i)=>i!==70),now),now).status==="GAPPED_WINDOW","gap momentum");
 ck(momentumStats(a,now+3*hour).status==="STALE","stale momentum");
 ck(momentumStats(a.slice(0,10),now).status==="INSUFFICIENT_RETURNS","small sample");
 const cat={symbols:["XAGUSD","SPX500","USDJPYm","USDJPY.pro","ETHUSD","SOLUSD","USDCHF"]};
 const u=discoverUniverse(cat,MARKET_GROUPS);ck(u.some(x=>x.symbol==="US500"&&x.native==="SPX500"),"alias");
 ck(!u.some(x=>x.symbol==="USDJPY"),"ambiguous");ck(!discoverUniverse(null,MARKET_GROUPS).length,"missing catalog");
 ck(rotateUniverse(u,now).length<=3,"rotation bound");
 ck(new Set([...rotateUniverse(u,now),...rotateUniverse(u,now+300000)].map(x=>x.symbol)).size===u.length,"rotation");
 ck(rotateUniverse(u,-1).length===0,"invalid time");
 const rep=radarSnapshot([{symbol:"A",native:"A",history:{ok:true,bars:mk()}},{symbol:"B",native:"B",history:{ok:true,bars:mk(-1)}}],now,[],[]);
 ck(rep.links.length===1&&rep.links[0].same_hour.n===74&&!rep.execution_enabled&&!rep.auto_promotion,"research only");
 ck(rep.links[0].a_then_b_next_hour.n===73,"lead alignment");
 ck(radarSnapshot([{symbol:"A",native:"A",history:{ok:false,reason:"NO_DATA"}}],now,[],[]).markets[0].status==="NO_DATA","failed source");
 let calls=0;const testRead=async()=>{calls++;return {ok:true,bars:mk()}};
 const v=await collectRadar(testRead,"test",cat,[],now,now+20000,()=>now);
 ck(calls===3&&v.markets.length===3&&v.selected.length===3,"budgeted requests");
 const w=await collectRadar(testRead,"test",cat,[],now,now+1000,()=>now);
 ck(calls===3&&w.markets.every(x=>x.status==="BUDGET_EXHAUSTED"),"deadline");
 ck(hourlyReturns([{time:now-3*hour+1,close:1},{time:now-2*hour+1,close:2}],now)===null,"alignment");
 ck(radarSnapshot([{symbol:"A",native:"A",history:{ok:true,reason:"HISTORY_READY",bars:[]}}],now,[],[]).markets[0].status==="INVALID_HOURLY_BARS","invalid accepted history");
 return n;
}
console.log(JSON.stringify({first:await selftest(),second:await selftest()}));
