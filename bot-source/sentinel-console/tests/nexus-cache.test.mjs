function closedDisplayBars(payload,tf,now){
 const p={H1:3600000,M15:900000}[tf];
 if(!p||!Number.isSafeInteger(now)||!payload||payload.coverage!=="complete"||payload.truncated===true||!Array.isArray(payload.candles)||payload.candles.length>1500||(payload.timeBasis!==undefined&&!["UTC","utc"].includes(payload.timeBasis)))return null;
 const n=v=>typeof v==="number"?v:typeof v==="string"&&/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v)?Number(v):NaN;
 const ts=v=>{if(typeof v==="number")return v<1e11?v*1000:v;if(typeof v!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(v))return NaN;const t=Date.parse(v);if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,19)!==v.slice(0,19))return NaN;return t};
 let prev=-Infinity;const bars=[];
 for(const x of payload.candles){const t=ts(x?.timestamp??x?.time),[o,h,l,c]=[x?.open,x?.high,x?.low,x?.close].map(n);if(!Number.isSafeInteger(t)||t<Date.UTC(1990,0,1)||t%p!==0||t>now||t<=prev||![o,h,l,c].every(x=>Number.isFinite(x)&&x>0)||h<Math.max(o,c)||l>Math.min(o,c))return null;prev=t;if(t+p<=now)bars.push({at:new Date(t).toISOString(),o,h,l,c})}
 return bars.slice(-320);
}

function displayBatchRows(batch){
 if(!Array.isArray(batch)||batch.length>3)return [];
 const out=new Map(),sym=x=>typeof x==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(x);
 for(const x of batch){if(!sym(x.symbol)||!sym(x.native)||x.tf!=="H1"||!Array.isArray(x.bars))continue;for(const b of x.bars){const row={symbol:x.symbol,native:x.native,tf:x.tf,...b};out.set([row.symbol,row.native,row.tf,row.at].join("|"),row)}}
 return [...out.values()].slice(0,960);
}

async function persistDisplayBars(sql,id,batch,deadline,clock=Date.now){
 const rows=displayBatchRows(batch);
 if(!rows.length)return {status:"NO_VALID_BARS",received:0};
 if(deadline-clock()<6500)return {status:"BUDGET_EXHAUSTED",received:rows.length};
 try{const x=await sql("WITH inserted AS (INSERT INTO sentinel_nexus_market_candles(account_id,symbol,native_symbol,timeframe,bar_time,open,high,low,close) SELECT $1,x.symbol,x.native,x.tf,x.at,x.o,x.h,x.l,x.c FROM jsonb_to_recordset($2::jsonb) AS x(symbol text,native text,tf text,at timestamptz,o numeric,h numeric,l numeric,c numeric) ON CONFLICT(account_id,symbol,native_symbol,timeframe,bar_time) DO NOTHING RETURNING 1) SELECT count(*)::int AS inserted FROM inserted",[id,JSON.stringify(rows)],5000);return {status:"STORED",received:rows.length,inserted:Number(x[0]?.inserted??0)}}catch(_){return {status:"CACHE_WRITE_UNAVAILABLE",received:rows.length}}
}
async function testCache(){
 let n=0;const ck=(b,s)=>{if(!b)throw Error("FAIL:"+s);n++};
 const now=Date.parse("2026-12-02T21:15:00Z"),t=Date.parse("2026-12-02T20:00:00Z"),bar=at=>({timestamp:at,open:100,high:102,low:99,close:101}),p={coverage:"complete",timeBasis:"utc",candles:[bar(t),bar(t+3600000)]};
 const a=closedDisplayBars(p,"H1",now);ck(a.length===1&&a[0].at==="2026-12-02T20:00:00.000Z","exclude open");
 for(const bad of [{...p,coverage:"partial"},{...p,truncated:true},{...p,timeBasis:"broker"},{...p,candles:[bar(t+1)]},{...p,candles:[bar(t),bar(t)]},{...p,candles:[bar(t+7200000)]},{...p,candles:[bar("2026-12-02T20:00:00")]},{...p,candles:[{...bar(t),open:true}]},{...p,candles:[{...bar(t),high:90}]},{...p,candles:[bar("2026-02-30T20:00:00Z")]}])ck(closedDisplayBars(bad,"H1",now)===null,"bad payload");
 ck(closedDisplayBars({...p,candles:[bar(t/1000)]},"H1",now).length===1,"epoch seconds");ck(closedDisplayBars({...p,candles:[bar("2026-12-02T20:00:00+00:00")]},"H1",now).length===1,"UTC offset");ck(closedDisplayBars({...p,candles:[bar(t-7200000),bar(t)]},"H1",now).length===2,"gaps preserved");
 const b=[{symbol:"US500",native:"SPX500",tf:"H1",bars:a}];ck(displayBatchRows([...b,...b]).length===1,"dedupe");ck(displayBatchRows([{...b[0],native:"../../"}]).length===0,"symbol validation");
 let calls=0;const sql=async(q,args,timeout)=>{calls++;ck(q.includes("sentinel_nexus_market_candles")&&q.includes("DO NOTHING")&&timeout===5000,"isolated cache");ck(args[0]==="demo"&&JSON.parse(args[1])[0].native==="SPX500","scope");return [{inserted:1}]};
 ck((await persistDisplayBars(sql,"demo",b,now+7000,()=>now)).inserted===1&&calls===1,"persist");ck((await persistDisplayBars(sql,"demo",b,now+1000,()=>now)).status==="BUDGET_EXHAUSTED"&&calls===1,"deadline");ck((await persistDisplayBars(async()=>{throw Error("test")},"demo",b,now+7000,()=>now)).status==="CACHE_WRITE_UNAVAILABLE","failure");
 return n;
}
console.log(JSON.stringify({first:await testCache(),second:await testCache()}));
