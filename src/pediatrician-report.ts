import {carePreferencesJs} from "./browser-prefs.ts";
import {footer,heading,navigation,styleRoute} from "./shell.ts";

export const reportPage='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wilhelmina · Pediatrician report</title><link rel="stylesheet" href="'+styleRoute+'"><link rel="stylesheet" href="/dashboard.css?report=1"><script src="/dashboard.js?report=1" defer></script><body>'+navigation("dashboard")+'<main class="report-page"><div class="report-controls">'+heading("Pediatrician report","CARE REPORT","Select a date range to review and print the recorded feeding, diaper, sleep and growth information.")+
'<p><a href="/dashboard">← Back to dashboard</a></p><form class="panel report-filters" id="filters"><label>Care profile<select id="profile" required></select></label><label>From<input id="from" type="date" required min="1900-01-01"></label><label>Through<input id="to" type="date" required min="1900-01-01"></label><label>Units<select id="units"><option value="us">US (fl oz, lb, in)</option><option value="metric">Metric (mL, kg, cm)</option></select></label><button id="generate" disabled>Generate report</button></form><p role="status" id="status">Loading your profiles…</p><div class="report-actions"><button id="print" type="button" disabled>Print / Save PDF</button><a id="email" class="quiet-button" href="mailto:?subject=Care%20report&amp;body=Please%20find%20the%20care%20report%20attached." hidden>Email report</a></div><p id="email-help" hidden>Save the reviewed report as a PDF first. Open your email, choose the recipient and manually attach that PDF before sending. Mina does not send or attach it automatically.</p></div>'+
'<article id="report" class="report-document panel" hidden><header><p class="eyebrow">WILHELMINA · PRIVATE CARE REPORT</p><h1 id="report-name"></h1><p id="report-range"></p><p id="generated"></p></header><div class="report-totals" id="totals"></div><section><h2>Daily feeding</h2><table><thead><tr><th scope="col">Day</th><th scope="col">Feeds</th><th scope="col">Measured</th><th scope="col">Estimated</th><th scope="col">Unknown feeds</th></tr></thead><tbody id="feeding"></tbody></table></section><section><h2>Daily diapers and sleep</h2><table><thead><tr><th scope="col">Day</th><th scope="col">Wet</th><th scope="col">Soiled</th><th scope="col">Known sleep</th><th scope="col">Est. sleep</th><th scope="col">Wake unknown</th></tr></thead><tbody id="care"></tbody></table></section><section><h2>Weight measurements</h2><ul id="weights"></ul></section><section><h2>Length measurements</h2><ul id="lengths"></ul></section><p class="report-note">Only recorded events are included. A dash means nothing usable was logged; it does not mean none occurred. Recorded zero is shown as zero. Both-type diapers count in both columns but only once in total changes. Sleep durations exclude unknown or future wake times and overlapping intervals count once. Estimated sleep excludes any overlapping known duration. Today, if included, is partial. Photos and free-text notes are not included. This report is caregiver-entered information, not a medical assessment.</p></article></main>'+footer(true)+'</body></html>';

export const reportCss=`
.report-page{max-width:57rem}.report-filters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.75rem;margin:1rem 0}.report-filters label{display:grid;gap:.3rem;font-size:.85rem;color:var(--muted)}.report-filters button{justify-self:start}.report-filters input,.report-filters select{min-width:0;width:100%}.report-actions{display:flex;gap:.65rem;flex-wrap:wrap;align-items:center;margin:.3rem 0 1rem}.report-actions a{border-radius:.55rem;padding:.48rem .68rem;text-decoration:none;display:inline-flex;align-items:center;min-height:2.65rem}#email-help{font-size:.85rem;color:var(--muted);max-width:60ch}.report-document header{border-bottom:1px solid var(--line);margin-bottom:1rem;padding-bottom:.6rem}.report-document h1{overflow-wrap:anywhere;font-size:2rem}.report-document header p{margin:.35rem 0;color:var(--muted)}.report-document section{margin:1.2rem 0}.report-document table{width:100%;table-layout:fixed;border-collapse:collapse;font-variant-numeric:tabular-nums}.report-document th,.report-document td{padding:.5rem .3rem;font-size:.82rem;text-align:right;border-bottom:1px solid var(--line);overflow-wrap:anywhere}.report-document tbody th,.report-document thead th:first-child{text-align:left}.report-document thead th{color:var(--muted);font-weight:750}.report-document ul{padding-left:1.3rem}.report-document li{margin:.25rem 0}.report-note{font-size:.8rem;color:var(--muted);border-top:1px solid var(--line);padding-top:.55rem}.report-totals{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.5rem}.report-totals>div{background:var(--wash);padding:.65rem;border-radius:.6rem}.report-totals strong{font-family:Georgia,serif;display:block;font-size:1.35rem}.report-totals span{font-size:.82rem;color:var(--muted)}@media(max-width:540px){.report-filters{grid-template-columns:minmax(0,1fr)}.report-totals{grid-template-columns:1fr}.report-document th,.report-document td{font-size:.7rem;padding:.5rem .15rem}}
@page{margin:0.5in}@media print{:root,body{background:white;color:black;font-size:11pt}.site-header,.site-footer,.report-controls{display:none!important}.report-page{max-width:none;padding:0}.report-document{border:0;padding:0;background:white}.report-document h1{font-size:22pt}.report-document h2{font-size:14pt;break-after:avoid}.report-document th,.report-document td{font-size:9pt;border-color:#888}.report-document thead{display:table-header-group}.report-document tr,.report-totals,.report-document header{break-inside:avoid}.report-document .report-note{color:black}.report-document header p,.report-totals span,.report-document thead th{color:black}.report-totals{grid-template-columns:repeat(3,minmax(0,1fr))}.report-totals>div{border:1px solid #999;background:white}.report-document li{break-inside:avoid}}
`;

export const reportJs=carePreferencesJs+`
const $=s=>document.getElementById(s),profile=$("profile"),units=$("units"),from=$("from"),to=$("to"),generate=$("generate"),paper=$("report"),print=$("print"),status=$("status");
let profiles=[],generation=0,report=null;
units.value=prefs.units()==="metric"?"metric":"us";
const get=async path=>{const r=await fetch(path,{cache:"no-store"});if(r.status===401){location.assign("/sign-in#dashboard");throw Error("Please sign in.");}const data=await r.json();if(!r.ok)throw Error(data.error||"Could not load the report.");return data;};
const el=(tag,value)=>{const n=document.createElement(tag);if(value!==undefined)n.textContent=value;return n;};
const calendar=(zone,t)=>{const parts=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(t);return ["year","month","day"].map(k=>parts.find(x=>x.type===k).value).join("-");};
const dayLabel=d=>d.date.slice(5)+(report.throughToday&&d.date===report.to?"*":"");
const minutes=n=>Math.floor(n/60)+"h "+n%60+"m";
const amount=(n,count)=>count?milkText(n,units.value):"—";
const count=(n,hasData)=>hasData?String(n):"—";
function row(values){const tr=el("tr"),th=el("th",values[0]);th.scope="row";tr.append(th,...values.slice(1).map(v=>el("td",v)));return tr;}
function draw(){
  const r=report;
  const time=new Intl.DateTimeFormat(undefined,{timeZone:r.timezone,dateStyle:"medium",timeStyle:"short"});
  const sum=k=>r.days.reduce((n,d)=>n+d[k],0);
  $("report-name").textContent=r.label+" · Care summary";
  $("report-range").textContent=r.from+" through "+r.to+" • "+r.timezone+(r.throughToday?" • *Partial day":"");
  $("generated").textContent="Generated "+time.format(new Date(r.asOf));
  const items=[["Feedings",sum("feeds")?String(sum("feeds")):"Not logged"],["Milk consumed (known + estimated)",sum("measured")+sum("estimated")?milkText(sum("consumedMl"),units.value):"Not logged"],["Diaper changes",sum("diapers")?String(sum("diapers")):"Not logged"]];
  $("totals").replaceChildren(...items.map(([label,value])=>{const box=el("div");box.append(el("strong",value),el("span",label));return box;}));
  $("feeding").replaceChildren(...r.days.map(d=>row([dayLabel(d),count(d.feeds,d.feeds),amount(d.measuredMl,d.measured),amount(d.estimatedMl,d.estimated),count(d.unknown,d.feeds)])));
  $("care").replaceChildren(...r.days.map(d=>row([dayLabel(d),count(d.wet,d.diapers),count(d.soiled,d.diapers),d.sleepMinutes||d.completedSleep?minutes(d.sleepMinutes):"—",d.estimatedSleepMinutes?minutes(d.estimatedSleepMinutes):"—",count(d.unendedSleep,d.unendedSleep||d.completedSleep||d.sleepMinutes||d.estimatedSleepMinutes)])));
  $("weights").replaceChildren(...(r.weights.length?r.weights.map(w=>el("li",time.format(new Date(w.at))+" · "+weightText(w.value,w.unit,units.value))):[el("li","No measurements logged in this period.")]));
  $("lengths").replaceChildren(...(r.lengths.length?r.lengths.map(w=>el("li",time.format(new Date(w.at))+" · "+lengthText(w.value,w.unit,units.value)+" · "+lengthSourceText(w.source))):[el("li","No measurements logged in this period.")]));
  paper.hidden=false;print.disabled=false;$("email").hidden=$("email-help").hidden=false;
}
function invalidate(){generation++;report=null;paper.hidden=true;print.disabled=true;$("email").hidden=$("email-help").hidden=true;}
function dates(){
  const p=profiles.find(p=>p.id===profile.value);if(!p)return;
  const today=calendar(p.timezone,Date.now());from.max=to.max=today;to.value=today;
  from.value=new Date(Date.parse(today+"T00:00:00Z")-6*86400000).toISOString().slice(0,10);
  invalidate();
}
profile.addEventListener("change",()=>{prefs.saveProfile(profile.value);dates();status.textContent="Choose a date range and generate the report.";});
for(const input of [from,to])input.addEventListener("input",()=>{invalidate();status.textContent="Generate the report for the new dates.";});
units.addEventListener("change",()=>{prefs.saveUnits(units.value);if(report)draw();});
$("filters").addEventListener("submit",async e=>{
  e.preventDefault();invalidate();const own=generation;
  if(!profile.value)return;generate.disabled=true;status.textContent="Generating report…";
  try{
    const q=new URLSearchParams({report:"1",profile:profile.value,from:from.value,to:to.value});
    const b=await get("/dashboard/data?"+q);if(own!==generation)return;report=b;draw();status.textContent="Review the report before printing or saving. It contains private care information.";
  }catch(err){if(own===generation)status.textContent=err.message;}
  finally{generate.disabled=false;}
});
print.addEventListener("click",()=>{if(report)window.print();});
get("/dashboard/profiles").then(b=>{
  profiles=b.profiles;profile.replaceChildren(...profiles.map(p=>new Option(p.label,p.id)));
  if(!profiles.length){profile.disabled=true;status.textContent="No active care profiles.";return;}
  if(profiles.some(p=>p.id===prefs.profile()))profile.value=prefs.profile();
  dates();generate.disabled=false;status.textContent="Choose up to 31 calendar days and generate the report.";
}).catch(e=>{status.textContent=e.message;});
`;
