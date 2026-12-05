function planV11(s,state={},policy={partial_r:"1",partial_fraction:"0.5",trail_atr:"1.5"}){
 // Decimal fixed point, at most eight fractional places. No floating point order arithmetic.
 const Q=100000000n,Z=0n,initial={sequence:-1,phase:"INITIAL",expected_volume:"0",expected_sl:"0",expected_tp:"0",last_bar:-1,fingerprint:"",pending_sequence:-1,protected_volume:"0",protection_target:"0"};
 const st={...initial,...state};
 const wait=(reason,next=st)=>({state:next,intent:{kind:"WAIT",reason,volume:"0",sl:"0",tp:"0"}});
 const d=x=>{if(typeof x!=="string"&&typeof x!=="number")throw Error("NUM");const m=/^(-?)(\d{1,15})(?:\.(\d{1,8}))?$/.exec(String(x));if(!m)throw Error("NUM");return (m[1]? -1n:1n)*(BigInt(m[2])*Q+BigInt((m[3]||"").padEnd(8,"0")))};
 const str=x=>{const a=x<Z?-x:x;return (x<Z?"-":"")+String(a/Q)+(a%Q?"."+String(a%Q).padStart(8,"0").replace(/0+$/,""):"")};
 const grid=(numer,den,step,ceil)=>{if(den<=Z||step<=Z)throw Error("GRID");const div=den*step;let units=numer/div;const r=numer%div;if(ceil&&r>Z)units++;if(!ceil&&r<Z)units--;return units*step};
 const min=(...x)=>x.reduce((a,b)=>a<b?a:b);
 try{
  if(!s||s.fresh!==true||s.owned!==true||typeof s.identity!=="string"||!s.identity||!Number.isSafeInteger(s.sequence)||s.sequence<=st.sequence||!Number.isSafeInteger(s.closed_bar)||s.closed_bar<0||![1,-1].includes(s.side))return wait("STALE_OR_UNOWNED");
  const [v,entry,sl0,v0,sl,tp,bid,ask,tick,vmin,step,dist,cost,close,atr]=["volume","entry","initial_sl","initial_volume","sl","tp","bid","ask","tick_size","volume_min","volume_step","min_distance","cost_distance","close","atr"].map(k=>d(s[k]));
  const [trigger,frac,k]=[policy.partial_r,policy.partial_fraction,policy.trail_atr].map(d),side=BigInt(s.side),px=side===1n?bid:ask;
  if(min(v,entry,sl0,v0,bid,ask,tick,vmin,step,close,atr,trigger,k)<=Z||sl<=Z||min(tp,dist,cost)<Z||ask<bid||v>v0||v<vmin||v0<vmin||frac<=Z||frac>=Q||v%step!==Z||v0%step!==Z||(entry-sl0)*side<=Z)return wait("INVALID_SNAPSHOT");
  const fingerprint=JSON.stringify([s.identity,s.side,str(entry),str(sl0),str(v0)]);if(st.fingerprint&&st.fingerprint!==fingerprint)return wait("IDENTITY_OR_ORIGINAL_RISK_CHANGED");
  const be=st.protection_target!=="0"?d(st.protection_target):grid(entry+side*cost,1n,tick,side===1n);
  if(be<=Z||be%tick!==Z)return wait("INVALID_PROTECTION_TARGET");
  let current=st;let phase=st.phase;
  const at=(phase,extra={})=>({...current,phase,sequence:s.sequence,fingerprint,...extra});
  const protectedAt=target=>(sl-target)*side>=Z;
  const validStop=target=>target>Z&&(px-target)*side>dist&&(target-sl)*side>Z;
  const modify=(target,phase)=>({state:at(phase,{expected_sl:str(target),expected_tp:str(tp),last_bar:s.closed_bar,protected_volume:str(v),protection_target:str(be),pending_sequence:s.sequence}),intent:{kind:"MODIFY_SL",reason:"PROPOSAL_ONLY",volume:"0",sl:str(target),tp:str(tp)}});
  if(phase==="PARTIAL_PENDING"){
   if(v!==d(st.expected_volume)||!Number.isSafeInteger(s.confirmed_partial_sequence)||s.confirmed_partial_sequence!==st.pending_sequence)return wait("PARTIAL_OUTCOME_UNCONFIRMED",at(phase));
   current=at("PROTECT",{protected_volume:str(v),protection_target:str(be)});phase="PROTECT";
  }else if(phase==="BE_PENDING"||phase==="TRAIL_PENDING"){
   if(v!==d(st.protected_volume))return wait("VOLUME_CHANGED_DURING_STOP_UPDATE",at("REVIEW"));
   if(sl!==d(st.expected_sl)||tp!==d(st.expected_tp))return wait("STOP_OUTCOME_UNCONFIRMED",at(phase));
   return wait("STOP_CONFIRMED",at("PROTECTED",{last_bar:Math.max(st.last_bar,s.closed_bar)}));
  }else if(phase==="INITIAL"){
   if(v<v0)return wait("UNATTRIBUTED_VOLUME_REDUCTION",at("REVIEW"));
   if((px-entry)*side*Q<trigger*(entry-sl0)*side)return wait("TARGET_NOT_REACHED",at("INITIAL"));
   const amount=grid(v0*frac,Q,step,false);
   if(amount>=vmin&&v-amount>=vmin)return {state:at("PARTIAL_PENDING",{expected_volume:str(v-amount),pending_sequence:s.sequence,protection_target:str(be)}),intent:{kind:"PARTIAL_CLOSE",reason:"PROPOSAL_ONLY",volume:str(amount),sl:"0",tp:"0"}};
   current=at("PROTECT",{protected_volume:str(v),protection_target:str(be)});phase="PROTECT";
  }else if(!["PROTECT","PROTECTED"].includes(phase))return wait("MANUAL_REVIEW_REQUIRED",at("REVIEW"));
  if(v!==d(current.protected_volume))return wait("UNATTRIBUTED_VOLUME_CHANGE",at("REVIEW"));
  if(phase==="PROTECT"){
   if(protectedAt(be))return wait("PROTECTION_OBSERVED",at("PROTECTED",{last_bar:s.closed_bar}));
   if(validStop(be))return modify(be,"BE_PENDING");
   return wait("WAIT_VALID_PROTECTION_PRICE",at("PROTECT"));
  }
  if(!protectedAt(be))return wait("PROTECTION_LOST",at("REVIEW"));
  if(s.closed_bar<=current.last_bar)return wait("NO_NEW_CLOSED_BAR",at("PROTECTED"));
  const candidate=grid(side===1n?close*Q-k*atr:(close+ask-bid)*Q+k*atr,Q,tick,side===-1n);
  if((candidate-be)*side>=Z&&validStop(candidate))return modify(candidate,"TRAIL_PENDING");
  return wait("NO_SAFE_TRAIL",at("PROTECTED",{last_bar:s.closed_bar}));
 }catch(_){return wait("INVALID_SNAPSHOT")}
}

function v11PositionEvidence({id,account,positions,orders,orderHistory,deals,journal,audit,quoteRows,specs,now}){
 // Only evidence for the existing Demo owner. No trade commands or adoption.
 const out={version:"SENTINEL_V11",mode:"SHADOW_EVIDENCE",execution_enabled:false,cutover_authorized:false,status:"BLOCKED",positions:[],reasons:[]};
 const number=x=>typeof x==="number"&&Number.isFinite(x)?x:null;
 const positive=x=>number(x)!==null&&x>0;
 const ticket=x=>typeof x==="string"&&/^[1-9]\d{0,19}$/.test(x)?x:typeof x==="number"&&Number.isSafeInteger(x)&&x>0?String(x):null;
 const time=x=>typeof x==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x)&&Number.isFinite(Date.parse(x))?Date.parse(x):null;
 function envelope(x,key,paged=false){return x&&typeof x==="object"&&!Array.isArray(x)&&(!Object.hasOwn(x,"accountId")||x.accountId===id)&&Array.isArray(x[key])&&x[key].length<=5000&&x.coverage!=="partial"&&x.truncated!==true&&x.hasMore!==true&&x.nextCursor==null&&(!paged||x.hasMore===false)?x[key]:null}
 if(!Number.isSafeInteger(now)||account?.id!==id||account?.broker!=="mt5"||account?.isDemo!==true||account?.account?.accountType!=="demo"||account?.status!=="online"){out.reasons.push("DEMO_IDENTITY_REQUIRED");return out}
 const ps=envelope(positions,"positions"),os=envelope(orders,"orders"),oh=envelope(orderHistory,"orders",true),ds=envelope(deals,"deals",true),ss=envelope(specs,"specs");
 if(audit?.status!=="MATCHED_READ_ONLY"||!ps||!os||!oh||!Array.isArray(journal)||ps.length!==audit.positions||os.length!==audit.pending_orders){out.reasons.push("BROKER_BOOK_RECONCILIATION_REQUIRED");return out}
 if(!ds)out.reasons.push("COMPLETE_DEAL_HISTORY_REQUIRED");
 if(!ss)out.reasons.push("BROKER_SPECS_REQUIRED");
 if(os.length)out.reasons.push("PENDING_ORDERS_PRESENT");
 if(ps.length>20){out.reasons.push("POSITION_BUDGET_EXCEEDED");return out}
 const qMap=new Map((Array.isArray(quoteRows)?quoteRows:[]).filter(x=>x.tf==="M1").map(x=>[x.symbol,x]));
 for(const p of ps){
  const symbol=typeof p.symbol==="string"&&/^[A-Za-z0-9._#-]{2,24}$/.test(p.symbol)?p.symbol:"UNKNOWN",pt=ticket(p.ticket),side=p.side==="BUY"?1:p.side==="SELL"?-1:0,opened=time(p.openTime);
  const x={symbol,side:side===1?"LONG":side===-1?"SHORT":"UNKNOWN",opened_at:opened!==null?new Date(opened).toISOString():null,age_minutes:opened!==null&&opened<=now?Math.floor((now-opened)/60000):null,entry:positive(p.entryPrice)?p.entryPrice:null,sl:positive(p.stopLoss)?p.stopLoss:null,tp:number(p.takeProfit),volume:positive(p.volume)?p.volume:null,original_sl:null,initial_volume:null,gross_r:null,booked_open_profit:number(p.profit),original_risk_verified:false,clock_verified:false,spec_verified:false,proposal:null,reasons:[]};
  out.positions.push(x);
  if(!pt||!side||opened===null||opened>now||!positive(p.entryPrice)||!positive(p.volume)||!positive(p.stopLoss)||number(p.takeProfit)===null||p.takeProfit<0){x.reasons.push("INVALID_POSITION_SNAPSHOT");continue}
  const link=oh.filter(o=>ticket(o.positionId)===pt&&o.symbol===symbol&&o.state==="FILLED"&&o.type===p.side&&o.dealCount===1&&o.comment===p.comment&&o.magic===p.magic&&ticket(o.orderTicket));
  const owned=journal.filter(j=>j.symbol===symbol&&j.side===x.side&&j.status==="BROKER_POSITION_OR_HISTORY_CONFIRMED"&&typeof j.signal_hash==="string"&&/^[a-f0-9]{64}$/.test(j.signal_hash)&&j.comment==="STC-"+j.signal_hash.slice(0,16)&&j.comment===p.comment&&(ticket(j.broker_ticket)===pt||link.some(o=>ticket(o.orderTicket)===ticket(j.broker_ticket))));
  if(owned.length!==1||link.length!==1){x.reasons.push("ORIGINAL_ORDER_OWNERSHIP_UNVERIFIED");continue}
  const o=link[0],fills=ds?.filter(d=>ticket(d.positionId)===pt)||[];
  const d=fills.length===1&&fills[0].entry==="IN"?fills[0]:null;
  if(!d||!ticket(d.ticket)||d.symbol!==symbol||d.side!==p.side||time(d.time)!==opened||!positive(d.stopLoss)||!positive(d.volume)||d.volume!==p.volume||d.price!==p.entryPrice||o.volume!==d.volume||o.stopLoss!==d.stopLoss||(p.entryPrice-d.stopLoss)*side<=0){x.reasons.push("SINGLE_ENTRY_AND_ORIGINAL_STOP_UNVERIFIED");continue}
  x.original_sl=d.stopLoss;x.initial_volume=d.volume;x.original_risk_verified=true;
  const q=qMap.get(symbol),qt=time(q?.stream_source_at);const px=side===1?q?.sample_bid:q?.sample_ask;
  x.clock_verified=q?.quote_timestamp_verified===true&&qt!==null&&qt<=now&&now-qt<=15000&&positive(q.sample_bid)&&positive(q.sample_ask)&&q.sample_ask>q.sample_bid;
  if(x.clock_verified)x.gross_r=(px-p.entryPrice)*side/Math.abs(p.entryPrice-d.stopLoss);
  else x.reasons.push("FRESH_BROKER_CLOCK_REQUIRED");
  const sp=ss?.filter(z=>z.name===symbol)||[],v=sp.length===1?sp[0]:null,ccy=account.account?.currency;
  x.spec_verified=!!(v&&v.specSource==="broker"&&positive(v.tickSize)&&positive(v.point)&&positive(v.volumeMin)&&positive(v.volumeStep)&&positive(v.volumeMax)&&positive(v.tickValueAccount)&&v.tickValueCurrency?.source==="wire"&&v.tickValueCurrency?.code===ccy&&Number.isInteger(v.stopLevel)&&v.stopLevel>=0&&Number.isInteger(v.freezeLevel)&&v.freezeLevel>=0);
  if(!x.spec_verified)x.reasons.push("BROKER_PRICE_VOLUME_OR_COST_SPEC_UNVERIFIED");
  // No fabricated cost buffer, no default policy for an inherited cloud position.
  x.reasons.push("APPROVED_V11_SLOT_POLICY_AND_COST_MODEL_REQUIRED","INCUMBENT_POSITION_NOT_ADOPTED");
  x.status=x.original_risk_verified?"ORIGINAL_RISK_VERIFIED":"EVIDENCE_INCOMPLETE";
 }
 out.reasons.push("EXCLUSIVE_EXECUTION_OWNER_NOT_TRANSFERRED","NATIVE_CLOUD_PARITY_NOT_PROVEN");
 out.status=ps.length?"EXISTING_POSITION_REVIEW":"FLAT_OBSERVED_NO_CUTOVER";
 return out;
}
const BASE={"identity":"demo/server/position/created","sequence":1,"side":1,"volume":"0.10","entry":"100","initial_sl":"99","initial_volume":"0.10","sl":"99","tp":"105","bid":"101.5","ask":"101.6","tick_size":"0.05","volume_min":"0.01","volume_step":"0.01","min_distance":"0.10","cost_distance":"0.07","closed_bar":100,"close":"102","atr":"0.20","fresh":true,"owned":true};
function parityChecks(){
 let count=0;const ck=(b,n)=>{if(!b)throw Error("PARITY:"+n);count++};
 let r=planV11(BASE);ck(r.state.phase==="PARTIAL_PENDING"&&r.intent.kind==="PARTIAL_CLOSE"&&r.intent.volume==="0.05","long initial");
 let s=r.state;r=planV11({...BASE,sequence:2},s);ck(r.state.phase==="PARTIAL_PENDING"&&r.intent.kind==="WAIT","pending");
 r=planV11({...BASE,sequence:3,volume:"0.05",confirmed_partial_sequence:1},r.state);ck(r.state.phase==="BE_PENDING"&&r.intent.sl==="100.1"&&r.intent.tp==="105","BE");
 r=planV11({...BASE,sequence:4,volume:"0.05",confirmed_partial_sequence:1},r.state);ck(r.state.phase==="BE_PENDING"&&r.intent.kind==="WAIT","unconfirmed");
 r=planV11({...BASE,sequence:5,volume:"0.05",sl:"100.10"},r.state);ck(r.state.phase==="PROTECTED"&&r.intent.reason==="STOP_CONFIRMED","observed");
 r=planV11({...BASE,sequence:6,volume:"0.05",sl:"100.10"},r.state);ck(r.intent.reason==="NO_NEW_CLOSED_BAR","no duplicate bar");
 r=planV11({...BASE,sequence:7,volume:"0.05",sl:"100.10",bid:"103",ask:"103.1",closed_bar:101},r.state);ck(r.state.phase==="TRAIL_PENDING"&&r.intent.sl==="101.7"&&r.intent.tp==="105","trail");
 r=planV11({...BASE,sequence:8,volume:"0.05",sl:"100.1",bid:"103",ask:"103.1",closed_bar:102},r.state);ck(r.state.phase==="TRAIL_PENDING","no blind retry");
 r=planV11({...BASE,sequence:9,volume:"0.05",sl:"101.70",bid:"103",ask:"103.1",closed_bar:102},r.state);ck(r.state.phase==="PROTECTED","trail confirmed");
 const short={...BASE,side:-1,initial_sl:"101",sl:"101",bid:"98.4",ask:"98.5",tp:"95",close:"98"};
 r=planV11(short);ck(r.intent.volume==="0.05","short partial");
 r=planV11({...short,sequence:2,volume:"0.05",confirmed_partial_sequence:1},r.state);ck(r.intent.sl==="99.9"&&r.intent.tp==="95","short BE");
 r=planV11({...short,sequence:3,volume:"0.05",sl:"99.9"},r.state);ck(r.state.phase==="PROTECTED","short protected");
 r=planV11({...short,sequence:4,volume:"0.05",sl:"99.9",closed_bar:101,bid:"97",ask:"97.1"},r.state);ck(r.intent.kind==="MODIFY_SL"&&Number(r.intent.sl)<99.9,"short trail");
 for(const bad of [{fresh:false},{owned:false},{side:true},{side:0},{bid:"NaN"},{ask:"100"},{tick_size:"0"},{volume_step:"0"},{volume:"0.103"},{volume:"0.11"},{volume:"0"},{initial_sl:"101"},{cost_distance:"-1"},{atr:"NaN"},{min_distance:"-1"},{sequence:-1},{closed_bar:-2},{sl:"0"},{atr:"0.000000001"}])ck(planV11({...BASE,...bad}).intent.kind==="WAIT","invalid "+JSON.stringify(bad));
 for(const volume of ["0.10","0.09","0.06","0.04","0.05"])ck(planV11({...BASE,sequence:2,volume},s).state.phase==="PARTIAL_PENDING","unattributed");
 ck(planV11({...BASE,sequence:2,volume:"0.05",confirmed_partial_sequence:9},s).state.phase==="PARTIAL_PENDING","wrong sequence");
 ck(planV11({...BASE,sequence:2,initial_sl:"98"},s).intent.reason==="IDENTITY_OR_ORIGINAL_RISK_CHANGED","identity");
 ck(planV11({...BASE,volume:"0.01",initial_volume:"0.01"}).state.phase==="BE_PENDING","unsplittable");
 ck(planV11({...BASE,volume:"0.01",initial_volume:"0.01",min_distance:"2"}).state.phase==="PROTECT","distance");
 ck(planV11({...BASE,volume:"0.05"}).state.phase==="REVIEW","unattributed reduction");
 ck(planV11({...BASE,sequence:2,volume:"0.05",confirmed_partial_sequence:1,cost_distance:"0.40"},s).intent.sl==="100.1","frozen costs");
 ck(planV11({...BASE,bid:"100.9",ask:"101"}).intent.reason==="TARGET_NOT_REACHED","threshold");
 ck(planV11({...BASE,sequence:1},s).intent.kind==="WAIT","duplicate sequence");
 const now=Date.parse("2026-12-03T05:00:00Z"),opened="2026-12-02T18:00:00.000Z",comment="STC-"+"a".repeat(16),p={ticket:"77",symbol:"BTCUSD",side:"SELL",volume:.1,entryPrice:100,stopLoss:101,takeProfit:95,profit:2,openTime:opened,comment,magic:0};
 const fake={id:"demo",account:{id:"demo",broker:"mt5",status:"online",isDemo:true,account:{accountType:"demo",currency:"EUR"}},positions:{accountId:"demo",positions:[p]},orders:{orders:[]},orderHistory:{orders:[{orderTicket:"88",positionId:"77",symbol:"BTCUSD",type:"SELL",state:"FILLED",dealCount:1,comment,magic:0,volume:.1,stopLoss:101}],hasMore:false},deals:{deals:[{ticket:"99",positionId:"77",symbol:"BTCUSD",side:"SELL",entry:"IN",price:100,volume:.1,stopLoss:101,time:opened}],hasMore:false},journal:[{signal_hash:"a".repeat(64),symbol:"BTCUSD",side:"SHORT",status:"BROKER_POSITION_OR_HISTORY_CONFIRMED",comment,broker_ticket:"88"}],audit:{status:"MATCHED_READ_ONLY",positions:1,pending_orders:0},quoteRows:[{tf:"M1",symbol:"BTCUSD",stream_source_at:new Date(now-1000).toISOString(),quote_timestamp_verified:true,sample_bid:98.4,sample_ask:98.5}],specs:{specs:[{name:"BTCUSD",specSource:"broker",tickSize:.01,point:.01,volumeMin:.01,volumeStep:.01,volumeMax:1,tickValueAccount:.01,tickValueCurrency:{source:"wire",code:"EUR"},stopLevel:0,freezeLevel:0}]},now};
 let e=v11PositionEvidence(fake);ck(e.positions[0].original_risk_verified&&e.positions[0].gross_r===1.5&&e.positions[0].spec_verified,"exact provenance");ck(!e.execution_enabled&&!e.cutover_authorized&&e.positions[0].proposal===null,"no adoption");
 for(const bad of [{deals:{...fake.deals,hasMore:true}},{deals:{...fake.deals,deals:[...fake.deals.deals,...fake.deals.deals]}},{orderHistory:{...fake.orderHistory,orders:[]}},{journal:[]}])ck(v11PositionEvidence({...fake,...bad}).positions[0].original_risk_verified===false,"missing evidence");
 ck(v11PositionEvidence({...fake,account:{...fake.account,isDemo:false}}).positions.length===0,"real rejected");
 ck(v11PositionEvidence({...fake,quoteRows:[{...fake.quoteRows[0],stream_source_at:new Date(now-20000).toISOString()}]}).positions[0].gross_r===null,"stale quote");
 return count;
}
import test from 'node:test';
import assert from 'node:assert/strict';
test('Native V11 policy transitions and independent read-only broker evidence',()=>{assert.equal(parityChecks(),53);assert.equal(parityChecks(),53)});
