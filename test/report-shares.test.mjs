import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile,readdir,access} from "node:fs/promises";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {chromium} from "playwright-core";
import {tracker} from "../src/store.ts";
import {pediatricianReport,dashboard} from "../src/dashboard.ts";
import {reportShares,sharedReportRoute} from "../src/report-shares.ts";
import {pediatricianContact} from "../src/pediatrician-contact.ts";
import {shellStyle,styleRoute} from "../src/shell.ts";

test("Report shares are fixed, single-use, bounded and revocable with one email and no recipient account",async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:"export default {}",d1Databases:["DB"]}));
  let browser;
  try{
    const DB=await mf.getD1Database("DB"),files=(await readdir(new URL("../migrations/",import.meta.url))).filter(x=>x.endsWith(".sql")).sort();
    for(const file of files){const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");for(const stmt of sql.trim().split(/;\s*(?=create |alter |$)/i).filter(x=>x.trim()))await DB.prepare(stmt).run();}
    const [owner,caregiver,outsider]=Array.from({length:3},()=>crypto.randomUUID()),now=new Date().toISOString();
    for(const id of [owner,caregiver,outsider])await DB.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,0,?,?)').bind(id,"Synthetic caregiver",id+"@account.invalid",now,now).run();
    const {childId}=await tracker(DB,owner).create({label:"Synthetic report profile",timezone:"America/Los_Angeles"});
    await DB.prepare("INSERT INTO membership VALUES (?,?,'caregiver')").bind(childId,caregiver).run();
    const when="2020-11-01T12:00:00.000Z";
    const event=await tracker(DB,caregiver,"web").log({childId,idempotencyKey:crypto.randomUUID(),event:{kind:"feeding",occurredAt:when,details:{consumedMl:60,certainty:"measured"}}});
    await tracker(DB,owner).log({childId,idempotencyKey:crypto.randomUUID(),event:{kind:"observation",occurredAt:when,details:{note:"Synthetic private observation"}}});
    const messages=[];let fail=false;
    const env={DB,BETTER_AUTH_SECRET:"test-only-share-encryption-secret-not-production",PROFILE_EMAIL:{async send(message){messages.push(message);if(fail)throw Error("synthetic failure");return {messageId:"synthetic"};}}};
    const web="https://wilhelmina.dev",api=reportShares(env,web);
    const report=await pediatricianReport(DB,caregiver,childId,"2020-11-01","2020-11-02");
    assert.equal(report.timeline.length,1);assert.equal(report.timeline[0].details.consumedMl,60);
    assert.equal((await pediatricianReport(DB,caregiver,childId,"2020-11-01","2020-11-02",Date.now(),true)).timeline.length,2);
    const input={childId,from:report.from,to:report.to,revision:report.revision,units:"us",includeNotes:false,email:"clinician@example.test",confirmed:true};
    const post=(path,payload,actor=null,origin=web)=>sharedReportRoute(new Request(web+"/shared-report/"+path,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify(payload)}),env,web,async()=>actor);
    assert.equal((await post("create",input)).status,401);
    assert.equal((await post("create",input,caregiver,"https://different.test")).status,403);
    await assert.rejects(api.create(outsider,input),/unavailable/);
    await assert.rejects(api.create(owner,{...input,revision:"0".repeat(64)}),/changed/);
    assert.equal(messages.length,0);
    const contacts=pediatricianContact(DB,env.BETTER_AUTH_SECRET,owner);
    const firstContact=await contacts.save({childId,name:"Synthetic contact",email:input.email,expectedRevision:null});
    const currentContact=await contacts.save({childId,name:"Synthetic updated contact",email:input.email,expectedRevision:firstContact.contact.revision});
    await assert.rejects(api.create(caregiver,{...input,contactRevision:firstContact.contact.revision}),/pediatrician changed/);
    assert.equal(messages.length,0);

    const sent=await post("create",{...input,contactRevision:currentContact.contact.revision},caregiver);assert.equal(sent.status,202);
    const extract=()=>new URL(messages.at(-1).text.match(/https:\/\/wilhelmina\.dev\/shared-report#[^\s]+/)[0]);
    const first=extract(),token=new URLSearchParams(first.hash.slice(1)).get("token");
    assert.equal(messages.at(-1).to,input.email);assert.doesNotMatch(messages.at(-1).text,/Synthetic report profile|2020-11-01/);
    const stored=await DB.prepare("SELECT recipient_cipher,snapshot_cipher,digest FROM report_share").first();
    assert.doesNotMatch(JSON.stringify(stored),/Synthetic|clinician|example\.test/); // ciphertext only, no plaintext profile or address
    assert.notEqual(stored.digest,token);
    assert.equal((await api.list(outsider,{childId})).shares.length,0);
    const {shares}=await api.list(owner,{childId});assert.equal(shares[0].email,input.email);
    assert.equal((await api.list(caregiver,{childId})).shares.length,1);
    assert.equal((await sharedReportRoute(new Request(first),env,web,async()=>null)).status,200);
    assert.equal(messages.length,1,"GET may not send or consume the link");
    await assert.rejects(api.view({token,code:"0".repeat(64)}),/unavailable/);
    await assert.rejects(api.request({token}),/unavailable/);
    assert.equal(messages.length,1,"New report must not need a second email");
    await tracker(DB,owner,"web").edit({childId,eventId:event.eventId,expectedVersion:0,event:{kind:"feeding",occurredAt:when,details:{consumedMl:90,certainty:"measured"}}});
    await assert.rejects(api.create(owner,input),/changed/);
    // Exercise the account-free entry page in Chrome; browser requests are intercepted locally.
    const chrome=process.env.MINA_CHROME??(process.platform==="darwin"?"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome":chromium.executablePath());
    if(await access(chrome).then(()=>true,()=>false)){
      browser=await chromium.launch({executablePath:chrome,headless:true});
      const page=await browser.newPage();
      await page.route("**/*",async route=>{
        const req=route.request(),u=new URL(req.url());if(u.origin!==web)return route.abort();
        const request=new Request(req.url(),{method:req.method(),headers:{...req.headers(),...(req.method()==="POST"?{origin:web}:{})},...(req.postData()?{body:req.postData()}:{})});
        const resp=u.pathname.startsWith("/shared-report")?await sharedReportRoute(request,env,web,async()=>null):u.pathname===styleRoute?new Response(shellStyle,{headers:{"Content-Type":"text/css"}}):await dashboard(request,DB,async()=>null);
        await route.fulfill({status:resp.status,headers:Object.fromEntries(resp.headers),body:Buffer.from(await resp.arrayBuffer())});
      });
      await page.goto(first.href);
      assert.equal(await page.getByRole("button",{name:"Send verification link"}).isVisible(),false);
      assert.equal(await page.locator("#report").isVisible(),false);
      await page.getByRole("button",{name:"View report"}).click();
      await page.getByRole("heading",{name:"Synthetic report profile · Care report"}).waitFor();
      assert.match(await page.locator("#care-timeline").textContent(),/2.03 fl oz drank/);
      assert.doesNotMatch(await page.locator("#report").textContent(),/3.04 fl oz|private observation/);
      assert.equal(new URL(page.url()).hash,"");
      assert.ok((await page.pdf({format:"Letter"})).length>1000);
    }else{
      const snapshot=await api.view({token});assert.equal(snapshot.timeline[0].details.consumedMl,60);assert.equal(snapshot.includeNotes,false);
    }
    await assert.rejects(api.view({token}),/unavailable/,"A used link cannot be replayed");
    assert.equal(messages.length,1);
    assert.equal((await DB.prepare("SELECT snapshot_cipher FROM report_share").first()).snapshot_cipher,"");
    assert.ok((await api.list(owner,{childId})).shares[0].openedAt);
    await assert.rejects(api.revoke(outsider,{id:shares[0].id}),/unavailable/);
    assert.equal((await api.revoke(owner,{id:shares[0].id})).revoked,true);
    await assert.rejects(api.request({token}),/unavailable/);
    // Revocation of a caregiver permanently removes their shares, even if re-invited.
    await DB.prepare("UPDATE profile_email_attempt SET sent_at=0").run();
    const changed=await pediatricianReport(DB,caregiver,childId,input.from,input.to);
    await api.create(caregiver,{...input,revision:changed.revision});const otherToken=new URLSearchParams(extract().hash.slice(1)).get("token");
    await DB.prepare("DELETE FROM membership WHERE child_id=? AND actor_id=?").bind(childId,caregiver).run();
    await DB.prepare("INSERT INTO membership VALUES (?,?,'caregiver')").bind(childId,caregiver).run();
    await assert.rejects(api.view({token:otherToken}),/unavailable/);
    await api.create(owner,{...input,revision:changed.revision});const archiveToken=new URLSearchParams(extract().hash.slice(1)).get("token");
    await tracker(DB,owner).archive({childId,confirmed:true});await tracker(DB,owner).restore({childId,confirmed:true});
    await assert.rejects(api.view({token:archiveToken}),/unavailable/);
    fail=true;await assert.rejects(api.create(owner,{...input,revision:changed.revision}),/disabled/);fail=false;
    assert.equal((await api.list(owner,{childId})).shares.length,0);
    await api.create(owner,{...input,revision:changed.revision});const expiredToken=new URLSearchParams(extract().hash.slice(1)).get("token");
    await DB.prepare("UPDATE report_share SET expires_at=0").run();await assert.rejects(api.view({token:expiredToken}),/unavailable/);
    assert.equal((await DB.prepare("SELECT count(*) AS n FROM report_share").first()).n,0);
    await DB.prepare("UPDATE profile_email_attempt SET sent_at=0").run();
    await api.create(owner,{...input,revision:changed.revision});const raceToken=new URLSearchParams(extract().hash.slice(1)).get("token");
    const raced=await Promise.allSettled([api.view({token:raceToken}),api.view({token:raceToken})]);
    assert.equal(raced.filter(r=>r.status==="fulfilled").length,1,"Only one concurrent open may receive the snapshot");
    // Previously issued rows have the migration default verified, never silently downgraded.
    await api.create(owner,{...input,revision:changed.revision});const legacyToken=new URLSearchParams(extract().hash.slice(1)).get("token");
    await DB.prepare("UPDATE report_share SET access_mode='verified' WHERE opened_at IS NULL").run();
    assert.deepEqual(await api.view({token:legacyToken}),{verificationRequired:true});
    const before=messages.length;await api.request({token:legacyToken});assert.equal(messages.length,before+1);
    const legacyCode=new URLSearchParams(extract().hash.slice(1)).get("verify");
    assert.equal((await api.view({token:legacyToken,code:legacyCode})).label,"Synthetic report profile");
    await assert.rejects(api.view({token:legacyToken,code:legacyCode}),/unavailable/);
    assert.equal((await DB.prepare('SELECT count(*) AS n FROM "user"').first()).n,3);
  }finally{await browser?.close();await mf.dispose();}
});
