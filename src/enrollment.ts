import {APIError} from "better-auth/api";
import {Failure} from "./store.ts";

const secretPattern=/^[a-f0-9]{64}$/;
const expiresIn=30*60_000;
const toHex=(bytes: Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const hash=async(code: string)=>toHex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(code))));
const unavailable=()=>new APIError("FORBIDDEN",{message:"This account invite is invalid or expired."});

export function enrollment(db: D1Database){
  return {
    async issue(owner: string,viaEmail=false){
      const code=toHex(crypto.getRandomValues(new Uint8Array(32)));
      const now=Date.now(),expiresAt=now+expiresIn;
      const ownerCheck="EXISTS (SELECT 1 FROM membership WHERE actor_id=? AND role='owner')";
      // A single conditional write reserves one of the pilot's three hourly email attempts, including failures.
      const result=await db.prepare("INSERT INTO account_enrollment(digest,user_id,issued_by,expires_at,email_issued_at) SELECT ?,?,?,?,? WHERE "+ownerCheck+" AND (? IS NULL OR (SELECT count(*) FROM account_enrollment WHERE email_issued_at>?)<3)")
        .bind(await hash(code),crypto.randomUUID(),owner,expiresAt,viaEmail?now:null,owner,viaEmail?now:null,now-60*60_000).run();
      if(!result.meta.changes){
        const allowed=await db.prepare("SELECT 1 AS allowed WHERE "+ownerCheck).bind(owner).first();
        if(!allowed)throw new Failure(403,"Only a profile owner can invite a new account");
        throw new Failure(429,"Too many email invites. Try again later or copy a fresh link.");
      }
      return {code,expiresAt:new Date(expiresAt).toISOString()};
    },
    async revokeUnredeemed(code:string,owner:string){
      await db.prepare("UPDATE account_enrollment SET revoked_at=? WHERE digest=? AND issued_by=? AND redeemed_at IS NULL AND revoked_at IS NULL")
        .bind(Date.now(),await hash(code),owner).run();
    },
    async find(code: unknown){
      if(typeof code!=="string"||!secretPattern.test(code)) throw unavailable();
      const digest=await hash(code);
      const row=await db.prepare("SELECT user_id FROM account_enrollment WHERE digest=? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>?").bind(digest,Date.now()).first<{user_id:string}>();
      if(!row) throw unavailable();
      // Better Auth stores this non-secret handle with the WebAuthn challenge, not the original bearer invite.
      return {digest};
    },
    async pending(digest: string){
      if(!secretPattern.test(digest)) throw unavailable();
      const row=await db.prepare("SELECT user_id FROM account_enrollment WHERE digest=? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>?").bind(digest,Date.now()).first<{user_id:string}>();
      if(!row) throw unavailable();
      return {id:row.user_id,name:"Mina caregiver "+row.user_id.slice(0,8)};
    },
    async redeem(digest: unknown,userId: string){
      if(typeof digest!=="string"||!secretPattern.test(digest)) throw unavailable();
      const now=Date.now();
      // The trigger provisions the identity in the same atomic statement. Enrollment alone never grants profile access.
      const result=await db.prepare("UPDATE account_enrollment SET redeemed_at=? WHERE digest=? AND user_id=? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>?")
        .bind(now,digest,userId,now).run();
      if(!result.meta.changes) throw unavailable();
      return {userId};
    },
  };
}
