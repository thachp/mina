import {test} from "node:test";
import assert from "node:assert/strict";
import {access,mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {createHash,createPublicKey,randomBytes,randomUUID} from "node:crypto";
import {createServer} from "node:https";
import {build} from "esbuild";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {chromium} from "playwright-core";
import {unzipSync,strFromU8} from "fflate";

const chrome=process.env.MINA_CHROME??(process.platform==="darwin"?"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome":chromium.executablePath());
const installed=await access(chrome).then(()=>true,()=>false);

test("Branded browser onboarding keeps the same passkey at the original issuer",{
  skip:installed?false:"Set MINA_CHROME to a Chromium executable",timeout:60_000
},async()=>{
  const canonical="https://auth.mina.test",branded="https://wilhelmina.test",setup=randomBytes(24).toString("hex");
  const scratch=await mkdtemp(join(tmpdir(),"mina-ror-test-"));
  let browser,server,mf;
  try{
    const key=join(scratch,"key.pem"),cert=join(scratch,"cert.pem");
    execFileSync("openssl",["req","-x509","-nodes","-newkey","rsa:2048","-days","1","-keyout",key,"-out",cert,
      "-subj","/CN=auth.mina.test","-addext","subjectAltName=DNS:auth.mina.test,DNS:wilhelmina.test"],{stdio:"ignore"});
    const certBytes=await readFile(cert);
    // Only trust this specific disposable development certificate in a new, isolated browser instance.
    const spki=createHash("sha256").update(createPublicKey(certBytes).export({type:"spki",format:"der"})).digest("base64");
    const {outputFiles}=await build({entryPoints:["src/index.ts"],bundle:true,format:"esm",platform:"neutral",mainFields:["module","main"],external:["node:*","cloudflare:*"],write:false});
    mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:outputFiles[0].text,d1Databases:["DB"],compatibilityDate:"2026-12-17",compatibilityFlags:["nodejs_compat"],bindings:{
      BASE_URL:canonical,MCP_PUBLIC_ORIGIN:branded,BETTER_AUTH_SECRET:randomBytes(32).toString("hex"),SETUP_CODE:setup
    }}));
    const db=await mf.getD1Database("DB");
    for(const file of ["0001_auth.sql","0002_events.sql","0003_account_enrollment.sql","0004_email_enrollment.sql","0005_web_only_profiles.sql","0006_profile_mcp_read_access.sql","0007_archived_profiles.sql","0008_care_entry_photos.sql","0009_backup_passkey_proof.sql","0010_event_revisions.sql","0011_profile_deletion.sql","0012_shared_sleep_timers.sql","0013_sleep_timer_recovery.sql","0015_profile_email_invites.sql"]){
      const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
      for(const stmt of sql.trim().split(/;\s*(?=create |alter |$)/i).filter(x=>x.trim())) await db.prepare(stmt).run();
    }
    let relatedRequests=0;
    server=createServer({key:await readFile(key),cert:certBytes},async(req,res)=>{
      try{
        if(!["auth.mina.test","wilhelmina.test"].includes(req.headers.host))throw Error("Synthetic host not allowed");
        const input=new URL(req.url,"https://"+req.headers.host);
        if(input.origin===canonical&&input.pathname==="/.well-known/webauthn")relatedRequests++;
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const response=await mf.dispatchFetch(input.href,{method:req.method,headers:req.headers,redirect:"manual",
          ...(!["GET","HEAD"].includes(req.method)?{body:Buffer.concat(chunks)}:{})});
        for(const [k,v] of response.headers)if(!["set-cookie","content-encoding","content-length","transfer-encoding"].includes(k))res.setHeader(k,v);
        const cookies=response.headers.getSetCookie(); if(cookies.length)res.setHeader("Set-Cookie",cookies);
        res.statusCode=response.status;res.end(Buffer.from(await response.arrayBuffer()));
      }catch{res.statusCode=500;res.end("Synthetic HTTPS harness error");}
    });
    await new Promise((resolve,reject)=>server.once("error",reject).listen(0,"127.0.0.1",resolve));
    const port=server.address().port;
    const direct=(path,body,cookie)=>mf.dispatchFetch(canonical+path,{method:"POST",headers:{origin:canonical,"content-type":"application/json",...(cookie?{cookie}:{})},body:JSON.stringify(body)});
    const owner=await direct("/signup",{setupCode:setup,email:"ror-owner@example.test",name:"Synthetic owner",password:randomBytes(18).toString("hex")});
    assert.equal(owner.status,200);
    const cookie=owner.headers.getSetCookie().map(s=>s.split(";")[0]).join("; ");
    assert.equal((await direct("/manage/children",{label:"Synthetic profile",timezone:"America/Los_Angeles"},cookie)).status,201);
    const invite=await direct("/manage/enrollment",{},cookie);assert.equal(invite.status,201);
    const {code}=await invite.json();

    browser=await chromium.launch({executablePath:chrome,headless:true,args:[
      "--no-proxy-server",
      "--host-resolver-rules=MAP auth.mina.test 127.0.0.1:"+port+", MAP wilhelmina.test 127.0.0.1:"+port,
      "--ignore-certificate-errors-spki-list="+spki
    ]});
    const context=await browser.newContext();
    await context.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.__testCopied=text;}}}));
    const page=await context.newPage();
    const cdp=await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const original=(await cdp.send("WebAuthn.addVirtualAuthenticator",{options:{protocol:"ctap2",transport:"internal",hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}})).authenticatorId;
    await page.goto(branded+"/onboard#"+code);
    await page.getByRole("button",{name:"Create passkey"}).click();
    await page.waitForURL(branded+"/manage",{timeout:12_000}).catch(async e=>{throw Error(await page.locator("#status").textContent()||e.message);});
    await page.waitForFunction(()=>document.querySelector("#account-id").textContent!=="Loading…");
    const account=await page.locator("#account-id").textContent();
    await page.locator("#copy-account").click();
    assert.equal(await page.evaluate(()=>window.__testCopied),account);
    assert.ok(relatedRequests>0,"Expected browser validation of the relying party's related-origin document");

    async function action(name,target=page){
      if(await target.locator("#manage-dialog").getAttribute("open")!==null)await target.getByRole("button",{name:"Close dialog"}).click();
      await target.locator("#account-menu summary").click();
      await target.locator("#account-menu").getByRole("link",{name,exact:true}).click();
    }
    assert.equal(await page.locator("[data-manage-panel]:visible").count(),0);
    assert.equal(await page.locator("#manage-actions").count(),0);
    assert.equal(await page.getByRole("navigation",{name:"Main"}).getByRole("link").count(),2);
    await page.locator("#account-menu summary").focus();await page.keyboard.press("Enter");
    assert.ok(await page.getByRole("navigation",{name:"Account"}).getByRole("link",{name:"Manage"}).isVisible());
    if(process.env.MINA_DASHBOARD_SCREENSHOT)await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-avatar-desktop.png"});
    await page.keyboard.press("Escape");assert.equal(await page.locator("#account-menu").getAttribute("open"),null);
    if(process.env.MINA_DASHBOARD_SCREENSHOT){
      await page.locator("#account-menu summary").click();
      await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-actions-open.png"});
      await page.keyboard.press("Escape");
    }
    await action("New profile");
    assert.ok(await page.getByRole("dialog",{name:"New profile"}).isVisible());
    await page.keyboard.press("Tab");
    assert.ok(await page.evaluate(()=>document.activeElement.closest("#manage-dialog")!==null));
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#manage-dialog").getAttribute("open"),null);
    assert.ok(await page.evaluate(()=>document.activeElement===document.querySelector("#account-menu summary")));
    await action("New profile");
    if(process.env.MINA_DASHBOARD_SCREENSHOT)await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-modal-desktop.png"});
    assert.equal(await page.locator("[data-manage-panel]:visible").count(),1);
    await page.getByLabel("Profile label").fill("Synthetic branded profile");
    await page.getByRole("button",{name:"Create profile"}).click();
    await page.getByText("Profile created",{exact:true}).waitFor({timeout:3000});
    await page.getByRole("button",{name:"Close dialog"}).click();
    await page.getByRole("list",{name:"Your profiles"}).getByText("Synthetic branded profile",{exact:true}).waitFor({timeout:3000});
    const expectedProfile=await page.locator(".profile-id").textContent();
    assert.match(expectedProfile,/^[a-f0-9-]{36}$/i);
    await page.getByRole("button",{name:"Copy profile ID for Synthetic branded profile"}).click();
    assert.equal(await page.evaluate(()=>window.__testCopied),expectedProfile);
    assert.equal(await page.locator(".role-badge").textContent(),"Owner");
    if(process.env.MINA_DASHBOARD_SCREENSHOT)await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-manage-desktop.png"});
    await action("Invite caregiver by email");
    assert.ok(await page.getByRole("dialog",{name:"Invite caregiver by email"}).isVisible());
    await page.locator('#invite-email select[name=childId]').selectOption(expectedProfile);
    await page.getByLabel("Caregiver email").fill("synthetic@example.test");
    assert.equal(await page.locator('#invite').count(),0);
    assert.equal(await page.locator('#accept').count(),0);
    assert.equal(await page.locator('#accept-email').count(),0);
    await action("Invite someone to Mina");
    assert.equal(await page.locator("[data-manage-panel]:visible").count(),1);
    await page.getByRole("button",{name:"Create private account link"}).click();
    const href=await page.locator("#status a").getAttribute("href",{timeout:3000});
    assert.equal(new URL(href).origin,branded);
    assert.match(new URL(href).hash,/^#[a-f0-9]{64}$/);

    await page.goto(branded+"/manage#inviteProfile="+expectedProfile+"&inviteEmail=synthetic%40example.test");
    await page.getByRole("dialog",{name:"Invite caregiver by email"}).waitFor({timeout:3500});
    assert.equal(await page.locator("#invite-email input[name=email]").inputValue(),"synthetic@example.test");
    assert.equal(await page.locator("#invite-email select[name=childId]").inputValue(),expectedProfile);
    assert.equal(new URL(page.url()).hash,"");
    await page.goto(branded+"/manage#inviteProfile=1f63bbdd-c4fa-4ef4-8e43-49379c33cc89&inviteEmail=synthetic%40example.test");
    await page.getByText("This invitation review is for a profile you do not own",{exact:false}).waitFor({timeout:3500});
    assert.equal(await page.locator("#invite-email").isVisible(),false);
    await db.prepare("INSERT INTO event(id,child_id,actor_id,kind,occurred_at,recorded_at,key,details) VALUES(?,?,?,?,?,?,?,?)")
      .bind(randomUUID(),expectedProfile,account,"observation",new Date().toISOString(),new Date().toISOString(),randomUUID(),JSON.stringify({note:"Synthetic MCP observation"})).run();
    await page.goto(branded+"/log");
    await page.getByRole("heading",{name:"Care log",exact:true}).waitFor({timeout:3500});
    await page.getByText("MCP access is currently enabled.",{exact:false}).waitFor({timeout:3500});
    await page.getByText("Observation: Synthetic MCP observation",{exact:true}).waitFor({timeout:3500});
    assert.equal(await page.getByRole("heading",{name:"Log an event"}).isVisible(),false);
    assert.equal(await page.getByText("Edit entry",{exact:true}).count(),0);
    assert.equal(await page.getByText("Attach photo",{exact:true}).count(),0);
    await page.getByText("Change profile privacy",{exact:true}).click();
    await page.getByLabel("I understand this turns off MCP access to this profile.",{exact:false}).check();
    await page.getByRole("button",{name:"Make this profile web-only"}).click();
    assert.equal(await page.locator("#care-units").inputValue(),"us");
    await page.getByLabel("Drank (fl oz, optional)",{exact:true}).waitFor({timeout:3500});
    await page.locator("#care-units").selectOption("metric");
    await page.getByLabel("Offered (mL, optional)",{exact:true}).fill("90");
    await page.getByLabel("Drank (mL, optional)",{exact:true}).fill("0");
    await page.getByRole("button",{name:"Save event"}).click();
    await page.getByText("Feeding: 0 mL drank; 90 mL offered",{exact:true}).waitFor({timeout:3500});
    const feedingWithPhoto=page.locator("#events li").filter({hasText:"Feeding: 0 mL drank; 90 mL offered"});
    await feedingWithPhoto.getByLabel("Choose photo").setInputFiles(new URL("./fixtures/synthetic-photo.jpg",import.meta.url).pathname);
    await feedingWithPhoto.getByRole("button",{name:"Attach photo"}).click();
    await page.getByText("Photo attached.",{exact:true}).waitFor({timeout:3500});
    await page.waitForFunction(()=>document.querySelector("img.entry-photo")?.naturalWidth>0);
    await page.getByLabel("Drank (mL, optional)",{exact:true}).fill("90");
    await page.getByRole("button",{name:"Save event"}).click();
    await page.getByText("Feeding: 90 mL drank",{exact:true}).waitFor({timeout:3500});
    await page.locator("#kind").selectOption("weight",{timeout:3500});
    await page.locator("#weight input[name=value]").fill("3.2",{timeout:3500});
    await page.locator("#weight select[name=unit]").selectOption("kg",{timeout:3500});
    await page.getByRole("button",{name:"Save event"}).click();
    await page.getByText("Weight: 3.2 kg",{exact:true}).waitFor({timeout:3500});
    await page.locator("#kind").selectOption("length");
    await page.getByLabel("Length (cm)",{exact:true}).fill("50.8");
    await page.getByLabel("Measured at",{exact:true}).selectOption("clinic");
    await page.getByRole("button",{name:"Save event"}).click();
    await page.getByText("Length: 50.8 cm · Clinic",{exact:true}).waitFor({timeout:3500});
    assert.equal(await page.locator('nav [aria-current="page"]').textContent(),"Care log");
    if(process.env.MINA_DASHBOARD_SCREENSHOT){
      await page.setViewportSize({width:390,height:844});
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-log-mobile.png"});
    }
    const activeProfile=await page.locator("#profile").inputValue();
    await page.getByText("Create a separate web-only profile",{exact:true}).click();
    await page.locator("#new-profile input[name=label]").fill("Another test profile");
    await page.getByRole("button",{name:"Create private profile"}).click();
    await page.getByText("Private profile created.",{exact:true}).waitFor({timeout:3500});
    assert.notEqual(await page.locator("#profile").inputValue(),activeProfile);
    await page.locator("#profile").selectOption(activeProfile);
    await page.getByText("Weight: 3.2 kg",{exact:true}).waitFor({timeout:3500});
    const actorId=account,fixtureNow=Date.now();
    const seed=async(kind,details)=>db.prepare("INSERT INTO event(id,child_id,actor_id,kind,occurred_at,recorded_at,key,details) VALUES(?,?,?,?,?,?,?,?)")
      .bind(randomUUID(),activeProfile,actorId,kind,new Date(fixtureNow-3600_000).toISOString(),new Date(fixtureNow).toISOString(),randomUUID(),JSON.stringify(details)).run();
    await seed("diaper",{type:"both"});
    await seed("sleep",{endedAt:new Date(fixtureNow-1800_000).toISOString(),endEstimated:true});
    await page.locator("#care-units").selectOption("us");
    await page.locator("header").getByRole("link",{name:"Dashboard"}).click();
    await page.getByRole("heading",{name:"Care dashboard"}).waitFor({timeout:3500});
    await page.getByRole("heading",{name:"Milk drank today"}).waitFor({timeout:3500});
    assert.equal(await page.locator("#profile").inputValue(),activeProfile);
    assert.equal(await page.locator("#unit").inputValue(),"us");
    assert.match(await page.locator(".card").first().textContent(),/3.04 fl oz.*2 feedings/);
    assert.match(await page.locator("#zone").textContent(),/America\//);
    const chart=page.locator("#chart-plot");
    assert.match(await chart.locator("desc").textContent(),/Measured 3.04, Estimated 0 fl oz/);
    await page.getByRole("button",{name:"Diapers",exact:true}).click();
    assert.match(await chart.locator("desc").textContent(),/Wet 1, Soiled 1 changes/);
    await page.getByRole("button",{name:"Sleep",exact:true}).click();
    assert.match(await chart.locator("desc").textContent(),/Recorded 0, Estimated 30 min/);
    await page.getByRole("button",{name:"Weight",exact:true}).click();
    assert.match(await chart.locator("desc").textContent(),/7.05 lb/);
    assert.match(await page.locator(".card").last().textContent(),/7.05 lb/);
    await page.getByLabel("Units").selectOption("metric");
    assert.match(await page.locator(".card").first().textContent(),/90 mL/);
    assert.match(await page.locator(".card").last().textContent(),/3.2 kg/);
    assert.match(await chart.locator("desc").textContent(),/3.2 kg/);
    await page.getByRole("button",{name:"Length",exact:true}).click();
    assert.match(await chart.locator("desc").textContent(),/50.8 cm, Clinic/);
    await page.getByLabel("Units").selectOption("us");
    assert.match(await chart.locator("desc").textContent(),/20 in, Clinic/);
    await page.getByLabel("Units").selectOption("us");
    await page.getByRole("button",{name:"Milk",exact:true}).click();
    assert.equal(await page.locator('nav [aria-current="page"]').textContent(),"Dashboard");
    if(process.env.MINA_DASHBOARD_SCREENSHOT){
      await page.setViewportSize({width:1280,height:1000});
      await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-desktop.png",fullPage:false});
    }
    await page.setViewportSize({width:390,height:844});
    if(process.env.MINA_DASHBOARD_SCREENSHOT)await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-mobile.png",fullPage:false});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.locator("header").getByRole("link",{name:"Care log"}).click();
    await page.getByText("Weight: 7.05 lb",{exact:true}).waitFor({timeout:3500});
    assert.equal(await page.locator("#profile").inputValue(),activeProfile);
    assert.equal(await page.locator("#care-units").inputValue(),"us");
    await page.locator("#kind").selectOption("feeding");
    await page.getByLabel("Drank (fl oz, optional)",{exact:true}).fill("3");
    await page.locator("#care-units").selectOption("metric");
    assert.equal(await page.locator("input[name=consumedMl]").inputValue(),"88.720589");
    await page.locator("#care-units").selectOption("us");
    assert.equal(await page.locator("input[name=consumedMl]").inputValue(),"3");
    await page.getByRole("button",{name:"Save event"}).click();
    await page.getByText("Feeding: 3 fl oz drank",{exact:true}).waitFor({timeout:3500});
    const stored=await db.prepare("SELECT json_extract(details,'$.consumedMl') AS amount FROM event WHERE child_id=? AND kind='feeding' AND ABS(json_extract(details,'$.consumedMl')-88.720589)<0.000001").bind(activeProfile).first();
    assert.equal(stored.amount,88.720589);
    const entry=page.locator("#events li").filter({hasText:"Feeding: 3 fl oz drank"});
    await entry.getByText("Edit entry",{exact:true}).click();
    await entry.getByLabel("Drank (fl oz)",{exact:true}).fill("2.5");
    await entry.getByRole("button",{name:"Save correction"}).click();
    await page.getByText("Correction saved.",{exact:true}).waitFor({timeout:3500});
    await page.getByText("Feeding: 2.5 fl oz drank",{exact:true}).waitFor({timeout:3500});
    await page.locator("footer").getByRole("link",{name:"Terms"}).waitFor({timeout:3500});
    assert.match(await page.locator("footer").textContent(),/© 2026 Wilhelmina/);
    await db.prepare("UPDATE child SET archived_at=? WHERE label=?").bind(new Date().toISOString(),"Synthetic branded profile").run();
    await page.goto(branded+"/manage#archived-profiles");
    await page.getByRole("heading",{name:"Archived profiles"}).waitFor({timeout:3500});
    assert.equal((await page.locator('nav [aria-current="page"]').textContent()).trim(),"Manage");
    assert.equal(await page.getByRole("navigation",{name:"Main"}).getByRole("link").count(),2);
    if(process.env.MINA_DASHBOARD_SCREENSHOT){
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-modal-mobile.png"});
      await page.getByRole("button",{name:"Close dialog"}).click();
      await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-manage-mobile.png"});
      await page.locator("#account-menu summary").click();
      await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-avatar-mobile.png"});
      await page.keyboard.press("Escape");
      await page.locator("#account-menu summary").click();
      await page.screenshot({path:process.env.MINA_DASHBOARD_SCREENSHOT+"-actions-mobile.png"});
      await page.keyboard.press("Escape");
      await action("Archived profiles");
      await page.locator("#archived-choice").selectOption({label:"Synthetic branded profile"});
    }
    await page.getByLabel("Restore access to this profile").check();
    await page.getByRole("button",{name:"Restore profile"}).click();
    await page.getByText("Profile restored",{exact:true}).waitFor({timeout:3500});
    await page.locator("#account-menu summary").click();
    await page.waitForFunction(()=>document.querySelector('[data-manage-action="archive"]').getAttribute("aria-disabled")==="true");
    assert.ok(await page.getByRole("link",{name:"Archived profiles",exact:true}).isDisabled());
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#account-menu").getAttribute("open"),null);
    await page.goto(branded+"/log");
    await page.getByText("Feeding: 0 fl oz drank; 3.04 fl oz offered",{exact:true}).waitFor({timeout:3500});
    assert.equal(await page.getByRole("button",{name:"Sign out"}).count(),0);
    await page.locator("#account-menu summary").click();
    await page.getByRole("button",{name:"Sign out"}).click();
    await page.waitForURL(branded+"/sign-in",{timeout:4000});
    await page.goto(branded+"/log");
    await page.waitForURL(branded+"/sign-in#log",{timeout:4000});
    await page.getByRole("button",{name:"Sign in with a passkey"}).click();
    await page.waitForURL(branded+"/log",{timeout:5000});
    assert.equal(await page.getByRole("button",{name:"Sign out"}).count(),0);
    await page.locator("#account-menu summary").click();
    await page.getByRole("button",{name:"Sign out"}).click();
    await page.waitForURL(branded+"/sign-in",{timeout:4000});
    await page.goto(branded+"/");
    await page.waitForURL(branded+"/sign-in#dashboard",{timeout:5000});
    await page.getByRole("button",{name:"Sign in with a passkey"}).click();
    await page.waitForURL(branded+"/dashboard",{timeout:5000});
    await page.getByRole("heading",{name:"Care dashboard",exact:true}).waitFor({timeout:3500});
    await page.getByRole("heading",{name:"Caregiver handoff"}).waitFor({timeout:3500});
    assert.ok(await page.locator("#handoff-items").getByText("Last feeding",{exact:true}).isVisible());
    await page.goto(branded+"/");await page.waitForURL(branded+"/dashboard",{timeout:3500});
    await page.locator("#account-menu summary").click();
    await page.locator("#account-menu").getByRole("link",{name:"New profile",exact:true}).click();
    await page.getByRole("dialog",{name:"New profile"}).waitFor({timeout:3500});
    await page.keyboard.press("Escape");
    await page.goto(branded+"/log");
    assert.equal(await page.getByRole("button",{name:"Sign out"}).count(),0);
    await page.locator("#account-menu summary").click();
    await page.getByRole("button",{name:"Sign out"}).click();
    await page.waitForURL(branded+"/sign-in",{timeout:4000});

    const syntheticEmailInvite="1f63bbdd-c4fa-4ef4-8e43-49379c33cc90";
    await page.goto(branded+"/invite#emailInvite="+syntheticEmailInvite);
    await page.waitForURL(u=>u.pathname==="/sign-in");
    await page.getByRole("button",{name:"Sign in with a passkey"}).click();
    await page.waitForURL(branded+"/invite",{timeout:5000});
    await page.getByRole("button",{name:"Send secure acceptance link"}).waitFor({timeout:5000});
    assert.equal(await page.getByRole("button",{name:"Accept invitation",exact:true}).count(),0);
    await page.goto(branded+"/invite#emailInvite="+syntheticEmailInvite+"&verify=123456abcdef");
    // Reusing the same tab must show the confirmation without accepting or sending.
    await page.getByRole("button",{name:"Accept invitation",exact:true}).waitFor({timeout:5000});
    assert.equal(await page.getByRole("button",{name:"Send secure acceptance link"}).count(),0);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM profile_email_invite").first()).n,0);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM profile_email_attempt").first()).n,0);
    await page.goto(branded+"/log");
    await page.locator("#account-menu summary").click();
    await page.getByRole("button",{name:"Sign out"}).click();
    await page.waitForURL(branded+"/sign-in",{timeout:4000});
    await page.goto(branded+"/manage#inviteProfile="+expectedProfile+"&inviteEmail=synthetic%40example.test");
    await page.waitForURL(u=>u.pathname==="/sign-in");
    await page.getByRole("button",{name:"Sign in with a passkey"}).click();
    await page.locator("#email-invite-review").waitFor({timeout:5000});

    await page.goto(canonical+"/sign-in");
    await page.getByRole("button",{name:"Sign in with a passkey"}).click();
    await page.waitForURL(canonical+"/manage",{timeout:12_000}).catch(async e=>{throw Error(await page.locator("#status").textContent()||e.message);});
    await page.waitForFunction(()=>document.querySelector("#account-id").textContent!=="Loading…");
    assert.equal(await page.locator("#account-id").textContent(),account);
    await page.goto(branded+"/manage");
    assert.equal(await page.getByRole("heading",{name:"Email an account invitation"}).count(),0);
    assert.equal(await page.getByRole("button",{name:"Create private account link"}).count(),0);
    await page.locator('[data-manage-shortcut="enrollment"]').click();
    assert.equal(await page.getByRole("button",{name:"Create private account link"}).count(),1);
    const postFromBrowser=(path,data)=>page.evaluate(async ({path,data})=>
      (await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)})).status,{path,data});
    assert.equal(await postFromBrowser("/manage/passkeys/register-options",{}),403);
    await page.getByRole("button",{name:"Close dialog"}).click();
    await page.locator('[data-manage-shortcut="backup"]').click();
    await page.getByRole("button",{name:"Confirm current passkey"}).click();
    await page.getByText("Confirmed. Now choose your spare device or security key.",{exact:true}).waitFor({timeout:5500}).catch(async e=>{throw Error(await page.locator("#backup-status").textContent()||e.message);});
    await cdp.send("WebAuthn.removeVirtualAuthenticator",{authenticatorId:original});
    const options={protocol:"ctap2",transport:"usb",hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true};
    const backup=(await cdp.send("WebAuthn.addVirtualAuthenticator",{options})).authenticatorId;
    await page.getByRole("button",{name:"Add backup passkey"}).click();
    await page.getByText("Backup passkey added.",{exact:false}).waitFor({timeout:5500}).catch(async e=>{throw Error(await page.locator("#backup-status").textContent()||e.message);});
    assert.equal(await postFromBrowser("/manage/passkeys/register-options",{}),403,"The approval is single-use");
    const newKeys=(await cdp.send("WebAuthn.getCredentials",{authenticatorId:backup})).credentials;
    assert.equal(newKeys.length,1);
    const secondBrowser=await browser.newContext(),second=await secondBrowser.newPage();
    const secondCdp=await secondBrowser.newCDPSession(second);
    await secondCdp.send("WebAuthn.enable");
    const secondKey=(await secondCdp.send("WebAuthn.addVirtualAuthenticator",{options})).authenticatorId;
    await secondCdp.send("WebAuthn.addCredential",{authenticatorId:secondKey,credential:newKeys[0]});
    await second.goto(branded+"/manage");
    await second.waitForURL(branded+"/sign-in?next=manage",{timeout:5000});
    await second.getByRole("button",{name:"Sign in with a passkey"}).click();
    await second.waitForURL(branded+"/manage",{timeout:5500}).catch(async e=>{throw Error(await second.locator("#status").textContent()||e.message);});
    await second.waitForFunction(()=>document.querySelector("#state").textContent.includes("Synthetic branded profile"));
    assert.equal(await second.locator("#account-id").textContent(),account);
    await second.locator("footer").getByRole("link",{name:"Privacy"}).click();
    await second.getByRole("heading",{name:"Privacy",exact:true}).waitFor({timeout:3500});
    assert.match(await second.locator("main").textContent(),/up to 30 days/);
    await second.goBack();
    await action("Export profile",second);
    await second.locator("#export-profile").selectOption({label:"Synthetic branded profile"});
    const downloadPromise=second.waitForEvent("download");
    await second.getByRole("button",{name:"Download ZIP"}).click();
    const download=await downloadPromise;
    assert.equal(download.suggestedFilename(),"wilhelmina-care-export.zip");
    const file=await download.createReadStream(),chunks=[];
    for await(const bytes of file)chunks.push(bytes);
    const contents=unzipSync(Buffer.concat(chunks));
    const exported=JSON.parse(strFromU8(contents["care-entries.json"]));
    assert.equal(exported.profile.id,activeProfile);
    const image=exported.events.find(e=>e.photo);
    assert.ok(contents[image.photo].length>20);
    assert.ok(exported.events.some(e=>e.details.consumedMl>73&&e.details.consumedMl<75));
    await action("Permanently delete profile",second);
    const deleteSelect=second.locator("#delete-profile");
    await deleteSelect.selectOption({label:"Another test profile"});
    const deletedId=await deleteSelect.inputValue();
    await second.getByRole("button",{name:"Confirm passkey for deletion"}).click();
    await second.getByText("Passkey confirmed.",{exact:false}).waitFor({timeout:5000}).catch(async e=>{throw Error(await second.locator("#delete-status").textContent()||e.message);});
    await second.getByLabel("Type DELETE to confirm").fill("DELETE");
    await second.keyboard.press("Escape");
    await action("Permanently delete profile",second);
    await deleteSelect.selectOption({label:"Another test profile"});
    assert.ok(await second.locator("#delete-confirm").isDisabled());
    assert.equal(await second.getByLabel("Type DELETE to confirm").inputValue(),"");
    await second.getByRole("button",{name:"Confirm passkey for deletion"}).click();
    await second.getByText("Passkey confirmed.",{exact:false}).waitFor({timeout:5000});
    await second.getByLabel("Type DELETE to confirm").fill("DELETE");
    await second.getByRole("button",{name:"Permanently delete profile"}).click();
    await second.getByText("Profile and live records deleted.",{exact:true}).waitFor({timeout:5000}).catch(async e=>{throw Error(await second.locator("#delete-status").textContent()||e.message);});
    assert.equal(await db.prepare("SELECT id FROM child WHERE id=?").bind(deletedId).first(),null);
    assert.ok(await db.prepare("SELECT child_id FROM profile_deletion WHERE child_id=?").bind(deletedId).first());
    assert.ok(await db.prepare("SELECT id FROM child WHERE id=?").bind(activeProfile).first());
    await secondBrowser.close();
  }finally{
    await browser?.close();
    if(server)await new Promise(r=>server.close(r));
    await mf?.dispose();
    await rm(scratch,{recursive:true,force:true});
  }
});
