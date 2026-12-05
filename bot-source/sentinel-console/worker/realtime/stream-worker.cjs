"use strict";
const crypto=require("node:crypto");
const {neon}=require("@neondatabase/serverless");
const {validTick,StreamBrain}=require("./stream-brain.cjs");
const WANTED=["XAUUSD","XAGUSD","NAS100","US500","US30","GER40","UK100","GBPUSD","USDJPY","AUDUSD","USDCAD","USDCHF","EURUSD","EURGBP","BTCUSD","ETHUSD"];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let stopping=false,activeSocket=null,httpServer=null;
const publicStatus={state:"CONNECTING",updated_at:null,accepted:0,active_symbols:0,learning_samples:0,execution_enabled:false};
function stop(){stopping=true;activeSocket?.close();httpServer?.close();}
process.on("SIGTERM",stop);process.on("SIGINT",stop);
const log=(event,extra={})=>console.log(JSON.stringify({event,...extra,execution_enabled:false}));
function decrypt(cipher){const key=process.env.MT5_CLOUD_ENCRYPTION_KEY;if(!/^[a-f0-9]{64}$/i.test(key||""))throw Error("KEY_UNAVAILABLE");const [iv,tag,body]=String(cipher).split(".").map(x=>Buffer.from(x,"base64"));const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),iv);d.setAuthTag(tag);return Buffer.concat([d.update(body),d.final()]).toString("utf8");}
async function read(token,path){if(!/^\/v1\/accounts(?:\/[A-Za-z0-9_-]{3,128}(?:\/symbols)?)?$/.test(path))throw Error("READ_PATH_BLOCKED");const r=await fetch("https://api.tickerall.com"+path,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error("BROKER_READ_FAILED");return r.json();}
async function session(sql,token,brainRef){
 const raw=await read(token,"/v1/accounts"),arr=Array.isArray(raw)?raw:raw?.accounts;
 const a=(Array.isArray(arr)?arr:[]).filter(x=>x?.broker==="mt5"&&x.isDemo===true&&x.hot===true&&x.server==="FusionMarkets-Demo");
 if(a.length!==1)throw Error("UNIQUE_DEMO_REQUIRED");
 const id=a[0].id,acct=await read(token,"/v1/accounts/"+id);
 if(acct?.id!==id||acct.broker!=="mt5"||acct.isDemo!==true||acct.status!=="online"||acct.account?.accountType!=="demo")throw Error("DEMO_NOT_VERIFIED");
 const cat=await read(token,"/v1/accounts/"+id+"/symbols"),names=Array.isArray(cat)?cat:cat?.symbols;
 const symbols=new Set(WANTED.filter(s=>Array.isArray(names)&&names.filter(n=>n===s).length===1));
 if(!symbols.size)throw Error("NO_EXACT_SYMBOLS");
 const rows=await sql`SELECT symbol,model FROM sentinel_stream.model_state`;
 const models=Object.fromEntries(rows.map(r=>[r.symbol,r.model]));
 const brain=new StreamBrain(symbols,models);brainRef.current=brain;
 const queue=[];let running=true,opened=false,lastMessage=Date.now(),flushBusy=false,dbFailures=0,dropped=0;
 const flush=async()=>{
  if(flushBusy)return;flushBusy=true;
  const batch=queue.splice(0,200);
  try{
   if(batch.length){const payload=JSON.stringify(batch);await sql`WITH input AS (SELECT * FROM jsonb_to_recordset(${payload}::jsonb) AS x(symbol text,minute timestamptz,model jsonb,complete boolean,ticks int)), ins AS (INSERT INTO sentinel_stream.minute_features(symbol,minute,payload) SELECT j->>'symbol',(j->>'minute')::timestamptz,j FROM jsonb_array_elements(${payload}::jsonb) j ON CONFLICT DO NOTHING RETURNING symbol,minute), latest AS (SELECT DISTINCT ON (i.symbol) i.symbol,i.minute,i.model FROM input i JOIN ins USING(symbol,minute) ORDER BY i.symbol,i.minute DESC) INSERT INTO sentinel_stream.model_state(symbol,minute,model) SELECT symbol,minute,model FROM latest ON CONFLICT(symbol) DO UPDATE SET minute=EXCLUDED.minute,model=EXCLUDED.model WHERE sentinel_stream.model_state.minute<EXCLUDED.minute`;}
   const snapshot=brain.snapshot(Date.now());
   await sql`INSERT INTO sentinel_stream.status(id,observed_at,payload) VALUES(1,now(),${JSON.stringify({connected:opened&&running,symbols:snapshot,dropped,db_failures:dbFailures,execution_enabled:false})}::jsonb) ON CONFLICT(id) DO UPDATE SET observed_at=now(),payload=EXCLUDED.payload`;
   Object.assign(publicStatus,{state:opened&&running?"STREAMING":"DISCONNECTED",updated_at:new Date().toISOString(),accepted:snapshot.reduce((a,x)=>a+x.accepted,0),active_symbols:snapshot.filter(x=>x.age_ms!==null&&x.age_ms<15000).length,learning_samples:snapshot.reduce((a,x)=>a+x.model_samples,0)});
   dbFailures=0;log("STREAM_HEARTBEAT",{connected:opened&&running,accepted:snapshot.reduce((a,x)=>a+x.accepted,0),symbols:snapshot.filter(x=>x.age_ms!==null&&x.age_ms<15000).length,learning_samples:snapshot.reduce((a,x)=>a+x.model_samples,0),dropped});
  }catch(_){dbFailures++;if(queue.length+batch.length<=500)queue.unshift(...batch);else dropped+=batch.length;if(dbFailures>=3){running=false;activeSocket?.close();}}
  finally{flushBusy=false;}
 };
 try{
  await new Promise(resolve=>{
   let socket;const finish=()=>{if(!running){resolve();return;}running=false;try{socket?.close()}catch(_){}resolve();};
   try{
    socket=new WebSocket("wss://api.tickerall.com/v1/stream?token="+encodeURIComponent(token));activeSocket=socket;
    socket.addEventListener("open",()=>{opened=true;socket.send(JSON.stringify({type:"subscribe",channels:[{kind:"ticks",accountId:id,symbols:[...symbols]}],correlationId:"sentinel-stream-brain"}));log("STREAM_CONNECTED",{symbols:[...symbols]});});
    socket.addEventListener("message",e=>{lastMessage=Date.now();if(typeof e.data!=="string"||e.data.length>65536)return;let x;try{x=JSON.parse(e.data)}catch(_){return}if(x?.type==="subscribed"){log("STREAM_SUBSCRIPTION",{rejected:Array.isArray(x.rejected)?x.rejected.length:0});if(Array.isArray(x.rejected)&&x.rejected.length)finish();return}if(x?.type==="error"){finish();return}if(x?.type!=="tick")return;const t=validTick(x,id,symbols,Date.now());if(!t){brain.reject(x?.symbol);return}const closed=brain.onTick(t);if(closed){if(queue.length<500)queue.push(closed);else{dropped++;finish();}}});
    socket.addEventListener("error",finish);socket.addEventListener("close",finish);
   }catch(_){finish();}
   const timer=setInterval(()=>{if(!running||stopping||Date.now()-lastMessage>45000){clearInterval(timer);finish();return;}void flush();},10000);
  });
 }finally{brain.disconnect();opened=false;running=false;activeSocket=null;while(flushBusy)await delay(100);await flush();}
}
async function main(){
 if(!process.env.STREAM_DATABASE_URL)throw Error("STREAM_DB_REQUIRED");const sql=neon(process.env.STREAM_DATABASE_URL);const brainRef={};let retry=2000;
 while(!stopping){const started=Date.now();try{const r=await sql`SELECT cipher_value FROM sentinel_stream.provider_config WHERE id=1`;if(r.length!==1)throw Error("CONFIG_UNAVAILABLE");await session(sql,decrypt(r[0].cipher_value),brainRef);if(Date.now()-started>60000)retry=2000;}catch(e){log("STREAM_RECONNECT",{reason:/^[A-Z_]{1,60}$/.test(e?.message)?e.message:"UNAVAILABLE"});}if(!stopping){await delay(retry);retry=Math.min(60000,retry*2);}}
}
if(process.env.PORT){
 const http=require("node:http");
 httpServer=http.createServer((req,res)=>{
  if(req.method!=="GET"||!["/","/health"].includes(req.url)){res.writeHead(404);res.end();return;}
  res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
  // No account IDs, prices, symbols, credentials, positions or strategy data exposed.
  res.end(JSON.stringify({service:"sentinel-research",status:publicStatus.state,execution_enabled:false}));
 });
 httpServer.listen(Number(process.env.PORT),"0.0.0.0");
}
main().catch(()=>{log("STREAM_FATAL");stop();process.exitCode=1;});
