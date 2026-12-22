import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile,access} from "node:fs/promises";
import {createServer} from "node:net";
import {randomBytes,createHash} from "node:crypto";
import {build} from "esbuild";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {chromium} from "playwright-core";

const chrome=process.env.MINA_CHROME??(process.platform==="darwin"?"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome":chromium.executablePath());
const installed=await access(chrome).then(()=>true,()=>false);

test("Browser passkeys: private enrollment, separate sharing, and MCP consent",{
  skip:installed?false:"Set MINA_CHROME to a Chromium executable",timeout:60_000
},async()=>{
  const port=await new Promise((resolve,reject)=>{
    const server=createServer().once("error",reject).listen(0,"127.0.0.1",()=>{
      const {port}=server.address(); server.close(()=>resolve(port));
    });
  });
  const base="http://localhost:"+port;
  const setup=randomBytes(24).toString("hex");
  const {outputFiles}=await build({entryPoints:["src/index.ts"],bundle:true,format:"esm",platform:"neutral",mainFields:["module","main"],external:["node:*","cloudflare:*"],write:false});
  const mf=new Miniflare(convertV4MiniflareOptions({host:"localhost",port,modules:true,script:outputFiles[0].text,d1Databases:["DB"],compatibilityDate:"2026-12-17",compatibilityFlags:["nodejs_compat"],bindings:{BASE_URL:base,BETTER_AUTH_SECRET:randomBytes(32).toString("hex"),SETUP_CODE:setup,ALLOW_DCR:"true",ALLOWED_MCP_CALLBACKS:"https://client.example.test/callback"}}));
  let browser;
  try{
    const db=await mf.getD1Database("DB");
    for(const file of ["0001_auth.sql","0002_events.sql","0003_account_enrollment.sql","0004_email_enrollment.sql","0005_web_only_profiles.sql","0006_profile_mcp_read_access.sql","0007_archived_profiles.sql","0008_care_entry_photos.sql","0009_backup_passkey_proof.sql","0010_event_revisions.sql","0011_profile_deletion.sql","0012_shared_sleep_timers.sql","0013_sleep_timer_recovery.sql","0015_profile_email_invites.sql","0016_report_shares.sql","0017_single_use_report_links.sql","0018_pediatrician_contact.sql"]){
      const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
      for(const stmt of sql.trim().split(/;\s*(?=create |alter |$)/i).filter(x=>x.trim())) await db.prepare(stmt).run();
    }
    browser=await chromium.launch({executablePath:chrome,headless:true});
    const context=await browser.newContext();
    const owner=await browser.newContext();
    const p=(ctx,path,data)=>ctx.request.post(base+path,{headers:{origin:base},data});
    async function check(r,status){
      const body=await r.json();assert.equal(r.status(),status,JSON.stringify(body));return body;
    }
    await check(await p(owner,"/signup",{setupCode:setup,email:"owner@example.test",name:"Synthetic owner",password:randomBytes(18).toString("hex")}),200);
    await check(await p(owner,"/passkey/enroll/options",{code:"0".repeat(64)}),409);
    const {childId}=await check(await p(owner,"/manage/children",{label:"Synthetic profile",timezone:"America/Los_Angeles"}),201);
    await check(await p(context,"/manage/enrollment",{}),401);
    await check(await p(context,"/passkey/enroll/options",{code:"0".repeat(64)}),403);
    assert.equal((await context.request.get(base+"/api/auth/passkey/generate-register-options")).status(),404);

    const expired=await check(await p(owner,"/manage/enrollment",{}),201);
    await db.prepare("UPDATE account_enrollment SET expires_at=0 WHERE digest=?").bind(createHash("sha256").update(expired.code).digest("hex")).run();
    await check(await p(context,"/passkey/enroll/options",{code:expired.code}),403);
    const {code}=await check(await p(owner,"/manage/enrollment",{}),201);
    const page=await context.newPage();
    await page.route("https://client.example.test/**",route=>route.fulfill({body:"Synthetic MCP client callback"}));
    const cdp=await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator",{options:{protocol:"ctap2",transport:"internal",hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
    await page.goto(base+"/onboard#"+code);
    await page.getByRole("button",{name:"Create passkey"}).click();
    await page.waitForURL("**/manage",{timeout:12_000}).catch(async e=>{throw Error(await page.locator("#status").textContent()||e.message);});
    const account=await check(await context.request.get(base+"/manage/me"),200);
    assert.deepEqual(account.children,[]); // A forwarded enrollment link alone reveals no records.
    const blank=await browser.newContext();
    await check(await p(blank,"/passkey/enroll/options",{code}),403);
    await check(await p(context,"/manage/enrollment",{}),403);
    const invite=await check(await p(owner,"/manage/children/"+childId+"/invite",{accountId:account.accountId}),200);
    await check(await p(context,"/manage/accept",{code:invite.code}),200);

    const server=await check(await owner.request.get(base+"/.well-known/oauth-authorization-server/api/auth"),200);
    const redirect_uri="https://client.example.test/callback";
    await check(await p(blank,new URL(server.registration_endpoint).pathname,{
      client_name:"Synthetic unapproved client",redirect_uris:["https://unapproved.example.test/callback"],
      token_endpoint_auth_method:"none",grant_types:["authorization_code"],response_types:["code"],scope:"mcp:access"
    }),400);
    const client=await check(await p(blank,new URL(server.registration_endpoint).pathname,{
      client_name:"Synthetic browser-test client",redirect_uris:[redirect_uri],token_endpoint_auth_method:"none",
      grant_types:["authorization_code"],response_types:["code"],scope:"mcp:access"
    }),201);
    const verifier=randomBytes(32).toString("base64url");
    const parameters=new URLSearchParams({client_id:client.client_id,redirect_uri,response_type:"code",scope:"mcp:access",resource:base+"/mcp",code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256",state:"synthetic-state"});
    await context.clearCookies();
    await page.goto(server.authorization_endpoint+"?"+parameters);
    await page.getByRole("button",{name:"Sign in with a passkey"}).click();
    await page.waitForURL("**/consent?*",{timeout:12_000}).catch(async e=>{throw Error(await page.locator("#status").textContent()||e.message);});
    await page.getByRole("button",{name:"Allow",exact:true}).click();
    await page.waitForURL(redirect_uri+"?*");
    const callback=new URL(page.url());
    assert.equal(callback.searchParams.get("state"),"synthetic-state");
    const authCode=callback.searchParams.get("code");assert.ok(authCode);
    const token=await check(await blank.request.post(server.token_endpoint,{form:{grant_type:"authorization_code",client_id:client.client_id,redirect_uri,code:authCode,code_verifier:verifier,resource:base+"/mcp"}}),200);
    const request={jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"list_children",arguments:{}}};
    async function children(){
      const r=await blank.request.post(base+"/mcp",{data:request,headers:{accept:"application/json, text/event-stream","mcp-protocol-version":"2025-11-25",authorization:"Bearer "+token.access_token}});
      const body=await r.text();
      assert.equal(r.status(),200,body);
      const sse=body.split("\n").find(x=>x.startsWith("data: "));
      return JSON.parse(JSON.parse(sse?sse.slice(6):body).result.content[0].text);
    }
    assert.equal((await children())[0]?.id,childId);
    await check(await p(owner,"/manage/children/"+childId+"/revoke",{accountId:account.accountId}),200);
    assert.deepEqual(await children(),[]);
  }finally{try{await browser?.close();}finally{await mf.dispose();}}
});
