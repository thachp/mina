import * as z from "zod";
import {chartMarkup,chartCss,chartJs} from "./dashboard-charts.ts";
import {carePreferencesJs} from "./browser-prefs.ts";
import {footer,heading,navigation,styleRoute} from "./shell.ts";
import {Failure,lengthMeasurement} from "./store.ts";

const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"};
const json=(value:unknown,status=200)=>Response.json(value,{status,headers});
const dayMs=86_400_000;
type Kind="feeding"|"diaper"|"sleep"|"weight"|"length";
type Row={kind:Kind,occurred_at:string,details:string};
type Weight={at:string,value:number,unit:string};
const dayFmt=(timeZone:string)=>new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"});
function dayKey(f:Intl.DateTimeFormat,t:number){
  const p=f.formatToParts(t);
  return ["year","month","day"].map(k=>p.find(x=>x.type===k)!.value).join("-");
}
function boundary(f:Intl.DateTimeFormat,key:string){
  const calendar=Date.parse(key+"T00:00:00Z");
  let lo=calendar-2*dayMs,hi=calendar+2*dayMs;
  while(lo<hi){const mid=Math.floor((lo+hi)/2);if(dayKey(f,mid)<key)lo=mid+1;else hi=mid;}
  return lo;
}
function calendarDays(f:Intl.DateTimeFormat,now:number){
  const date=Date.parse(dayKey(f,now)+"T00:00:00Z");
  return Array.from({length:8},(_,i)=>new Date(date+(i-6)*dayMs).toISOString().slice(0,10));
}
const weightSchema=z.object({value:z.number().positive(),unit:z.enum(["kg","lb","oz"])});
function careWindow(timezone:string,now:number){
  const fmt=dayFmt(timezone),keys=calendarDays(fmt,now);
  return {keys,bounds:keys.map(k=>boundary(fmt,k))};
}


export function summarize(timezone:string,now:number,rows:Row[],latest:Row[],recentWeights:Row[],window=careWindow(timezone,now),recentLengths:Row[]=[]){
  const {keys,bounds}=window;
  const days=keys.slice(0,7).map(date=>({date,feeds:0,offeredMl:0,offeredCount:0,consumedMl:0,measuredMl:0,estimatedMl:0,measured:0,estimated:0,unknown:0,wet:0,soiled:0,diapers:0,sleepMinutes:0,estimatedSleepMinutes:0,completedSleep:0,unendedSleep:0}));
  const sleeps:Array<[number,number]>=[],estimates:Array<[number,number]>=[];
  for(const row of rows){
    const ts=Date.parse(row.occurred_at);
    if(!Number.isFinite(ts)||ts>now)continue;
    // Midnight boundaries already account for DST. Compare numbers once
    // rather than formatting every event through Intl.
    const day=days[bounds.findLastIndex(start=>start<=ts)];
    const d=JSON.parse(row.details);
    if(row.kind==="sleep"){
      const end=Date.parse(d.endedAt??"");
      if(Number.isFinite(end)&&end>ts&&end<=now){
        const estimated=d.startEstimated===true||d.endEstimated===true;
        if(day&&!estimated)day.completedSleep++;
        if(end>bounds[0]&&ts<bounds[days.length])(estimated?estimates:sleeps).push([Math.max(ts,bounds[0]),Math.min(end,bounds[days.length])]);
      }else if(day)day.unendedSleep++;
    }else if(day&&row.kind==="feeding"){
      day.feeds++;
      if(typeof d.offeredMl==="number"){day.offeredCount++;day.offeredMl+=d.offeredMl;}
      if(typeof d.consumedMl==="number"&&(d.certainty==="measured"||d.certainty==="estimated")){
        day.consumedMl+=d.consumedMl;if(d.certainty==="measured"){day.measured++;day.measuredMl+=d.consumedMl;}else{day.estimated++;day.estimatedMl+=d.consumedMl;}
      }else day.unknown++;
    }else if(day&&row.kind==="diaper"){
      day.diapers++;
      if(d.type==="wet"||d.type==="both")day.wet++;
      if(d.type==="soiled"||d.type==="both")day.soiled++;
    }
  }
  // Merge intervals before splitting at local midnight. Known duration takes
  // precedence over estimates where they overlap so no minute counts twice.
  const merge=(intervals:Array<[number,number]>)=>{
    const totals=days.map(()=>0);
    let earliest=-Infinity,latestEnd=-Infinity;
    const addInterval=(a:number,b:number)=>{
      for(let i=0;i<days.length;i++)totals[i]+=Math.max(0,Math.min(b,bounds[i+1])-Math.max(a,bounds[i]));
    };
    for(const [a,b] of intervals.sort((x,y)=>x[0]-y[0])){
      if(a>latestEnd){if(latestEnd>earliest)addInterval(earliest,latestEnd);earliest=a;}
      latestEnd=Math.max(latestEnd,b);
    }
    if(latestEnd>earliest)addInterval(earliest,latestEnd);
    return totals;
  };
  const known=merge(sleeps),inclusive=estimates.length?merge([...sleeps,...estimates]):known;
  days.forEach((d,i)=>{
    d.sleepMinutes=Math.round(known[i]/60_000);
    d.estimatedSleepMinutes=Math.max(0,Math.round((inclusive[i]-known[i])/60_000));
  });
  const weights:Weight[]=recentWeights.flatMap(r=>{const d=weightSchema.safeParse(JSON.parse(r.details));return d.success?[{at:r.occurred_at,...d.data}]:[];});
  const lengths=recentLengths.flatMap(r=>{const d=lengthMeasurement.safeParse(JSON.parse(r.details));return d.success?[{at:r.occurred_at,...d.data}]:[];});
  const lastWeight=latest.find(r=>r.kind==="weight");
  const val=lastWeight?weightSchema.safeParse(JSON.parse(lastWeight.details)):null;
  const feeding=latest.find(r=>r.kind==="feeding"),diaper=latest.find(r=>r.kind==="diaper");
  return {timezone,days,weights,lengths,lastWeight:val?.success?{at:lastWeight!.occurred_at,...val.data}:null,lastFeeding:feeding?.occurred_at??null,lastDiaper:diaper?.occurred_at??null};
}

const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wilhelmina · Dashboard</title><link rel="stylesheet" href="'+styleRoute+'"><link rel="stylesheet" href="/dashboard.css"><script src="/dashboard.js" defer></script><body>'+navigation("dashboard")+'<main>'+
'<section class="dashboard-head">'+heading("Care dashboard","AT A GLANCE","Today’s care and the last seven days.")+
'<div class="dashboard-filters panel"><label for="profile">Care profile</label><select id="profile"></select><label for="unit">Units</label><select id="unit"><option value="us">US (fl oz, lb)</option><option value="metric">Metric (mL, kg)</option></select><button id="refresh">Refresh</button></div><p id="status" role="status">Loading your profiles…</p></section>'+
'<div id="report" hidden><div class="section-title"><h2>Today</h2><p id="zone"></p></div><div id="cards" class="cards"></div>'+chartMarkup+'<section class="panel history"><h2>Last 7 days</h2><p>Milk includes estimated amounts. “Both” diapers count in both columns.</p><table><caption class="sr">Daily amounts and care totals</caption><thead><tr><th scope="col">Day</th><th scope="col">Milk</th><th scope="col">Wet</th><th scope="col">Soiled</th><th scope="col">Sleep</th></tr></thead><tbody id="days"></tbody></table><p class="note">A dash means no usable amount was logged. Sleep excludes unknown wake-up times. A ~ marks an estimated duration; overlaps count once.</p></section><section class="panel weights"><h2>Recent weights</h2><p>Recorded measurements from the last 30 days, up to 30 entries.</p><ul id="weights"></ul></section><section class="panel weights"><h2>Recent lengths</h2><p>Infant length measured lying down. Home and clinic measurements are marked separately.</p><ul id="lengths"></ul></section></div></main>'+footer(true)+'</body></html>';
const css=chartCss+`
.dashboard-head{margin-bottom:1.2rem}.dashboard-filters{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto;grid-template-areas:"profile-label units-label ." "profile units refresh";gap:.25rem .65rem;align-items:end}.dashboard-filters label{font-size:.83rem;color:var(--muted)}.dashboard-filters label[for=profile]{grid-area:profile-label}.dashboard-filters label[for=unit]{grid-area:units-label}.dashboard-filters select{width:100%;min-width:0}.dashboard-filters #profile{grid-area:profile}.dashboard-filters #unit{grid-area:units}.dashboard-filters #refresh{grid-area:refresh}.dashboard-head [role=status]{color:var(--muted);margin:.5rem 0 0}.section-title{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem;flex-wrap:wrap;margin:0 0 .6rem}.section-title h2,.section-title p{margin:0}#zone{color:var(--muted);font-size:.78rem;overflow-wrap:anywhere}
.cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.72rem;margin-bottom:1rem}.card{min-width:0}.card h3{font:700 .88rem system-ui,sans-serif;margin:.22rem 0 .45rem}.card strong{display:block;font:700 clamp(1.25rem,3.8vw,1.92rem)/1.05 Georgia,serif;letter-spacing:-.025em}.card strong.missing{color:var(--muted);font:650 1.1rem/1.1 system-ui,sans-serif;letter-spacing:0}.card p,.note,.history>p,.weights>p{font-size:.86rem;color:var(--muted);margin:.45rem 0}.card p:last-child{margin:0}.card .card-note{margin:.52rem 0 .22rem}.card .card-time{font-size:.78rem;color:var(--green-dark)}.tag{display:inline-flex;align-items:center;padding:.15rem .5rem;font-weight:700;font-size:.7rem;border-radius:99px;background:#e5eee4;color:#365d48}.card:nth-child(2) .tag{background:#f5eadd;color:#765334}.card:nth-child(3) .tag{background:#eae9f4;color:#514b70}.card:nth-child(4) .tag{background:#e5edf3;color:#315772}
.history,.weights{margin-bottom:.85rem}.history table{width:100%;border-collapse:collapse;table-layout:fixed}.history th,.history td{padding:.58rem .25rem;border-bottom:1px solid var(--line);text-align:right;font-variant-numeric:tabular-nums}.history th:first-child,.history td:first-child{text-align:left;width:22%}.history th:nth-child(2){width:25%}.history th:last-child{width:23%}.history tbody th{font-weight:650}.history thead th{font-size:.78rem;color:var(--muted);font-weight:700}.history tbody td{font-size:.87rem;overflow-wrap:anywhere}.history .today{background:#edf3e9}.history .today th{padding-left:.42rem}.history meter{display:block;width:min(4rem,100%);height:.46rem;margin:.06rem 0 0 auto;accent-color:#548569}.note{margin-top:.8rem!important}.weights ul{padding:0;margin:.65rem 0 0;list-style:none}.weights li{padding:.45rem 0;border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:.65rem;flex-wrap:wrap}.weights li span{color:var(--muted);font-size:.86rem}.sr{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
@media(max-width:780px){.cards{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:520px){.dashboard-filters{grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"profile-label profile-label" "profile profile" "units-label ." "units refresh"}.cards{gap:.55rem}.card h3{font-size:.84rem}.card .card-time{font-size:.74rem}.history th,.history td{padding:.5rem .12rem}.history th:first-child{width:21%}.history td:last-child{font-size:.8rem}}
`;
const script=carePreferencesJs+chartJs+`
const $=x=>document.getElementById(x),select=$("profile");
let generation=0,reportData;
const unit=$("unit");
unit.value=prefs.units()==="metric"?"metric":"us";
const chart=makeCareChart({plot:$("chart-plot"),range:$("chart-range"),note:$("chart-note"),legend:$("chart-key"),buttons:[...document.querySelectorAll("[data-chart]")],unit:()=>unit.value});
unit.addEventListener("change",()=>{prefs.saveUnits(unit.value);if(reportData)draw(reportData);});
const get=async p=>{const r=await fetch(p,{cache:"no-store"});if(r.status===401){location.assign("/sign-in#dashboard");throw Error("Please sign in.");}const b=await r.json();if(!r.ok)throw Error(b.error||"Couldn’t load the dashboard.");return b;};
function el(tag,text){const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;}
const mins=n=>n>59?Math.floor(n/60)+" h "+(n%60)+" min":n+" min";
const fluid=n=>milkText(n,unit.value);
function draw(b){
  const [t]=b.days.slice(-1),time=new Intl.DateTimeFormat(undefined,{timeZone:b.timezone,dateStyle:"medium",timeStyle:"short"});
  const clock=new Intl.DateTimeFormat(undefined,{timeZone:b.timezone,hour:"numeric",minute:"2-digit"});
  const date=new Intl.DateTimeFormat(undefined,{timeZone:"UTC",month:"short",day:"numeric"});
  const localDay=new Intl.DateTimeFormat("en-CA",{timeZone:b.timezone,year:"numeric",month:"2-digit",day:"2-digit"});
  const stamp=s=>s?"Last: "+(localDay.format(new Date(s)).replaceAll("/","-")===t.date?clock.format(new Date(s)):time.format(new Date(s))):"";
  $("zone").textContent=b.timezone.replaceAll("_"," ");
  const weight=b.lastWeight;
  const tags=(...v)=>v.filter(Boolean).join(" · ");
  const cards=[
    ["Feeding","Milk drank today",t.measured+t.estimated?fluid(t.consumedMl):null,tags(t.feeds?t.feeds+" "+(t.feeds===1?"feeding":"feedings"):"",t.estimated?t.estimated+" estimated":"",t.unknown?t.unknown+" unknown":""),stamp(b.lastFeeding)],
    ["Diapers","Diaper changes",t.diapers?String(t.diapers):null,t.diapers?t.wet+" wet · "+t.soiled+" soiled":"",stamp(b.lastDiaper)],
    ["Sleep","Completed sleep",t.sleepMinutes||t.completedSleep?mins(t.sleepMinutes):t.estimatedSleepMinutes?"~"+mins(t.estimatedSleepMinutes):null,tags(t.estimatedSleepMinutes?(t.sleepMinutes?"+ ~"+mins(t.estimatedSleepMinutes)+" estimated":"Estimated"):"",t.unendedSleep?t.unendedSleep+" without a wake-up time":""),null],
    ["Weight","Last weight",weight?weightText(weight.value,weight.unit,unit.value):null,"",weight?time.format(new Date(weight.at)):null]
  ];
  $("cards").replaceChildren(...cards.map(([group,label,value,note,when])=>{
    const x=el("section");x.className="card panel";const badge=el("span",group);badge.className="tag";
    const amount=el("strong",value??"Not logged");if(value==null)amount.className="missing";
    x.append(badge,el("h3",label),amount);if(note){const p=el("p",note);p.className="card-note";x.append(p);}if(when){const p=el("p",when);p.className="card-time";x.append(p);}return x;
  }));
  const high=Math.max(1,...b.days.map(d=>d.consumedMl));
  $("days").replaceChildren(...b.days.map(d=>{
    const row=el("tr");if(d===t)row.className="today";
    const name=el("th",d===t?"Today":date.format(new Date(d.date+"T00:00:00Z")));name.scope="row";
    const milk=el("td",d.measured+d.estimated?fluid(d.consumedMl):"—");
    if(d.measured+d.estimated){const meter=el("meter");meter.min=0;meter.max=high;meter.value=d.consumedMl;meter.setAttribute("aria-hidden","true");milk.append(meter);}
    row.append(name,milk,el("td",d.diapers?d.wet:"—"),el("td",d.diapers?d.soiled:"—"),el("td",d.sleepMinutes||d.completedSleep?mins(d.sleepMinutes)+(d.estimatedSleepMinutes?" + ~"+mins(d.estimatedSleepMinutes):""):d.estimatedSleepMinutes?"~"+mins(d.estimatedSleepMinutes):"—"));return row;
  }));
  $("weights").replaceChildren(...(b.weights.length?b.weights.map(w=>el("li",weightText(w.value,w.unit,unit.value)+" · "+time.format(new Date(w.at)))):[el("li","No weight entries in this period.")]));
  $("lengths").replaceChildren(...(b.lengths.length?b.lengths.map(x=>el("li",lengthText(x.value,x.unit,unit.value)+" · "+lengthSourceText(x.source)+" · "+time.format(new Date(x.at)))):[el("li","No length entries in this period.")]));
  $("report").hidden=false;chart.set(b);
}
async function refresh(){
  const own=++generation,id=select.value;if(!id)return;reportData=null;
  $("report").hidden=true;$("status").textContent="Loading…";
  try{const b=await get("/dashboard/data?profile="+encodeURIComponent(id));if(own!==generation)return;reportData=b;draw(b);$("status").textContent="";}
  catch(e){if(own===generation)$("status").textContent=e.message;}
}
select.addEventListener("change",()=>{prefs.saveProfile(select.value);refresh();});$("refresh").addEventListener("click",refresh);
get("/dashboard/profiles").then(b=>{
  select.replaceChildren(...b.profiles.map(p=>new Option(p.label,p.id)));
  if(!b.profiles.length){select.disabled=true;$("refresh").disabled=true;$("status").textContent="No active profiles. Ask the profile owner to share one or create one in the care log.";return;}
  const recent=prefs.profile();if(b.profiles.some(p=>p.id===recent))select.value=recent;
  prefs.saveProfile(select.value);refresh();
}).catch(e=>{$("status").textContent=e.message;});
`;

export async function dashboard(request:Request,db:D1Database,getActor:()=>Promise<string|null>){
  const url=new URL(request.url),path=url.pathname;
  if(request.method!=="GET")return json({error:"Not found"},404);
  if(path==="/dashboard.css")return new Response(css,{headers:{...headers,"Content-Type":"text/css; charset=utf-8"}});
  if(path==="/dashboard.js")return new Response(script,{headers:{...headers,"Content-Type":"text/javascript; charset=utf-8"}});
  const actor=await getActor();
  if(!actor)return path==="/dashboard"?new Response(null,{status:302,headers:{...headers,Location:"/sign-in#dashboard"}}):json({error:"Sign in first"},401);
  if(path==="/dashboard")return new Response(page,{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"}});
  const member=" FROM child c JOIN membership m ON m.child_id=c.id WHERE c.archived_at IS NULL AND m.actor_id=?";
  if(path==="/dashboard/profiles"){
    const {results}=await db.prepare("SELECT c.id,c.label"+member+" ORDER BY c.label,c.id").bind(actor).all();
    return json({profiles:results});
  }
  if(path!=="/dashboard/data")return json({error:"Not found"},404);
  const childId=z.uuid().parse(url.searchParams.get("profile"));
  const accepted=await db.prepare("SELECT c.timezone"+member+" AND c.id=?").bind(actor,childId).first<{timezone:string}>();
  if(!accepted)throw new Failure(404,"Care profile unavailable.");
  const now=Date.now(),until=new Date(now).toISOString(),window=careWindow(accepted.timezone,now);
  const start=new Date(window.bounds[0]).toISOString();
  const event="SELECT kind,occurred_at,details FROM event WHERE child_id=? AND occurred_at<=? AND EXISTS(SELECT 1"+member+" AND c.id=event.child_id)";
  const query=(extra:string,...values:string[])=>db.prepare(event+" "+extra).bind(childId,until,actor,...values);
  const [permission,daily,feed,diaper,weight,weights,lengths]=await db.batch<Row>([
    db.prepare("SELECT c.timezone"+member+" AND c.id=?").bind(actor,childId),
    query("AND ((occurred_at>=? AND kind IN ('feeding','diaper','sleep')) OR (kind='sleep' AND occurred_at<? AND json_extract(details,'$.endedAt')>?)) ORDER BY occurred_at,id LIMIT 2001",start,start,start),
    query("AND kind='feeding' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='diaper' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='weight' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='weight' AND occurred_at>=? ORDER BY occurred_at DESC,id DESC LIMIT 30",new Date(now-30*dayMs).toISOString()),
    query("AND kind='length' AND occurred_at>=? ORDER BY occurred_at DESC,id DESC LIMIT 30",new Date(now-180*dayMs).toISOString())
  ]);
  if(!permission.results.length)throw new Failure(404,"Care profile unavailable.");
  if(daily.results.length>2000)throw new Failure(409,"Too many entries for a complete seven-day summary.");
  return json(summarize(accepted.timezone,now,daily.results,[...feed.results,...diaper.results,...weight.results],weights.results,window,lengths.results));
}
