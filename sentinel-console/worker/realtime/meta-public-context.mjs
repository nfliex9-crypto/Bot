// Public independent observations; never substitute a spot price for a CFD quote.
import {MIN,correlation,returns} from "./meta-research-core.mjs";
const iso=t=>new Date(t).toISOString();
async function get(url,accept,fetcher,headers={}){const r=await fetcher(url,{method:"GET",headers:{Accept:accept,...headers},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6000)});if(!r.ok)throw Error("HTTP_"+r.status);return r;}
export function normalizeSpot(raw,slot){
 if(!Array.isArray(raw)||raw.length>300)return [];
 const out=[],seen=new Set();for(const x of raw){if(!Array.isArray(x)||x.length<6||!x.slice(0,6).every(Number.isFinite))return [];
 const [seconds,l,h,o,c,v]=x,t=seconds*1000;if(!Number.isSafeInteger(t)||t%MIN||seen.has(t)||l<=0||h<Math.max(o,c)||l>Math.min(o,c)||v<0)return [];
 seen.add(t);if(t+MIN<=slot&&t>=slot-180*MIN)out.push({t,o,h,l,c,v});}
 return out.sort((a,b)=>a.t-b.t);
}
export async function coinbase(slot,brokerBars=[],fetcher=fetch){
 try{const u=new URL("https://api.exchange.coinbase.com/products/BTC-USD/candles");u.search=new URLSearchParams({granularity:"60",start:iso(slot-180*MIN),end:iso(slot)});
 const bars=normalizeSpot(await(await get(u.toString(),"application/json",fetcher)).json(),slot);
 if(!bars.length||slot-bars.at(-1).t-MIN>2*MIN)return {status:"STALE_OR_EMPTY",instrument:"BTC-USD_SPOT",execution_enabled:false};
 const last=bars.at(-1);return {status:"READY_RESEARCH_ONLY",instrument:"BTC-USD_SPOT",bars:bars.length,last_closed_at:iso(last.t+MIN),last_close:last.c,return_correlation:correlation(returns(brokerBars),returns(bars)),same_instrument:false,execution_enabled:false};
 }catch(_){return {status:"UNAVAILABLE",instrument:"BTC-USD_SPOT",execution_enabled:false};}
}
const seed=[
 {title:"Employment Situation",at:"2026-12-04T13:30:00Z",source:"https://www.bls.gov/schedule/news_release/empSit.htm",impact:"HIGH"},
 {title:"Consumer Price Index",at:"2026-12-10T13:30:00Z",source:"https://www.bls.gov/schedule/news_release/cpi.htm",impact:"HIGH"},
 {title:"FOMC meeting",date:"2026-12-08/2026-12-09",source:"https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",impact:"HIGH",precision:"DATE_ONLY"}
];
function parseUtc(x){const m=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(x);if(!m)return null;const t=Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+m[6]);return Number.isFinite(t)?t:null;}
function eastern(s){const m=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(s);if(!m)return null;const base=Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+m[6]);const fmt=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
 for(const off of [4,5]){const t=base+off*3600000,parts=Object.fromEntries(fmt.formatToParts(t).map(p=>[p.type,p.value]));if(parts.year+parts.month+parts.day+"T"+parts.hour+parts.minute+parts.second===s)return t;}return null;}
export function parseCalendar(text,slot){
 if(typeof text!=="string"||text.length>2e6||!text.includes("BEGIN:VCALENDAR"))return [];
 const out=[];for(const e of text.replace(/\r?\n[ \t]/g,"").split("BEGIN:VEVENT").slice(1)){
  const lines=e.split(/\r?\n/),summary=lines.find(x=>x.startsWith("SUMMARY:"))?.slice(8).replace(/\\,/g,",").slice(0,180);
  if(!summary||!/(Employment Situation|Consumer Price Index|Producer Price Index|Job Openings|Productivity and Costs)/i.test(summary))continue;
  const line=lines.find(x=>/^DTSTART(?:;|:)/.test(x));if(!line)continue;
  const k=line.indexOf(":"),meta=line.slice(0,k),v=line.slice(k+1);
  const t=v.endsWith("Z")?parseUtc(v):/TZID=(?:America\/New_York|US\/Eastern)(?:;|$)/i.test(meta)?eastern(v):null;
  if(!Number.isFinite(t)||t<slot-86400000||t>slot+14*86400000)continue;
  out.push({title:summary,at:iso(t),impact:/Employment Situation|Consumer Price Index/i.test(summary)?"HIGH":"WATCH",source:"https://www.bls.gov/schedule/news_release/bls.ics"});
 }
 return [...new Map(out.map(x=>[x.title+x.at,x])).values()].sort((a,b)=>a.at.localeCompare(b.at)).slice(0,30);
}
export async function economic(slot,fetcher=fetch){
 const snapshot=seed.filter(e=>e.at?Date.parse(e.at)>=slot-86400000:Date.parse("2026-12-10")>=slot);
 try{const r=await get("https://www.bls.gov/schedule/news_release/bls.ics","text/calendar",fetcher);const events=parseCalendar(await r.text(),slot);
 if(!events.length)throw Error("EMPTY_CALENDAR");
 return {status:"OFFICIAL_BLS_CALENDAR",events:[...events,...snapshot.filter(x=>x.precision==="DATE_ONLY")],execution_enabled:false,actual_surprise_available:false};
 }catch(_){return {status:"VERIFIED_SNAPSHOT_NOT_LIVE",as_of:"2026-12-03",events:snapshot,execution_enabled:false,actual_surprise_available:false};}
}

export function parseEcb(xml,slot){
 if(typeof xml!=="string"||xml.length>100000)return null;
 const day=/<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
 if(!day||Date.parse(day)>slot||slot-Date.parse(day)>7*86400000)return null;
 const rates={};for(const m of xml.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)){const x=Number(m[2]);if(["USD","JPY","GBP","CHF","AUD","CAD"].includes(m[1])&&Number.isFinite(x)&&x>0)rates[m[1]]=x;}
 return rates.USD&&rates.GBP?{day,base:"EUR",rates,frequency:"DAILY_REFERENCE_NOT_LIVE",execution_enabled:false}:null;
}
export async function ecb(slot,fetcher=fetch){
 try{const r=await get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml","application/xml",fetcher);const x=parseEcb(await r.text(),slot);return x?{status:"READY_DAILY_REFERENCE",...x}:{status:"UNAVAILABLE",execution_enabled:false};}
 catch(_){return {status:"UNAVAILABLE",execution_enabled:false};}
}
export function parseFed(xml,slot){
 if(typeof xml!=="string"||xml.length>1e6)return [];
 const plain=s=>s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,"$1").replace(/<[^>]*>/g,"").replace(/&amp;/g,"&").replace(/[\x00-\x1f\u202a-\u202e]/g," ").trim().slice(0,240);
 const items=[];for(const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)){
  const s=m[1],t=Date.parse(s.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1]),title=plain(s.match(/<title>([\s\S]*?)<\/title>/i)?.[1]||"");
  if(Number.isFinite(t)&&t<=slot&&slot-t<=30*86400000&&title)items.push({at:iso(t),title,source:"FED_MONETARY_POLICY_RSS"});
 }return items.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,15);
}
export async function fedNews(slot,fetcher=fetch){
 try{const r=await get("https://www.federalreserve.gov/feeds/press_monetary.xml","application/rss+xml",fetcher);const items=parseFed(await r.text(),slot);return {status:items.length?"OFFICIAL_HEADLINES":"NO_RECENT_ITEMS",items,execution_enabled:false};}
 catch(_){return {status:"UNAVAILABLE",items:[],execution_enabled:false};}
}
export function eventResponse(event,bars,slot){
 const t=Date.parse(event?.at);if(!Number.isSafeInteger(t)||t%MIN||slot<t+15*MIN)return {status:"AWAITING_EVENT"};
 const map=new Map(bars.map(x=>[x.t,x]));const before=map.get(t-MIN),after=map.get(t+14*MIN);if(!before||!after)return {status:"GAP"};
 for(let i=0;i<15;i++)if(!map.has(t+i*MIN))return {status:"GAP"};
 const window=Array.from({length:15},(_,i)=>map.get(t+i*MIN));return {status:"OBSERVED_NOT_CAUSAL",return_pct:100*(after.c/before.c-1),range_pct:100*(Math.max(...window.map(x=>x.h))-Math.min(...window.map(x=>x.l)))/before.c,execution_enabled:false};
}
