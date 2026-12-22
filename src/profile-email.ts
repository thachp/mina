import * as z from "zod";
import {Failure} from "./store.ts";
import {INVITE_FROM} from "./email-invite.ts";

export interface ProfileEmailEnv { DB:D1Database; BETTER_AUTH_SECRET:string; PROFILE_EMAIL?:SendEmail }
const day=86400000,minute=60000;
const email=z.string().trim().max(254).email().refine(v=>/^[a-z0-9_+.-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(v)).transform(v=>v.toLowerCase());
export const profileEmailInput=z.object({childId:z.uuid(),email}).strict();
const inviteInput=z.object({inviteId:z.uuid()}).strict();
export const emailAcceptInput=inviteInput.extend({code:z.string().trim().regex(/^[a-f0-9]{12}$/i).transform(x=>x.toLowerCase())});
const enc=new TextEncoder(),dec=new TextDecoder();
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
const unhex=(s:string)=>Uint8Array.from(s.match(/../g)??[],x=>parseInt(x,16));
const hash=async(s:string)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(s))));
const key=async(secret:string,purpose:string)=>new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(secret+"\0"+purpose)));
async function hmac(secret:string,purpose:string,value:string){
  const k=await crypto.subtle.importKey("raw",await key(secret,purpose),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC",k,enc.encode(value))));
}
async function seal(secret:string,address:string){
  const iv=crypto.getRandomValues(new Uint8Array(12)),k=await crypto.subtle.importKey("raw",await key(secret,"mina-email-v1-encryption"),"AES-GCM",false,["encrypt"]);
  return hex(iv)+":"+hex(new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},k,enc.encode(address))));
}
async function open(secret:string,cipher:string){
  const [iv,data]=cipher.split(":"),k=await crypto.subtle.importKey("raw",await key(secret,"mina-email-v1-encryption"),"AES-GCM",false,["decrypt"]);
  return dec.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unhex(iv)},k,unhex(data)));
}
const unavailable=()=>new Failure(403,"Invitation unavailable, expired, or not addressed to this signed-in account. Ask the inviter for a new link if needed.");
const ownerActive=`EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id WHERE m.child_id=profile_email_invite.child_id AND m.actor_id=profile_email_invite.issued_by AND m.role='owner' AND c.archived_at IS NULL)`;
export function profileEmail(env:ProfileEmailEnv,actor:string,web:string){
  const db=env.DB,secret=env.BETTER_AUTH_SECRET;
  const addressHash=(address:string)=>hmac(secret,"mina-email-v1-index",address);
  const proof=(digest:string,code:string)=>hmac(secret,"mina-email-v1-proof",digest+":"+actor+":"+code);
  function requireMail(){if(web!=="https://wilhelmina.dev")throw new Failure(503,"The branded invitation domain is not configured.");if(!env.PROFILE_EMAIL)throw new Failure(503,"Email invitations are unavailable. Try again later.");return env.PROFILE_EMAIL;}
  async function reserve(recipientHash:string,now:number){
    // Includes failed send attempts; 25/day app-wide and 5/day per signed-in actor/address.
    await db.prepare("DELETE FROM profile_email_attempt WHERE sent_at<?").bind(now-day).run();
    await db.prepare("UPDATE profile_email_invite SET recipient_cipher=NULL,challenge_digest=NULL WHERE expires_at<=? AND recipient_cipher IS NOT NULL").bind(now).run();
    const r=await db.prepare(`INSERT INTO profile_email_attempt(id,actor_id,recipient_hash,sent_at) SELECT ?,?,?,?
      WHERE (SELECT count(*) FROM profile_email_attempt WHERE sent_at>?)<25
      AND (SELECT count(*) FROM profile_email_attempt WHERE sent_at>? AND actor_id=?)<5
      AND (SELECT count(*) FROM profile_email_attempt WHERE sent_at>? AND recipient_hash=?)<5`)
      .bind(crypto.randomUUID(),actor,recipientHash,now,now-day,now-day,actor,now-day,recipientHash).run();
    if(!r.meta.changes)throw new Failure(429,"Email invitation limit reached. Try again later.");
  }
  return {
    async prepare(input:unknown){
      const {childId,email}=profileEmailInput.parse(input);
      if(!await db.prepare("SELECT 1 FROM child c JOIN membership m ON m.child_id=c.id WHERE c.id=? AND c.archived_at IS NULL AND m.actor_id=? AND m.role='owner'").bind(childId,actor).first())throw unavailable();
      const link=new URL("/manage",web);link.hash=new URLSearchParams({inviteProfile:childId,inviteEmail:email}).toString();
      return {reviewUrl:link.href,status:"Owner review required. No email sent or access granted."};
    },
    async send(input:unknown){
      const sender=requireMail(),{childId,email}=profileEmailInput.parse(input),now=Date.now();
      if(!await db.prepare("SELECT 1 FROM child c JOIN membership m ON m.child_id=c.id WHERE c.id=? AND c.archived_at IS NULL AND m.actor_id=? AND m.role='owner'").bind(childId,actor).first())throw unavailable();
      const recipientHash=await addressHash(email),inviteId=crypto.randomUUID(),digest=await hash(inviteId),cipher=await seal(secret,email);
      await reserve(recipientHash,now);
      const created=await db.prepare(`INSERT INTO profile_email_invite(digest,child_id,issued_by,recipient_hash,recipient_cipher,created_at,expires_at)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM child c JOIN membership m ON m.child_id=c.id WHERE c.id=? AND c.archived_at IS NULL AND m.actor_id=? AND m.role='owner')`)
        .bind(digest,childId,actor,recipientHash,cipher,now,now+day,childId,actor).run();
      if(!created.meta.changes)throw unavailable();
      const link=new URL("/invite",web);link.hash=new URLSearchParams({emailInvite:inviteId}).toString();
      try{await sender.send({from:INVITE_FROM,to:email,subject:"A private Wilhelmina caregiver invitation",text:"You have received a private caregiver invitation. Open this link, sign in with your Mina passkey, then request a secure acceptance link sent to this email address:\n\n"+link.href+"\n\nThe invitation expires in 24 hours. It does not contain care records or grant access until verification. If you do not have an account, ask the inviter for a private account link. If unexpected, ignore it."});}
      catch{await db.prepare("UPDATE profile_email_invite SET revoked_at=?,recipient_cipher=NULL WHERE digest=? AND accepted_at IS NULL").bind(Date.now(),digest).run();throw new Failure(503,"Email delivery could not be confirmed. Invitation disabled; try again later.");}
      return {sent:true,expiresAt:new Date(now+day).toISOString()};
    },
    async requestCode(input:unknown){
      const sender=requireMail(),{inviteId}=inviteInput.parse(input),digest=await hash(inviteId),now=Date.now();
      const active=`digest=? AND issued_by<>? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>? AND recipient_cipher IS NOT NULL AND ${ownerActive}`;
      const row=await db.prepare("SELECT recipient_cipher,recipient_hash FROM profile_email_invite WHERE "+active+" AND challenge_count<3 AND (challenge_sent_at IS NULL OR challenge_sent_at<=?) AND (challenge_actor IS NULL OR challenge_actor=? OR challenge_expires<=?)")
        .bind(digest,actor,now,now-minute,actor,now).first<{recipient_cipher:string,recipient_hash:string}>();
      if(!row)throw unavailable();
      const recipient=await open(secret,row.recipient_cipher),code=hex(crypto.getRandomValues(new Uint8Array(6))),challenge=await proof(digest,code);
      await reserve(row.recipient_hash,now);
      const result=await db.prepare("UPDATE profile_email_invite SET challenge_actor=?,challenge_digest=?,challenge_expires=?,challenge_count=challenge_count+1,challenge_attempts=0,challenge_sent_at=? WHERE "+active+" AND challenge_count<3 AND (challenge_sent_at IS NULL OR challenge_sent_at<=?) AND (challenge_actor IS NULL OR challenge_actor=? OR challenge_expires<=?)")
        .bind(actor,challenge,now+10*minute,now,digest,actor,now,now-minute,actor,now).run();
      if(!result.meta.changes)throw unavailable();
      const link=new URL("/invite",web);link.hash=new URLSearchParams({emailInvite:inviteId,verify:code}).toString();
      try{await sender.send({from:INVITE_FROM,to:recipient,subject:"Accept your Wilhelmina caregiver invitation",text:"Open this secure link to accept your invitation while signed in to the Mina account that requested it:\n\n"+link.href+"\n\nIt expires in 10 minutes and works only with that account. Do not forward it. If you did not request it, ignore this email."});}
      catch{await db.prepare("UPDATE profile_email_invite SET challenge_digest=NULL,challenge_expires=0 WHERE digest=? AND challenge_digest=?").bind(digest,challenge).run();throw new Failure(503,"Verification email could not be sent. Try again in a minute.");}
      return {sent:true};
    },
    async accept(input:unknown){
      const {inviteId,code}=emailAcceptInput.parse(input),digest=await hash(inviteId),challenge=await proof(digest,code),now=Date.now();
      // Atomic attempt increment and conditional grant. Trigger writes membership only for the same authenticated account, current owner and active profile.
      const result=await db.prepare(`UPDATE profile_email_invite SET challenge_attempts=challenge_attempts+1,
        accepted_at=CASE WHEN challenge_digest=? THEN ? ELSE accepted_at END,
        accepted_by=CASE WHEN challenge_digest=? THEN ? ELSE accepted_by END,
        recipient_cipher=CASE WHEN challenge_digest=? THEN NULL ELSE recipient_cipher END,
        challenge_digest=CASE WHEN challenge_digest=? THEN NULL ELSE challenge_digest END
        WHERE digest=? AND challenge_actor=? AND issued_by<>? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>? AND challenge_expires>? AND challenge_attempts<5 AND challenge_digest IS NOT NULL AND ${ownerActive}
        RETURNING accepted_at,child_id`).bind(challenge,now,challenge,actor,challenge,challenge,digest,actor,actor,now,now).first<{accepted_at:number|null,child_id:string}>();
      if(!result?.accepted_at)throw unavailable();return {accepted:true,childId:result.child_id};
    },
    async cancel(input:unknown){
      const {childId,email}=profileEmailInput.parse(input),recipientHash=await addressHash(email),now=Date.now();
      const r=await db.prepare("UPDATE profile_email_invite SET revoked_at=?,recipient_cipher=NULL,challenge_digest=NULL WHERE child_id=? AND issued_by=? AND recipient_hash=? AND accepted_at IS NULL AND revoked_at IS NULL AND "+ownerActive).bind(now,childId,actor,recipientHash).run();
      return {canceled:r.meta.changes};
    },
  };
}
