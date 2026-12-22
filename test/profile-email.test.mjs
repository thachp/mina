import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {profileEmail} from "../src/profile-email.ts";
import {tracker} from "../src/store.ts";

test("email profile invitation verifies the intended mailbox while signed in, is bounded and revocable",async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:"export default {}",d1Databases:["DB"]}));
  try{
    const DB=await mf.getD1Database("DB"),files=(await readdir(new URL("../migrations/",import.meta.url))).filter(x=>x.endsWith(".sql")).sort();
    for(const file of files){const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");for(const stmt of sql.trim().split(/;\s*(?=create |alter |$)/i).filter(x=>x.trim()))await DB.prepare(stmt).run();}
    const owner=crypto.randomUUID(),recipient=crypto.randomUUID(),outsider=crypto.randomUUID(),now=new Date().toISOString();
    for(const id of [owner,recipient,outsider])await DB.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,0,?,?)').bind(id,"Synthetic caregiver",id+"@account.invalid",now,now).run();
    const {childId}=await tracker(DB,owner).create({label:"Synthetic private profile",timezone:"America/Los_Angeles"});
    const messages=[];let fail=false;
    const env={DB,BETTER_AUTH_SECRET:"a-test-only-key-not-for-real-use-123456",PROFILE_EMAIL:{async send(msg){messages.push(msg);if(fail)throw Error("synthetic failure");return {messageId:"synthetic"};}}};
    const origin="https://wilhelmina.dev",o=profileEmail(env,owner,origin),r=profileEmail(env,recipient,origin),x=profileEmail(env,outsider,origin);
    const target="caregiver@example.test",form={childId,email:target};
    const link=()=>messages.at(-1).text.match(/emailInvite=([a-f0-9-]{36})/)?.[1];
    const code=()=>messages.at(-1).text.match(/verify=([a-f0-9]{12})/)?.[1];
    await assert.rejects(x.send(form),/unavailable/);
    const prepared=await o.prepare(form);assert.equal(messages.length,0);assert.match(new URL(prepared.reviewUrl).hash,/inviteEmail=/);
    assert.equal((await o.send(form)).sent,true);const inviteId=link();assert.ok(inviteId);assert.match(messages.at(-1).text,/wilhelmina\.dev\/invite#emailInvite=/);
    assert.equal(messages.at(-1).to,target);assert.doesNotMatch(messages.at(-1).text,/Synthetic private profile/);
    const stored=await DB.prepare("SELECT recipient_cipher,recipient_hash FROM profile_email_invite").first();assert.ok(stored.recipient_cipher);assert.doesNotMatch(stored.recipient_cipher,/@|example/);assert.doesNotMatch(stored.recipient_hash,/@|example/);
    assert.deepEqual(await tracker(DB,recipient).list(),[]);
    await assert.rejects(r.accept({inviteId,code:"000000000000"}),/unavailable/);
    await assert.rejects(o.requestCode({inviteId}),/unavailable/);
    assert.equal((await r.requestCode({inviteId})).sent,true);const proof=code();assert.ok(proof);assert.equal(messages.at(-1).to,target);
    await assert.rejects(x.requestCode({inviteId}),/unavailable/);
    await assert.rejects(x.accept({inviteId,code:proof}),/unavailable/);
    await assert.rejects(r.accept({inviteId,code:proof==="000000000000"?"000000000001":"000000000000"}),/unavailable/);
    assert.equal((await r.accept({inviteId,code:proof})).accepted,true);
    assert.equal((await tracker(DB,recipient).list())[0].role,"caregiver");assert.deepEqual(await tracker(DB,outsider).list(),[]);
    await assert.rejects(r.accept({inviteId,code:proof}),/unavailable/);
    assert.equal((await DB.prepare("SELECT recipient_cipher FROM profile_email_invite").first()).recipient_cipher,null);
    // Independent invites cannot be used after cancel or archive, including after restore.
    await o.send({...form,email:"cancel@example.test"});const cancelId=link();assert.equal((await o.cancel({...form,email:"cancel@example.test"})).canceled,1);
    await assert.rejects(x.requestCode({inviteId:cancelId}),/unavailable/);
    await o.send({...form,email:"archive@example.test"});const archiveId=link();await tracker(DB,owner).archive({childId,confirmed:true});await tracker(DB,owner).restore({childId,confirmed:true});
    await assert.rejects(x.requestCode({inviteId:archiveId}),/unavailable/);
    fail=true;await assert.rejects(o.send({...form,email:"fail@example.test"}),/disabled/);const failedId=link();fail=false;
    await assert.rejects(x.requestCode({inviteId:failedId}),/unavailable/);
    await o.send({...form,email:"attempt@example.test"});const attemptId=link();await x.requestCode({inviteId:attemptId});const attemptProof=code();
    for(let i=0;i<5;i++)await assert.rejects(x.accept({inviteId:attemptId,code:attemptProof==="000000000000"?"000000000001":"000000000000"}),/unavailable/);
    await assert.rejects(x.accept({inviteId:attemptId,code:attemptProof}),/unavailable/);
    await assert.rejects(o.send({...form,email:"limited@example.test"}),/limit reached/);
    assert.deepEqual(await tracker(DB,outsider).list(),[]);
    // A deleted profile cannot retain pending email grants. The real delete path
    // removes membership before deleting the child; use a separate synthetic child.
    await DB.prepare("UPDATE profile_email_attempt SET sent_at=0").run();
    const deleted=await tracker(DB,owner).create({label:"Synthetic disposable",timezone:"America/Los_Angeles"});
    await o.send({childId:deleted.childId,email:"delete@example.test"});const deleteInvite=link();
    await DB.batch([DB.prepare("DELETE FROM membership WHERE child_id=?").bind(deleted.childId),DB.prepare("DELETE FROM child WHERE id=?").bind(deleted.childId)]);
    assert.equal((await DB.prepare("SELECT COUNT(*) n FROM profile_email_invite WHERE child_id=?").bind(deleted.childId).first()).n,0);
    await assert.rejects(x.requestCode({inviteId:deleteInvite}),/unavailable/);
  }finally{await mf.dispose();}
});
