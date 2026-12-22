import * as z from "zod";
import {chartMarkup,chartCss,chartJs} from "./dashboard-charts.ts";
import {carePreferencesJs} from "./browser-prefs.ts";
import {footer,heading,navigation,styleRoute} from "./shell.ts";
import {Failure,lengthMeasurement} from "./store.ts";
import {pediatricianContact,pediatricianEmail} from "./pediatrician-contact.ts";
import {reportPage,reportCss,reportJs} from "./pediatrician-report.ts";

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
  const days=keys.slice(0,-1).map(date=>({date,feeds:0,offeredMl:0,offeredCount:0,consumedMl:0,measuredMl:0,estimatedMl:0,measured:0,estimated:0,unknown:0,wet:0,soiled:0,diapers:0,sleepMinutes:0,estimatedSleepMinutes:0,completedSleep:0,unendedSleep:0}));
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

export const careSummaryInput=z.object({childId:z.uuid()}).strict();
type ActiveTimer={id:string;started_at:string};
export function handoffSummary(summary:ReturnType<typeof summarize>,latest:Row[],timer:ActiveTimer|null,now:number,timerAvailable:boolean){
  const day=summary.days.at(-1)!;
  const last=(k:Kind)=>latest.find(r=>r.kind===k);
  const feeding=last("feeding"),diaper=last("diaper"),sleep=last("sleep");
  const details=(r:Row|undefined)=>r?JSON.parse(r.details):{};
  const f=details(feeding),d=details(diaper),s=details(sleep);
  const consumedKnown=typeof f.consumedMl==="number"&&(f.certainty==="measured"||f.certainty==="estimated");
  const end=Date.parse(s.endedAt??"");
  const ended=Number.isFinite(end)&&sleep&&end>Date.parse(sleep.occurred_at)&&end<=now;
  return {
    asOf:new Date(now).toISOString(),timezone:summary.timezone,localDate:day.date,
    lastFeeding:feeding?{at:feeding.occurred_at,offeredMl:typeof f.offeredMl==="number"?f.offeredMl:null,consumedMl:consumedKnown?f.consumedMl:null,certainty:consumedKnown?f.certainty:"unknown"}:null,
    lastDiaper:diaper?{at:diaper.occurred_at,type:d.type}:null,
    lastSleep:sleep?{startedAt:sleep.occurred_at,endedAt:ended?s.endedAt:null,wakeTimeKnown:!!ended,startEstimated:s.startEstimated===true,endEstimated:!!ended&&s.endEstimated===true}:null,
    activeSleepTimer:timerAvailable&&timer?{timerId:timer.id,startedAt:timer.started_at,elapsedMinutes:Math.max(0,Math.floor((now-Date.parse(timer.started_at))/60000)),status:"running" as const}:null,
    sleepTimerAvailable:timerAvailable,
    today:{feedings:day.feeds,milkConsumedMl:day.measured+day.estimated?day.consumedMl:null,measuredMilkMl:day.measured?day.measuredMl:null,estimatedMilkMl:day.estimated?day.estimatedMl:null,measuredFeedings:day.measured,estimatedFeedings:day.estimated,unknownFeedings:day.unknown,diaperChanges:day.diapers,wetDiapers:day.wet,soiledDiapers:day.soiled,knownSleepMinutes:day.sleepMinutes,estimatedSleepMinutes:day.estimatedSleepMinutes,sleepEntriesWithoutKnownEnd:day.unendedSleep},
    note:"Only logged records are included. Null or zero entries do not prove nothing happened. A running timer does not prove the child is asleep; confirm with a caregiver before closing it."
  };
}
// This tool is intentionally narrower than query_events for opt-in browser-only
// profiles: a summary with an active timer is exposed only to MCP-enabled members.
export async function getCareSummary(db:D1Database,actor:string,input:unknown,now=Date.now()){
  const {childId}=careSummaryInput.parse(input),until=new Date(now).toISOString();
  const member=" FROM child c JOIN membership m ON m.child_id=c.id WHERE c.archived_at IS NULL AND c.web_only=0 AND m.actor_id=?";
  const accepted=await db.prepare("SELECT c.timezone"+member+" AND c.id=?").bind(actor,childId).first<{timezone:string}>();
  if(!accepted)throw new Failure(403,"Care summary unavailable for this account or profile.");
  const window=careWindow(accepted.timezone,now),start=new Date(window.bounds[6]).toISOString();
  const event="SELECT kind,occurred_at,details FROM event WHERE child_id=? AND occurred_at<=? AND EXISTS(SELECT 1"+member+" AND c.id=event.child_id)";
  const q=(extra:string,...values:string[])=>db.prepare(event+" "+extra).bind(childId,until,actor,...values);
  const [permission,daily,feeding,diaper,sleep,timer]=await db.batch<Row|ActiveTimer>([
    db.prepare("SELECT c.timezone"+member+" AND c.id=?").bind(actor,childId),
    q("AND ((occurred_at>=? AND kind IN ('feeding','diaper','sleep')) OR (kind='sleep' AND occurred_at<? AND json_extract(details,'$.endedAt')>?)) ORDER BY occurred_at,id LIMIT 2001",start,start,start),
    q("AND kind='feeding' ORDER BY occurred_at DESC,id DESC LIMIT 1"),q("AND kind='diaper' ORDER BY occurred_at DESC,id DESC LIMIT 1"),q("AND kind='sleep' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    db.prepare("SELECT id,started_at FROM sleep_timer WHERE child_id=? AND ended_at IS NULL AND started_at<=? AND EXISTS(SELECT 1"+member+" AND c.id=sleep_timer.child_id)").bind(childId,until,actor)
  ]);
  if(!permission.results.length)throw new Failure(403,"Care summary unavailable for this account or profile.");
  if(daily.results.length>2000)throw new Failure(409,"Too many entries for a complete handoff summary.");
  const latest=[...feeding.results,...diaper.results,...sleep.results] as Row[];
  const summary=summarize(accepted.timezone,now,daily.results as Row[],latest,[],window);
  return {childId,...handoffSummary(summary,latest,(timer.results[0] as ActiveTimer|undefined)??null,now,true)};
}

const reportDate=z.iso.date().refine(x=>x>="1900-01-01"&&x<="9998-12-31");
export function reportWindow(timezone:string,now:number,start:unknown,end:unknown){
  const from=reportDate.parse(start),to=reportDate.parse(end),fmt=dayFmt(timezone);
  const startDay=Date.parse(from+"T00:00:00Z"),endDay=Date.parse(to+"T00:00:00Z"),today=dayKey(fmt,now);
  const count=(endDay-startDay)/dayMs+1;
  if(count<1||count>31||to>today)throw new Failure(400,"Choose up to 31 days, ending today or earlier.");
  const keys=Array.from({length:count+1},(_,i)=>new Date(startDay+i*dayMs).toISOString().slice(0,10));
  return {keys,bounds:keys.map(k=>boundary(fmt,k)),throughToday:to===today};
}
export const shareCareReportInput=z.object({
  childId:z.uuid().describe("Exact active MCP-enabled profile ID from list_children."),
  email:pediatricianEmail.optional().describe("Exact recipient email for another recipient; omit to use the saved pediatrician. Never guess."),
  from:reportDate.optional().describe("Inclusive local start date YYYY-MM-DD. Omit both dates for the last 7 local calendar days."),
  to:reportDate.optional().describe("Inclusive local end date YYYY-MM-DD, at most today. Omit both for the default."),
  includeNotes:z.boolean().optional().describe("Include private observations only if explicitly requested; default false."),
}).strict().refine(q=>(q.from===undefined)===(q.to===undefined),"Provide both dates or neither.");
export async function prepareCareReportShare(db:D1Database,secret:string,actor:string,web:string,input:unknown,now=Date.now()){
  const q=shareCareReportInput.parse(input);
  // The review link is only offered for active MCP-enabled profiles. Existing
  // web-only, read-only grants never gain a report-sharing permission via MCP.
  const profile=await db.prepare("SELECT c.timezone FROM child c JOIN membership m ON m.child_id=c.id WHERE c.id=? AND m.actor_id=? AND c.archived_at IS NULL AND c.web_only=0").bind(q.childId,actor).first<{timezone:string}>();
  if(!profile)throw new Failure(403,"Report sharing is unavailable for this account or profile.");
  const to=q.to??dayKey(dayFmt(profile.timezone),now);
  const from=q.from??new Date(Date.parse(to+"T00:00:00Z")-6*dayMs).toISOString().slice(0,10);
  reportWindow(profile.timezone,now,from,to);
  const saved=q.email?null:(await pediatricianContact(db,secret,actor).get({childId:q.childId},true)).contact;
  if(!q.email&&!saved)throw new Failure(400,"No pediatrician contact saved. Ask for the exact email, or have the owner save it in Reports.");
  const email=q.email??saved!.email,link=new URL("/reports",web);
  link.hash=new URLSearchParams({shareProfile:q.childId,shareFrom:from,shareTo:to,shareEmail:email,...(saved?{shareContactRevision:saved.revision}:{}),...(q.includeNotes===true?{shareNotes:"1"}:{})}).toString();
  return {reviewUrl:link.href,from,to,timezone:profile.timezone,recipient:email,...(saved?{recipientName:saved.name||"Pediatrician",savedPediatrician:true}:{}),includeNotes:q.includeNotes===true,status:"Review required. No report link or email has been sent."};
}
export async function pediatricianReport(db:D1Database,actor:string,childId:string,from:unknown,to:unknown,now=Date.now(),includeNotes=false){
  const member=" FROM child c JOIN membership m ON m.child_id=c.id WHERE c.archived_at IS NULL AND m.actor_id=?";
  const permission=db.prepare("SELECT c.label,c.timezone"+member+" AND c.id=?").bind(actor,childId);
  const accepted=await permission.first<{label:string,timezone:string}>();
  if(!accepted)throw new Failure(404,"Care profile unavailable.");
  const window=reportWindow(accepted.timezone,now,from,to),start=new Date(window.bounds[0]).toISOString(),end=new Date(window.bounds.at(-1)!).toISOString(),until=new Date(now).toISOString();
  const [current,entries]=await db.batch([
    db.prepare("SELECT c.label,c.timezone"+member+" AND c.id=?").bind(actor,childId),
    db.prepare("SELECT kind,occurred_at,details FROM event WHERE child_id=? AND occurred_at<? AND occurred_at<=? AND EXISTS(SELECT 1"+member+" AND c.id=event.child_id) AND ((occurred_at>=? AND (kind IN ('feeding','diaper','sleep','weight','length') OR (kind='observation' AND ?=1))) OR (kind='sleep' AND occurred_at<? AND json_extract(details,'$.endedAt')>?)) ORDER BY occurred_at,id LIMIT 2001").bind(childId,end,until,actor,start,Number(includeNotes),start,start)
  ]);
  if(!current.results.length)throw new Failure(404,"Care profile unavailable.");
  if(entries.results.length>2000)throw new Failure(409,"Too many entries for a complete report. Choose a shorter period.");
  const profile=current.results[0] as {label:string,timezone:string};
  if(profile.timezone!==accepted.timezone)throw new Failure(409,"Profile time zone changed. Refresh the report.");
  const rows=entries.results as Row[];
  const data=summarize(profile.timezone,now,rows,[],rows.filter(r=>r.kind==="weight"),window,rows.filter(r=>r.kind==="length"));
  // Only the selected care range is included. Do not expose actor IDs, record IDs,
  // attachment data or hidden revisions. Free-text observations are opt-in.
  const timeline=rows.map(r=>({kind:r.kind,at:r.occurred_at,details:JSON.parse(r.details)}));
  const body={label:profile.label,from,to,throughToday:window.throughToday,includeNotes,...data,timeline};
  const revision=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(body)))),b=>b.toString(16).padStart(2,"0")).join("");
  return {...body,asOf:until,revision};
}

const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wilhelmina · Dashboard</title><link rel="stylesheet" href="'+styleRoute+'"><link rel="stylesheet" href="/dashboard.css"><script src="/dashboard.js" defer></script><body>'+navigation("dashboard")+'<main>'+
'<section class="dashboard-head">'+heading("Care dashboard","","")+
'<div class="dashboard-filters panel"><label for="profile">Care profile</label><select id="profile"></select><label for="unit">Units</label><select id="unit"><option value="us">US (fl oz, lb)</option><option value="metric">Metric (mL, kg)</option></select><button id="refresh">Refresh</button></div><p id="status" role="status">Loading your profiles…</p></section>'+
'<div id="report" hidden><section class="panel handoff" aria-labelledby="handoff-title"><div class="section-title"><h2 id="handoff-title">Caregiver handoff</h2><p id="handoff-asof"></p></div><div id="handoff-items" class="handoff-items"></div><p id="timer-note" class="note handoff-note" hidden>A running timer does not confirm sleep.</p></section><div class="section-title"><h2>Today</h2><p id="zone"></p></div><div id="cards" class="cards"></div>'+chartMarkup+'<section class="panel history"><h2>Last 7 days</h2><table><caption class="sr">Daily amounts and care totals</caption><thead><tr><th scope="col">Day</th><th scope="col">Milk</th><th scope="col">Wet</th><th scope="col">Soiled</th><th scope="col">Sleep</th></tr></thead><tbody id="days"></tbody></table><p class="note">— Not logged · ~ Estimated. Milk includes estimates; both-type diapers count in both columns. Sleep excludes unknown wake times.</p></section><section class="panel weights"><h2>Recent weights</h2><p>Last 30 days</p><ul id="weights"></ul></section><section class="panel weights"><h2>Recent lengths</h2><p>Last 180 days</p><ul id="lengths"></ul></section></div></main>'+footer(true)+'</body></html>';
const css=chartCss+`
.dashboard-head{margin-bottom:1.2rem}.dashboard-filters{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto;grid-template-areas:"profile-label units-label ." "profile units refresh";gap:.25rem .65rem;align-items:end}.dashboard-filters label{font-size:.83rem;color:var(--muted)}.dashboard-filters label[for=profile]{grid-area:profile-label}.dashboard-filters label[for=unit]{grid-area:units-label}.dashboard-filters select{width:100%;min-width:0}.dashboard-filters #profile{grid-area:profile}.dashboard-filters #unit{grid-area:units}.dashboard-filters #refresh{grid-area:refresh}.dashboard-head [role=status]{color:var(--muted);margin:.5rem 0 0}.section-title{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem;flex-wrap:wrap;margin:0 0 .6rem}.section-title h2,.section-title p{margin:0}#zone{color:var(--muted);font-size:.78rem;overflow-wrap:anywhere}
.cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.72rem;margin-bottom:1rem}.card{min-width:0}.card h3{font:700 .88rem system-ui,sans-serif;margin:.22rem 0 .45rem}.card strong{display:block;font:700 clamp(1.25rem,3.8vw,1.92rem)/1.05 Georgia,serif;letter-spacing:-.025em}.card strong.missing{color:var(--muted);font:650 1.1rem/1.1 system-ui,sans-serif;letter-spacing:0}.card p,.note,.history>p,.weights>p{font-size:.86rem;color:var(--muted);margin:.45rem 0}.card p:last-child{margin:0}.card .card-note{margin:.52rem 0 .22rem}.card .card-time{font-size:.78rem;color:var(--green-dark)}.tag{display:inline-flex;align-items:center;padding:.15rem .5rem;font-weight:700;font-size:.7rem;border-radius:99px;background:#e5eee4;color:#365d48}.card:nth-child(2) .tag{background:#f5eadd;color:#765334}.card:nth-child(3) .tag{background:#eae9f4;color:#514b70}.card:nth-child(4) .tag{background:#e5edf3;color:#315772}
.handoff{margin-bottom:1rem}.handoff-items{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.65rem}.handoff-items>div{padding:.3rem .75rem;border-right:1px solid var(--line);min-width:0}.handoff-items>div:last-child{border:0}.handoff-items h3{font:700 .85rem system-ui,sans-serif;color:var(--muted);margin:0 0 .35rem}.handoff-items strong{font-size:1.05rem;display:block;overflow-wrap:anywhere}.handoff-items p,#handoff-asof{font-size:.8rem;color:var(--muted);margin:.32rem 0 0}.handoff-note{border-top:1px solid var(--line);padding-top:.6rem}.handoff-items .timer-active{color:var(--green-dark)}@media(max-width:520px){.handoff-items{grid-template-columns:1fr;gap:.25rem}.handoff-items>div{padding:.55rem 0;border-right:0;border-bottom:1px solid var(--line)}.handoff-items>div:last-child{border:0}}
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
  const h=b.handoff;
  if(h){
    $("handoff-asof").textContent="As of "+time.format(new Date(h.asOf));
    const f=h.lastFeeding,d=h.lastDiaper,s=h.lastSleep,timer=h.activeSleepTimer;
    $("timer-note").hidden=!timer;
    const when=at=>at?time.format(new Date(at)):"";
    const fValue=f?(f.consumedMl==null?"Amount unknown":fluid(f.consumedMl)+" drank"+(f.certainty==="estimated"?" (est.)":"")):"Not logged";
    const fNote=f?when(f.at)+(f.offeredMl!=null?" · "+fluid(f.offeredMl)+" offered":""):"";
    const dValue=d?(d.type==="both"?"Wet + soiled":d.type==="wet"?"Wet":"Soiled"):"Not logged";
    const sValue=timer?"Timer running":s?(s.wakeTimeKnown?"Wake-up recorded":"Wake-up unknown"):"Not logged";
    const sNote=timer?"Started "+when(timer.startedAt)+" · "+mins(timer.elapsedMinutes)+" elapsed":s?(s.wakeTimeKnown?"Ended "+when(s.endedAt)+(s.endEstimated?" (est.)":""):"Started "+when(s.startedAt)):(h.sleepTimerAvailable?"No timer running":"");
    $("handoff-items").replaceChildren(...[["Last feeding",fValue,fNote],["Last diaper",dValue,d?when(d.at):""],["Sleep",sValue,sNote]].map(([label,value,note])=>{const x=el("div");x.append(el("h3",label));const amount=el("strong",value);if(label==="Sleep"&&timer)amount.className="timer-active";x.append(amount);if(note)x.append(el("p",note));return x;}));
  }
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
  if(!b.profiles.length){select.disabled=true;$("refresh").disabled=true;$("status").textContent="No active profiles.";return;}
  const recent=prefs.profile();if(b.profiles.some(p=>p.id===recent))select.value=recent;
  prefs.saveProfile(select.value);refresh();
}).catch(e=>{$("status").textContent=e.message;});
`;

export async function dashboard(request:Request,db:D1Database,getActor:()=>Promise<string|null>){
  const url=new URL(request.url),path=url.pathname;
  if(request.method!=="GET")return json({error:"Not found"},404);
  const isReport=path==="/reports"||url.searchParams.get("report")==="1";
  if(path==="/dashboard.css")return new Response(isReport?reportCss:css,{headers:{...headers,"Content-Type":"text/css; charset=utf-8"}});
  if(path==="/dashboard.js")return new Response(isReport?reportJs:script,{headers:{...headers,"Content-Type":"text/javascript; charset=utf-8"}});
  const actor=await getActor();
  if(!actor)return path==="/dashboard"||path==="/reports"?new Response(null,{status:302,headers:{...headers,Location:isReport?"/sign-in?next=reports":"/sign-in#dashboard"}}):json({error:"Sign in first"},401);
  if(path==="/dashboard"||path==="/reports")return new Response(isReport?reportPage:page,{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"}});
  const member=" FROM child c JOIN membership m ON m.child_id=c.id WHERE c.archived_at IS NULL AND m.actor_id=?";
  if(path==="/dashboard/profiles"){
    const {results}=await db.prepare("SELECT c.id,c.label,c.timezone"+member+" ORDER BY c.label,c.id").bind(actor).all();
    return json({profiles:results});
  }
  if(path!=="/dashboard/data")return json({error:"Not found"},404);
  const childId=z.uuid().parse(url.searchParams.get("profile"));
  if(isReport)return json(await pediatricianReport(db,actor,childId,url.searchParams.get("from"),url.searchParams.get("to"),Date.now(),url.searchParams.get("notes")==="1"));
  const accepted=await db.prepare("SELECT c.timezone,c.web_only"+member+" AND c.id=?").bind(actor,childId).first<{timezone:string,web_only:number}>();
  if(!accepted)throw new Failure(404,"Care profile unavailable.");
  const now=Date.now(),until=new Date(now).toISOString(),window=careWindow(accepted.timezone,now);
  const start=new Date(window.bounds[0]).toISOString();
  const event="SELECT kind,occurred_at,details FROM event WHERE child_id=? AND occurred_at<=? AND EXISTS(SELECT 1"+member+" AND c.id=event.child_id)";
  const query=(extra:string,...values:string[])=>db.prepare(event+" "+extra).bind(childId,until,actor,...values);
  const [permission,daily,feed,diaper,weight,weights,lengths,sleep,timer]=await db.batch<Row|ActiveTimer>([
    db.prepare("SELECT c.timezone,c.web_only"+member+" AND c.id=?").bind(actor,childId),
    query("AND ((occurred_at>=? AND kind IN ('feeding','diaper','sleep')) OR (kind='sleep' AND occurred_at<? AND json_extract(details,'$.endedAt')>?)) ORDER BY occurred_at,id LIMIT 2001",start,start,start),
    query("AND kind='feeding' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='diaper' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='weight' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='weight' AND occurred_at>=? ORDER BY occurred_at DESC,id DESC LIMIT 30",new Date(now-30*dayMs).toISOString()),
    query("AND kind='length' AND occurred_at>=? ORDER BY occurred_at DESC,id DESC LIMIT 30",new Date(now-180*dayMs).toISOString()),
    query("AND kind='sleep' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    db.prepare("SELECT id,started_at FROM sleep_timer WHERE child_id=? AND ended_at IS NULL AND started_at<=? AND EXISTS(SELECT 1"+member+" AND c.web_only=0 AND c.id=sleep_timer.child_id)").bind(childId,until,actor)
  ]);
  if(!permission.results.length)throw new Failure(404,"Care profile unavailable.");
  if(daily.results.length>2000)throw new Failure(409,"Too many entries for a complete seven-day summary.");
  const latest=[...feed.results,...diaper.results,...weight.results,...sleep.results] as Row[];
  const summary=summarize(accepted.timezone,now,daily.results as Row[],latest,weights.results as Row[],window,lengths.results as Row[]);
  return json({...summary,handoff:handoffSummary(summary,latest,(timer.results[0] as ActiveTimer|undefined)??null,now,(permission.results[0] as unknown as {web_only:number}).web_only===0)});
}
