import {tracker,Failure} from "./store.ts";
import {footer,heading,navigation,styleRoute} from "./shell.ts";
import {carePreferencesJs} from "./browser-prefs.ts";
import {carePhoto} from "./care-photos.ts";

const privateHeaders={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:privateHeaders});
const csp="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
 '<title>Wilhelmina · Care log</title><link rel="stylesheet" href="'+styleRoute+'"><link rel="stylesheet" href="/log/style.css"><script src="/log/app.js" defer></script>'+
'<body>'+navigation("log")+'<main class="care-main">'+heading("Care log","DAILY CARE","Log a feeding, diaper, nap, or weight in one place.")+
'<section aria-labelledby="select-heading"><h2 id="select-heading">Care profile</h2><div class="care-selectors"><label>Profile <select id="profile" aria-label="Care profile"></select></label><label for="care-units">Units <select id="care-units"><option value="us">US (fl oz, lb)</option><option value="metric">Metric (mL, kg)</option></select></label></div>'+
'<p id="mode"></p><form id="protect" hidden><label><input id="protect-ok" type="checkbox" required> I understand this turns off MCP access to this profile. Existing copies in other apps won’t be removed.</label><button>Make this profile web-only</button></form>'+
'<p class="help">Use test entries until recovery and backups have been checked.</p><details><summary>Create a separate web-only profile</summary><form id="new-profile"><label>Profile label <input name="label" required maxlength="60"></label><label>Time zone <input name="timezone" required maxlength="80" value="America/Los_Angeles"></label><button>Create private profile</button></form></details>'+
'<details id="mcp" hidden><summary>MCP read access</summary><p>Allow one of your connected apps to read feeding, diaper, sleep and weight records. It can keep copies of what it reads even if you turn access off. This does not grant access to other caregivers or let the app log changes.</p><form id="mcp-access"><label>Connected app <select id="mcp-connection" required></select></label><p id="mcp-state"></p><label id="mcp-confirm" hidden><input id="mcp-confirm-ok" type="checkbox"> I want this app to read this profile’s records.</label><button id="mcp-save">Allow read access</button></form></details>'+
'<p id="status" role="status"></p></section>'+
'<section id="entry" hidden aria-labelledby="entry-heading"><h2 id="entry-heading">Log an event</h2><form id="record">'+
'<label>Event <select id="kind" name="kind" aria-label="Event"><option value="feeding">Feeding</option><option value="diaper">Diaper</option><option value="sleep">Sleep</option><option value="weight">Weight</option><option value="length">Length</option></select></label>'+
'<label>When (optional, uses this device’s time zone) <input name="occurredAt" type="datetime-local"></label><p class="help">Leave blank for now.</p>'+
'<fieldset id="feeding"><legend>Feeding amounts</legend><label><span id="offered-label">Offered (fl oz, optional)</span><input name="offeredMl" type="number" inputmode="decimal" min="0.1" step="any" max="10000"></label>'+
'<label><span id="drank-label">Drank (fl oz, optional)</span><input name="consumedMl" type="number" inputmode="decimal" min="0" step="any" max="10000"></label>'+
'<label>Amount drunk <select name="certainty"><option value="measured">Measured</option><option value="estimated">Estimated</option><option value="unknown">Unknown</option></select></label><p class="help">Leave drank blank if you don’t know. Use 0 only when you know nothing was drunk.</p></fieldset>'+
'<fieldset id="diaper" hidden disabled><legend>Diaper</legend><label>Type <select name="type"><option value="wet">Wet</option><option value="soiled">Soiled</option><option value="both">Both</option></select></label></fieldset>'+
'<fieldset id="sleep" hidden disabled><legend>Sleep</legend><label>Ended at (optional, device’s time zone) <input name="endedAt" type="datetime-local"></label><label><input name="startEstimated" type="checkbox"> Start time is approximate</label><label><input name="endEstimated" type="checkbox"> Wake-up time is approximate</label></fieldset>'+
'<fieldset id="weight" hidden disabled><legend>Weight</legend><label>Value <input name="value" type="number" inputmode="decimal" min="0.01" step="any" max="500" required></label><label>Unit <select name="unit"><option>lb</option><option>oz</option><option>kg</option></select></label></fieldset>'+
 '<fieldset id="length" hidden disabled><legend>Length</legend><label><span id="length-label">Length (in)</span><input name="lengthValue" type="number" inputmode="decimal" min="0.01" step="any" max="118.12" required></label><label>Measured at <select name="lengthSource" aria-label="Measured at"><option value="unknown">Not recorded</option><option value="home">Home</option><option value="clinic">Clinic</option></select></label></fieldset>'+
'<button>Save event</button></form><p id="entry-status" role="status"></p></section>'+
'<section id="timeline" hidden aria-labelledby="timeline-heading"><h2 id="timeline-heading">Recent entries</h2><p id="timezone"></p><p id="photo-status" role="status"></p><ol id="events"></ol><button type="button" id="more" hidden>Show older entries</button></section><p class="care-footer"><button type="button" id="signout">Sign out</button></p>'+
'</main>'+footer(true)+'</body></html>';

const style=`
 .care-main>section{margin:.85rem 0;padding:clamp(.85rem,2.6vw,1.3rem);background:var(--surface);border:1px solid var(--line);border-radius:var(--radius)}
form{display:grid;gap:.65rem} label{display:grid;gap:.25rem;font-weight:600} label:has(input[type=checkbox]){display:flex;align-items:flex-start;gap:.6rem}
fieldset{display:grid;gap:.65rem;border:1px solid #d8dfd3;border-radius:8px;margin:0;padding:.75rem;min-width:0}
.care-selectors{display:grid;gap:.45rem 1rem;grid-template-columns:minmax(0,2fr) minmax(0,1fr)}.care-selectors select{width:100%;min-width:0}.care-selectors label{font-size:.85rem;color:var(--muted)}@media(max-width:410px){.care-selectors{grid-template-columns:minmax(0,1fr)}}form button{justify-self:start}.entry-editor{margin:.6rem 0;border:1px solid var(--line);padding:.55rem .7rem;border-radius:.65rem}.edit-actions{display:flex;gap:.5rem;flex-wrap:wrap}.edit-actions button[type=button]{background:transparent;color:var(--green-dark);border-color:var(--line)}.edited-badge{margin-left:.55rem;font-size:.73rem;color:var(--muted);border:1px solid var(--line);padding:.1rem .3rem;border-radius:.4rem}.care-footer{margin-top:1.4rem}.care-footer button{background:transparent;color:var(--green-dark);border-color:var(--line)}
input[type=checkbox]{margin-top:.32rem;width:1.15rem;height:1.15rem;flex-shrink:0}
summary{cursor:pointer;color:#236044;font-weight:650} details{margin-top:1rem} details form{margin-top:.65rem}
.entry-photo{display:block;max-width:min(100%,18rem);height:auto;margin:.5rem 0;border-radius:8px}.photo-controls{display:grid;gap:.4rem;margin:.5rem 0}
ol{padding:0;list-style:none} li{padding:.6rem 0;border-top:1px solid #d8dfd3}
.help,#timezone,li time{font-size:.92rem;color:#43584a;margin:0}
li time{display:block} a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #b36b16;outline-offset:2px}
`;

const photoJs=`
async function encodePhoto(file){
  if(!file||file.size<1||file.size>20*1024*1024)throw Error("Choose an image up to 20 MB.");
  let photo;try{photo=await createImageBitmap(file);}catch{throw Error("This browser could not open the image. Try JPEG or PNG.");}
  try{
    const canvas=document.createElement("canvas"),scale=Math.min(1,1024/Math.max(photo.width,photo.height));
    canvas.width=Math.max(1,Math.round(photo.width*scale));canvas.height=Math.max(1,Math.round(photo.height*scale));
    const ctx=canvas.getContext("2d",{alpha:false});
    ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(photo,0,0,canvas.width,canvas.height);
    for(const quality of [.82,.68,.5,.34]){
      const blob=await new Promise(r=>canvas.toBlob(r,"image/jpeg",quality));
      if(blob&&blob.size<=256*1024)return blob;
    }
    throw Error("The photo is too large after resizing.");
  }finally{photo.close();}
}
function photoControls(e,refresh){
  const path="/log/photo/"+encodeURIComponent(e.id);
  const box=document.createElement("div");box.className="photo-controls";
  const status=document.getElementById("photo-status");
  const submit=async(method,button,body)=>{
    button.disabled=true;(status.textContent="");
    try{
      const photo=body?await encodePhoto(body):undefined;
      const r=await fetch(path,{method,...(photo?{headers:{"Content-Type":"image/jpeg"},body:photo}:{})});
      if(!r.ok)throw Error((await r.json()).error||"Couldn’t save photo.");
      (status.textContent=method==="POST"?"Photo attached.":"Photo removed.");
      await refresh();
    }catch(err){(status.textContent=err.message);}finally{button.disabled=false;}
  };
  if(e.hasPhoto){
    const image=document.createElement("img");image.src=path;image.alt="Care entry photo";image.loading="lazy";image.className="entry-photo";
    box.append(image);
    if(e.canRemovePhoto){
      const remove=document.createElement("button");remove.type="button";remove.textContent="Remove photo";
      remove.addEventListener("click",()=>{if(confirm("Remove this photo from the care entry?"))submit("DELETE",remove);});
      box.append(remove);
    }
  }else{
    const label=document.createElement("label"),input=document.createElement("input"),button=document.createElement("button");
    label.textContent="Choose photo";input.type="file";input.accept="image/*";label.append(input);
    button.type="button";button.textContent="Attach photo";button.disabled=true;
    input.addEventListener("change",()=>{button.disabled=!input.files.length;});
    button.addEventListener("click",()=>submit("POST",button,input.files[0]));
    box.append(label,button);
  }
  return box;
}
`;

const js=carePreferencesJs+photoJs+`
const $=id=>document.getElementById(id);
const profile=$("profile"), status=$("status"), events=$("events");
const kinds=["feeding","diaper","sleep","weight","length"];
const units=$("care-units"),record=$("record");
const preferredUnits=()=>prefs.units()==="metric"?"metric":"us";
let unitMode=preferredUnits();
units.value=unitMode;
const setInput=(input,value)=>{if(input.value!==""&&Number.isFinite(value))input.value=String(Number(value.toFixed(6)));};
function updateUnits(next,convert=false){
  const metric=next==="metric";
  const previousWeight=record.elements.unit.value;
  const weightValue=record.elements.value;
  const selectedWeight=metric?"kg":(previousWeight==="oz"?"oz":"lb");
  if(convert&&next!==unitMode){
    const scale=metric?milliLitersPerFluidOunce:1/milliLitersPerFluidOunce;
    for(const name of ["offeredMl","consumedMl"]){
      const input=record.elements[name];setInput(input,input.valueAsNumber*scale);
    }
    setInput(weightValue,weightFromKg(weightToKg(weightValue.valueAsNumber,previousWeight),selectedWeight));
  }
  const lengthField=record.elements.lengthValue;
  if(convert&&next!==unitMode)setInput(lengthField,lengthDisplay(lengthField.valueAsNumber,unitMode==="metric"?"cm":"in",metric?"cm":"in"));
  $("length-label").textContent=metric?"Length (cm)":"Length (in)";
  lengthField.max=metric?"300":String(300/2.54);
  unitMode=next;
  record.elements.unit.replaceChildren(...(metric?["kg"]:["lb","oz"]).map(u=>new Option(u,u)));
  record.elements.unit.value=selectedWeight;
  const volume=metric?"mL":"fl oz";
  $("offered-label").textContent="Offered ("+volume+", optional)";
  $("drank-label").textContent="Drank ("+volume+", optional)";
  record.elements.offeredMl.min="0";
  for(const input of [record.elements.offeredMl,record.elements.consumedMl])input.max=metric?"10000":String(10000/milliLitersPerFluidOunce);
}
updateUnits(unitMode);
units.addEventListener("change",()=>{prefs.saveUnits(units.value);updateUnits(units.value,true);timeline().catch(e=>message(status,e.message));});
let all=[],cursor=null,range=null,timelineVersion=0, pending=null;
const deviceZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
$("new-profile").elements.timezone.value=deviceZone||"America/Los_Angeles";
const message=(el,value)=>{el.textContent=value;};
const run=async(path,data)=>{
  const r=await fetch("/log/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  if(r.status===401)throw Error("Your session expired. Sign in again before continuing.");
  const result=await r.json();
  if(!r.ok)throw Error(result.fields?.[0]?.message||result.error||"Request failed");
  return result;
};
const active=()=>all.find(p=>p.id===profile.value);
const updateKinds=()=>{for(const k of kinds){const el=$(k);el.hidden=$("kind").value!==k;el.disabled=el.hidden;}};
$("kind").addEventListener("change",updateKinds);
updateKinds();
function describe(e){
  const d=e.details;
  if(e.kind==="feeding")return "Feeding: "+(d.consumedMl==null?"consumed amount not recorded":milkText(d.consumedMl,unitMode)+" drank"+(d.certainty==="estimated"?" (estimated)":""))+(d.offeredMl==null?"":"; "+milkText(d.offeredMl,unitMode)+" offered");
  if(e.kind==="diaper")return "Diaper: "+d.type;
  if(e.kind==="sleep")return "Sleep: "+(d.endedAt?"end recorded":"wake-up time unknown")+(d.startEstimated||d.endEstimated?" (estimated time)":"");
  if(e.kind==="weight")return "Weight: "+weightText(d.value,d.unit,unitMode);
  if(e.kind==="length")return "Length: "+lengthText(d.value,d.unit,unitMode)+" · "+lengthSourceText(d.source);
  return "Observation";
}
function editControls(e,p){
  const menu=document.createElement("details"),summary=document.createElement("summary"),form=document.createElement("form"),status=document.createElement("p");
  menu.className="entry-editor";summary.textContent="Edit entry";status.setAttribute("role","status");
  menu.append(summary,form);const fields={};
  const base={...e.details},originMode=unitMode;
  const local=iso=>{if(!iso)return "";const d=new Date(iso);return new Date(d.getTime()-d.getTimezoneOffset()*60_000).toISOString().slice(0,19);};
  function field(key,title,value,type,options){
    const label=document.createElement("label");label.textContent=title;
    const input=document.createElement(options?"select":"input");
    if(options)input.replaceChildren(...options.map(([v,t])=>new Option(t,v)));
    else{input.type=type;if(type==="number"){input.step="any";input.min="0";input.inputMode="decimal";}if(type==="datetime-local")input.step="1";}
    input.name=key;input.value=value??"";fields[key]={input,initial:input.value};
    label.append(input);form.append(label);return input;
  }
  field("occurredAt","When (this device’s time zone)",local(e.occurredAt),"datetime-local").required=true;
  const volume=originMode==="metric"?"mL":"fl oz",weightUnit=originMode==="metric"?"kg":"lb",lengthUnit=originMode==="metric"?"cm":"in";
  const shown=v=>v==null?"":originMode==="metric"?v:Number((v/milliLitersPerFluidOunce).toFixed(6));
  if(e.kind==="feeding"){
    field("offeredMl","Offered ("+volume+")",shown(base.offeredMl),"number");
    field("consumedMl","Drank ("+volume+")",shown(base.consumedMl),"number");
    field("certainty","Amount certainty",base.certainty,undefined,[["measured","Measured"],["estimated","Estimated"],["unknown","Unknown"]]);
  }
  if(e.kind==="diaper")field("type","Diaper type",base.type,undefined,[["wet","Wet"],["soiled","Soiled"],["both","Both"]]);
  if(e.kind==="sleep"){
    field("endedAt","Ended (this device’s time zone)",local(base.endedAt),"datetime-local");
    for(const [key,title] of [["startEstimated","Start time is approximate"],["endEstimated","Wake-up time is approximate"]]){
      const input=field(key,title,undefined,"checkbox");input.checked=!!base[key];fields[key].checked=input.checked;
    }
  }
  if(e.kind==="weight")field("value","Weight ("+weightUnit+")",Number(weightFromKg(weightToKg(base.value,base.unit),weightUnit).toFixed(6)),"number").required=true;
  if(e.kind==="length"){
    field("value","Length ("+lengthUnit+")",Number(lengthDisplay(base.value,base.unit,lengthUnit).toFixed(6)),"number").required=true;
    field("source","Measured at",base.source??"unknown",undefined,[["home","Home"],["clinic","Clinic"],["unknown","Not recorded"]]);
  }
  const actions=document.createElement("div"),save=document.createElement("button"),cancel=document.createElement("button");
  actions.className="edit-actions";save.textContent="Save correction";cancel.type="button";cancel.textContent="Cancel";cancel.addEventListener("click",()=>{for(const f of Object.values(fields)){if(f.input.type==="checkbox")f.input.checked=f.checked;else f.input.value=f.initial;}menu.open=false;});
  actions.append(save,cancel);form.append(actions,status);
  form.addEventListener("submit",async ev=>{
    ev.preventDefault();if(save.disabled)return;
    const changed=k=>fields[k]&&fields[k].input.value!==fields[k].initial;
    const val=k=>fields[k].input.value;
    const times=k=>val(k)?new Date(val(k)).toISOString():undefined;
    const details={...base};
    if(e.kind==="feeding"){
      for(const k of ["offeredMl","consumedMl"])if(changed(k))details[k]=val(k)===""?undefined:Number((Number(val(k))*(originMode==="metric"?1:milliLitersPerFluidOunce)).toFixed(6));
      if(details.consumedMl===undefined)details.certainty="unknown";
      else if(changed("certainty")||details.certainty==="unknown")details.certainty=val("certainty");
    }
    if(e.kind==="diaper"&&changed("type"))details.type=val("type");
    if(e.kind==="sleep"){
      if(changed("endedAt"))details.endedAt=times("endedAt");
      if(fields.startEstimated.input.checked!==!!base.startEstimated)details.startEstimated=fields.startEstimated.input.checked||undefined;
      if(!details.endedAt||fields.endEstimated.input.checked!==!!base.endEstimated)details.endEstimated=details.endedAt&&fields.endEstimated.input.checked?true:undefined;
    }
    if(e.kind==="weight"&&changed("value")){details.value=Number(val("value"));details.unit=weightUnit;}
    if(e.kind==="length"){
      if(changed("value")){details.value=Number(val("value"));details.unit=lengthUnit;}
      if(changed("source"))details.source=val("source");
    }
    save.disabled=true;status.textContent="";
    try{
      const r=await run("edit",{childId:p.id,eventId:e.id,expectedVersion:e.version,event:{kind:e.kind,occurredAt:changed("occurredAt")?times("occurredAt"):e.occurredAt,details}});
      message($("entry-status"),r.updated?"Correction saved.":"No changes to save.");await timeline();
    }catch(err){status.textContent=err.message;}
    finally{save.disabled=false;}
  });
  return menu;
}
async function timeline(reset=true){
  const p=active();
  if(!p?.webOnly)return;
  if(reset){events.replaceChildren();cursor=null;range={from:new Date(Date.now()-7*86400000).toISOString(),to:new Date(Date.now()+60_000).toISOString()};}
  const version=++timelineVersion;
  const result=await run("query",{childId:p.id,from:range.from,to:range.to,limit:20,...(cursor?{cursor}:{})});
  if(version!==timelineVersion||profile.value!==p.id)return;
  const format=new Intl.DateTimeFormat(undefined,{timeZone:result.timezone,dateStyle:"medium",timeStyle:"short"});
  message($("timezone"),"Last 7 days • displayed in "+result.timezone);
  for(const e of result.events){
    const li=document.createElement("li"),when=document.createElement("time"),what=document.createElement("strong");
    when.dateTime=e.occurredAt;when.textContent=format.format(new Date(e.occurredAt));
    what.textContent=describe(e);
    li.append(when,what);
    if(e.version>0){const badge=document.createElement("span");badge.className="edited-badge";badge.textContent="Edited";li.append(badge);}
    if(e.kind==="sleep"&&e.details.endedAt){
      const end=document.createElement("span");end.textContent=" · Ended "+format.format(new Date(e.details.endedAt));li.append(end);
    }
    if(e.canEdit)li.append(editControls(e,p));
    li.append(photoControls(e,timeline));events.append(li);
  }
  if(reset&&!result.events.length){const li=document.createElement("li");li.textContent="Nothing logged in this period.";events.append(li);}
  cursor=result.nextCursor;$("more").hidden=!cursor;
}
let mcpOptions=[];
function syncMcp(){
  const c=mcpOptions.find(x=>x.id===$("mcp-connection").value);
  const enable=!!c&&!c.enabled;
  $("mcp-confirm").hidden=!enable;$("mcp-confirm-ok").checked=false;$("mcp-confirm-ok").required=enable;
  $("mcp-save").hidden=!c;$("mcp-save").textContent=enable?"Allow read access":"Turn off read access";
  message($("mcp-state"),c?(c.enabled?"Read access on for this connection.":"Read access off for this connection."):"No connected apps. Connect through the MCP endpoint first, then return here.");
}
$("mcp-connection").addEventListener("change",syncMcp);
async function show(){
  ++timelineVersion;
  const p=active(), allowed=!!p?.webOnly;
  $("protect").hidden=!!(!p||allowed||p.role!=="owner");$("protect-ok").checked=false;
  $("entry").hidden=!allowed;$("timeline").hidden=!allowed;$("more").hidden=true;
  message($("mode"),!p?"Create a private profile, or ask its owner to share one.":allowed?"Web-only. Only signed-in caregivers on this website can use this log.":p.role==="owner"?"MCP access is currently enabled. Make this profile web-only before logging here.":"Ask the profile owner to make this profile web-only.");
  message($("entry-status"),"");
  $("mcp").hidden=true;
  if(p?.webOnly&&p.role==="owner"){
    const {connections}=await run("connections",{childId:p.id});
    if(active()?.id!==p.id)return;
    mcpOptions=connections;
    $("mcp-connection").replaceChildren(...connections.map(c=>{
      const option=document.createElement("option");
      option.value=c.id;option.textContent=(c.name||"Connected app")+" ("+c.hosts+" · "+c.id.slice(-8)+")"+(c.enabled?" — on":"");return option;
    }));
    syncMcp();$("mcp").hidden=false;
    message($("mode"),connections.some(c=>c.enabled)?"Browser logging is on. You’ve allowed at least one connected app to read records.":"Private browser logging. No connected app can read this profile.");
  }
  if(allowed)await timeline();
}
async function load(preferred){
  const data=await run("profiles",{});all=data.profiles;
  profile.replaceChildren();
  for(const p of all){const option=document.createElement("option");option.value=p.id;option.textContent=p.label;profile.append(option);}
  profile.disabled=all.length===0;
  const recent=preferred||prefs.profile();
  if(all.some(p=>p.id===recent))profile.value=recent;
  else if(all.some(p=>p.webOnly))profile.value=all.find(p=>p.webOnly).id;
  prefs.saveProfile(profile.value);
  await show();
}
const bind=(target,fn,onError=status)=>{target.addEventListener("submit",async e=>{
  e.preventDefault();const button=target.querySelector("button");if(button?.disabled)return;
  if(button)button.disabled=true;message(onError,"");
  try{await fn(new FormData(target));}catch(err){message(onError,err.message);}finally{if(button)button.disabled=false;}
});};
bind($("new-profile"),async d=>{const p=await run("create",Object.fromEntries(d));$("new-profile").elements.label.value="";await load(p.childId);message(status,"Private profile created.");});
bind($("protect"),async()=>{const p=active();if(!p)return;await run("protect",{childId:p.id,confirmed:$("protect-ok").checked});await load(p.id);message(status,"Profile is now web-only.");});
bind($("mcp-access"),async()=>{
  const p=active(), connection=mcpOptions.find(x=>x.id===$("mcp-connection").value);
  if(!p||!connection)return;
  const enabled=!connection.enabled;
  if(enabled&&!$("mcp-confirm-ok").checked)throw Error("Confirm read access for this connection.");
  await run("mcp-access",{childId:p.id,clientId:connection.id,enabled,...(enabled?{confirmed:true}:{})});
  await show();message(status,enabled?"Read access allowed for the selected connection.":"Read access turned off.");
});
bind($("record"),async d=>{
  const p=active();if(!p?.webOnly)throw Error("Select a web-only profile.");
  const raw=Object.fromEntries(d), kind=d.get("kind");
  const fingerprint=JSON.stringify([p.id,unitMode,raw]);
  if(!pending||pending.fingerprint!==fingerprint){
    let details={};
    const num=n=>d.get(n)===""||d.get(n)===null?undefined:Number(d.get(n));
    const asMl=v=>v===undefined?v:unitMode==="metric"?v:Number((v*milliLitersPerFluidOunce).toFixed(6));
    if(kind==="feeding")details={offeredMl:asMl(num("offeredMl")),consumedMl:asMl(num("consumedMl")),certainty:num("consumedMl")===undefined?"unknown":d.get("certainty")};
    if(kind==="diaper")details={type:d.get("type")};
    if(kind==="sleep")details={endedAt:d.get("endedAt")?new Date(d.get("endedAt")).toISOString():undefined,startEstimated:d.has("startEstimated")||undefined,endEstimated:d.has("endEstimated")&&d.get("endedAt")?true:undefined};
    if(kind==="weight")details={value:num("value"),unit:d.get("unit")};
    if(kind==="length")details={value:num("lengthValue"),unit:unitMode==="metric"?"cm":"in",source:d.get("lengthSource")};
    pending={fingerprint,input:{childId:p.id,idempotencyKey:crypto.randomUUID(),event:{kind,occurredAt:d.get("occurredAt")?new Date(d.get("occurredAt")).toISOString():new Date().toISOString(),details}}};
  }
  await run("record",pending.input);pending=null;
  const keep=kind;$("record").reset();$("kind").value=keep;updateUnits(unitMode);updateKinds();message($("entry-status"),"Saved.");
  try{await timeline();}catch(err){message($("entry-status"),"Saved. Couldn’t refresh the list: "+err.message);}
},$("entry-status"));
profile.addEventListener("change",()=>{prefs.saveProfile(profile.value);message(status,"");show().catch(e=>message(status,e.message));});
$("more").addEventListener("click",()=>timeline(false).catch(e=>message(status,e.message)));
$("signout").addEventListener("click",async()=>{try{await run("sign-out",{});prefs.saveProfile(null);location.assign("/sign-in");}catch(e){message(status,e.message);}});
load().catch(e=>message(status,e.message));
`;

const attachJs=photoJs+`
const target=document.querySelector("#attach-photo"),id=target.dataset.eventId;
async function refreshPhoto(){
  const response=await fetch("/log/photo-info/"+encodeURIComponent(id));
  if(!response.ok)throw Error("This care entry is unavailable.");
  const photo=await response.json();
  target.replaceChildren(photoControls({id,...photo},refreshPhoto));
}
refreshPhoto().catch(e=>{document.querySelector("#photo-status").textContent=e.message;});
`;

export async function careLog(request:Request,db:D1Database,getActor:()=>Promise<string|null>,signOut:()=>Promise<Response>){
  const url=new URL(request.url),path=url.pathname;
  if(request.method==="GET"&&path==="/log/style.css")return new Response(style,{headers:{...privateHeaders,"Content-Type":"text/css;charset=utf-8"}});
  if(request.method==="GET"&&path==="/log/app.js")return new Response(js,{headers:{...privateHeaders,"Content-Type":"text/javascript;charset=utf-8"}});
  if(request.method==="GET"&&path==="/log"){
    if(!await getActor())return new Response(null,{status:302,headers:{...privateHeaders,Location:"/sign-in#log"}});
    return new Response(html,{headers:{...privateHeaders,"Content-Type":"text/html;charset=utf-8","Content-Security-Policy":csp}});
  }
  if(request.method==="GET"&&path==="/log/attach.js")return new Response(attachJs,{headers:{...privateHeaders,"Content-Type":"text/javascript;charset=utf-8"}});
  const attach=path.match(/^\/log\/attach\/([a-f0-9-]{36})$/i);
  const info=path.match(/^\/log\/photo-info\/([a-f0-9-]{36})$/i);
  if(request.method==="GET"&&(attach||info)){
    const eventId=(attach??info)![1];
    const actor=await getActor();
    if(!actor)return attach?new Response(null,{status:302,headers:{...privateHeaders,Location:"/sign-in#photoEvent="+eventId}}):json({error:"Sign in first"},401);
    const row=await db.prepare(`SELECT p.event_id IS NOT NULL AS hasPhoto,
        (p.event_id IS NOT NULL AND (p.uploader_id=m.actor_id OR m.role='owner')) AS canRemovePhoto
      FROM event e JOIN child c ON c.id=e.child_id JOIN membership m ON m.child_id=c.id
      LEFT JOIN care_entry_photo p ON p.event_id=e.id WHERE e.id=? AND c.archived_at IS NULL AND m.actor_id=?`).bind(eventId,actor).first();
    if(!row)return json({error:"Care entry unavailable"},404);
    if(info)return json({hasPhoto:!!row.hasPhoto,canRemovePhoto:!!row.canRemovePhoto});
    return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Wilhelmina · Care photo</title><link rel="stylesheet" href="'+styleRoute+'"><link rel="stylesheet" href="/log/style.css"><script src="/log/attach.js" defer></script>'+navigation("log")+'<main class="care-main">'+heading("Care entry photo","DAILY CARE","Optional attachment") +'<section><p>Optional. This photo will be stored in Mina and is visible to signed-in caregivers on this profile. It is not sent to your MCP app.</p><div id="attach-photo" data-event-id="'+eventId+'"></div><p id="photo-status" role="status"></p><p><a href="/log">Back to the care log</a></p></section></main>'+footer(true),{headers:{...privateHeaders,"Content-Type":"text/html;charset=utf-8","Content-Security-Policy":csp}});
  }
  const photo=path.match(/^\/log\/photo\/([a-f0-9-]{36})$/i);
  if(photo&&["GET","POST","DELETE"].includes(request.method)){
    if(request.method!=="GET"&&request.headers.get("Origin")!==url.origin)return json({error:"Origin denied"},403);
    const actor=await getActor();
    if(!actor)return json({error:"Sign in first"},401);
    return await carePhoto(request,db,actor,photo[1]);
  }
  if(request.method!=="POST"||!["/log/profiles","/log/query","/log/record","/log/edit","/log/protect","/log/connections","/log/mcp-access","/log/create","/log/sign-out"].includes(path))return json({error:"Not found"},404);
  if(request.headers.get("Origin")!==url.origin)return json({error:"Origin denied"},403);
  const actor=await getActor();
  if(!actor)return json({error:"Sign in first"},401);
  if(path==="/log/sign-out")return await signOut();
  const reader=request.body?.getReader();
  if(!reader)return json({error:"Invalid request"},400);
  const decoder=new TextDecoder();let raw="",received=0;
  try{
    for(;;){
      const next=await reader.read();
      if(next.done)break;
      received+=next.value.byteLength;
      if(received>12_000){await reader.cancel();return json({error:"Request too large"},413);}
      raw+=decoder.decode(next.value,{stream:true});
    }
    raw+=decoder.decode();
  } finally {reader.releaseLock();}
  let input;try {input=JSON.parse(raw);} catch {return json({error:"Invalid request"},400);}
  const t=tracker(db,actor,"web");
  if(path==="/log/profiles")return json({profiles:await t.list()});
  if(path==="/log/protect"){
    if(input?.confirmed!==true)throw new Failure(400,"Confirm that you want this profile to be web-only.");
    return json(await t.makeWebOnly(input.childId));
  }
  if(path==="/log/connections")return json(await t.connections(input?.childId));
  if(path==="/log/mcp-access")return json(await t.setConnection(input));
  if(path==="/log/create")return json(await t.create(input),201);
  if(path==="/log/edit")return json(await t.edit(input));
  if(path==="/log/record"){
    if(!["feeding","diaper","sleep","weight","length"].includes(input?.event?.kind))throw new Failure(400,"Choose a supported event.");
    return json(await t.log(input),201);
  }
  return json(await t.query(input));
}
