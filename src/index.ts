import {betterAuth} from "better-auth";
import {passkey} from "@better-auth/passkey";
import {sleepTimers,sleepStatusInput,startSleepInput,endSleepInput} from "./sleep-timer.ts";
import {policyPage} from "./policies.ts";
import {deleteProfile,exportProfile} from "./profile-data.ts";
import {backupPasskeys} from "./backup-passkeys.ts";
import {enrollment} from "./enrollment.ts";
import {profileEmail,profileEmailInput,emailAcceptInput,type ProfileEmailEnv} from "./profile-email.ts";
import {emailInvite,type EmailInviteEnv} from "./email-invite.ts";
import {jwt} from "better-auth/plugins";
import {mcp,requireMcpAuth} from "@better-auth/mcp";
import {oauthProviderAuthServerMetadata} from "@better-auth/oauth-provider";
import {createMcpHandler,McpServer} from "@modelcontextprotocol/server";
import {D1Dialect} from "kysely-d1";
import {ZodError} from "zod";
import {tracker,eventInput,editInput,mcpEventInput,photoInput,queryInput,profileInput,inviteInput,archiveInput,acceptInput,Failure} from "./store.ts";
import {footer,heading,navigation,shellStyle,styleRoute,navScriptRoute,navScript} from "./shell.ts";
import {dashboard} from "./dashboard.ts";
import {careLog} from "./care-log.ts";

interface Env extends EmailInviteEnv, ProfileEmailEnv {
  DB: D1Database; BASE_URL: string; BETTER_AUTH_SECRET: string; SETUP_CODE?: string; ALLOW_DCR?: string; ALLOWED_MCP_CALLBACKS?: string; MCP_PUBLIC_ORIGIN?: string; MCP_API_ORIGIN?: string;
}
const scope="mcp:access";
// Request renewable authorization; only mcp:access is required for tool calls.
const connectionScopes=[scope,"offline_access"];
const chatgptCallback="https://chatgpt.com/connector_platform_oauth_redirect";
// ChatGPT's existing app can retain the original access-only scope even when
// its registered grants support refresh. Offer renewal as a server policy at
// authorization time, never by editing an existing consent or issuing a token
// without the signed OAuth consent flow. The user can choose one hour instead.
async function renewableAuthorization(request:Request,env:Env,url:URL){
  const q=url.searchParams;
  if(request.method!=="GET"||url.pathname!=="/api/auth/oauth2/authorize"||
    q.get("redirect_uri")!==chatgptCallback||!permittedCallbacks(env).has(chatgptCallback)||
    q.get("scope")!==scope||q.get("response_type")!=="code"||q.get("code_challenge_method")!=="S256"||
    !q.get("code_challenge")||!q.get("client_id")||q.has("request")||q.has("request_uri")||
    q.get("prompt")?.split(" ").includes("none")||
    !env.MCP_API_ORIGIN||q.get("resource")!==new URL(env.MCP_API_ORIGIN).origin+"/mcp"||
    ["client_id","redirect_uri","resource","scope","response_type","code_challenge","code_challenge_method","prompt"].some(k=>q.getAll(k).length>1))return request;
  const client=await env.DB.prepare(`SELECT "scopes","grantTypes","redirectUris" FROM "oauthClient" WHERE "clientId"=? AND "tokenEndpointAuthMethod"='none' AND ("disabled" IS NULL OR "disabled"=0)`).bind(q.get("client_id")).first<{scopes:string;grantTypes:string;redirectUris:string}>();
  if(!client)return request;
  if(!JSON.parse(client.scopes).includes("offline_access")||!JSON.parse(client.grantTypes).includes("refresh_token")||!JSON.parse(client.redirectUris).includes(chatgptCallback))return request;
  const upgraded=new URL(url);upgraded.searchParams.set("scope",connectionScopes.join(" "));
  return new Request(upgraded,request);
}
const json=(body: unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const pageHeaders={"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
function originOf(env: Env){
  const url=new URL(env.BASE_URL);
  if(url.href!==url.origin+"/" || (url.protocol!=="https:" && !(url.protocol==="http:"&&["localhost","127.0.0.1"].includes(url.hostname)))) throw Error("Invalid base URL");
  return url.origin;
}
function brandedOrigins(env: Env){
  const origins=new Set<string>();
  for(const value of [env.MCP_PUBLIC_ORIGIN,env.MCP_API_ORIGIN]){
    if(!value)continue;
    const url=new URL(value);
    if(url.protocol!=="https:"||url.href!==url.origin+"/"||url.port||url.username||url.password) throw Error("Invalid branded MCP origin");
    origins.add(url.origin);
  }
  return origins;
}
function permittedCallbacks(env: Env){
  const callbacks=new Set<string>();
  for(const value of (env.ALLOWED_MCP_CALLBACKS??"").split(",").map(s=>s.trim()).filter(Boolean)){
    const url=new URL(value);
    if(url.protocol!=="https:"||url.username||url.password||url.hash||url.search||url.href!==value) throw Error("Invalid OAuth callback configuration");
    callbacks.add(value);
  }
  return callbacks;
}
function browserOrigin(env:Env){
  return env.MCP_PUBLIC_ORIGIN?new URL(env.MCP_PUBLIC_ORIGIN).origin:originOf(env);
}
function commonAuthOptions(env:Env,webOrigin:string){
  if(!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length<32) throw Error("Missing auth secret");
  return {
    baseURL:webOrigin, secret:env.BETTER_AUTH_SECRET, trustedOrigins:[webOrigin],
    database:{dialect:new D1Dialect({database:env.DB}),type:"sqlite" as const,transaction:false},
    disabledPaths:["/token"],
    rateLimit:{enabled:true,storage:"database" as const,window:60,max:120},
  };
}
function browserPasskey(env:Env,webOrigin:string){
  return passkey({
      rpID:new URL(originOf(env)).hostname,rpName:"Mina",origin:webOrigin,
      authenticatorSelection:{residentKey:"required",userVerification:"required"},
      registration:{
        requireSession:false,
        resolveUser:({context})=>enrollment(env.DB).pending(context??""),
        afterVerification:({context,user})=>enrollment(env.DB).redeem(context,user.id),
      },
  });
}
export function authOptions(env: Env){
  const origin=originOf(env), callbacks=permittedCallbacks(env);
  const additionalResources=[...brandedOrigins(env)].filter(host=>host!==origin).map(host=>host+"/mcp");
  const registration=env.ALLOW_DCR==="true" && callbacks.size>0;
  return {
    ...commonAuthOptions(env,origin),
    emailAndPassword:{enabled:true,minPasswordLength:12},
    plugins:[browserPasskey(env,origin),jwt({disableSettingJwtHeader:true}),mcp({
      loginPage:"/sign-in",consentPage:"/consent",resource:origin+"/mcp",
      resources:additionalResources,
      clientRegistrationDefaultResources:additionalResources,
      scopes:["openid","offline_access",scope],
      allowDynamicClientRegistration:registration,
      allowUnauthenticatedClientRegistration:registration,
      validateRedirectUri:(uri,_registered,exact)=>exact&&callbacks.has(uri),
      clientRegistrationDefaultScopes:connectionScopes,
      accessTokenExpiresIn:3600,
      refreshTokenExpiresIn:30*24*60*60,
      refreshTokenReuseInterval:0,
    })]
  };
}
function errorReply(e: unknown){
  if(e instanceof Failure) return json({error:e.message},e.status);
  if(e instanceof ZodError) return json({error:"Invalid input",fields:e.issues.map(x=>({path:x.path,message:x.message}))},400);
  return json({error:"Request failed"},500);
}
function toolResult(work: Promise<unknown>){
  return work.then(value=>({content:[{type:"text" as const,text:JSON.stringify(value)}]})).catch(e=>({isError:true,content:[{type:"text" as const,text:e instanceof Failure?e.message:e instanceof ZodError?"Invalid event or date range":"Request failed"}]}));
}
function handlerFor(env: Env,actor: string,connection: string,web:string){
  const db=env.DB,t=tracker(db,actor,"mcp",connection);
  return createMcpHandler(()=>{
    const server=new McpServer({name:"Caregiver tracker",version:"0.1.0"});
    server.registerTool("list_children",{description:"List profiles available to the signed-in caregiver.",annotations:{readOnlyHint:true,openWorldHint:false}},()=>toolResult(t.list()));
    server.registerTool("log_event",{description:"Log one explicitly requested caregiver event. For infant length use inches or centimeters and record whether it was measured at home, at the clinic, or unknown. For a missed nap, use only reported times, mark approximate times with startEstimated or endEstimated, and omit unknown end times. Resolve local times against the profile time zone; ask when ambiguous. Reuse the UUID on retries.",inputSchema:connection?mcpEventInput:eventInput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},x=>{
      const {attachImage,...entry}=x as typeof x & {attachImage?:boolean};
      return toolResult(t.log(entry).then(result=>attachImage&&connection?{...result,uploadUrl:new URL("/log/attach/"+result.eventId,web).href,photoAttached:false}:result));
    });
    server.registerTool("query_events",{description:"Read events in a bounded inclusive-start, exclusive-end time range. Use the profile timezone for local days and follow cursors for totals. Separate estimated and unknown amounts from measured consumption. No entries means nothing was logged.",inputSchema:queryInput,annotations:{readOnlyHint:true,openWorldHint:false}},x=>toolResult(t.query(x)));
    if(connection){
      const sleep=sleepTimers(db,actor);
      server.registerTool("get_sleep_timer",{description:"Check for an active shared sleep timer on an MCP-enabled profile. A running timer means someone started it, not that the child is necessarily still asleep.",inputSchema:sleepStatusInput,annotations:{readOnlyHint:true,openWorldHint:false}},x=>toolResult(sleep.get(x)));
      server.registerTool("start_sleep_timer",{description:"Start a shared nap or sleep timer only when explicitly requested for now. Never start a second timer while one is running. If reviewExistingTimer is true, ask whether the earlier timer needs closing and at what time; do not guess or close it implicitly. Reuse the request UUID on retries. For a missed completed nap use log_event.",inputSchema:startSleepInput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},x=>toolResult(sleep.start(x)));
      server.registerTool("end_sleep_timer",{description:"Finish the exact timer only when explicitly requested. Use finish=now only if the wake-up is now; use finish=at_time with the reported wake-up timestamp and endEstimated for an approximate time, or finish=unknown when the time is unknown. Resolve local times against the profile time zone and ask when ambiguous. One sleep entry is saved automatically; do not also call log_event.",inputSchema:endSleepInput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},x=>toolResult(sleep.end(x)));

      server.registerTool("edit_event",{description:"Correct an existing care event only when explicitly requested. First query the exact event, use its current version as expectedVersion, and pass its complete event values with only requested changes. Keep the event type and any unchanged details. The owner or original author can edit MCP-enabled profiles; private browser profiles are read-only via MCP. Do not overwrite a concurrent edit.",inputSchema:editInput,annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false}},x=>toolResult(t.edit(x)));

      server.registerTool("attach_image",{description:"On explicit request, prepare a private browser upload link for one existing care entry. This tool never transfers or retrieves an image. The caregiver signs into Mina and chooses the optional photo there; do not claim a photo was saved until they confirm.",inputSchema:photoInput,annotations:{readOnlyHint:true,openWorldHint:false}},x=>toolResult(t.photoLink(x,web)));
      const privateProfiles=tracker(db,actor,"web");
      server.registerTool("create_profile",{description:"Only on explicit request, create a private browser-only profile under this caregiver account. Ask for a label and IANA time zone; do not guess. The app does not get access to the profile or its records. Do not retry automatically.",inputSchema:profileInput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},x=>toolResult(privateProfiles.create(x).then(({childId})=>({childId,visibility:"web-only",manageUrl:new URL("/manage",web).href}))));
      server.registerTool("invite_caregiver",{description:"Prepare an owner-only invite review link using the recipient's exact Mina Account ID and profile ID (from Manage). The owner must review and generate the code in Mina. This tool sends nothing, creates no invitation, and grants no access.",inputSchema:inviteInput,annotations:{readOnlyHint:true,openWorldHint:false}},x=>toolResult(t.prepareInvite(x,web)));
      server.registerTool("invite_caregiver_by_email",{description:"Prepare an owner-only browser review for emailing a private caregiver invitation to the exact specified email address. No message is sent and no access is granted by this tool. The owner must review and click Send email invitation. Recipient must prove mailbox access while signed in.",inputSchema:profileEmailInput,annotations:{readOnlyHint:true,openWorldHint:false}},x=>toolResult(profileEmail(env,actor,web).prepare(x)));
      server.registerTool("accept_email_invite",{description:"Accept an email caregiver invitation only when explicitly requested, using the invitation ID and verification code sent to the intended mailbox after the same Mina account requested it. Never echo the code. To request the code, open the original invitation link in Mina while signed in.",inputSchema:emailAcceptInput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},x=>toolResult(profileEmail(env,actor,web).accept(x).then(()=>({accepted:true,careLogUrl:new URL("/log",web).href}))));
      server.registerTool("archive_profile",{description:"Only after the owner explicitly confirms the exact profile, hide it from browser and MCP access without deleting its records. This cancels pending caregiver invitations and removes per-app MCP read permissions. Existing caregivers regain access upon restoration in Manage. Do not infer confirmation.",inputSchema:archiveInput,annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false}},x=>toolResult(t.archive(x).then(result=>({...result,restoreUrl:new URL("/manage#archived-profiles",web).href}))));
      server.registerTool("accept_invite",{description:"Only on explicit request, accept a one-time caregiver invite addressed to the signed-in Mina account. Use the exact invite code; never repeat it back. This does not enable MCP record access on a private browser profile.",inputSchema:acceptInput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},x=>toolResult(t.accept(x).then(()=>({accepted:true,careLogUrl:new URL("/log",web).href}))));
    }
    return server;
  },{legacy:"stateless"});
}

const form=(name:string,body:string,inviteOrigin:string,compatibilityOrigin="",manage=false)=>new Response(
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>'+name+' · Wilhelmina</title><link rel="stylesheet" href="'+styleRoute+'"><body>'+
  navigation(manage?"manage":undefined,inviteOrigin)+'<main class="'+(manage?"settings-page":"account-page")+'" data-invite-origin="'+inviteOrigin+'" data-compatibility-origin="'+compatibilityOrigin+'">'+
  (manage?'<div class="manage-intro">'+heading("Manage","FAMILY SETTINGS","Manage profiles, sharing and account security.")+htmlMenu+'</div>':heading(name,"WILHELMINA",""))+
  (manage?body:'<section class="panel">'+body+'</section>')+
  '<p id="status" role="status"></p>'+(compatibilityOrigin?'<p id="compatibility" hidden><a id="compatibility-link">Use the original sign-in address instead</a></p>':'')+
  '</main>'+footer(manage,inviteOrigin)+'<script src="/ui.js" defer></script></body></html>',{headers:pageHeaders});

const passwordLogin='<form id="login"><label>Email <input name="email" type="email" required></label><br><label>Password <input name="password" type="password" required minlength="12"></label><br><button>Sign in</button></form>';
const htmlLogin='<p>Use your existing Mina passkey. If this is your first visit, open your private account invitation first.</p><form id="passkey-login"><button>Sign in with a passkey</button></form>';
const htmlSetup='<form id="setup"><label>Name <input name="name" required></label><br><label>Email <input name="email" type="email" required></label><br><label>Password <input name="password" type="password" required minlength="12"></label><br><label>Setup code <input name="setupCode" type="password" required></label><br><button>Create account</button></form>';
const htmlOnboard='<p>Use this private invitation to set up a passkey. The profile owner will confirm sharing separately.</p><form id="onboard"><button>Create passkey</button></form>';
const htmlBackup='<form id="backup-passkey" data-manage-panel="backup" hidden><h2>Backup passkey</h2><p>First confirm your current passkey. Then save a second passkey on a spare device or security key you can use if you lose the first. Don’t remove your original until you’ve tried the backup.</p><div><button type="submit" value="confirm">Confirm current passkey</button> <button type="submit" id="add-backup" value="add" disabled>Add backup passkey</button></div><p id="backup-status" role="status"></p></form>';
const htmlData='<section data-manage-panel="export" hidden><h2>Export profile</h2><p>Download a ZIP with care entries and photos. Keep the file private. Choose a shorter range if an export is too large.</p><form id="profile-export"><label>Profile to export <select id="export-profile" name="childId" required></select></label><label>From (UTC, optional) <input type="date" name="from"></label><label>Through (UTC, optional) <input type="date" name="through"></label><button>Download ZIP</button><p id="export-status" role="status"></p></form></section><section class="danger" data-manage-panel="delete" hidden><h2>Permanently delete profile</h2><p>Deletes live care records, photos, and sharing. Archiving is reversible; deletion is not. Deleted data can remain in recovery history for up to 30 days.</p><form id="profile-delete"><label>Profile to delete <select id="delete-profile" name="childId" required></select></label><button type="submit" value="verify" formnovalidate>Confirm passkey for deletion</button><label>Type DELETE to confirm <input name="confirm" required pattern="DELETE" autocomplete="off"></label><button id="delete-confirm" type="submit" value="delete" disabled>Permanently delete profile</button><p id="delete-status" role="status"></p></form></section>';
const manageActions=[
  {label:"Profiles",items:[["new","New profile"],["invite-email","Invite caregiver by email"],["invite","Invite by account ID"],["accept-email","Accept email invitation"],["accept","Accept invite code"],["revoke","Remove caregiver"],["archive","Archived profiles"]]},
  {label:"Account",items:[["enrollment","Invite someone to Mina"],["backup","Backup passkey"]]},
  {label:"Data",items:[["export","Export profile"],["delete","Permanently delete profile"]]},
] as const;
const htmlMenu='<details class="manage-actions" id="manage-actions"><summary>Actions <span aria-hidden="true">▾</span></summary><div class="action-popover"><div class="action-groups">'+manageActions.map(group=>'<div class="action-group"><p>'+group.label+'</p>'+group.items.map(([id,label])=>'<button type="button" data-manage-action="'+id+'"'+(["invite-email","invite","revoke","archive","export","delete"].includes(id)?' disabled':'')+'>'+label+'</button>').join("")+'</div>').join("")+'</div></div></details>';
const htmlManage='<div id="state" class="manage-summary"><section class="manage-profiles"><div class="profile-list-heading"><h2>Your profiles</h2><span id="profile-count"></span></div><p id="profiles-empty">Loading profiles…</p><ul id="manage-profile-list" class="manage-profile-list" aria-label="Your profiles"></ul></section><section class="manage-account"><h2>Your account</h2><p class="meta-label">Account ID</p><div class="account-id-row"><code id="account-id">Loading…</code><button class="quiet-button" id="copy-account" type="button" disabled>Copy ID</button></div><p class="account-help">Share this ID with a profile owner to receive a caregiver invitation.</p></section><p id="copy-status" role="status"></p></div><section class="manage-security"><h2>Account &amp; security</h2><div class="security-shortcuts"><button type="button" data-manage-shortcut="backup">Backup passkey <span aria-hidden="true">›</span></button><button type="button" data-manage-shortcut="enrollment">Private account invite <span aria-hidden="true">›</span></button></div></section><p class="manage-hint" id="manage-hint" hidden>Choose an action to manage your profiles, account, or data.</p><dialog id="manage-dialog" class="manage-dialog" aria-labelledby="manage-dialog-title"><button type="button" id="close-manage-dialog" class="dialog-close" aria-label="Close dialog">×</button><div class="settings-grid manage-panels"><form id="enrollment" data-manage-panel="enrollment" hidden><h2>Invite someone to Mina</h2><p>Creates an account only. Profile access is a separate invitation.</p><button>Create private account link</button></form><form id="child" data-manage-panel="new" hidden><h2>New profile</h2><label>Profile label <input name="label" required maxlength="60"></label><br><label>Time zone <input name="timezone" value="America/Los_Angeles" required></label><br><button>Create profile</button></form><form id="invite-email" data-manage-panel="invite-email" hidden><h2>Invite caregiver by email</h2><p>We send a private invitation. The recipient must sign in and verify their email before joining. No care records are included in the message.</p><p id="email-invite-review" hidden>Review the profile and recipient before sending. Nothing has been sent.</p><label>Profile <select name="childId" required><option value="">Choose a profile</option></select></label><label>Caregiver email <input name="email" type="email" maxlength="254" autocomplete="email" required></label><button type="submit" value="send">Send email invitation</button><button type="submit" value="cancel" class="quiet-button">Cancel pending email invites for this address</button></form><form id="accept-email" data-manage-panel="accept-email" hidden><h2>Accept email invitation</h2><p>Request a verification code sent to the invited mailbox. Enter the code here while signed in to the same Mina account.</p><label>Invitation ID <input name="inviteId" required autocomplete="off"></label><button type="submit" value="request" formnovalidate>Send verification code</button><label>Verification code <input name="code" required autocomplete="one-time-code" maxlength="12" pattern="[a-fA-F0-9]{12}"></label><button type="submit" value="accept">Accept email invitation</button></form><form id="invite" data-manage-panel="invite" hidden><h2>Invite by account ID</h2><p id="invite-review" hidden>Review the profile ID and recipient Account ID below before generating a private code. Nothing has been sent.</p><label>Profile <select name="childId" required><option value="">Choose a profile</option></select></label><br><label>Caregiver account ID <input name="accountId" required></label><br><button>Generate private invite code</button></form><form id="accept" data-manage-panel="accept" hidden><h2>Accept invite</h2><label>Invite code <input name="code" required></label><br><button>Accept</button></form><section id="archived-profiles" data-manage-panel="archive" hidden><h2>Archived profiles</h2><form id="restore"><label>Archived profile <select id="archived-choice" name="childId" required></select></label><p>Restoring brings back access for existing caregivers. Private profiles must grant app access again separately.</p><label><input type="checkbox" name="confirmed" required> Restore access to this profile</label><br><button>Restore profile</button></form></section><form id="revoke" data-manage-panel="revoke" hidden><h2>Remove caregiver</h2><label>Profile <select name="childId" required><option value="">Choose a profile</option></select></label><br><label>Caregiver account ID <input name="accountId" required></label><br><button>Revoke access</button></form>'+htmlBackup+htmlData+'</div><div id="manage-dialog-status"></div></dialog>';
const ui=`
const status=document.querySelector("#status");
const call=async(path,data)=>{const r=await fetch(path,data===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});const b=await r.json();if(!r.ok)throw Error(b.error||b.message||"Request failed");return b;};
const menu=document.querySelector("#manage-actions"),dialog=document.querySelector("#manage-dialog"),panels=[...document.querySelectorAll("[data-manage-panel]")],statusParent=status.parentNode;
let action=null,pendingInvite=null,ownedProfiles=null,returnFocus=null;
function showManageAction(next,clear=false,trigger=null){
  if(!menu||!dialog)return;
  const previous=action,selected=panels.find(p=>p.dataset.managePanel===next);
  if(next&&!selected)return;
  if(previous&&previous!==next){
    const prior=panels.find(p=>p.dataset.managePanel===previous),form=prior?.matches("form")?prior:prior?.querySelector("form");
    form?.reset();
    if(previous==="invite")document.getElementById("invite-review").hidden=true;
    if(previous==="invite-email")document.getElementById("email-invite-review").hidden=true;
    if(previous==="delete"){
      deletionVerifiedFor=null;document.querySelector("#delete-confirm").disabled=true;document.querySelector('#profile-delete input[name=confirm]').value="";
    }
    if(previous==="backup")document.querySelector("#add-backup").disabled=true;
  }
  action=next;
  if(clear)status.textContent="";
  for(const panel of panels){panel.hidden=panel!==selected;const title=panel.querySelector("h2");if(title?.id==="manage-dialog-title")title.removeAttribute("id");}
  for(const button of menu.querySelectorAll("[data-manage-action]"))button.setAttribute("aria-current",String(button.dataset.manageAction===action));
  menu.open=false;
  if(!selected){
    if(dialog.open)dialog.close();statusParent.append(status);
    const target=returnFocus||menu.querySelector("summary");returnFocus=null;if(previous)target.focus();return;
  }
  if(!dialog.open){returnFocus=trigger||menu.querySelector("summary");document.getElementById("manage-dialog-status").append(status);}
  const heading=selected.querySelector("h2");heading.id="manage-dialog-title";heading.tabIndex=-1;
  if(!dialog.open)dialog.showModal();dialog.scrollTop=0;heading.focus({preventScroll:true});
}
menu?.addEventListener("click",e=>{const button=e.target.closest("[data-manage-action]");if(button&&!button.disabled)showManageAction(button.dataset.manageAction,true,menu.querySelector("summary"));});
document.querySelectorAll("[data-manage-shortcut]").forEach(button=>button.addEventListener("click",()=>showManageAction(button.dataset.manageShortcut,true,button)));
dialog?.querySelector("#close-manage-dialog").addEventListener("click",()=>showManageAction(null,true));
dialog?.addEventListener("cancel",e=>{e.preventDefault();showManageAction(null,true);});
dialog?.addEventListener("close",()=>{if(!dialog.open&&action)showManageAction(null,true);});
menu?.addEventListener("keydown",e=>{if(e.key==="Escape"&&menu.open){menu.open=false;menu.querySelector("summary").focus();}});
document.addEventListener("click",e=>{if(menu?.open&&!menu.contains(e.target))menu.open=false;});
const archiveLink=()=>{if(menu&&location.hash==="#archived-profiles"&&!menu.querySelector('[data-manage-action="archive"]').disabled){history.replaceState(null,"",location.pathname+location.search);showManageAction("archive");}};
function textNode(tag,text,klass){const el=document.createElement(tag);el.textContent=text;if(klass)el.className=klass;return el;}
async function copyID(code){const copyStatus=document.getElementById("copy-status");try{await navigator.clipboard.writeText(code.textContent);copyStatus.textContent="Copied to clipboard.";}catch{const range=document.createRange();range.selectNodeContents(code);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);copyStatus.textContent="ID selected. Copy it using your device’s copy command.";}}
function displayProfiles(b){
  const account=document.getElementById("account-id"),list=document.getElementById("manage-profile-list"),empty=document.getElementById("profiles-empty");
  account.textContent=b.accountId;document.getElementById("copy-account").disabled=false;document.getElementById("profile-count").textContent=b.children.length+(b.children.length===1?" profile":" profiles");
  empty.hidden=!!b.children.length;empty.textContent="No active profiles yet. Create a profile or accept a caregiver invitation from Actions.";
  list.replaceChildren(...b.children.map(profile=>{
    const row=document.createElement("li"),main=document.createElement("div"),info=document.createElement("div"),idGroup=document.createElement("div"),title=document.createElement("div");main.className="profile-row-main";info.className="profile-info";idGroup.className="profile-id-group";title.className="profile-row-title";
    title.append(textNode("strong",profile.label),textNode("span",profile.role==="owner"?"Owner":"Caregiver","role-badge"+(profile.role==="owner"?" owner":"")));
    const meta=textNode("p",profile.webOnly?"Browser-first":"MCP enabled","profile-meta");
    const code=textNode("code",profile.id,"profile-id"),copy=textNode("button","Copy ID","quiet-button");copy.type="button";copy.setAttribute("aria-label","Copy profile ID for "+profile.label);copy.addEventListener("click",()=>copyID(code));
    info.append(title,meta);idGroup.append(textNode("p","Profile ID","meta-label"),code);main.append(info,idGroup);row.append(main,copy);return row;
  }));
}
menu&&document.getElementById("copy-account").addEventListener("click",()=>copyID(document.getElementById("account-id")));
function setProfileChoices(select,profiles,labels=true){const current=select.value;select.replaceChildren(new Option("Choose a profile",""),...profiles.map(p=>new Option(p.label+(labels&&p.archivedAt?" (archived)":""),p.id)));if(profiles.some(p=>p.id===current))select.value=current;}
function clearInviteDraft(){for(const id of ["invite","invite-email"])document.getElementById(id).reset();document.getElementById("invite-review").hidden=true;document.getElementById("email-invite-review").hidden=true;if(action==="invite"||action==="invite-email")showManageAction(null);}
function applyInviteDraft(){
  if(!pendingInvite||ownedProfiles===null)return;
  const {child,account,email}=pendingInvite;pendingInvite=null;
  if(!ownedProfiles.some(p=>p.id===child)){clearInviteDraft();status.textContent="This invitation review is for a profile you do not own or that is no longer active.";return;}
  const target=email?"invite-email":"invite",form=document.getElementById(target);showManageAction(target,true);form.elements.childId.value=child;
  if(email){form.elements.email.value=email;document.getElementById("email-invite-review").hidden=false;}else{form.elements.accountId.value=account;document.getElementById("invite-review").hidden=false;}
}
const refresh=async()=>{const el=document.querySelector("#state");if(el){const b=await call("/manage/me"),owners=b.children.filter(c=>c.role==="owner"),allOwned=[...owners,...b.archivedProfiles];ownedProfiles=owners;fillDataProfiles(allOwned);for(const id of ["invite","invite-email","revoke"])setProfileChoices(document.getElementById(id).elements.childId,owners);const select=document.querySelector("#archived-choice");setProfileChoices(select,b.archivedProfiles,false);if(b.archivedProfiles.length===1&&!select.value)select.value=b.archivedProfiles[0].id;const enabled={"invite-email":!!owners.length,invite:!!owners.length,revoke:!!owners.length,archive:!!b.archivedProfiles.length,export:!!allOwned.length,delete:!!allOwned.length};for(const [key,value] of Object.entries(enabled))menu.querySelector('[data-manage-action="'+key+'"]').disabled=!value;if(action&&enabled[action]===false)showManageAction(null);if(!action)archiveLink();displayProfiles(b);applyInviteDraft();}};
const bind=(id,fn)=>document.getElementById(id)?.addEventListener("submit",async e=>{e.preventDefault();try{await fn(Object.fromEntries(new FormData(e.target)),e.submitter);await refresh();}catch(err){status.textContent=err.message;}});
let deletionVerifiedFor=null;
const fillDataProfiles=profiles=>{
  if(!menu)return;
  for(const id of ["export-profile","delete-profile"])setProfileChoices(document.getElementById(id),profiles);
};
document.querySelector("#delete-profile")?.addEventListener("change",()=>{
  deletionVerifiedFor=null;document.querySelector("#delete-confirm").disabled=true;document.querySelector('#profile-delete input[name=confirm]').value="";
});
const requestedManage=location.pathname==="/sign-in"&&location.search==="?next=manage";
const oauth_query=requestedManage?"":location.search.slice(1);
const signInReturn=(()=>{
  if(location.pathname!=="/sign-in"||oauth_query)return "/manage";
  if(location.hash==="#dashboard")return "/dashboard";
  if(location.hash==="#log")return "/log";
  if(location.hash==="#archived-profiles")return "/manage"+location.hash;
  const p=new URLSearchParams(location.hash.slice(1));
  const event=p.get("photoEvent");
  if(event&&/^[a-f0-9-]{36}$/i.test(event))return "/log/attach/"+event;
  if((p.has("inviteProfile")&&(p.has("inviteAccount")||p.has("inviteEmail")))||p.has("emailInvite"))return "/manage"+location.hash;
  if(requestedManage)return "/manage";
  return location.origin===document.querySelector("main")?.dataset.inviteOrigin?"/dashboard":"/manage";
})();
const inviteCode=location.pathname==="/onboard"?location.hash.slice(1):"";
if(inviteCode) history.replaceState(null,"",location.pathname);
const config=document.querySelector("main");
const original=config?.dataset.compatibilityOrigin;
const compatibility=document.querySelector("#compatibility");
const compatibilityLink=document.querySelector("#compatibility-link");
if(original&&compatibilityLink){
  const url=new URL(location.pathname==="/onboard"?"/onboard":"/sign-in",original);
  if(/^[a-f0-9]{64}$/.test(inviteCode))url.hash=inviteCode;
  compatibilityLink.href=url.href;
}
const checkRelatedOrigin=async ()=>{
  if(original&&typeof PublicKeyCredential.getClientCapabilities==="function"){
    const caps=await PublicKeyCredential.getClientCapabilities().catch(()=>({}));
    if(caps.relatedOrigins===false){
      if(compatibility)compatibility.hidden=false;
      throw Error("This browser requires the original sign-in link below. Your passkey will still work there.");
    }
  }
};
const createCredential=async options=>{
  try{return await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options)});}
  catch(e){if(compatibility&&(e.name==="SecurityError"||e.name==="NotSupportedError"))compatibility.hidden=false;throw e;}
};
const getCredential=async options=>{
  try{return await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)});}
  catch(e){if(compatibility&&(e.name==="SecurityError"||e.name==="NotSupportedError"))compatibility.hidden=false;throw e;}
};
bind("onboard",async ()=>{
  const PublicKey=window.PublicKeyCredential;
  if(!PublicKey?.parseCreationOptionsFromJSON) throw Error("Use a browser that supports passkeys.");
  await checkRelatedOrigin();
  const options=await call("/passkey/enroll/options",{code:inviteCode});
  const credential=await createCredential(options);
  if(!credential) throw Error("Passkey creation was cancelled.");
  await call("/api/auth/passkey/verify-registration",{response:credential.toJSON(),createSession:true});
  location.assign("/manage");
});
bind("passkey-login",async ()=>{
  const PublicKey=window.PublicKeyCredential;
  if(!PublicKey?.parseRequestOptionsFromJSON) throw Error("Use a browser that supports passkeys.");
  await checkRelatedOrigin();
  const options=await call("/api/auth/passkey/generate-authenticate-options");
  const credential=await getCredential(options);
  if(!credential) throw Error("Passkey sign-in was cancelled.");
  const b=await call("/api/auth/passkey/verify-authentication",{response:credential.toJSON(),...(oauth_query?{oauth_query}:{})});
  if(oauth_query&&!b.url) throw Error("Start the MCP connection again.");
  location.assign(b.url||signInReturn);
});
bind("profile-export",async({childId,from,through},button)=>{
  const status=document.querySelector("#export-status");
  button.disabled=true;status.textContent="Preparing download…";
  try{
    const q=new URLSearchParams({profile:childId});if(from)q.set("from",from);if(through)q.set("through",through);
    const r=await fetch("/manage/data/export?"+q,{cache:"no-store"});
    if(!r.ok)throw Error((await r.json()).error||"Download unavailable.");
    const url=URL.createObjectURL(await r.blob()),a=document.createElement("a");
    a.href=url;a.download="wilhelmina-care-export.zip";a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);status.textContent="Export downloaded. Keep it private.";
  }catch(err){status.textContent=err.message;}finally{button.disabled=false;}
});
bind("profile-delete",async({childId,confirm},button)=>{
  const form=document.querySelector("#profile-delete"),remove=document.querySelector("#delete-confirm"),status=document.querySelector("#delete-status");
  if(form.dataset.busy)return;
  if(!childId){status.textContent="Choose the profile first.";return;}
  form.dataset.busy="1";status.textContent="";
  try{
    if(button.value==="verify"){
      deletionVerifiedFor=null;remove.disabled=true;
      await checkRelatedOrigin();
      const q="?profile="+encodeURIComponent(childId);
      const options=await call("/manage/data/delete-reauth-options"+q,{});
      const key=await getCredential(options);
      if(!key)throw Error("Passkey confirmation was cancelled.");
      await call("/manage/data/delete-reauth"+q,{response:key.toJSON()});
      if(action!=="delete"||form.elements.childId.value!==childId)throw Error("Profile changed or the panel closed. Confirm the selected profile again.");
      deletionVerifiedFor=childId;remove.disabled=false;status.textContent="Passkey confirmed. Type DELETE and use the red button to make it permanent.";
    }else{
      if(deletionVerifiedFor!==childId)throw Error("Confirm your passkey for this profile.");
      if(confirm!=="DELETE")throw Error("Type DELETE to confirm.");
      await call("/manage/data/delete",{childId,confirm});
      deletionVerifiedFor=null;remove.disabled=true;form.reset();
      status.textContent="Profile and live records deleted.";
    }
  }catch(err){status.textContent=err.message;}finally{delete form.dataset.busy;}
});
bind("backup-passkey",async(_,button)=>{
  const form=document.querySelector("#backup-passkey"),add=document.querySelector("#add-backup"),status=document.querySelector("#backup-status");
  if(form.dataset.busy)return;
  form.dataset.busy="1";status.textContent="";
  try{
    const PublicKey=window.PublicKeyCredential;
    if(!PublicKey?.parseCreationOptionsFromJSON||!PublicKey?.parseRequestOptionsFromJSON)throw Error("Use a browser that supports passkeys.");
    await checkRelatedOrigin();
    if(button.value==="confirm"){
      add.disabled=true;
      const options=await call("/manage/passkeys/reauth-options",{});
      const credential=await getCredential(options);
      if(!credential)throw Error("Passkey confirmation was cancelled.");
      await call("/manage/passkeys/reauth",{response:credential.toJSON()});
      if(action!=="backup")throw Error("Open Backup passkey and confirm again.");
      add.disabled=false;status.textContent="Confirmed. Now choose your spare device or security key.";
    }else{
      const options=await call("/manage/passkeys/register-options",{});
      const credential=await createCredential(options);
      if(!credential)throw Error("Backup passkey creation was cancelled.");
      await call("/manage/passkeys/register",{response:credential.toJSON()});
      add.disabled=true;status.textContent="Backup passkey added. Test it in a separate browser using only the backup.";
    }
  }catch(err){status.textContent=err.message;}
  finally{delete form.dataset.busy;}
});
bind("enrollment",async ()=>{
  const b=await call("/manage/enrollment",{});
  const link=document.createElement("a");
  link.href=new URL("/onboard#"+b.code,config?.dataset.inviteOrigin||location.origin).href;
  link.textContent=link.href;
  status.replaceChildren("Share this 30-minute link privately. It creates an account, not profile access: ",link);
});
bind("login",async d=>{const b=await call("/api/auth/sign-in/email",{...d,...(oauth_query?{oauth_query}:{})});location.assign(b.url||signInReturn);});
bind("setup",async d=>{await call("/signup",d);location.assign("/manage");});
bind("consent",async (_,button)=>{const b=await call("/api/auth/oauth2/consent",{accept:["yes","hour"].includes(button.value),...(button.value==="hour"?{scope:"mcp:access"}:{}),oauth_query});if(!b.url)throw Error("No authorization redirect");location.assign(b.url);});
bind("child",async d=>{await call("/manage/children",d);status.textContent="Profile created";});
bind("invite-email",async (d,button)=>{button.disabled=true;try{if(button.value==="cancel"){const b=await call("/manage/email-invites/cancel",d);status.textContent=b.canceled?"Pending email invitations canceled.":"No pending invitations to cancel.";}else{await call("/manage/email-invites/send",d);status.textContent="Invitation sent. The recipient must verify their mailbox before joining.";}}finally{button.disabled=false;}});
bind("accept-email",async ({inviteId,code},button)=>{button.disabled=true;try{if(button.value==="request"){await call("/manage/email-invites/request-code",{inviteId});status.textContent="Verification code sent to the invited email address.";}else{await call("/manage/email-invites/accept",{inviteId,code});document.getElementById("accept-email").reset();status.textContent="Caregiver invitation accepted.";}}finally{button.disabled=false;}});
bind("invite",async ({childId,...d})=>{const b=await call("/manage/children/"+encodeURIComponent(childId)+"/invite",d);status.textContent="Share this code privately: "+b.code;});
bind("accept",async d=>{await call("/manage/accept",d);status.textContent="Invite accepted";});
bind("restore",async ({childId,confirmed})=>{await call("/manage/restore",{childId,confirmed:confirmed==="on"});status.textContent="Profile restored";});
bind("revoke",async ({childId,...d})=>{await call("/manage/children/"+encodeURIComponent(childId)+"/revoke",d);status.textContent="Access revoked";});
function showInviteReview(){
  if(!menu)return;
  const draft=new URLSearchParams(location.hash.slice(1));
  const emailInvite=draft.get("emailInvite");
  if(emailInvite){history.replaceState(null,"",location.pathname+location.search);if(!/^[a-f0-9-]{36}$/i.test(emailInvite)){status.textContent="Invalid email invitation link.";return;}showManageAction("accept-email",true);document.getElementById("accept-email").elements.inviteId.value=emailInvite;return;}
  if(!draft.has("inviteProfile")||(!draft.has("inviteAccount")&&!draft.has("inviteEmail")))return;
  history.replaceState(null,"",location.pathname+location.search);
  const child=draft.get("inviteProfile"),account=draft.get("inviteAccount"),email=draft.get("inviteEmail");
  if(!/^[a-f0-9-]{36}$/i.test(child)||!!account===!!email||(account&&account.length>128)||(email&&email.length>254)){pendingInvite=null;clearInviteDraft();status.textContent="Invalid invitation review link.";return;}
  pendingInvite={child,account,email};applyInviteDraft();
}
document.querySelector("#invite")?.addEventListener("input",()=>{document.querySelector("#invite-review").hidden=true;});
document.querySelector("#invite-email")?.addEventListener("input",()=>{document.querySelector("#email-invite-review").hidden=true;});
showInviteReview();
addEventListener("hashchange",()=>{showInviteReview();archiveLink();});
refresh().catch(e=>{status.textContent=e.message;});
`;
export default {async fetch(request: Request,env: Env){
  try {
    const url=new URL(request.url), origin=originOf(env), branded=brandedOrigins(env), path=url.pathname;
    if(url.origin!==origin && !branded.has(url.origin)) return json({error:"Unknown host"},404);
    if(path===styleRoute&&request.method==="GET")return shellStyle();
    if(path===navScriptRoute&&request.method==="GET")return navScript();
    if(request.method==="GET"&&(path==="/privacy"||path==="/terms")){
      const web=browserOrigin(env);
      if(url.origin!==web)return new Response(null,{status:302,headers:{"Cache-Control":"no-store",Location:web+path}});
      return policyPage(path==="/terms"?"terms":"privacy",web);
    }
    const resource=url.origin+"/mcp", web=browserOrigin(env);
    // Initialize at most one issuer per request, and only for paths that need it.
    const buildIssuer=()=>betterAuth(authOptions(env));
    let issuer:ReturnType<typeof buildIssuer>|undefined;
    const oauth=()=>issuer??=buildIssuer();
    if(url.origin===origin&&path==="/.well-known/webauthn"&&request.method==="GET"){
      return json({origins:web===origin?[]:[web]});
    }
    if(url.origin===origin&&path==="/.well-known/oauth-authorization-server/api/auth") return oauthProviderAuthServerMetadata(oauth())(request);
    if(path==="/.well-known/oauth-protected-resource/mcp"||path==="/.well-known/oauth-protected-resource"){
      return json({resource,authorization_servers:[origin+"/api/auth"],scopes_supported:connectionScopes,bearer_methods_supported:["header"]});
    }
    if(path==="/mcp"){
      if(request.headers.has("Origin")&&request.headers.get("Origin")!==url.origin) return json({error:"Origin denied"},403);
      if(request.method!=="POST") return new Response(null,{status:405,headers:{Allow:"POST"}});
      return await requireMcpAuth(oauth(),(req,claims)=>typeof claims.sub==="string"
        ?handlerFor(env,claims.sub,env.MCP_API_ORIGIN && url.origin===new URL(env.MCP_API_ORIGIN).origin && typeof claims.azp==="string"?claims.azp:"",web).fetch(req):json({error:"Unknown account"},401),{resource,requiredScopes:[scope],challengeScopes:connectionScopes})(request);
    }
    if(url.origin!==origin){
      // The existing login origin remains the WebAuthn relying party and OAuth issuer.
      // The new hostname is a distinct OAuth resource, not a token-forwarding alias.
      if(request.method==="GET"&&path==="/"){
        const primary=env.MCP_API_ORIGIN?new URL(env.MCP_API_ORIGIN).origin+"/mcp":resource;
        return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Wilhelmina</title><link rel="stylesheet" href="'+styleRoute+'"><body>'+navigation(undefined,web)+'<main class="account-page">'+heading("Private care, together","WILHELMINA","A shared care log for family and caregivers.")+'<section class="panel"><p><a href="'+web+'/dashboard">Open the dashboard</a> · <a href="'+web+'/log">Open the care log</a></p><p>MCP endpoint: <code>'+primary+'</code></p></section></main>'+footer(false,web)+'</body></html>',{headers:pageHeaders});
      }
      if(url.origin!==web){
        if(request.method==="GET"&&(path==="/sign-in"||path==="/manage")){
          return new Response(null,{status:302,headers:{"Cache-Control":"no-store",Location:web+path}});
        }
        return json({error:"Not found"},404);
      }
      // Host-only sessions on the branded web origin. OAuth stays on the original issuer.
      if(path==="/consent"||path==="/signup"||path==="/setup"||
        (path.startsWith("/api/auth/")&&!path.startsWith("/api/auth/passkey/")))
        return json({error:"Not found"},404);
    }
    const actionOrigin=url.origin;
    const buildBrowserAuth=()=>betterAuth({...commonAuthOptions(env,actionOrigin),plugins:[browserPasskey(env,actionOrigin)]});
    let browserAuth:ReturnType<typeof buildBrowserAuth>|undefined;
    const auth=()=>actionOrigin===origin?oauth():browserAuth??=buildBrowserAuth();
    const page=(title:string,body:string,manage=false)=>form(title,body,web,actionOrigin===origin?"":origin,manage);
    if(["/dashboard","/dashboard.css","/dashboard.js","/dashboard/profiles","/dashboard/data"].includes(path)){
      if(actionOrigin!==web)return json({error:"Use the branded dashboard"},404);
      return await dashboard(request,env.DB,async()=>{const session=await auth().api.getSession({headers:request.headers});return session?.user.id??null;});
    }
    if(path==="/log"||path.startsWith("/log/")){
      if(actionOrigin!==web)return json({error:"Use the branded care log"},404);
      return await careLog(request,env.DB,
        async()=>{const session=await auth().api.getSession({headers:request.headers});return session?.user.id??null;},
        ()=>auth().handler(new Request(actionOrigin+"/api/auth/sign-out",request)));
    }
    if(path==="/api/auth/sign-up/email") return json({error:"Use account setup"},404);
    if(path==="/api/auth/passkey/generate-register-options") return json({error:"Use a private account invitation"},404);
    if(path==="/passkey/enroll/options"&&request.method==="POST"){
      if(request.headers.get("Origin")!==actionOrigin) return json({error:"Origin denied"},403);
      const session=await auth().api.getSession({headers:request.headers});
      if(session) return json({error:"Open the link in a signed-out browser window"},409);
      const payload=await request.json<{code?:string}>();
      let account;
      try{account=await enrollment(env.DB).find(payload.code);}catch(e){
        if(e instanceof Error && "statusCode" in e && e.statusCode===403) return json({error:"This account invite is invalid or expired"},403);
        throw e;
      }
      const target=new URL(actionOrigin+"/api/auth/passkey/generate-register-options");
      target.searchParams.set("context",account.digest);
      const reply=await auth().handler(new Request(target,{headers:request.headers}));
      const headers=new Headers(reply.headers);
      headers.set("Cache-Control","no-store");
      return new Response(reply.body,{status:reply.status,headers});
    }
    if(path==="/api/auth/oauth2/register"&&request.method==="POST"){
      const allowed=permittedCallbacks(env);
      if(env.ALLOW_DCR!=="true"||!allowed.size) return json({error:"Client registration is closed"},403);
      let data;
      try{data=await request.clone().json<{redirect_uris?:unknown;post_logout_redirect_uris?:unknown;grant_types?:unknown;token_endpoint_auth_method?:unknown}>();}
      catch{return json({error:"Invalid client registration"},400);}
      const uris=data?.redirect_uris;
      if(!Array.isArray(uris)||uris.length<1||uris.length>3||uris.some(x=>typeof x!=="string"||!allowed.has(x))||data?.post_logout_redirect_uris!==undefined)
        return json({error:"invalid_redirect_uri",error_description:"Register only an approved exact callback."},400);
    }
    if(path.startsWith("/api/auth/")){
      if(!/^\/api\/auth\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/.test(path)) return json({error:"Not found"},404);
      if(path.startsWith("/api/auth/passkey/") && !["generate-authenticate-options","verify-authentication","verify-registration"].some(action=>path==="/api/auth/passkey/"+action)) return json({error:"Not found"},404);
      return await auth().handler(await renewableAuthorization(request,env,url));
    }
    if(request.method==="GET"){
      if(path==="/ui.js") return new Response(ui,{headers:{"Content-Type":"text/javascript; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
      if(path==="/"||path==="/sign-in") return page("Caregiver sign-in",htmlLogin+(env.SETUP_CODE&&actionOrigin===origin?passwordLogin:""));
      if(path==="/onboard") return page("Set up your caregiver passkey",htmlOnboard);
      if(path==="/setup"&&env.SETUP_CODE) return page("Private account setup",htmlSetup);
      if(path==="/consent"){
        const renewable=url.searchParams.get("scope")?.split(" ").includes("offline_access");
        return page("Connect an MCP client",'<p>Allow the client that started this request to use Mina tools. Private profiles stay private until you grant read access separately. Only allow a connection you just initiated.</p>'+(renewable?'<p>Stay connected lets this app renew access without another passkey prompt, using rotating credentials valid for up to 30 days each. Your caregiver permissions still apply.</p>':'')+'<form id="consent">'+(renewable?'<button value="yes">Allow and stay connected</button><button value="hour">Allow for one hour</button>':'<button value="yes">Allow</button>')+'<button value="no">Deny</button></form>');
      }
      if(path==="/manage"){
        const session=await auth().api.getSession({headers:request.headers});
        if(!session)return new Response(null,{status:302,headers:{"Cache-Control":"no-store",Location:"/sign-in?next=manage"}});
        return page("Manage caregiver access",htmlManage,true);
      }
    }
    if(request.method==="POST"&&request.headers.get("Origin")!==actionOrigin) return json({error:"Origin denied"},403);
    if(path==="/signup"&&request.method==="POST"){
      const {setupCode,email,password,name}=await request.json<{setupCode?:string,email?:string,password?:string,name?:string}>();
      if(!env.SETUP_CODE || env.SETUP_CODE.length<32 || setupCode!==env.SETUP_CODE) return json({error:"Invalid setup code"},403);
      return await auth().handler(new Request(origin+"/api/auth/sign-up/email",{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({email,password,name})}));
    }
    if(!path.startsWith("/manage/")) return json({error:"Not found"},404);
    const session=await auth().api.getSession({headers:request.headers});
    if(!session) return json({error:"Sign in first"},401);
    if(path==="/manage/sign-out"&&request.method==="POST")return await auth().handler(new Request(actionOrigin+"/api/auth/sign-out",request));
    const t=tracker(env.DB,session.user.id);
    if(request.method==="GET"&&path==="/manage/me") return json({accountId:session.user.id,children:await t.list(),archivedProfiles:await t.listArchived()});
    if(path==="/manage/data/export"&&request.method==="GET"){
      const site=request.headers.get("Sec-Fetch-Site");
      if(site&&site!=="same-origin"&&site!=="none")return json({error:"Open Manage to download an export"},403);
      const childId=url.searchParams.get("profile")??"";
      return await exportProfile(env.DB,session.user.id,{childId,from:url.searchParams.get("from")||undefined,through:url.searchParams.get("through")||undefined});
    }
    if(request.method!=="POST") return json({error:"Method not allowed"},405);
    if(path.startsWith("/manage/passkeys/")||path==="/manage/data/delete-reauth-options"||path==="/manage/data/delete-reauth"){
      return await backupPasskeys(request,env.DB,commonAuthOptions(env,actionOrigin),new URL(origin).hostname,session.user.id,session.session.id);
    }
    const payload=await request.json();
    if(path.startsWith("/manage/email-invites/")){
      const email=profileEmail(env,session.user.id,web);const action=path.slice("/manage/email-invites/".length);
      if(action==="send")return json(await email.send(payload),202);
      if(action==="cancel")return json(await email.cancel(payload));
      if(action==="request-code")return json(await email.requestCode(payload),202);
      if(action==="accept")return json(await email.accept(payload));
      return json({error:"Not found"},404);
    }
    if(path==="/manage/data/delete")return json(await deleteProfile(env.DB,session.user.id,session.session.id,payload));
    if(path==="/manage/enrollment") return json(await enrollment(env.DB).issue(session.user.id),201);
    if(path==="/manage/enrollment/email"){
      if(actionOrigin!==web||!payload||Object.keys(payload).length) return json({error:"Invalid invitation request"},400);
      return json(await emailInvite(env,session.user.id,web),202);
    }
    if(path==="/manage/children") return json(await t.create(payload),201);
    if(path==="/manage/restore")return json(await t.restore(payload));
    if(path==="/manage/accept") return json(await t.accept(payload));
    const match=path.match(/^\/manage\/children\/([\da-f-]{36})\/(invite|revoke)$/i);
    if(match) return json(await (match[2]==="invite"?t.invite(match[1],payload):t.revoke(match[1],payload)));
    return json({error:"Not found"},404);
  } catch(e){return errorReply(e);}
}};
