import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {build} from "esbuild";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {randomUUID,randomBytes,createHash} from "node:crypto";
const base="https://localhost:8787";
const branded="https://branded.example.test";
const api="https://api.branded.example.test";
const setup=randomBytes(24).toString("hex");
test("Cloudflare Worker: OAuth and MCP caregiver lifecycle",async()=>{
  const {outputFiles}=await build({entryPoints:["src/index.ts"],bundle:true,format:"esm",platform:"neutral",mainFields:["module","main"],external:["node:*","cloudflare:*"],write:false});
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:outputFiles[0].text,d1Databases:["DB"],compatibilityDate:"2026-12-17",compatibilityFlags:["nodejs_compat"],bindings:{BASE_URL:base,BETTER_AUTH_SECRET:randomBytes(32).toString("hex"),SETUP_CODE:setup,ALLOW_DCR:"true",MCP_PUBLIC_ORIGIN:branded,MCP_API_ORIGIN:api,ALLOWED_MCP_CALLBACKS:"https://client.example.test/callback"}}));
  try{
    const db=await mf.getD1Database("DB");
    for(const file of ["0001_auth.sql","0002_events.sql","0003_account_enrollment.sql","0004_email_enrollment.sql","0005_web_only_profiles.sql","0006_profile_mcp_read_access.sql"]){
      const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
      for(const stmt of sql.trim().split(/;\s*(?=create |alter |$)/i).filter(x=>x.trim())) await db.prepare(stmt).run();
    }
    const fetch=(path,init)=>mf.dispatchFetch(base+path,{redirect:"manual",...init});
    const post=(path,body,cookie,testIp)=>fetch(path,{method:"POST",headers:{"content-type":"application/json",origin:base,...(cookie?{cookie}:{}),...(testIp?{"x-forwarded-for":testIp}:{})},body:JSON.stringify(body)});
    const check=async(r,status)=>{const b=await r.json();assert.equal(r.status,status,JSON.stringify(b));return b;};
    async function signup(name){
      const body={setupCode:setup,name,email:name+"@example.test",password:randomBytes(18).toString("hex")};
      const testIp="192.0.2."+({owner:11,caregiver:12,outside:13}[name]);
      const r=await post("/signup",body);
      const cookie=r.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");
      const b=await check(r,200);
      assert.ok(cookie.includes("session_token"));
      return {id:b.user.id,cookie,body,testIp};
    }
    const [owner,caregiver,outsider]=await Promise.all(["owner","caregiver","outside"].map(signup));
    const {childId}=await check(await post("/manage/children",{label:"Synthetic baby",timezone:"America/Los_Angeles"},owner.cookie),201);
    const {code}=await check(await post("/manage/children/"+childId+"/invite",{accountId:caregiver.id},owner.cookie),200);
    await check(await post("/manage/accept",{code},outsider.cookie),403);
    await check(await post("/manage/accept",{code},caregiver.cookie),200);
    await check(await post("/manage/accept",{code},caregiver.cookie),403);
    await check(await post("/manage/children/"+childId+"/invite",{accountId:outsider.id},caregiver.cookie),403);
    const discovery=await check(await fetch("/.well-known/oauth-authorization-server/api/auth"),200);
    const protectedDoc=await check(await fetch("/.well-known/oauth-protected-resource/mcp"),200);
    const aliasDoc=await check(await mf.dispatchFetch(branded+"/.well-known/oauth-protected-resource/mcp"),200);
    assert.deepEqual(aliasDoc.authorization_servers,[discovery.issuer]);
    assert.equal(aliasDoc.resource,branded+"/mcp");
    const apiDoc=await check(await mf.dispatchFetch(api+"/.well-known/oauth-protected-resource/mcp"),200);
    assert.deepEqual(apiDoc.authorization_servers,[discovery.issuer]);
    assert.equal(apiDoc.resource,api+"/mcp");
    const home=await mf.dispatchFetch(branded+"/");
    assert.ok((await home.text()).includes("<code>"+api+"/mcp</code>"));
    assert.equal((await mf.dispatchFetch(branded+"/api/auth/oauth2/authorize")).status,404);
    assert.deepEqual(protectedDoc.authorization_servers,[discovery.issuer]);
    const register=new URL(discovery.registration_endpoint).pathname;
    const redirectUri="https://client.example.test/callback";
    const client=await check(await post(register,{client_name:"Synthetic test client",redirect_uris:[redirectUri],token_endpoint_auth_method:"none",grant_types:["authorization_code"],response_types:["code"],scope:"mcp:access"}),201);
    let testLoginIp=50;
    async function tokenFor(user,resource=base+"/mcp",selected=client){
      const verifier=randomBytes(32).toString("base64url");
      const challenge=createHash("sha256").update(verifier).digest("base64url");
      const params=new URLSearchParams({client_id:selected.client_id,response_type:"code",redirect_uri:redirectUri,scope:"mcp:access",resource,code_challenge:challenge,code_challenge_method:"S256",state:randomUUID()});
      const authorization=new URL(discovery.authorization_endpoint).pathname+"?"+params;
      const before=await fetch(authorization);
      assert.equal(before.status,302,await before.clone().text());
      const login=new URL(before.headers.get("location"),base);
      assert.equal(login.pathname,"/sign-in");
      const signedIn=await post("/api/auth/sign-in/email",{email:user.body.email,password:user.body.password,oauth_query:login.search.slice(1)},undefined,"192.0.2."+testLoginIp++);
      const loginBody=await check(signedIn,200);
      assert.ok(loginBody.url,JSON.stringify(loginBody));
      const updated=signedIn.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");
      const a=await fetch(authorization,{headers:{cookie:updated}});
      assert.equal(a.status,302,await a.clone().text());
      const consent=new URL(a.headers.get("location"),base);
      assert.equal(consent.pathname,"/consent");
      const c=await check(await post("/api/auth/oauth2/consent",{accept:true,oauth_query:consent.search.slice(1)},updated),200);
      const callback=new URL(c.url);
      assert.equal(callback.searchParams.get("state"),params.get("state"));
      const code=callback.searchParams.get("code");assert.ok(code,callback.href);
      const r=await fetch(new URL(discovery.token_endpoint).pathname,{method:"POST",body:new URLSearchParams({grant_type:"authorization_code",client_id:selected.client_id,redirect_uri:redirectUri,code,code_verifier:verifier,resource})});
      return (await check(r,200)).access_token;
    }
    const ownerToken=await tokenFor(owner), caregiverToken=await tokenFor(caregiver), outsiderToken=await tokenFor(outsider);
    async function rpc(token,method,params,target=base){
      return mf.dispatchFetch(target+"/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream","mcp-protocol-version":"2025-11-25",...(token?{authorization:"Bearer "+token}:{})},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
    }
    assert.equal((await rpc(null,"tools/list")).status,401);
    const aliasToken=await tokenFor(caregiver,branded+"/mcp");
    assert.equal((await rpc(caregiverToken,"tools/list",undefined,branded)).status,401);
    assert.equal((await rpc(aliasToken,"tools/list")).status,401);
    assert.equal((await rpc(aliasToken,"tools/list",undefined,branded)).status,200);
    assert.equal((await rpc(caregiverToken,"tools/list")).status,200);
    const apiToken=await tokenFor(caregiver,api+"/mcp");
    const ownerApiToken=await tokenFor(owner,api+"/mcp");
    const outsiderApiToken=await tokenFor(outsider,api+"/mcp");
    const otherClient=await check(await post(register,{client_name:"Other synthetic app",redirect_uris:[redirectUri],token_endpoint_auth_method:"none",grant_types:["authorization_code"],response_types:["code"],scope:"mcp:access"}),201);
    const otherOwnerApiToken=await tokenFor(owner,api+"/mcp",otherClient);
    assert.equal((await rpc(apiToken,"tools/list",undefined,api)).status,200);
    assert.equal((await rpc(apiToken,"tools/list",undefined,branded)).status,401);
    assert.equal((await rpc(aliasToken,"tools/list",undefined,api)).status,401);
    assert.equal((await rpc(apiToken,"tools/list")).status,401);
    async function tool(token,name,args,target=base){
      const r=await rpc(token,"tools/call",{name,arguments:args},target);
      const body=await r.text();
      assert.equal(r.status,200,body);
      return JSON.parse(body.startsWith("event:")||body.startsWith("data:")?body.split("\n").find(x=>x.startsWith("data: ")).slice(6):body).result;
    }
    const currentTools=await (await rpc(ownerApiToken,"tools/list",undefined,api)).text();
    for(const name of ["create_profile","invite_caregiver","accept_invite"]) assert.match(currentTools,new RegExp(name));
    assert.doesNotMatch(await (await rpc(ownerToken,"tools/list")).text(),/create_profile|invite_caregiver|accept_invite/);
    const created=await tool(ownerApiToken,"create_profile",{label:"Synthetic MCP-created profile",timezone:"America/Los_Angeles"},api);
    assert.notEqual(created.isError,true,JSON.stringify(created));
    const {childId:privateId,visibility}=JSON.parse(created.content[0].text);
    assert.equal(visibility,"web-only");
    const ownerManage=await check(await fetch("/manage/me",{headers:{cookie:owner.cookie}}),200);
    assert.ok(ownerManage.children.some(c=>c.id===privateId&&c.role==="owner"&&c.webOnly===1));
    const privateList=JSON.parse((await tool(ownerApiToken,"list_children",{},api)).content[0].text);
    assert.ok(!privateList.some(c=>c.id===privateId));
    const inviteArgs={childId:privateId,accountId:caregiver.id};
    assert.equal((await tool(apiToken,"invite_caregiver",inviteArgs,api)).isError,true);
    const draft=JSON.parse((await tool(ownerApiToken,"invite_caregiver",inviteArgs,api)).content[0].text);
    const review=new URL(draft.reviewUrl);
    assert.equal(review.origin,branded);
    assert.equal(review.pathname,"/manage");
    assert.equal(new URLSearchParams(review.hash.slice(1)).get("inviteAccount"),caregiver.id);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM invitation WHERE child_id=?").bind(privateId).first()).n,0);
    const {code:privateCode}=await check(await post("/manage/children/"+privateId+"/invite",{accountId:caregiver.id},owner.cookie),200);
    assert.equal((await tool(outsiderApiToken,"accept_invite",{code:privateCode},api)).isError,true);
    assert.equal(JSON.parse((await tool(apiToken,"accept_invite",{code:privateCode},api)).content[0].text).accepted,true);
    assert.equal((await tool(apiToken,"accept_invite",{code:privateCode},api)).isError,true);
    const caregiverManage=await check(await fetch("/manage/me",{headers:{cookie:caregiver.cookie}}),200);
    assert.ok(caregiverManage.children.some(c=>c.id===privateId&&c.role==="caregiver"&&c.webOnly===1));
    assert.ok(!JSON.parse((await tool(apiToken,"list_children",{},api)).content[0].text).some(c=>c.id===privateId));
    const list=await rpc(ownerToken,"tools/list");const listed=await list.text();assert.equal(list.status,200,listed);assert.match(listed,/query_events/);
    const time="2026-12-19T19:00:00Z";
    const ev={childId,idempotencyKey:randomUUID(),event:{kind:"feeding",occurredAt:time,details:{offeredMl:90,consumedMl:55,certainty:"measured"}}};
    const first=await tool(caregiverToken,"log_event",ev);
    assert.notEqual(first.isError,true,JSON.stringify(first));
    assert.deepEqual(await tool(caregiverToken,"log_event",ev),first);
    assert.equal((await tool(caregiverToken,"log_event",{...ev,event:{...ev.event,details:{...ev.event.details,consumedMl:60}}})).isError,true);
    const q={childId,from:"2026-12-19T08:00:00Z",to:"2026-12-20T08:00:00Z",kind:"feeding"};
    assert.equal((await tool(outsiderToken,"query_events",q)).isError,true);
    const report=JSON.parse((await tool(ownerToken,"query_events",q)).content[0].text);
    assert.equal(report.events.length,1);
    assert.equal(report.events[0].details.consumedMl,55);
    assert.equal(report.events[0].details.offeredMl,90);
    assert.equal(report.events[0].recordedBy,caregiver.id);
    for(const [kind,details] of [["diaper",{type:"both"}],["sleep",{endedAt:"2026-12-19T20:00:00Z"}],["weight",{value:3.5,unit:"kg"}],["observation",{note:"Synthetic observation"}]]){
      assert.notEqual((await tool(ownerToken,"log_event",{childId,idempotencyKey:randomUUID(),event:{kind,occurredAt:time,details}})).isError,true,kind);
    }
    const p=JSON.parse((await tool(ownerToken,"query_events",{...q,kind:undefined,limit:2})).content[0].text);
    assert.equal(p.events.length,2);
    assert.ok(p.nextCursor);
    assert.equal(JSON.parse((await tool(ownerToken,"query_events",{...q,kind:undefined,cursor:p.nextCursor})).content[0].text).events.length,3);
    const webPost=(path,data,cookie)=>mf.dispatchFetch(branded+path,{method:"POST",headers:{"content-type":"application/json",origin:branded,...(cookie?{cookie}:{})},body:JSON.stringify(data)});
    await check(await webPost("/log/query",q),401);
    await check(await webPost("/log/protect",{childId,confirmed:true},caregiver.cookie),403);
    await check(await webPost("/log/record",ev,owner.cookie),403);
    await check(await webPost("/log/protect",{childId,confirmed:true},owner.cookie),200);
    const nowTheProfiles=JSON.parse((await tool(ownerToken,"list_children",{})).content[0].text);
    assert.ok(!nowTheProfiles.some(c=>c.id===childId));
    assert.equal((await tool(caregiverToken,"query_events",q)).isError,true);
    assert.equal((await tool(ownerToken,"log_event",{...ev,idempotencyKey:randomUUID()})).isError,true);
    const webEv={...ev,idempotencyKey:randomUUID(),event:{...ev.event,details:{offeredMl:55,consumedMl:0,certainty:"measured"}}};
    const written=await check(await webPost("/log/record",webEv,caregiver.cookie),201);
    assert.ok(written.eventId);
    const webRead=await check(await webPost("/log/query",{...q,kind:undefined},owner.cookie),200);
    assert.equal(webRead.events.length,6);
    assert.ok(webRead.events.some(v=>v.id===written.eventId&&v.details.consumedMl===0));
    await check(await webPost("/log/query",q,outsider.cookie),403);
    const optIn={childId,clientId:client.client_id,enabled:true,confirmed:true};
    assert.equal((await tool(ownerApiToken,"query_events",q,api)).isError,true);
    await check(await webPost("/log/mcp-access",optIn,caregiver.cookie),403);
    await check(await webPost("/log/mcp-access",{...optIn,confirmed:undefined},owner.cookie),400);
    assert.ok((await check(await webPost("/log/connections",{childId},owner.cookie),200)).connections.some(c=>c.id===client.client_id&&!c.enabled));
    await check(await webPost("/log/mcp-access",optIn,owner.cookie),200);
    assert.ok((await check(await webPost("/log/connections",{childId},owner.cookie),200)).connections.some(c=>c.id===client.client_id&&c.enabled));
    const opted=await tool(ownerApiToken,"query_events",{...q,kind:undefined},api);
    assert.notEqual(opted.isError,true,JSON.stringify(opted));
    assert.equal(JSON.parse(opted.content[0].text).events.length,5);
    assert.ok(JSON.parse((await tool(ownerApiToken,"list_children",{},api)).content[0].text).some(c=>c.id===childId));
    assert.equal((await tool(ownerApiToken,"log_event",webEv,api)).isError,true);
    assert.equal((await tool(ownerToken,"query_events",q)).isError,true);
    assert.equal((await tool(apiToken,"query_events",q,api)).isError,true);
    assert.equal((await tool(otherOwnerApiToken,"query_events",q,api)).isError,true);
    // Take a logical care-entry checkpoint while both grants exist.
    // This disposable D1 database never exports auth or access state.
    const fullQuery={...q,kind:undefined};
    const checkpoint=(await db.prepare("SELECT * FROM event WHERE child_id=? ORDER BY id").bind(childId).all()).results;
    const expectedTimeline=await check(await webPost("/log/query",fullQuery,owner.cookie),200);
    await check(await webPost("/log/mcp-access",{...optIn,enabled:false},owner.cookie),200);
    assert.equal((await tool(ownerApiToken,"query_events",q,api)).isError,true);
    await check(await webPost("/log/query",q,owner.cookie),200);
    await check(await post("/manage/children/"+childId+"/revoke",{accountId:caregiver.id},owner.cookie),200);
    assert.equal((await tool(caregiverToken,"query_events",q)).isError,true);
    assert.equal((await tool(caregiverToken,"log_event",ev)).isError,true);
    await check(await webPost("/log/query",q,caregiver.cookie),403);
    await check(await webPost("/log/record",webEv,caregiver.cookie),403);

    // Simulate an accidental missing care entry, not an intended deletion.
    // Recover only its data into the current schema. No older membership,
    // invitation, OAuth consent, session or MCP grant tables are imported.
    await db.prepare("DELETE FROM event WHERE child_id=? AND id=?").bind(childId,written.eventId).run();
    const afterLoss=await check(await webPost("/log/query",fullQuery,owner.cookie),200);
    assert.ok(!afterLoss.events.some(e=>e.id===written.eventId));
    const recovered=checkpoint.find(e=>e.id===written.eventId);
    assert.ok(recovered);
    const restore=()=>db.prepare("INSERT INTO event (id,child_id,actor_id,kind,occurred_at,recorded_at,key,details) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING")
      .bind(recovered.id,recovered.child_id,recovered.actor_id,recovered.kind,recovered.occurred_at,recovered.recorded_at,recovered.key,recovered.details).run();
    assert.equal((await restore()).meta.changes,1);
    assert.equal((await restore()).meta.changes,0);
    assert.deepEqual(await check(await webPost("/log/query",fullQuery,owner.cookie),200),expectedTimeline);
    await check(await webPost("/log/query",fullQuery,caregiver.cookie),403);
    assert.equal((await tool(ownerApiToken,"query_events",fullQuery,api)).isError,true);
    assert.ok(!JSON.parse((await tool(ownerApiToken,"list_children",{},api)).content[0].text).some(c=>c.id===childId));
  } finally{await mf.dispose();}
});
