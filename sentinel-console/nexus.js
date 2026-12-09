"use strict";
const $=id=>document.getElementById(id);
const mk=(tag,cls,t)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(t!==undefined)e.textContent=String(t);return e};
const clear=e=>e.replaceChildren();
const fmt=(x,d=2)=>typeof x==="number"&&Number.isFinite(x)?x.toFixed(d):"—";
const integer=x=>typeof x==="number"&&Number.isFinite(x)?String(x):"—";
const date=x=>x&&Number.isFinite(Date.parse(x))?new Date(x).toISOString().replace("T"," ").slice(0,16)+" UTC":"—";
const short=x=>String(x??"").replaceAll("_"," ");
const val=(x,d=2)=>typeof x==="number"&&Number.isFinite(x)?(x>0?"+":"")+x.toFixed(d):"—";
const list=x=>Array.isArray(x)?x:[];
const S={n:null,l:null,view:"brain",page:0,busy:false,queued:false,last:0};
const SVG="http://www.w3.org/2000/svg";
function svg(tag,attrs,t){const e=document.createElementNS(SVG,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));if(t!==undefined)e.textContent=t;return e}
function empty(el,t){clear(el);el.append(mk("p","empty",t))}
function metric(el,label,value,sub){const box=mk("div","metric");box.append(mk("span","",label),mk("b","",value),mk("small","",sub||""));el.append(box)}
function table(el,heads,rows){clear(el);if(!rows.length){el.append(mk("p","empty","No verified records available."));return}const t=mk("table"),thead=mk("thead"),tr=mk("tr");for(const h of heads)tr.append(mk("th","",h));thead.append(tr);t.append(thead);const body=mk("tbody");for(const row of rows){const r=mk("tr");for(const value of row)r.append(mk("td","",value??"—"));body.append(r)}t.append(body);el.append(t)}
function getMarkets(){return [...new Set([...list(S.n?.radar?.markets).map(x=>x.symbol),...list(S.n?.radar?.universe).map(x=>x.symbol)])].filter(Boolean).sort()}
function renderMetrics(){const el=$("metrics");clear(el);const total=S.n.counts.reduce((a,x)=>a+(x.n||0),0),live=S.l;metric(el,"Strategy records",integer(total),"Recorded candidates");metric(el,"Market universe",integer(getMarkets().length),"Discovered broker symbols");metric(el,"Verified closures",integer(S.n.reconciliation?.matched),"Reconciled demo fills");const totals=list(live?.totals);metric(el,"Closed demo net",totals.length===1?val(totals[0].net)+" "+totals[0].currency:totals.length>1?"Multi-currency":"—","Recorded closed fills")}
function renderGraph(){const g=$("brainMap");clear(g);const cx=320,cy=180;for(const r of [62,105,147])g.append(svg("circle",{cx,cy,r,fill:"none",stroke:"#365047","stroke-width":.6,"stroke-dasharray":r===147?"2 5":"none"}));
 const counts=list(S.n.counts),total=counts.reduce((a,x)=>a+(x.n||0),0),ms=list(S.n.radar?.markets).slice(0,7);const nodes=ms.map((m,i)=>({x:cx+Math.cos(i*2*Math.PI/ms.length-1.57)*142,y:cy+Math.sin(i*2*Math.PI/ms.length-1.57)*142,label:m.symbol,m}));const pos=new Map(nodes.map(n=>[n.label,n]));
 for(const l of list(S.n.radar?.links)){const a=pos.get(l.a),b=pos.get(l.b),r=l.same_hour?.r;if(!a||!b||typeof r!=="number"||Math.abs(r)<.15)continue;const line=svg("line",{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:r>=0?"#6bcdb5":"#e58e97","stroke-opacity":.2+Math.abs(r)*.65,"stroke-width":.5+Math.abs(r)*3});line.append(svg("title",{},l.a+" / "+l.b+" · r "+fmt(r)+" · n "+l.same_hour.n));g.append(line)}
 g.append(svg("circle",{cx,cy,r:53,fill:"#122e2b",stroke:"#6cd7b9","stroke-width":1.1}),svg("circle",{cx,cy,r:58,fill:"none",stroke:"#70e4c4",class:S.l?.health?.brain==="FRESH"?"pulse-ring":"","stroke-opacity":.5}),svg("text",{x:cx,y:cy-12,"text-anchor":"middle",fill:"#a8beb8","font-size":10,"letter-spacing":2},"BRAIN MEMORY"),svg("text",{x:cx,y:cy+14,"text-anchor":"middle",fill:"#e6fff7","font-size":25,"font-family":"monospace"},String(total)));
 for(const n of nodes){
 const q=typeof n.m.return_24h_pct==="number"?val(n.m.return_24h_pct)+"%":short(n.m.status);
 const node=svg("g",{class:"market-node",role:"button",tabindex:0,"aria-label":"Inspect "+n.label});
 node.append(svg("circle",{cx:n.x,cy:n.y,r:30,fill:"#14202a",stroke:n.m.status==="RESEARCH_READY"?"#6cd7b9":"#647684","stroke-width":1}),svg("text",{x:n.x,y:n.y-2,"text-anchor":"middle",fill:"#e8eff5","font-size":11},n.label),svg("text",{x:n.x,y:n.y+13,"text-anchor":"middle",fill:"#a5b8c5","font-size":8},q.length>22?q.slice(0,20)+"…":q));
 const open=()=>selectMarket(n.label);node.addEventListener("click",open);node.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();open()}});g.append(node)
 }
 if(!nodes.length)g.append(svg("text",{x:cx,y:310,"text-anchor":"middle",fill:"#91a1af","font-size":13},"Waiting for market evidence"));
}
function renderFeed(){const el=$("feed");clear(el);const events=[];for(const c of list(S.n.candidates).slice(0,18)){events.push({at:c.created_at,title:"Candidate recorded · "+c.symbol,detail:short(c.family)+" / "+c.tf});if(c.evaluated_at)events.push({at:c.evaluated_at,title:"Evaluation · "+c.symbol,detail:short(c.family)+" / "+short(c.status)})}for(const m of list(S.n.learnings).slice(0,12))events.push({at:m.at,title:"Stored market study · "+m.symbol,detail:m.tf+" / "+integer(m.bars)+" candles"});for(const e of list(S.n.gateway?.cycles).slice(0,10))events.push({at:e.at,title:"Gateway · "+short(e.status),detail:short(e.reconciliation)});events.sort((a,b)=>Date.parse(b.at||0)-Date.parse(a.at||0));for(const e of events.slice(0,25)){const box=mk("div","event");box.append(mk("time","",date(e.at)),mk("strong","",e.title),mk("p","",e.detail));el.append(box)}if(!events.length)empty(el,"No recorded events.");}
function renderStrategies(){const lanes=$("lanes"),filter=$("filter"),selected=filter.value;clear(lanes);const states=list(S.n.counts);filter.replaceChildren(new Option("All states",""));for(const s of states){filter.append(new Option(short(s.status),s.status));const lane=mk("button","lane");lane.append(mk("span","",short(s.status)),mk("b","",integer(s.n)));lane.onclick=()=>{filter.value=s.status;S.page=0;renderStrategies()};lanes.append(lane)}filter.value=selected;
const q=$("search").value.trim().toLowerCase(),data=list(S.n.candidates).filter(c=>(!filter.value||c.status===filter.value)&&(!q||[c.symbol,c.family,c.tf,c.status,c.id].some(x=>String(x||"").toLowerCase().includes(q))));const pages=Math.max(1,Math.ceil(data.length/12));S.page=Math.min(S.page,pages-1);const el=$("candidateList");clear(el);for(const c of data.slice(S.page*12,S.page*12+12)){const box=mk("button","strategy");box.append(mk("div","meta",c.symbol+" / "+c.tf),mk("strong","",short(c.family)),mk("small",c.status?.includes("RETIRE")?"down":"warn-text",short(c.status)));const stat=mk("div","stat");stat.append(mk("span","", "Validation"),mk("span",c.validation.expectancy_r>0?"up":c.validation.expectancy_r<0?"down":"",val(c.validation.expectancy_r)+" R"));box.append(stat,mk("small","",integer(c.validation.trades)+" trades · "+integer(c.cycles)+" evaluations"));box.onclick=()=>detail(c);el.append(box)}if(!data.length)empty(el,"No matching candidate records.");$("pageCount").textContent=(S.page+1)+" / "+pages+" · "+data.length+" records"+(S.n.truncated?" (latest 500)":"");$("prev").disabled=S.page===0;$("next").disabled=S.page>=pages-1}
function detail(c){const el=$("detailContent");clear(el);el.append(mk("h3","",short(c.family)),mk("p","",c.symbol+" / "+c.tf+" · "+short(c.status)));const grid=mk("div","detail-grid");for(const [k,v] of Object.entries({"Created":date(c.created_at),"Last evaluated":date(c.evaluated_at),"Candidate":c.id,"Reward points":integer(c.reward),"Validation trades":integer(c.validation.trades),"Validation expectancy":fmt(c.validation.expectancy_r)+" R","Validation drawdown":fmt(c.validation.drawdown_r)+" R","Holdout trades":integer(c.holdout.trades),"Holdout expectancy":fmt(c.holdout.expectancy_r)+" R","Robustness":short(c.robustness.status||"UNKNOWN"),"Lower bound":fmt(c.robustness.lower_bound_r)+" R",...c.spec})){const x=mk("div");x.append(mk("small","",k),mk("span","",v??"—"));grid.append(x)}el.append(grid,mk("p","muted","Research record only. Not a deployed strategy or proof of profit."));$("detail").showModal()}
function renderMemory(){const el=$("memory");clear(el);for(const m of list(S.n.learnings).slice(0,6)){const x=mk("div","memory-item");x.append(mk("span","","BROKER STUDY · "+date(m.at)),mk("strong","",m.symbol+" / "+m.tf),mk("p","",integer(m.bars)+" candles · reward "+integer(m.reward)));el.append(x)}for(const m of list(S.n.papers).slice(0,8)){const x=mk("div","memory-item");x.append(mk("span","","BIBLIOGRAPHIC METADATA · "+(m.year||"—")),mk("strong","",m.title||"Untitled"),mk("p","",short(m.topic)));el.append(x)}if(!el.children.length)empty(el,"No research memory available.")}
function selectMarket(symbol){const s=$("symbol");if(!Array.from(s.options).some(o=>o.value===symbol))s.append(new Option(symbol,symbol));s.value=symbol;if(!["XAUUSD","BTCUSD","NAS100","EURUSD"].includes(symbol))$("tf").value="H1";location.hash="market";navigate("market");refresh()}
function renderMarkets(){const sel=$("symbol"),before=sel.value||S.n.chart.symbol;sel.replaceChildren(...getMarkets().map(s=>new Option(s,s)));if(!Array.from(sel.options).some(o=>o.value===before))sel.append(new Option(before,before));sel.value=before;const el=$("radar");clear(el);const map=new Map(list(S.n.market_memory).map(m=>[m.symbol,m]));const quotes=new Map(list(S.n.quotes).map(m=>[m.symbol,m]));for(const s of getMarkets()){const m=map.get(s),q=quotes.get(s),r=mk("div","market-row"),left=mk("div");left.append(mk("strong","",s),mk("small","",m?short(m.status)+" · "+date(m.observed_at):"Discovered · no study yet"));if(m&&typeof m.available_bars==="number")left.append(mk("small","",m.available_bars+" stored H1 bars · "+date(m.last_closed_at)));if(q){left.append(mk("small","",q.verified?"Verified quote sample · "+date(q.source_at):short(q.stream_status||"Execution quote unverified")));if(!q.verified&&q.diagnostic&&typeof q.diagnostic.frames==="number"){left.append(mk("small","","Tick frames "+integer(q.diagnostic.frames)+" / valid "+integer(q.diagnostic.valid)));const top=Object.entries(q.diagnostic.reasons||{}).sort((a,b)=>b[1]-a[1])[0];if(top)left.append(mk("small","warn-text",short(top[0])+" · "+top[1]))}if(typeof q.bid==="number"&&typeof q.ask==="number"&&q.bid>0&&q.ask>q.bid)left.append(mk("small","","Bid "+fmt(q.bid,5)+" / Ask "+fmt(q.ask,5)))}r.append(left,mk("b",m?.return_24h_pct>0?"up":m?.return_24h_pct<0?"down":"",typeof m?.return_24h_pct==="number"?val(m.return_24h_pct)+"%":"—"));r.setAttribute("role","button");r.tabIndex=0;r.onclick=()=>selectMarket(s);r.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();selectMarket(s)}};el.append(r)}
const sm=S.n.smart_market;let smart=$("smartMarketPanel");if(!smart){smart=mk("article","panel");smart.id="smartMarketPanel";const header=mk("div","panel-head");const title=mk("div");title.append(mk("span","eyebrow","V11 / OPPORTUNITY SELECTOR"),mk("h2","","Ranked research opportunities"));header.append(title,mk("span","tag","SHADOW ONLY"));const note=mk("div","muted");note.id="smartMarketNote";const body=mk("div","table-wrap");body.id="smartMarketTable";smart.append(header,note,body);$("market").prepend(smart)}$("smartMarketNote").textContent=sm?short(sm.status)+" · "+sm.selected.length+" / "+sm.universe.length+" scanned this cycle · "+date(sm.as_of)+" · No execution approval":"Awaiting V11 selection evidence";table($("smartMarketTable"),["Market","Score / 100","Signal","Status","Historical trades","Quote evidence"],list(sm?.rows).map(x=>[x.symbol,fmt(x.score),x.family?short(x.family)+" / "+x.side:"—",short(x.status),integer(x.historical_trades),date(x.quote_at)]));
table($("relationships"),["Asset pair","Aligned H1 / 7d","Samples","A → B (+1h)","B → A (+1h)"],list(S.n.radar?.links).map(x=>[x.a+" / "+x.b,fmt(x.same_hour.r),integer(x.same_hour.n),fmt(x.lead.r),fmt(x.reverse.r)]));drawChart()}
function drawChart(){const g=$("chart"),c=S.n.chart,b=list(c.bars);clear(g);$("chartTitle").textContent=c.symbol+" / "+c.tf;const period={M5:300000,M15:900000,H1:3600000}[c.tf],gaps=b.slice(1).filter((x,i)=>Date.parse(x.at)-Date.parse(b[i].at)!==period).length;$("chartInfo").textContent=b.length?b.length+" closed bars · "+gaps+" session/data gaps · last open "+date(b.at(-1).at)+" · "+short(c.source):"No stored closed bars. Additional markets collect H1 first.";if(!b.length){g.append(svg("text",{x:380,y:140,"text-anchor":"middle",fill:"#91a1af","font-size":14},"No stored candle history"));return}const hi=Math.max(...b.map(x=>x.h)),lo=Math.min(...b.map(x=>x.l)),range=Math.max(hi-lo,hi*.00001),y=v=>20+(hi-v)/range*246,w=650/b.length;for(let i=0;i<5;i++){const p=lo+range*i/4,yy=y(p);g.append(svg("line",{x1:20,x2:680,y1:yy,y2:yy,stroke:"#283741","stroke-width":.6}),svg("text",{x:687,y:yy+4,fill:"#91a1af","font-size":9},p.toFixed(5).replace(/0+$/,"").replace(/\.$/,"")))}b.forEach((v,i)=>{const x=25+(i+.5)*w,color=v.c>=v.o?"#70d9bc":"#e78e98";if(i>0&&Date.parse(v.at)-Date.parse(b[i-1].at)!==period)g.append(svg("line",{x1:x-w*.5,x2:x-w*.5,y1:18,y2:270,stroke:"#e3b978","stroke-dasharray":"2 4","stroke-opacity":.7}));const candle=svg("g",{});candle.append(svg("line",{x1:x,x2:x,y1:y(v.h),y2:y(v.l),stroke:color,"stroke-width":1}),svg("rect",{x:x-w*.28,y:Math.min(y(v.o),y(v.c)),width:w*.56,height:Math.max(1,Math.abs(y(v.o)-y(v.c))),fill:color}),svg("title",{},date(v.at)+" | O "+fmt(v.o,5)+" H "+fmt(v.h,5)+" L "+fmt(v.l,5)+" C "+fmt(v.c,5)));g.append(candle)});g.append(svg("text",{x:20,y:290,fill:"#91a1af","font-size":10},date(b[0].at)),svg("text",{x:675,y:290,"text-anchor":"end",fill:"#91a1af","font-size":10},date(b.at(-1).at)))}
function renderTrades(){const a=S.n.reconciliation,el=$("audit");clear(el);metric(el,"Matched fills",integer(a?.matched),short(a?.status||"Unavailable"));metric(el,"Open positions",integer(a?.positions),"Last broker snapshot");metric(el,"Pending orders",integer(a?.pending),"Last broker snapshot");metric(el,"Differences",integer(a?.mismatches),"Matching monetary records");const parent=el.parentElement;let guard=$("lifecycleGuard");if(!guard){guard=mk("div","muted");guard.id="lifecycleGuard";parent.append(guard)}const g=S.n.lifecycle;guard.textContent=g?"V11: "+short(g.status)+" · "+list(g.reasons).map(short).join(" / "):"V11 readiness unavailable";let report=$("v11Evidence");if(!report){report=mk("div","table-wrap");report.id="v11Evidence";parent.append(report)}const v=S.n.v11;table(report,["V11 / position","Side","Age (min)","Entry","Original SL","Current SL","Gross R (sample)","Open P/L (broker)","Evidence"],list(v?.positions).map(p=>[p.symbol,p.side,integer(p.age_minutes),fmt(p.entry,5),fmt(p.original_sl,5),fmt(p.sl,5),fmt(p.gross_r),val(p.open_profit),p.original_risk_verified?"Original risk verified / incumbent owner":"Incomplete evidence"]));table($("tradesTable"),["Symbol","Side","Strategy","Ticket","Closed at","Gross","Swap","Commission","Net","Currency"],list(S.l?.fills).map(x=>[x.symbol,x.side,short(x.family),x.ticket,date(x.closed_at),val(x.gross),val(x.swap),val(x.commission),val(x.net),x.currency]));table($("orders"),["Symbol","Side","Strategy","Status","Ticket","Updated"],list(S.n.gateway?.intents).map(x=>[x.symbol,x.side,short(x.family),short(x.status),x.ticket,date(x.at)]))}
function renderLseResearch(){
 let panel=$("lseResearch");
 if(!panel){panel=mk("article","panel");panel.id="lseResearch";$("market").append(panel);}
 clear(panel);
 const head=mk("div","panel-head"),load=mk("button","ghost",S.lseBusy?"Loading…":"Collect research preview");
 head.append(mk("h2","","London Strategic Edge"),load);panel.append(head);
 load.disabled=S.lseBusy===true;load.onclick=()=>loadLse("POST");
 const d=S.lse;
 panel.append(mk("p","muted",d?short(d.status)+(d.plan==="free"?" · Free plan verified":"")+(d.observed_at?" · "+date(d.observed_at):""):"Research only · limited vendor preview"));
 const observations=mk("div","table-wrap");panel.append(observations);
 table(observations,["Market","Timeframe","Closed samples","Latest bar (UTC)","Evidence"],list(d?.markets).map(x=>[x.symbol,x.timeframe,integer(x.bars),date(x.last_bar_at),short(x.status)]));
}
async function loadLse(method){
 if(S.lseBusy)return;
 S.lseBusy=true;renderLseResearch();
 try{
  const r=await fetch("/api/lse-research",{method,credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(85000)});
  S.lse=await r.json();
 }catch{S.lse={status:"LSE_RESEARCH_UNAVAILABLE"};}
 finally{S.lseBusy=false;renderLseResearch();}
}
function renderMinuteResearch(){
 const d=S.n.minute_research;let panel=$("minuteResearch");
 if(!panel){panel=mk("article","panel");panel.id="minuteResearch";$("brain").prepend(panel);}
 clear(panel);const head=mk("div","panel-head"),title=mk("div");title.append(mk("span","eyebrow","M1 / PROSPECTIVE RESEARCH"),mk("h2","","Minute intelligence"));head.append(title,mk("span","tag","RESEARCH ONLY"));panel.append(head);
 if(!d){panel.append(mk("p","empty","Minute research data unavailable. No execution approval."));return;}
 const m=d.minute||{},l=d.lab||{},age=Date.now()-Date.parse(m.at),fresh=Number.isFinite(age)&&age>=0&&age<35*60000;
 panel.append(mk("p","muted",(fresh?short(m.status):"STALE / unavailable")+" · "+date(m.at)+" · lab "+date(l.at)+" · no automatic strategy promotion"));
 const metrics=mk("div","metrics");metric(metrics,"Learned markets",integer(list(m.models).length),"Actual stored models");metric(metrics,"Training samples",integer(list(m.models).reduce((a,x)=>a+(x.samples||0),0)),"Includes historical training");metric(metrics,"Forward-scored",integer(list(l.forecasts).reduce((a,x)=>a+(x.n||0),0)),"Recorded before outcome");metric(metrics,"Rule variants",integer(l.specs),"Hypotheses, not approved");panel.append(metrics);
 const section=(name,heads,rows)=>{panel.append(mk("h3","",name));const e=mk("div","table-wrap");table(e,heads,rows);panel.append(e);};
 section("Latest minute observations",["Market","Closed candles","Samples","Last bar","Forward forecast"],list(m.markets).map(x=>[x.symbol,integer(x.bars),integer(x.samples),date(x.latest),x.prospective?"Recorded":"Not recorded"]));
 section("Forward model evidence",["Market","Samples","Days","Brier (lower is better)","Accuracy","Stage"],list(l.forecasts).map(x=>[x.symbol,integer(x.n),integer(x.days),fmt(x.brier,4),typeof x.accuracy==="number"?fmt(100*x.accuracy,1)+"%":"—",short(x.stage)]));
 section("Forecast vs recorded demo decision",["Market","Broker side","Probability up","Alignment","Decision UTC"],list(l.decision_matches).map(x=>[x.symbol,x.side,typeof x.probability==="number"?fmt(100*x.probability,1)+"%":"—",short(x.alignment),date(x.observed_at)]));
 section("Simulated strategy / exit trials",["Market","Rule / exit","Trades","Stress R","Stress PF","Drawdown R","Stage"],list(l.strategies).slice(0,25).map(x=>[x.symbol,short(x.candidate),integer(x.n),fmt(x.expectancy),fmt(x.pf),fmt(x.drawdown),short(x.stage)]));
 panel.append(mk("p","muted","Hypothetical 0.10R friction stress, not measured broker costs. No execution authorization."));
 section("Cross-market research",["Pair","Aligned 5m returns","Correlation","Evidence"],list(l.correlations).map(x=>[x.a+" / "+x.b,integer(x.n),fmt(x.r),short(x.status)]));
 section("Broker M1 / M5 parity",["Market","Matched bars","Within 0.1 bps","Max bps","Observed"],list(l.parity).map(x=>[x.symbol,integer(x.matched),integer(x.within),fmt(x.max_bps,4),date(x.at)]));
 section("Independent sources",["Provider","Status","Observed","Bars"],list(l.providers).map(x=>[x.name,short(x.status),date(x.at),integer(x.bars)]));
 panel.append(mk("p","muted","Economic calendar: "+short(l.calendar_status||"Unavailable")));
 section("Scheduled releases",["Event","UTC / date","Impact"],list(l.events).map(x=>[x.title,x.at?date(x.at):x.date,x.impact]));
 section("Official monetary policy headlines",["Published","Title"],list(l.news).map(x=>[date(x.at),x.title]));
}
function renderMeta(){
 const m=S.n?.meta_v151;if(!m)return;
 let panel=$("meta151Panel");if(!panel){panel=mk("article","panel");panel.id="meta151Panel";$("brain").prepend(panel);}clear(panel);
 const head=mk("div","panel-head");const title=mk("div");title.append(mk("span","eyebrow","METAQUOTES / V15.1"),mk("h2","","Forward research & paper learning"));head.append(title,mk("span","tag",m.stale?"STALE DATA":short(m.status)));panel.append(head);
 const stats=mk("div","metrics");metric(stats,"M1 observations",integer(m.observations),"Broker candles");metric(stats,"Resolved trials",integer(m.trials),"Research, not fills");metric(stats,"Counterfactuals",integer(m.cf_resolved),"Alternative outcomes");metric(stats,"Forecast accuracy",m.forecasts>0&&typeof m.correct==="number"?fmt(100*m.correct/m.forecasts,1)+"%":"—",integer(m.forecasts)+" evaluated");metric(stats,"Paper net (proxy)",val(m.paper_net_proxy)+" EUR",integer(m.paper_closed)+" simulated closes");metric(stats,"DEMO approval",m.demo_approved?"APPROVED":"NOT ACTIVE",m.broker_execution_enabled?"Execution enabled":"Broker execution not enabled");panel.append(stats);
 const note=mk("p","muted","Snapshot "+date(m.as_of)+" · "+short(m.paper_status)+" · Risk "+fmt(m.risk_pct,2)+"% · Paper costs are estimates, not broker fills.");panel.append(note);
 function section(label,heads,rows){panel.append(mk("h3","",label));const box=mk("div","table-wrap");table(box,heads,rows);panel.append(box)}
 section("Market DNA",["Market","State","M15 bars","Persistence","Breakout rate"],list(m.dna).map(x=>[x.symbol,short(x.status),integer(x.bars),x.persistence===null?"—":fmt(x.persistence*100,1)+"%",x.breakout===null?"—":fmt(x.breakout*100,1)+"%"]));
 section("Forward strategy trials",["Market","Strategy","Exit","Stage","Trials","Mean R","PF"],list(m.strategies).map(x=>[x.symbol,short(x.family),short(x.exit),short(x.stage),integer(x.trades),val(x.expectancy_r,3),fmt(x.profit_factor)]));
 section("Paper trades — not MT5 fills",["Market","Side","Status","Entry","Exit","Net EUR (proxy)","Reason"],list(m.paper).map(x=>[x.symbol,x.side,short(x.status),fmt(x.entry,5),fmt(x.exit,5),val(x.net_proxy),short(x.reason)]));
 section("Counterfactual learning",["Time","Market","Candidate","Outcome"],list(m.cf).map(x=>[date(x.at),x.symbol,x.candidate,short(x.attribution||x.status)]));
}

function evidencePanel(id,view,title,status){
 let panel=$(id);
 if(!panel){panel=mk("article","panel");panel.id=id;$(view).append(panel);}
 clear(panel);
 const head=mk("div","panel-head");head.append(mk("h2","",title),mk("span","tag",short(status)));
 panel.append(head);
 return panel;
}
function evidenceTable(panel,label,columns,rows){
 panel.append(mk("h3","",label));
 const box=mk("div","table-wrap");table(box,columns,rows);panel.append(box);
}
function renderIntelligence(){
 const d=S.n.intelligence;if(!d)return;
 const market=evidencePanel("marketIntelligence","market","Market intelligence","RESEARCH_ONLY");
 evidenceTable(market,"Momentum Radar",["Market","Momentum z","24h return (%)","Hourly vol (%)","Closed at"],
  list(d.momentum).map(x=>[x.symbol,val(x.momentum_z),val(x.return_24h_pct),fmt(x.hourly_vol_pct),date(x.last_closed_at)]));
 evidenceTable(market,"Market Specialists",["Market","State","M15 bars","Recorded studies","Persistence","Efficiency"],
  list(d.specialists).map(x=>[x.symbol,short(x.status),integer(x.bars),integer(x.strategies),fmt(x.persistence),fmt(x.efficiency)]));
 const compare=d.champion_challenger;
 const brain=evidencePanel("researchComparison","brain","Champion / challenger",compare.status);
 brain.append(mk("p","muted","Research reference "+compare.reference+" · same market and entry time · stress-adjusted R · owner review required"));
 evidenceTable(brain,"Matched forward trial outcomes",["Market","Candidate","Pairs","Days","Challenger R","Reference R","Difference R"],
  list(compare.rows).map(x=>[x.symbol,x.candidate,integer(x.n),integer(x.days),val(x.candidate_r,3),val(x.reference_r,3),val(x.delta_r,3)]));
 const memory=d.failure_memory;
 const fail=evidencePanel("failureMemory","trades","Failure Memory",memory.status);
 evidenceTable(fail,"Verified bot closes, last 30 days",["Market","Strategy","Source","Trades","Net losses","Mean net","CCY","Last loss"],
  list(memory.rows).map(x=>[x.symbol,x.family,short(x.source),integer(x.n),integer(x.losses),val(x.expectancy),x.currency,date(x.last_loss)]));
}
function renderResearchOperations(){
 const ops=S.n.research_ops;
 const p=evidencePanel("researchOperations","brain","Research operations",ops?"MONITORING_READ_ONLY":"DATA_UNAVAILABLE");
 if(!ops)return;
 const cycles=[["Broker data and learning",ops.learning],["Strategy laboratory",ops.lab],["Independent daily references",ops.references]];
 evidenceTable(p,"Scheduled workers",["Worker","Latest UTC slot","Completed UTC","Status","Reason"],
  cycles.map(([name,c])=>[name,date(c?.slot),date(c?.at),c?.stale?"STALE — "+short(c.status||"Unavailable"):short(c?.status||"Unavailable"),short(c?.reason)]));
 evidenceTable(p,"Independent market references",["Source","Data date","Status","Reason"],
  list(ops.providers).map(x=>[short(x.provider),x.date,short(x.status),short(x.reason)]));
 evidenceTable(p,"Broker quote monitoring",["Market","Audit UTC","Quote UTC","Clock verified","Spread (bps)","Stream"],
  list(ops.markets).map(x=>[x.symbol,date(x.observed_at),date(x.broker_quote_at),x.clock_verified?"Verified":"Unverified",fmt(x.spread_bps),short(x.stream_status||x.status)]));
}
function renderGateway(){
 const g=S.n.gateway,panel=evidencePanel("gatewayEvidence","trades","Gateway V2",g?.status||"DATA_UNAVAILABLE");
 const r=S.n.readiness;
 if(S.n.emergency_halt===true)panel.append(mk("p","warn-text","Emergency halt active. Order submission is disabled."));
 evidenceTable(panel,"Evidence journal",["UTC","Market","Strategy","Status","Mode","Source"],
  list(S.n.journal).slice(0,20).map(x=>[date(x.at),x.symbol,x.strategy,short(x.status),short(x.mode),short(x.source)]));
 if(r)evidenceTable(panel,"Admission requirements",["Account approval","UTC equity","Current calendar revisions","Costs","Approved strategies","Cutover"],
  [[r.account_approved?"Valid":"Blocked",r.utc_equity_verified?"Verified":"Missing",integer(r.current_calendar_revisions),
    integer(r.cost_policies),integer(r.strategy_approvals),r.cutover_ready?"Ready":"Blocked"]]);
 if(!g){panel.append(mk("p","muted","Gateway history, risk decisions and broker evidence unavailable."));return;}
 evidenceTable(panel,"Gateway broker fills",["Market","Side","Strategy","Ticket","Closed at","Gross","Swap","Commission","Net","CCY"],
  list(g.fills).map(x=>[x.symbol,x.side,x.family,x.ticket,date(x.closed_at),val(x.gross),val(x.swap),val(x.commission),val(x.net),x.currency]));
 evidenceTable(panel,"Gateway net by currency",["CCY","Closed","Net"],list(g.totals).map(x=>[x.currency,integer(x.n),val(x.net)]));
 evidenceTable(panel,"Executor cycles",["UTC","Status","Reconciliation"],list(g.cycles).map(x=>[date(x.at),short(x.status),short(x.reconciliation)]));
 const broker=list(g.cycles).find(x=>x.broker)?.broker;
 if(broker)evidenceTable(panel,"Verified MetaQuotes Demo",["Observed UTC","Balance","Equity","Free margin","Currency","Margin model"],
  [[date(broker.at),fmt(broker.balance),fmt(broker.equity),fmt(broker.free_margin),broker.currency,short(broker.margin_mode)]]);
 const cycle=list(g.cycles).find(x=>list(x.markets).length);
 if(cycle)evidenceTable(panel,"Broker market evidence",["Market","Bid","Ask","Quote status","Quote UTC","M5 bars","History status"],
  cycle.markets.map(x=>[x.symbol,fmt(x.bid,5),fmt(x.ask,5),short(x.quote_status),date(x.at),integer(x.closed_bars),short(x.candle_status)]));
 evidenceTable(panel,"Dry-run sizing",["Quote UTC","Market","Side","Risk (%)","Risk EUR","Lots","Spread (bps)"],
  list(g.cycles).filter(x=>x.preflight).map(({preflight:p})=>[date(p.quote_at),p.symbol,p.side,fmt(p.risk_pct,2),fmt(p.risk_eur),fmt(p.volume),fmt(p.spread_bps)]));
 evidenceTable(panel,"Candle synchronization",["UTC","Market","M5","M15","H1","Status"],
  list(g.cycles).flatMap(x=>list(x.history).map(y=>[date(x.at),y.symbol,short(y.m5),short(y.m15),short(y.h1),short(y.status)])));
 evidenceTable(panel,"Risk and reconciliation decisions",["UTC","Stage","Reason"],list(g.decisions).map(x=>[date(x.at),short(x.stage),short(x.reason)]));
}
function render(){renderMeta();renderIntelligence();renderGateway();renderResearchOperations();renderMinuteResearch();renderMetrics();renderGraph();renderFeed();renderStrategies();renderMemory();renderMarkets();renderTrades();updateAge()}
function updateAge(){const at=S.n?.shadow_at,t=Date.parse(at);const seconds=Number.isFinite(t)?Math.floor((Date.now()-t)/1000):null;$("age").textContent=seconds===null||seconds<0?"—":Math.floor(seconds/60)+"m "+seconds%60+"s";$("sourceAt").textContent=date(at);const since=Math.max(0,(Date.now()-S.last)/1000);
 const traderAge=(Date.now()-Date.parse(S.n?.trader_at))/1000;
 const labAge=(Date.now()-Date.parse(S.n?.minute_research?.lab?.at))/1000;
 const good=seconds!==null&&seconds>=0&&seconds<480&&since<90&&traderAge>=0&&traderAge<480&&labAge>=0&&labAge<2100;$("health").textContent=S.last===0?"CONNECTING":good?"DEMO / FRESH":"CHECK DATA";$("health").className="pill "+(good?"good":"warn")}
async function read(url){const r=await fetch(url,{cache:"no-store",credentials:"same-origin",signal:AbortSignal.timeout(18000)});if(!r.ok)throw Error("HTTP "+r.status);const x=await r.json();if(x.ok!==true)throw Error("DATA_UNAVAILABLE");return x}
async function refresh(){if(S.busy){S.queued=true;return;}S.busy=true;$("refresh").disabled=true;const symbol=$("symbol").value||"XAUUSD",tf=$("tf").value||"M15";try{const n=await read("/api/nexus?symbol="+encodeURIComponent(symbol)+"&tf="+encodeURIComponent(tf));if(($("symbol").value||"XAUUSD")!==symbol||($("tf").value||"M15")!==tf){S.queued=true;return;}S.n=n;S.l=n.broker;S.last=Date.now();$("alert").hidden=true;render()}catch(_){$("alert").textContent="Data refresh failed. "+(S.n?"Showing last successful snapshot, not live data.":"Check sign-in and data source.");$("alert").hidden=false;$("health").textContent="DATA UNAVAILABLE";$("health").className="pill warn"}finally{S.busy=false;$("refresh").disabled=false;if(S.queued){S.queued=false;refresh()}}}
function navigate(v){if(!["brain","market","trades"].includes(v))v="brain";S.view=v;if(v==="market"&&!$("lseResearch"))loadLse("GET");for(const id of ["brain","market","trades"])$(id).hidden=id!==v;for(const e of $("nav").querySelectorAll("button")){if(e.dataset.view===v)e.setAttribute("aria-current","page");else e.removeAttribute("aria-current")}$("viewName").textContent=v.toUpperCase();const t={brain:["The living intelligence.","Observe, evaluate, remember. Every candidate has a traceable record."],market:["Market intelligence.","Aligned evidence, momentum and verified timestamps."],trades:["Execution evidence.","Confirmed demo records. No synthetic profit curves."]}[v];$("pageTitle").textContent=t[0];$("subtitle").textContent=t[1]}
$("nav").addEventListener("click",e=>{const b=e.target.closest("button");if(b){location.hash=b.dataset.view;navigate(b.dataset.view)}});window.addEventListener("hashchange",()=>navigate(location.hash.slice(1)));$("refresh").onclick=refresh;$("search").oninput=()=>{S.page=0;if(S.n)renderStrategies()};$("filter").onchange=()=>{S.page=0;if(S.n)renderStrategies()};$("prev").onclick=()=>{if(S.n){S.page=Math.max(0,S.page-1);renderStrategies()}};$("next").onclick=()=>{if(S.n){S.page++;renderStrategies()}};$("closeDetail").onclick=()=>$("detail").close();$("symbol").onchange=refresh;$("tf").onchange=refresh;navigate(location.hash.slice(1));refresh();setInterval(()=>{if(!document.hidden)refresh()},30000);setInterval(()=>{if(S.n&&$("alert").hidden)updateAge()},1000);
