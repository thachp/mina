import * as z from "zod";
import {Failure} from "./store.ts";

const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"};
const json=(value:unknown,status=200)=>Response.json(value,{status,headers});
const dayMs=86_400_000;
type Kind="feeding"|"diaper"|"sleep"|"weight";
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

export function summarize(timezone:string,now:number,rows:Row[],latest:Row[],recentWeights:Row[]){
  const fmt=dayFmt(timezone),keys=calendarDays(fmt,now),bounds=keys.map(k=>boundary(fmt,k));
  const days=keys.slice(0,7).map(date=>({date,feeds:0,offeredMl:0,offeredCount:0,consumedMl:0,measured:0,estimated:0,unknown:0,wet:0,soiled:0,diapers:0,sleepMinutes:0,completedSleep:0,unendedSleep:0}));
  const sleeps:Array<[number,number]>=[];
  for(const row of rows){
    const ts=Date.parse(row.occurred_at);
    if(!Number.isFinite(ts)||ts>now)continue;
    const day=days.find(d=>d.date===dayKey(fmt,ts));
    const d=JSON.parse(row.details);
    if(row.kind==="sleep"){
      const end=Date.parse(d.endedAt??"");
      if(Number.isFinite(end)&&end>ts&&end<=now){
        if(day)day.completedSleep++;
        for(let i=0;i<days.length;i++){
          const a=Math.max(ts,bounds[i]),b=Math.min(end,bounds[i+1]);
          if(b>a)sleeps.push([a,b]);
        }
      }else if(day)day.unendedSleep++;
    }else if(day&&row.kind==="feeding"){
      day.feeds++;
      if(typeof d.offeredMl==="number"){day.offeredCount++;day.offeredMl+=d.offeredMl;}
      if(typeof d.consumedMl==="number"&&(d.certainty==="measured"||d.certainty==="estimated")){
        day.consumedMl+=d.consumedMl; if(d.certainty==="measured")day.measured++;else day.estimated++;
      }else day.unknown++;
    }else if(day&&row.kind==="diaper"){
      day.diapers++;
      if(d.type==="wet"||d.type==="both")day.wet++;
      if(d.type==="soiled"||d.type==="both")day.soiled++;
    }
  }
  for(let i=0;i<days.length;i++){
    let end=-Infinity,total=0;
    for(const [a,b] of sleeps.filter(([a])=>a>=bounds[i]&&a<bounds[i+1]).sort((x,y)=>x[0]-y[0])){
      total+=Math.max(0,b-Math.max(a,end));end=Math.max(end,b);
    }
    days[i].sleepMinutes=Math.round(total/60_000);
  }
  const weights:Weight[]=recentWeights.flatMap(r=>{const d=weightSchema.safeParse(JSON.parse(r.details));return d.success?[{at:r.occurred_at,...d.data}]:[];});
  const lastWeight=latest.find(r=>r.kind==="weight");
  const val=lastWeight?weightSchema.safeParse(JSON.parse(lastWeight.details)):null;
  const feeding=latest.find(r=>r.kind==="feeding"),diaper=latest.find(r=>r.kind==="diaper");
  return {timezone,days,weights,lastWeight:val?.success?{at:lastWeight!.occurred_at,...val.data}:null,lastFeeding:feeding?.occurred_at??null,lastDiaper:diaper?.occurred_at??null};
}

const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wilhelmina · Care dashboard</title><link rel="stylesheet" href="/dashboard.css"><script src="/dashboard.js" defer></script><header><a href="/dashboard">Wilhelmina</a><nav><a href="/log">Care log</a><a href="/manage">Manage caregivers</a></nav></header><main><section class="mast"><p class="eyebrow">PRIVATE CARE DASHBOARD</p><h1>Today at a glance</h1><p>See what’s been logged, and when.</p><label>Care profile <select id="profile"></select></label> <button id="refresh">Refresh</button><p id="status" role="status">Loading your profiles…</p></section><div id="report" hidden><p id="zone"></p><div id="cards" class="cards"></div><section class="panel"><h2>Last 7 days</h2><p>Milk totals include amounts marked estimated. A diaper marked both counts in each column.</p><div class="table-wrap"><table><caption class="sr">Daily amounts and care totals</caption><thead><tr><th scope="col">Day</th><th scope="col">Milk drank</th><th scope="col">Wet</th><th scope="col">Soiled</th><th scope="col">Sleep logged</th></tr></thead><tbody id="days"></tbody></table></div><p class="note">Sleep totals use completed sessions, split at midnight. Overlapping sessions count once. A blank means no usable amount was logged, not necessarily zero.</p></section><section class="panel"><h2>Weight entries</h2><p>Measurements from the last 30 days, up to the latest 30. This is a log, not a growth assessment.</p><ul id="weights"></ul></section></div></main></html>';
const css=`
:root{color:#24352b;background:#faf6ed;font:16px/1.5 system-ui,sans-serif}*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0}header,main{max-width:66rem;margin:auto;padding:1rem clamp(1rem,4vw,2.6rem)}header{display:flex;justify-content:space-between;gap:.75rem;flex-wrap:wrap}header>a{font:700 1.25rem Georgia,serif}nav{display:flex;gap:1rem;flex-wrap:wrap}a{color:#245940;text-underline-offset:.16em}.mast{background:#e8efe1;border-radius:1.2rem;padding:clamp(1.2rem,4vw,2.2rem);border:1px solid #cedbc5}
h1,h2{font-family:Georgia,serif;margin:.25rem 0 .45rem;line-height:1.12}h1{font-size:clamp(2.1rem,7vw,4rem)}h2{font-size:1.5rem}.eyebrow{font-size:.76rem;font-weight:750;letter-spacing:.13em;color:#395448;margin:0}.mast p:not(.eyebrow){margin:.5rem 0 1rem}label{font-weight:650}select,button{font:inherit;margin:.3rem .2rem;padding:.48rem .6rem;border:1px solid #78907b;border-radius:.5rem;background:#fff;color:inherit;max-width:100%;min-height:42px}button{background:#275840;color:#fff;cursor:pointer}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12.5rem),1fr));gap:.8rem;margin:1rem 0}.card,.panel{background:#fffefa;border:1px solid #d9dfd2;border-radius:.9rem;padding:1rem}.card h2{font:700 .9rem system-ui,sans-serif;margin:0 0 .25rem}.card strong{display:block;font:700 1.55rem Georgia,serif}.card p,.note,#zone{font-size:.89rem;color:#486052}.card p{margin:.45rem 0 0}.panel{margin-bottom:1rem}.panel>p{margin:.4rem 0 .8rem}.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;min-width:27rem}th,td{padding:.55rem .4rem;border-bottom:1px solid #e3e8dc;text-align:right;white-space:nowrap}th:first-child,td:first-child{text-align:left}thead{background:#edf2e8}.today{background:#f5f8ef}meter{display:block;width:5rem;margin-left:auto;accent-color:#357155}.sr{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}li{padding:.22rem 0}
`;
const script=`
const $=x=>document.getElementById(x),select=$("profile");
let generation=0;
const get=async p=>{const r=await fetch(p,{cache:"no-store"});if(r.status===401){location.assign("/sign-in#dashboard");throw Error("Please sign in.");}const b=await r.json();if(!r.ok)throw Error(b.error||"Couldn’t load the dashboard.");return b;};
function el(tag,text){const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;}
const number=new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
const mins=n=>n>59?Math.floor(n/60)+" h "+(n%60)+" min":n+" min";
const ml=n=>number.format(n)+" mL";
function draw(b){
  const [t]=b.days.slice(-1),time=new Intl.DateTimeFormat(undefined,{timeZone:b.timezone,dateStyle:"medium",timeStyle:"short"});
  const date=new Intl.DateTimeFormat(undefined,{timeZone:"UTC",weekday:"short",month:"short",day:"numeric"});
  const stamp=(s,label)=>s?label+time.format(new Date(s)):"No entry recorded yet";
  $("zone").textContent="Dates and times use "+b.timezone+".";
  const weight=b.lastWeight;
  const cards=[
    ["Milk drank today",t.measured+t.estimated?ml(t.consumedMl):"Not logged",t.feeds?t.feeds+" feedings · "+t.estimated+" estimated · "+t.unknown+" unknown"+(t.offeredCount?" · "+ml(t.offeredMl)+" offered where recorded":"")+" · "+stamp(b.lastFeeding,"Last: "):stamp(b.lastFeeding,"Last: ")],
    ["Diapers today",t.diapers?String(t.diapers):"Not logged",t.diapers?t.wet+" wet · "+t.soiled+" soiled · "+stamp(b.lastDiaper,"Last: "):stamp(b.lastDiaper,"Last: ")],
    ["Sleep logged today",t.sleepMinutes||t.completedSleep?mins(t.sleepMinutes):"Not logged",t.unendedSleep?t.unendedSleep+" started today without a usable end time":"Completed sessions only"],
    ["Last weight",weight?number.format(weight.value)+" "+weight.unit:"Not logged",weight?time.format(new Date(weight.at)):"No weight entry recorded yet"]
  ];
  $("cards").replaceChildren(...cards.map(([label,value,note])=>{const x=el("section");x.className="card";x.append(el("h2",label),el("strong",value),el("p",note));return x;}));
  const high=Math.max(1,...b.days.map(d=>d.consumedMl));
  $("days").replaceChildren(...b.days.map(d=>{
    const row=el("tr");if(d===t)row.className="today";
    const name=el("th",d===t?"Today":date.format(new Date(d.date+"T00:00:00Z")));name.scope="row";
    const milk=el("td",d.measured+d.estimated?ml(d.consumedMl):"—");
    if(d.measured+d.estimated){const meter=el("meter");meter.min=0;meter.max=high;meter.value=d.consumedMl;meter.setAttribute("aria-hidden","true");milk.append(meter);}
    row.append(name,milk,el("td",d.diapers?d.wet:"—"),el("td",d.diapers?d.soiled:"—"),el("td",d.sleepMinutes||d.completedSleep?mins(d.sleepMinutes):"—"));return row;
  }));
  $("weights").replaceChildren(...(b.weights.length?b.weights.map(w=>el("li",number.format(w.value)+" "+w.unit+" · "+time.format(new Date(w.at)))):[el("li","No weight entries in this period.")]));
  $("report").hidden=false;
}
async function refresh(){
  const own=++generation,id=select.value;if(!id)return;
  $("report").hidden=true;$("status").textContent="Loading…";
  try{const b=await get("/dashboard/data?profile="+encodeURIComponent(id));if(own!==generation)return;draw(b);$("status").textContent="";}
  catch(e){if(own===generation)$("status").textContent=e.message;}
}
select.addEventListener("change",refresh);$("refresh").addEventListener("click",refresh);
get("/dashboard/profiles").then(b=>{
  select.replaceChildren(...b.profiles.map(p=>new Option(p.label,p.id)));
  if(!b.profiles.length){select.disabled=true;$("refresh").disabled=true;$("status").textContent="No active profiles. Ask the profile owner to share one or create one in the care log.";return;}
  refresh();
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
  const now=Date.now(),until=new Date(now).toISOString(),fmt=dayFmt(accepted.timezone);
  const start=new Date(boundary(fmt,calendarDays(fmt,now)[0])).toISOString();
  const event="SELECT kind,occurred_at,details FROM event WHERE child_id=? AND occurred_at<=? AND EXISTS(SELECT 1"+member+" AND c.id=event.child_id)";
  const query=(extra:string,...values:string[])=>db.prepare(event+" "+extra).bind(childId,until,actor,...values);
  const [permission,daily,feed,diaper,weight,weights]=await db.batch<Row>([
    db.prepare("SELECT c.timezone"+member+" AND c.id=?").bind(actor,childId),
    query("AND ((occurred_at>=? AND kind IN ('feeding','diaper','sleep')) OR (kind='sleep' AND occurred_at<? AND json_extract(details,'$.endedAt')>?)) ORDER BY occurred_at,id LIMIT 2001",start,start,start),
    query("AND kind='feeding' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='diaper' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='weight' ORDER BY occurred_at DESC,id DESC LIMIT 1"),
    query("AND kind='weight' AND occurred_at>=? ORDER BY occurred_at DESC,id DESC LIMIT 30",new Date(now-30*dayMs).toISOString())
  ]);
  if(!permission.results.length)throw new Failure(404,"Care profile unavailable.");
  if(daily.results.length>2000)throw new Failure(409,"Too many entries for a complete seven-day summary.");
  return json(summarize(accepted.timezone,now,daily.results,[...feed.results,...diaper.results,...weight.results],weights.results));
}
