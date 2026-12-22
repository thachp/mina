import {test} from "node:test";
import assert from "node:assert/strict";
import {access,readFile,writeFile} from "node:fs/promises";
import {randomUUID,randomBytes} from "node:crypto";
import {build} from "esbuild";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {chromium} from "playwright-core";

test("Printable pediatrician report uses browser session, exact profile membership and complete bounded calendar periods",async()=>{
  const base="https://localhost:8787",branded="https://report.example.test",setup=randomBytes(24).toString("hex");
  const {outputFiles}=await build({entryPoints:["src/index.ts"],bundle:true,format:"esm",platform:"neutral",mainFields:["module","main"],external:["node:*","cloudflare:*"],write:false});
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:outputFiles[0].text,d1Databases:["DB"],compatibilityDate:"2026-12-17",compatibilityFlags:["nodejs_compat"],bindings:{BASE_URL:base,BETTER_AUTH_SECRET:randomBytes(32).toString("hex"),SETUP_CODE:setup,MCP_PUBLIC_ORIGIN:branded}}));
  let browser;
  try{
    const db=await mf.getD1Database("DB");
    for(const file of ["0001_auth.sql","0002_events.sql","0003_account_enrollment.sql","0004_email_enrollment.sql","0005_web_only_profiles.sql","0006_profile_mcp_read_access.sql","0007_archived_profiles.sql","0008_care_entry_photos.sql","0009_backup_passkey_proof.sql","0010_event_revisions.sql","0011_profile_deletion.sql","0012_shared_sleep_timers.sql","0013_sleep_timer_recovery.sql","0015_profile_email_invites.sql","0016_report_shares.sql","0017_single_use_report_links.sql","0018_pediatrician_contact.sql"]){
      const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
      for(const stmt of sql.trim().split(/;\s*(?=create |alter |$)/i).filter(x=>x.trim()))await db.prepare(stmt).run();
    }
    async function signup(name){
      const r=await mf.dispatchFetch(base+"/signup",{method:"POST",headers:{"content-type":"application/json",origin:base},body:JSON.stringify({setupCode:setup,name,email:name+"@example.test",password:randomBytes(18).toString("hex")})});
      assert.equal(r.status,200,await r.clone().text());return {id:(await r.json()).user.id,cookie:r.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ")};
    }
    const [owner,caregiver,outsider]=await Promise.all(["report-owner","report-caregiver","report-outsider"].map(signup));
    const [id,privateId,archivedId]=Array.from({length:3},()=>randomUUID());
    for(const [child,mode,archived,label] of [[id,0,null,"Synthetic report"],[privateId,1,null,"Private report"],[archivedId,0,"2020-11-04T00:00:00.000Z","Archived report"]]){
      await db.prepare("INSERT INTO child(id,label,timezone,web_only,archived_at) VALUES(?,?,?,?,?)").bind(child,label,"America/Los_Angeles",mode,archived).run();
      await db.prepare("INSERT INTO membership VALUES (?,?,'owner'),(?,?,'caregiver')").bind(child,owner.id,child,caregiver.id).run();
    }
    const rows=[
      ["sleep","2020-11-01T06:30:00.000Z",{endedAt:"2020-11-01T08:30:00.000Z"}],
      ["sleep","2020-11-01T08:00:00.000Z",{endedAt:"2020-11-01T09:00:00.000Z"}],
      ["sleep","2020-11-01T09:00:00.000Z",{}],
      ["sleep","2020-11-01T08:00:00.000Z",{endedAt:"2020-11-01T09:30:00.000Z",endEstimated:true}],
      ["feeding","2020-11-01T10:00:00.000Z",{consumedMl:0,certainty:"measured"}],
      ["feeding","2020-11-01T11:00:00.000Z",{consumedMl:60,certainty:"estimated"}],
      ["feeding","2020-11-01T12:00:00.000Z",{certainty:"unknown"}],
      ["diaper","2020-11-01T13:00:00.000Z",{type:"both"}],
      ["weight","2020-11-01T14:00:00.000Z",{value:6.7,unit:"lb"}],
      ["length","2020-11-01T15:00:00.000Z",{value:20,unit:"in",source:"clinic"}],
      ["observation","2020-11-01T16:00:00.000Z",{note:"Synthetic private note should be omitted"}],
      ["feeding","2020-11-03T08:00:00.000Z",{consumedMl:90,certainty:"measured"}]
    ];
    for(const [kind,when,details] of rows)await db.prepare("INSERT INTO event VALUES (?,?,?,?,?,?,?,?)").bind(randomUUID(),id,owner.id,kind,when,when,randomUUID(),JSON.stringify(details)).run();
    const get=(path,user)=>mf.dispatchFetch(branded+path,{redirect:"manual",headers:user?{cookie:user.cookie}:{}});
    const path="/dashboard/data?report=1&profile="+id+"&from=2020-11-01&to=2020-11-02";
    assert.equal((await get(path)).status,401);
    const signedOut=await get("/reports");assert.equal(signedOut.status,302);assert.equal(signedOut.headers.get("Location"),"/sign-in?next=reports");
    assert.equal((await get(path,outsider)).status,404);
    assert.equal((await get(path.replace(id,archivedId),owner)).status,404);
    assert.equal((await get(path.replace(id,privateId),owner)).status,200);
    assert.equal((await get(path.replace("2020-11-01","2020-09-01"),owner)).status,400);
    const response=await get(path,caregiver);
    assert.equal(response.status,200,await response.clone().text());
    assert.match(response.headers.get("cache-control"),/private, no-store/);
    const r=await response.json();
    assert.equal(r.label,"Synthetic report");
    assert.equal(r.days.length,2);
    assert.deepEqual([r.days[0].sleepMinutes,r.days[0].estimatedSleepMinutes,r.days[0].unendedSleep],[120,30,1]);
    assert.deepEqual([r.days[0].measured,r.days[0].measuredMl,r.days[0].estimatedMl,r.days[0].unknown],[1,0,60,1]);
    assert.deepEqual([r.days[0].diapers,r.days[0].wet,r.days[0].soiled],[1,1,1]);
    assert.equal(r.days[1].feeds,0);
    assert.equal(r.timeline.length,10);assert.equal((await (await get(path+"&notes=1",owner)).json()).timeline.length,11);
    assert.equal(r.weights.length,1);assert.equal(r.lengths[0].source,"clinic");
    assert.ok(!JSON.stringify(r).includes("private note"));
    assert.deepEqual(await (await get(path,owner)).json().then(({asOf,...b})=>b),(({asOf,...b})=>b)(r));
    assert.match(await (await get("/dashboard",owner)).text(),/href="\/reports"/);
    await db.prepare("DELETE FROM membership WHERE child_id=? AND actor_id=?").bind(id,caregiver.id).run();
    assert.equal((await get(path,caregiver)).status,404);

    const chrome=process.env.MINA_CHROME??(process.platform==="darwin"?"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome":chromium.executablePath());
    if(await access(chrome).then(()=>true,()=>false)){
      browser=await chromium.launch({executablePath:chrome,headless:true});
      const page=await browser.newPage();page.setDefaultTimeout(5000);
      // Browser uses the real Worker handler through synthetic intercepted requests only.
      await page.route("**/*",async route=>{
        const url=new URL(route.request().url());
        if(url.origin!==branded)return route.abort();
        const request=route.request();
        const resp=request.method()==="GET"?await get(url.pathname+url.search,owner):await mf.dispatchFetch(branded+url.pathname+url.search,{method:request.method(),headers:{cookie:owner.cookie,origin:branded,"content-type":"application/json"},body:request.postData()});
        const headers=Object.fromEntries(resp.headers.entries());delete headers["content-encoding"];delete headers["content-length"];
        await route.fulfill({status:resp.status,headers,body:Buffer.from(await resp.arrayBuffer())});
      });
      await page.goto(branded+"/dashboard");
      await page.getByRole("link",{name:"Reports",exact:true}).click();
      await page.getByLabel("Care profile").selectOption(id);
      await page.getByLabel("From").fill("2020-11-01");await page.getByLabel("Through").fill("2020-11-02");
      await page.getByRole("button",{name:"Generate report"}).click();
      await page.getByRole("heading",{name:"Synthetic report · Care report"}).waitFor();
      assert.equal(await page.locator('nav [aria-current="page"]').textContent(),"Reports");
      assert.match(await page.locator("#feeding").textContent(),/0 fl oz/);
      assert.match(await page.locator("#care-timeline").textContent(),/Feeding: 0 fl oz drank/);
      assert.doesNotMatch(await page.locator("#care-timeline").textContent(),/private note/);
      assert.match(await page.locator("#weights").textContent(),/6.7 lb/);
      assert.match(await page.locator("#lengths").textContent(),/20 in · Clinic/);
      assert.equal(await page.locator('a[href^="mailto:"]').count(),0);
      await page.getByText("Pediatrician contact",{exact:true}).click();
      await page.getByLabel("Clinician name (optional)").fill("Synthetic doctor");
      await page.getByLabel("Pediatrician email address",{exact:true}).fill("saved-doctor@example.test");
      await page.getByRole("button",{name:"Save pediatrician"}).click();
      await page.getByText("Pediatrician saved.",{exact:true}).waitFor();
      const savedContact=await db.prepare("SELECT revision FROM profile_pediatrician WHERE child_id=?").bind(id).first();
      assert.ok(savedContact.revision);
      const shareButton=page.getByRole("button",{name:"Share secure report link"});
      assert.equal(await shareButton.isVisible(),true);
      assert.equal(await page.locator("#secure-share").isVisible(),false);
      await shareButton.click();
      assert.equal(await shareButton.getAttribute("aria-expanded"),"true");
      assert.equal(await page.getByLabel("Pediatrician email",{exact:true}).isVisible(),true);
      assert.equal(await page.getByLabel("Pediatrician email",{exact:true}).inputValue(),"saved-doctor@example.test");
      assert.equal(await page.locator("#share-form input[name=confirmed]").isChecked(),false);
      await shareButton.click();
      assert.equal(await page.locator("#secure-share").isVisible(),false);
      await page.emulateMedia({media:"print"});
      assert.equal(await page.locator(".report-controls").isVisible(),false);
      assert.equal(await page.locator("#report").isVisible(),true);
      const pdf=await page.pdf({format:"Letter"});assert.ok(pdf.length>2000);
      if(process.env.MINA_REPORT_PDF)await writeFile(process.env.MINA_REPORT_PDF,pdf);
      await page.emulateMedia({media:"screen"});
      await page.getByLabel("Units").selectOption("metric");
      assert.match(await page.locator("#feeding").textContent(),/60 mL/);
      await page.getByLabel("From").fill("2020-11-02");
      assert.equal(await page.locator("#report").isVisible(),false);
      assert.equal(await page.getByRole("button",{name:"Print / Save PDF"}).isDisabled(),true);
      assert.equal(await page.locator("#share-toggle").isVisible(),false);
      const draft=new URL(branded+"/reports");draft.hash=new URLSearchParams({shareProfile:id,shareFrom:"2020-11-01",shareTo:"2020-11-02",shareEmail:"doctor@example.test"}).toString();
      await page.goto(draft.href);
      await page.getByRole("heading",{name:"Synthetic report · Care report"}).waitFor();
      await page.getByRole("button",{name:"Send secure link"}).waitFor();
      assert.equal(await page.getByLabel("Pediatrician email",{exact:true}).inputValue(),"doctor@example.test");
      assert.equal(await page.locator("#share-form input[name=confirmed]").isChecked(),false);
      assert.equal(new URL(page.url()).hash,"");
      assert.equal((await db.prepare("SELECT count(*) AS n FROM report_share").first()).n,0);
      const savedDraft=new URL(branded+"/reports");savedDraft.hash=new URLSearchParams({shareProfile:id,shareFrom:"2020-11-01",shareTo:"2020-11-02",shareEmail:"saved-doctor@example.test",shareContactRevision:savedContact.revision}).toString();
      await page.goto(savedDraft.href);
      await page.getByText("Review and confirm to send.",{exact:true}).waitFor();
      assert.equal(await page.getByLabel("Pediatrician email",{exact:true}).inputValue(),"saved-doctor@example.test");
      assert.equal(await page.locator("#share-form input[name=confirmed]").isChecked(),false);
      await db.prepare("DELETE FROM profile_pediatrician WHERE child_id=?").bind(id).run();
      await page.goto(savedDraft.href);
      await page.getByText("Saved pediatrician changed. Review the current contact before sending.",{exact:true}).waitFor();
      assert.equal(await page.getByLabel("Pediatrician email",{exact:true}).inputValue(),"");
      draft.hash=new URLSearchParams({shareProfile:archivedId,shareFrom:"2020-11-01",shareTo:"2020-11-02",shareEmail:"doctor@example.test"}).toString();
      await page.goto(draft.href);
      await page.getByText("Report review unavailable for this account or link.",{exact:true}).waitFor();
      assert.equal(await page.locator("#report").isVisible(),false);
      assert.equal(await page.locator("#secure-share").isVisible(),false);

    }
  }finally{await browser?.close();await mf.dispose();}
});
