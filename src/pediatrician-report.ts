import {carePreferencesJs} from "./browser-prefs.ts";
import {footer,heading,navigation,styleRoute} from "./shell.ts";

const reportDocument='<article id="report" class="report-document panel" hidden><header><p class="eyebrow">WILHELMINA · PRIVATE CARE REPORT</p><h1 id="report-name"></h1><p id="report-range"></p><p id="generated"></p></header><div class="report-totals" id="totals"></div><section><h2>Daily feeding</h2><table><thead><tr><th scope="col">Day</th><th scope="col">Feeds</th><th scope="col">Measured</th><th scope="col">Estimated</th><th scope="col">Unknown feeds</th></tr></thead><tbody id="feeding"></tbody></table></section><section><h2>Daily diapers and sleep</h2><table><thead><tr><th scope="col">Day</th><th scope="col">Wet</th><th scope="col">Soiled</th><th scope="col">Known sleep</th><th scope="col">Est. sleep</th><th scope="col">Wake unknown</th></tr></thead><tbody id="care"></tbody></table></section><section><h2>Weight measurements</h2><ul id="weights"></ul></section><section><h2>Length measurements</h2><ul id="lengths"></ul></section><section class="care-timeline"><h2>Detailed care log</h2><table><thead><tr><th scope="col">Date and time</th><th scope="col">Care event</th></tr></thead><tbody id="care-timeline"></tbody></table><p id="timeline-note"></p></section><p class="report-note">— Not logged · * Partial day. Both-type diapers count in both columns, but once in totals. Sleep counts completed, non-overlapping intervals; estimates are separate. Caregiver-entered records, not a medical assessment.</p></article>';

export const reportPage='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wilhelmina · Pediatrician report</title><link rel="stylesheet" href="'+styleRoute+'"><link rel="stylesheet" href="/dashboard.css?report=1"><script src="/dashboard.js?report=1" defer></script><body>'+navigation("reports")+'<main class="report-page"><div class="report-controls">'+heading("Pediatrician report","","")+
'<form class="panel report-filters" id="filters"><label>Care profile<select id="profile" required></select></label><label>From<input id="from" type="date" required min="1900-01-01"></label><label>Through<input id="to" type="date" required min="1900-01-01"></label><label>Units<select id="units"><option value="us">US (fl oz, lb, in)</option><option value="metric">Metric (mL, kg, cm)</option></select></label><label><input id="include-notes" type="checkbox"> Include private observation notes</label><button id="generate" disabled>Generate report</button></form><p role="status" id="status">Loading your profiles…</p><details id="pediatrician-contact" hidden><summary>Pediatrician contact</summary><p id="pediatrician-current"></p><form id="pediatrician-form" class="panel report-filters" hidden><label>Clinician name (optional)<input name="name" maxlength="100" autocomplete="off"></label><label>Pediatrician email address<input name="email" type="email" maxlength="254" autocomplete="email" required></label><div class="report-actions"><button type="submit">Save pediatrician</button><button type="button" id="clear-pediatrician" class="quiet-button" hidden>Remove contact</button></div></form><p id="pediatrician-status" role="status"></p></details><div class="report-actions"><button id="print" type="button" class="quiet-button" disabled>Print / Save PDF</button><button id="share-toggle" type="button" aria-controls="secure-share" aria-expanded="false" hidden>Share secure report link</button></div><section id="secure-share" hidden aria-label="Share secure report link"><form id="share-form" class="panel report-filters"><label>Pediatrician email<input name="email" type="email" required maxlength="254" autocomplete="email"></label><button type="button" id="use-pediatrician" class="quiet-button" hidden>Use saved pediatrician</button><label><input name="confirmed" type="checkbox" required> I authorize sharing this report with this recipient.</label><p>Single-use link · Expires in 7 days · No account required. Anyone with the link can open it first. Verify the email address.</p><button type="submit" id="send-report-link">Send secure link</button></form><p id="share-status" role="status"></p></section><details id="shared-links" hidden><summary>Manage secure report links</summary><ul id="share-list"></ul><p id="links-status" role="status"></p><p>Revocation does not remove saved copies.</p></details></div>'+
reportDocument+'</main>'+footer(true)+'</body></html>';

export const reportCss=`
.report-page{max-width:57rem}.report-filters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.75rem;margin:1rem 0}.report-filters label{display:grid;gap:.3rem;font-size:.85rem;color:var(--muted)}.report-filters button{justify-self:start}.report-filters input,.report-filters select{min-width:0;width:100%}.report-actions{display:flex;gap:.65rem;flex-wrap:wrap;align-items:center;margin:.3rem 0 1rem}.report-document header{border-bottom:1px solid var(--line);margin-bottom:1rem;padding-bottom:.6rem}.report-document h1{overflow-wrap:anywhere;font-size:2rem}.report-document header p{margin:.35rem 0;color:var(--muted)}.report-document section{margin:1.2rem 0}.report-document table{width:100%;table-layout:fixed;border-collapse:collapse;font-variant-numeric:tabular-nums}.report-document th,.report-document td{padding:.5rem .3rem;font-size:.82rem;text-align:right;border-bottom:1px solid var(--line);overflow-wrap:anywhere}.report-document tbody th,.report-document thead th:first-child{text-align:left}.report-document thead th{color:var(--muted);font-weight:750}.report-filters input[type=checkbox]{width:1.15rem;height:1.15rem}.care-timeline th:first-child{width:34%}.care-timeline thead th:last-child,.care-timeline td{text-align:left}.care-timeline td{white-space:pre-wrap;overflow-wrap:anywhere}.report-document ul{padding-left:1.3rem}.report-document li{margin:.25rem 0}.report-note{font-size:.8rem;color:var(--muted);border-top:1px solid var(--line);padding-top:.55rem}.report-totals{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.5rem}.report-totals>div{background:var(--wash);padding:.65rem;border-radius:.6rem}.report-totals strong{font-family:Georgia,serif;display:block;font-size:1.35rem}.report-totals span{font-size:.82rem;color:var(--muted)}@media(max-width:540px){.report-filters{grid-template-columns:minmax(0,1fr)}.report-totals{grid-template-columns:1fr}.report-document th,.report-document td{font-size:.7rem;padding:.5rem .15rem}}
@page{margin:0.5in}@media print{:root,body{background:white;color:black;font-size:11pt}.site-header,.site-footer,.report-controls{display:none!important}.report-page{max-width:none;padding:0}.report-document{border:0;padding:0;background:white}.report-document h1{font-size:22pt}.report-document h2{font-size:14pt;break-after:avoid}.report-document th,.report-document td{font-size:9pt;border-color:#888}.report-document thead{display:table-header-group}.report-document tr,.report-totals,.report-document header{break-inside:avoid}.report-document .report-note{color:black}.report-document header p,.report-totals span,.report-document thead th{color:black}.report-totals{grid-template-columns:repeat(3,minmax(0,1fr))}.report-totals>div{border:1px solid #999;background:white}.report-document li{break-inside:avoid}}
`;

const reportRenderer=`
const dayLabel=(d,r)=>d.date.slice(5)+(r.throughToday&&d.date===r.to?"*":"");
const minutes=n=>Math.floor(n/60)+"h "+n%60+"m";
const amount=(n,count,unitMode)=>count?milkText(n,unitMode):"—";
const count=(n,hasData)=>hasData?String(n):"—";
function row(values){const tr=el("tr"),th=el("th",values[0]);th.scope="row";tr.append(th,...values.slice(1).map(v=>el("td",v)));return tr;}
function describeEvent(e,mode,time){
  const d=e.details||{},optional=(name,value)=>value==null?"":" · "+name+" "+value;
  if(e.kind==="feeding")return "Feeding: "+(d.consumedMl==null?"amount unknown":milkText(d.consumedMl,mode)+(d.certainty==="estimated"?" (estimated)":"")+" drank")+(d.offeredMl==null?"":" · "+milkText(d.offeredMl,mode)+" offered")+optional("Milk:",d.milk)+optional("Bottle:",d.bottle)+optional("kcal/fl oz:",d.kcalPerFluidOz);
  if(e.kind==="diaper")return "Diaper: "+d.type;
  if(e.kind==="sleep")return "Sleep"+(d.startEstimated?" (start estimated)":"")+": "+(d.endedAt&&Date.parse(d.endedAt)<=Date.parse(reportAsOf)?"Ended "+time.format(new Date(d.endedAt))+(d.endEstimated?" (estimated)":""):"Wake time unknown");
  if(e.kind==="weight")return "Weight: "+weightText(d.value,d.unit,mode);
  if(e.kind==="length")return "Length: "+lengthText(d.value,d.unit,mode)+" · "+lengthSourceText(d.source);
  return "Observation: "+(d.note||"");
}
let reportAsOf;
function renderReport(r,unitMode){
  reportAsOf=r.asOf;
  const time=new Intl.DateTimeFormat(undefined,{timeZone:r.timezone,dateStyle:"medium",timeStyle:"short"});
  const sum=k=>r.days.reduce((n,d)=>n+d[k],0);
  $("report-name").textContent=r.label+" · Care report";
  $("report-range").textContent=r.from+" through "+r.to+" • "+r.timezone+(r.throughToday?" • *Partial day":"");
  $("generated").textContent="Generated "+time.format(new Date(r.asOf));
  const items=[["Feedings",sum("feeds")?String(sum("feeds")):"Not logged"],["Milk consumed (known + estimated)",sum("measured")+sum("estimated")?milkText(sum("consumedMl"),unitMode):"Not logged"],["Diaper changes",sum("diapers")?String(sum("diapers")):"Not logged"]];
  $("totals").replaceChildren(...items.map(([label,value])=>{const box=el("div");box.append(el("strong",value),el("span",label));return box;}));
  $("feeding").replaceChildren(...r.days.map(d=>row([dayLabel(d,r),count(d.feeds,d.feeds),amount(d.measuredMl,d.measured,unitMode),amount(d.estimatedMl,d.estimated,unitMode),count(d.unknown,d.feeds)])));
  $("care").replaceChildren(...r.days.map(d=>row([dayLabel(d,r),count(d.wet,d.diapers),count(d.soiled,d.diapers),d.sleepMinutes||d.completedSleep?minutes(d.sleepMinutes):"—",d.estimatedSleepMinutes?minutes(d.estimatedSleepMinutes):"—",count(d.unendedSleep,d.unendedSleep||d.completedSleep||d.sleepMinutes||d.estimatedSleepMinutes)])));
  $("weights").replaceChildren(...(r.weights.length?r.weights.map(w=>el("li",time.format(new Date(w.at))+" · "+weightText(w.value,w.unit,unitMode))):[el("li","No measurements logged in this period.")]));
  $("lengths").replaceChildren(...(r.lengths.length?r.lengths.map(w=>el("li",time.format(new Date(w.at))+" · "+lengthText(w.value,w.unit,unitMode)+" · "+lengthSourceText(w.source))):[el("li","No measurements logged in this period.")]));
  $("care-timeline").replaceChildren(...(r.timeline?.length?r.timeline.map(e=>row([time.format(new Date(e.at)),describeEvent(e,unitMode,time)])):[row(["—","No care entries logged in this period."])]));
  $("timeline-note").textContent=r.includeNotes?"Observation notes included. Photos excluded.":"Observation notes and photos excluded.";
  $("report").hidden=false;$("print").disabled=false;
}
`;

export const reportJs=carePreferencesJs+`
const $=s=>document.getElementById(s),profile=$("profile"),units=$("units"),from=$("from"),to=$("to"),generate=$("generate"),paper=$("report"),print=$("print"),status=$("status");
let profiles=[],profilesReady=false,generation=0,report=null,reviewDraft=null,contactState=null,contactGeneration=0,selectedContactRevision=null;
units.value=prefs.units()==="metric"?"metric":"us";
const get=async path=>{const r=await fetch(path,{cache:"no-store"});if(r.status===401){location.assign("/sign-in#reports");throw Error("Please sign in.");}const data=await r.json();if(!r.ok)throw Error(data.error||"Could not load the report.");return data;};
const el=(tag,value)=>{const n=document.createElement(tag);if(value!==undefined)n.textContent=value;return n;};
const calendar=(zone,t)=>{const parts=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(t);return ["year","month","day"].map(k=>parts.find(x=>x.type===k).value).join("-");};
`+reportRenderer+`
function setShareOpen(open,focus=false){
  $("secure-share").hidden=!open;$("share-toggle").setAttribute("aria-expanded",String(open));
  if(open&&focus)$("share-form").elements.email.focus();
}
$("share-toggle").addEventListener("click",()=>{if(!report)return;const opening=$("secure-share").hidden;if(opening&&!$("share-form").elements.email.value)usePediatrician();setShareOpen(opening,true);});
function usePediatrician(){
  if(!contactState?.contact||contactState.childId!==profile.value)return;
  const form=$("share-form");form.elements.email.value=contactState.contact.email;selectedContactRevision=contactState.contact.revision;form.elements.confirmed.checked=false;
}
$("use-pediatrician").addEventListener("click",usePediatrician);
$("share-form").elements.email.addEventListener("input",()=>{selectedContactRevision=null;$("share-form").elements.confirmed.checked=false;});
function draw(){renderReport(report,units.value);$("share-toggle").hidden=false;}
function invalidate(){generation++;report=null;paper.hidden=true;print.disabled=true;$("share-toggle").hidden=true;setShareOpen(false);$("share-form").reset();selectedContactRevision=null;$("share-status").textContent="";}
function dates(){
  const p=profiles.find(p=>p.id===profile.value);if(!p)return;
  const today=calendar(p.timezone,Date.now());from.max=to.max=today;to.value=today;
  from.value=new Date(Date.parse(today+"T00:00:00Z")-6*86400000).toISOString().slice(0,10);
  invalidate();
}
function readShareDraft(){
  const q=new URLSearchParams(location.hash.slice(1));if(!q.has("shareProfile")||!profilesReady)return false;
  history.replaceState(null,"",location.pathname+location.search);
  const child=q.get("shareProfile"),start=q.get("shareFrom"),end=q.get("shareTo"),email=q.get("shareEmail");
  reviewDraft=null;invalidate();
  if(!profiles.some(p=>p.id===child)||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(start||"")||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(end||"")||!email||email.length>254){
    status.textContent="Report review unavailable for this account or link.";return true;
  }
  profile.value=child;prefs.saveProfile(child);dates();from.value=start;to.value=end;$("include-notes").checked=q.get("shareNotes")==="1";loadShares();loadContact();
  if(!$("filters").checkValidity()){status.textContent="Check the report dates.";return true;}
  reviewDraft={child,email,contactRevision:q.get("shareContactRevision")};$("filters").requestSubmit();return true;
}
profile.addEventListener("change",()=>{reviewDraft=null;prefs.saveProfile(profile.value);dates();loadShares();loadContact();status.textContent="";});
for(const input of [from,to,$("include-notes")])input.addEventListener("input",()=>{invalidate();status.textContent="Generate again to apply changes.";});
units.addEventListener("change",()=>{prefs.saveUnits(units.value);$("share-form").elements.confirmed.checked=false;if(report)draw();});
$("filters").addEventListener("submit",async e=>{
  e.preventDefault();const draft=reviewDraft;reviewDraft=null;invalidate();const own=generation;
  if(!profile.value)return;generate.disabled=true;status.textContent="Generating report…";
  try{
    const q=new URLSearchParams({report:"1",profile:profile.value,from:from.value,to:to.value,notes:$("include-notes").checked?"1":"0"});
    const b=await get("/dashboard/data?"+q);if(own!==generation)return;report=b;draw();status.textContent="";
    if(draft&&draft.child===profile.value){
      const form=$("share-form");form.elements.confirmed.checked=false;setShareOpen(true);
      if(draft.contactRevision){
        const current=await sharePost("contact",{childId:draft.child});if(own!==generation||profile.value!==draft.child)return;
        if(!current.contact||current.contact.revision!==draft.contactRevision||current.contact.email!==draft.email){
          $("share-status").textContent="Saved pediatrician changed. Review the current contact before sending.";await loadContact();return;
        }
        selectedContactRevision=current.contact.revision;
      }
      form.elements.email.value=draft.email;$("share-status").textContent="Review and confirm to send.";
    }
  }catch(err){if(own===generation)status.textContent=err.message;}
  finally{generate.disabled=false;}
});
const sharePost=async(action,input)=>{const r=await fetch("/shared-report/"+action,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});const b=await r.json();if(!r.ok)throw Error(b.error||"Request failed.");return b;};
function renderContact(childId,data){
  if(profile.value!==childId)return;
  contactState={childId,...data};
  const c=data.contact,form=$("pediatrician-form");
  $("pediatrician-current").textContent=c?(c.name?c.name+" · ":"")+c.email:"No pediatrician saved.";
  form.hidden=!data.canEdit;form.elements.name.value=c?.name??"";form.elements.email.value=c?.email??"";
  $("clear-pediatrician").hidden=!c||!data.canEdit;
  $("use-pediatrician").hidden=!c;
  if(selectedContactRevision&&selectedContactRevision!==c?.revision){
    const share=$("share-form");share.elements.email.value="";share.elements.confirmed.checked=false;selectedContactRevision=null;
    $("share-status").textContent="Saved pediatrician changed. Review the recipient again.";
  }
}
async function loadContact(){
  const childId=profile.value,own=++contactGeneration;
  contactState=null;$("pediatrician-contact").hidden=!childId;$("pediatrician-form").hidden=true;$("use-pediatrician").hidden=true;
  $("pediatrician-current").textContent="";$("pediatrician-status").textContent="";
  if(!childId)return;
  try{const data=await sharePost("contact",{childId});if(own!==contactGeneration||profile.value!==childId)return;renderContact(childId,data);}
  catch(e){if(own===contactGeneration)$("pediatrician-status").textContent=e.message;}
}
$("pediatrician-form").addEventListener("submit",async e=>{
  e.preventDefault();const form=e.currentTarget,state=contactState,button=form.querySelector("button[type=submit]");
  if(!state?.canEdit||profile.value!==state.childId||button.disabled)return;
  button.disabled=true;$("clear-pediatrician").disabled=true;
  const childId=state.childId,expectedRevision=state.contact?.revision??null;
  try{const data=await sharePost("save-contact",{childId,expectedRevision,name:form.elements.name.value,email:form.elements.email.value});if(profile.value===childId){renderContact(childId,data);$("pediatrician-status").textContent="Pediatrician saved.";}}
  catch(e){if(profile.value===childId){$("pediatrician-status").textContent=e.message;}}
  finally{button.disabled=false;$("clear-pediatrician").disabled=false;}
});
$("clear-pediatrician").addEventListener("click",async()=>{
  const state=contactState,button=$("clear-pediatrician");if(!state?.canEdit||!state.contact||profile.value!==state.childId||button.disabled||!confirm("Remove this pediatrician contact?"))return;
  button.disabled=true;
  try{const data=await sharePost("clear-contact",{childId:state.childId,expectedRevision:state.contact.revision});if(profile.value===state.childId){renderContact(state.childId,data);$("pediatrician-status").textContent="Contact removed.";}}
  catch(e){if(profile.value===state.childId)$("pediatrician-status").textContent=e.message;}
  finally{button.disabled=false;}
});
async function loadShares(){
  const childId=profile.value;$("shared-links").hidden=!childId;$("share-list").replaceChildren();$("links-status").textContent="";
  if(!childId)return;
  try{const {shares}=await sharePost("list",{childId});if(profile.value!==childId)return;
    $("share-list").replaceChildren(...shares.map(s=>{const item=el("li"),line=el("p",s.email+" · "+s.from+" through "+s.to+(s.openedAt?" · Opened "+new Date(s.openedAt).toLocaleString():" · expires "+new Date(s.expiresAt).toLocaleString())),button=el("button",s.openedAt?"Remove history":"Revoke link");button.type="button";button.className="quiet-button";button.addEventListener("click",async()=>{if(!confirm(s.openedAt?"Remove this report history?":"Revoke this report link?"))return;button.disabled=true;try{await sharePost("revoke",{id:s.id});await loadShares();$("links-status").textContent=s.openedAt?"History removed.":"Link revoked.";}catch(e){$("links-status").textContent=e.message;button.disabled=false;}});item.append(line,button);return item;}));
    if(!shares.length)$("links-status").textContent="No active shared reports.";
  }catch(e){if(profile.value===childId)$("links-status").textContent=e.message;}
}
$("share-form").addEventListener("submit",async e=>{
  e.preventDefault();const form=e.currentTarget,button=$("send-report-link"),r=report;if(!r||button.disabled||!form.elements.confirmed.checked)return;
  const childId=profile.value;button.disabled=true;$("share-status").textContent="Sending secure link…";
  try{const b=await sharePost("create",{childId,from:r.from,to:r.to,revision:r.revision,includeNotes:r.includeNotes,email:form.elements.email.value,units:units.value,confirmed:true,...(selectedContactRevision?{contactRevision:selectedContactRevision}:{})});if(report===r){form.reset();selectedContactRevision=null;$("share-status").textContent="Secure link sent. Expires "+new Date(b.expiresAt).toLocaleString()+".";}await loadShares();}
  catch(e){$("share-status").textContent=e.message;}
  finally{button.disabled=false;}
});
print.addEventListener("click",()=>{if(report)window.print();});
get("/dashboard/profiles").then(b=>{
  profiles=b.profiles;profilesReady=true;profile.replaceChildren(...profiles.map(p=>new Option(p.label,p.id)));
  if(!profiles.length){profile.disabled=true;status.textContent="No active care profiles.";readShareDraft();return;}
  if(profiles.some(p=>p.id===prefs.profile()))profile.value=prefs.profile();
  dates();loadShares();loadContact();generate.disabled=false;status.textContent="Up to 31 days.";readShareDraft();
}).catch(e=>{status.textContent=e.message;});
addEventListener("hashchange",readShareDraft);
`;

export const sharedReportPage='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Wilhelmina · Private care report</title><link rel="stylesheet" href="'+styleRoute+'"><link rel="stylesheet" href="/dashboard.css?report=1"><script src="/shared-report/app.js" defer></script><body><main class="report-page"><div class="report-controls">'+heading("Private care report","","No account required.")+'<p id="status" role="status">Checking report link…</p><div class="report-actions"><button id="request" hidden>Send verification link</button><button id="view" hidden>View report</button><button id="print" type="button" disabled hidden>Print / Save PDF</button></div></div>'+reportDocument+'</main>'+footer(false)+'</body></html>';

export const sharedReportJs=carePreferencesJs+`
const $=s=>document.getElementById(s),status=$("status");
const el=(tag,value)=>{const n=document.createElement(tag);if(value!==undefined)n.textContent=value;return n;};
`+reportRenderer+`
const params=new URLSearchParams(location.hash.slice(1)),token=params.get("token"),code=params.get("verify");
history.replaceState(null,"",location.pathname);
const valid=x=>/^[a-f0-9]{64}$/.test(x||"");
const post=async(action,input)=>{const r=await fetch("/shared-report/"+action,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});const b=await r.json();if(!r.ok)throw Error(b.error||"Report unavailable.");return b;};
if(!valid(token))status.textContent="Invalid report link. Reopen the invitation email.";
else if(valid(code)){status.textContent="Select View report to verify and open this one-time link.";$("view").hidden=false;}
else{status.textContent="Single-use link. Save or print before closing.";$("view").hidden=false;}
$("request").addEventListener("click",async()=>{const button=$("request");button.disabled=true;try{await post("request",{token});status.textContent="Verification link sent. Check your email and open the link within 15 minutes.";button.hidden=true;}catch(e){status.textContent=e.message;button.disabled=false;}});
$("view").addEventListener("click",async()=>{const button=$("view");button.disabled=true;try{const r=await post("view",{token,...(valid(code)?{code}:{})});if(r.verificationRequired){status.textContent="Email verification required for this link.";$("request").hidden=false;button.hidden=true;return;}renderReport(r,r.units);status.textContent="Save or print before closing.";button.hidden=true;$("print").hidden=false;}catch(e){status.textContent=e.message;button.disabled=false;}});
$("print").addEventListener("click",()=>{if(!$("report").hidden)window.print();});
`;
