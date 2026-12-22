import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {emailInvite,emailRecipient,INVITE_FROM} from "../src/email-invite.ts";
import {enrollment} from "../src/enrollment.ts";

test("email invites are owner-only, private, bounded, and revoked on send failure",async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:"export default {}",d1Databases:["DB"]}));
  try{
    const DB=await mf.getD1Database("DB");
    for(const file of ["0001_auth.sql","0002_events.sql","0003_account_enrollment.sql","0004_email_enrollment.sql","0005_web_only_profiles.sql","0006_profile_mcp_read_access.sql","0007_archived_profiles.sql","0008_care_entry_photos.sql","0009_backup_passkey_proof.sql","0010_event_revisions.sql","0011_profile_deletion.sql","0012_shared_sleep_timers.sql","0013_sleep_timer_recovery.sql","0015_profile_email_invites.sql","0016_report_shares.sql","0017_single_use_report_links.sql","0018_pediatrician_contact.sql"]){
      const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
      for(const stmt of sql.trim().split(/;\s*(?=create |alter |$)/i).filter(x=>x.trim())) await DB.prepare(stmt).run();
    }
    const owner=crypto.randomUUID(),subject=crypto.randomUUID(),now=new Date().toISOString();
    for(const id of [owner,subject]) await DB.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,0,?,?)').bind(id,"Synthetic caregiver",id+"@example.test",now,now).run();
    const profile=crypto.randomUUID();
    await DB.prepare("INSERT INTO child (id,label,timezone) VALUES (?,?,?)").bind(profile,"Synthetic test profile","America/Los_Angeles").run();
    await DB.prepare("INSERT INTO membership VALUES (?,?,'owner')").bind(profile,owner).run();
    const messages=[];
    let fail=false;
    const env={DB,EMAIL_INVITE_TO:"synthetic-recipient@example.test",EMAIL_INVITE_OWNER_ID:owner,EMAIL:{async send(msg){
      messages.push(msg);if(fail)throw new Error("Synthetic provider failure");return {messageId:"synthetic"};
    }}};
    const origin="https://wilhelmina.dev";
    assert.equal(emailRecipient(env,subject),null);
    assert.equal(emailRecipient({...env,EMAIL:undefined},owner),null);
    await assert.rejects(emailInvite(env,subject,origin),/not available/);
    await assert.rejects(emailInvite({...env,EMAIL_INVITE_OWNER_ID:subject},subject,origin),/Only a profile owner/);
    await assert.rejects(emailInvite(env,owner,"https://unapproved.example.test"),/not configured/);
    const accepted=await emailInvite(env,owner,origin);
    assert.equal(accepted.accepted,true);
    assert.deepEqual(Object.keys(accepted),["accepted","expiresAt"]);
    assert.equal(messages[0].to,"synthetic-recipient@example.test");
    assert.equal(messages[0].from,INVITE_FROM);
    assert.doesNotMatch(messages[0].text,/Synthetic test profile/);
    const code=(message)=>message.text.match(/https:\/\/wilhelmina\.dev\/onboard#([a-f0-9]{64})/)?.[1];
    assert.ok(code(messages[0]));
    assert.ok((await enrollment(DB).find(code(messages[0]))).digest);
    fail=true;
    await assert.rejects(emailInvite(env,owner,origin),/link was disabled/);
    await assert.rejects(enrollment(DB).find(code(messages[1])),/invalid or expired/);
    fail=false;
    await emailInvite(env,owner,origin);
    await assert.rejects(emailInvite(env,owner,origin),/Too many email invites/);
    assert.equal(messages.length,3);
    assert.ok((await enrollment(DB).issue(owner)).code,"Copy-link fallback remains usable");
  }finally {await mf.dispose();}
});
