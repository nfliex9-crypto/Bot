// New, independent service. No shared research-worker permissions, no secrets in source.
import crypto from "node:crypto";
import gateway from "../order-gateway/gateway.cjs";
import providerModule from "../cloud-trader/provider.js";
import ticks from "./broker-ticks.cjs";
const {streamProbeV2}=ticks;
const iso=t=>new Date(t).toISOString(),safe=s=>String(s||"").replace(/[^A-Z0-9_]/gi,"_").slice(0,90);
const cfg=()=>{const conn=process.env.DEMO_DATABASE_URL,key=process.env.MT5_CLOUD_ENCRYPTION_KEY;if(!conn||!key)return null;try{const u=new URL(conn);if(!u.hostname.endsWith(".neon.tech")||decodeURIComponent(u.username)!=="sentinel_demo_executor"||!["postgres:","postgresql:"].includes(u.protocol)||!/^[a-f0-9]{64}$/i.test(key))return null;return {conn,key,host:u.hostname};}catch{return null;}};
const decrypt=(cipher,key)=>{const a=String(cipher).split(".");if(a.length!==3)throw Error("INVALID_ENCRYPTED_TOKEN");const d=crypto.createDecipheriv("aes-256-gcm",Buffer.from(key,"hex"),Buffer.from(a[0],"base64"));d.setAuthTag(Buffer.from(a[1],"base64"));return Buffer.concat([d.update(Buffer.from(a[2],"base64")),d.final()]).toString("utf8");};
async function db(c,q,params=[]){const r=await fetch("https://"+c.host+"/sql",{method:"POST",headers:{"Content-Type":"application/json","Neon-Connection-String":c.conn,"Neon-Raw-Text-Output":"false","Neon-Array-Mode":"false"},body:JSON.stringify({query:q,params}),redirect:"error",signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error("DB_UNAVAILABLE");const j=await r.json();if(!Array.isArray(j.rows))throw Error("DB_INVALID");return j.rows;}

const {provider}=providerModule;
const arr=(x,k)=>Array.isArray(x)?x:x?.[k];
export async function runGatewayCycle({sql,read,quote,token,dryRun=true,clock=Date.now,fetcher=fetch}){
 const policies=await sql("SELECT p.* FROM sentinel_gateway.account_policy p JOIN sentinel_stream.meta_account_binding b ON b.id=1 AND b.provider_id=p.account_id AND b.server=p.server WHERE p.enabled=true AND p.server='MetaQuotes-Demo'");
 if(policies.length!==1)return {status:"ACCOUNT_POLICY_NOT_APPROVED",orders_sent:0};
 const p=policies[0],id=p.account_id;
 const [roster,detail,oo,hh]=await Promise.all([read.accounts(),read.account(id),read.orders(id),read.history(id)]);
 if(!gateway.verifiedDemo(p,roster,detail))return {status:"DEMO_IDENTITY_UNVERIFIED",orders_sent:0};
 const rec=await gateway.reconcile(sql,id,detail.positions,arr(oo,"orders"),arr(hh,"trades"));
 if(rec.blocked||rec.owned)return {status:"RECONCILIATION_OR_ACTIVE_POSITION",orders_sent:0,rec};
 // Refuse to coexist with the historical executor's unresolved journal.
 const old=await sql("SELECT count(*)::int AS n FROM public.sentinel_cloud_trader_intents WHERE account_id=$1 AND status IN('RESERVED','SUBMITTING','UNKNOWN','ACK_PENDING_RECONCILIATION')",[id]);
 const meta=await sql("SELECT count(*)::int AS n FROM sentinel_demo_exec.intents WHERE status IN('SUBMITTING','UNKNOWN','ACK','OPEN')");
 if(Number(old[0]?.n)!==0||Number(meta[0]?.n)!==0)return {status:"LEGACY_JOURNAL_UNRESOLVED",orders_sent:0};
 const plans=await sql("SELECT p.plan FROM sentinel_gateway.proposal p JOIN sentinel_gateway.strategy_approval a USING(account_id,strategy_id,symbol) WHERE p.account_id=$1 AND a.revoked_at IS NULL AND a.approved_at<=now() AND a.expires_at>now()+interval '20 seconds' AND p.observed_at>now()-interval '1 hour' ORDER BY p.observed_at DESC LIMIT 20",[id]);
 const plan=plans.map(x=>typeof x.plan==="string"?JSON.parse(x.plan):x.plan).find(x=>gateway.validSignal(x,clock()));
 if(!plan){await sql("INSERT INTO sentinel_gateway.decision(account_id,reason,status) VALUES($1,'NO_FRESH_APPROVED_PROPOSAL','NOT_SENT')",[id]);return {status:"NO_FRESH_APPROVED_PROPOSAL",orders_sent:0,rec};}
 return gateway.execute({sql,read,quote,token,accountId:id,signal:plan,dryRun,clock,fetcher});
}
export default {async fetch(request){
 if(request.method!=="POST")return new Response("Method not allowed",{status:405});
 const mark=request.headers.get("x-neon-trigger-invocation-id");let x;try{x=await request.json();}catch{return new Response("Bad request",{status:400});}
 if(!mark||mark.length<8||mark.length>256||x?.version!==1||x.invocation_id!==mark||x.trigger?.name!=="sentinel-meta-demo-execution"||x.trigger?.type!=="schedule")return new Response("Unauthorized",{status:401});
 const c=cfg();if(!c)return Response.json({status:"EXECUTOR_CONFIGURATION_REQUIRED",orders_sent:0});
 // Deployment defaults to dry-run. Explicit post-review release configuration is required for orders.
 const dryRun=process.env.SENTINEL_DEMO_GATEWAY_MODE!=="DEMO_APPROVED";
 const sql=(q,p)=>db(c,q,p);let result;
 try{
  const keys=await sql("SELECT cipher_value FROM sentinel_demo_exec.provider_config LIMIT 1");
  if(keys.length!==1)throw Error("CONFIGURATION_REQUIRED");
  const token=decrypt(keys[0].cipher_value,c.key),read=provider(token);
  const quote=async(id,s)=>{const p=await streamProbeV2(token,id,[s],{budgetMs:8000});return p.transport?.rejected>0?null:p.ticks?.[s];};
  result=await runGatewayCycle({sql,read,quote,token,dryRun});
 }catch{result={status:"GATEWAY_RUNTIME_OR_DATABASE_ERROR",orders_sent:0};}
 console.info(JSON.stringify({event:"SENTINEL_GATEWAY_CYCLE",status:result.status,reason:result.reason??null,orders_sent:result.orders_sent??0,dry_run:dryRun}));
 return Response.json(result);
}};
