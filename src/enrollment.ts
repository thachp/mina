import {APIError} from "better-auth/api";
import {Failure} from "./store.ts";

const secretPattern=/^[a-f0-9]{64}$/;
const expiresIn=30*60_000;
const toHex=(bytes: Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const hash=async(code: string)=>toHex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(code))));
const unavailable=()=>new APIError("FORBIDDEN",{message:"This account invite is invalid or expired."});

export function enrollment(db: D1Database){
  return {
    async issue(owner: string){
      const code=toHex(crypto.getRandomValues(new Uint8Array(32)));
      const expiresAt=Date.now()+expiresIn;
      const result=await db.prepare("INSERT INTO account_enrollment(digest,user_id,issued_by,expires_at) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM membership WHERE actor_id=? AND role='owner')")
        .bind(await hash(code),crypto.randomUUID(),owner,expiresAt,owner).run();
      if(!result.meta.changes) throw new Failure(403,"Only a profile owner can invite a new account");
      return {code,expiresAt:new Date(expiresAt).toISOString()};
    },
    async find(code: unknown){
      if(typeof code!=="string"||!secretPattern.test(code)) throw unavailable();
      const digest=await hash(code);
      const row=await db.prepare("SELECT user_id FROM account_enrollment WHERE digest=? AND redeemed_at IS NULL AND expires_at>?").bind(digest,Date.now()).first<{user_id:string}>();
      if(!row) throw unavailable();
      // Better Auth stores this non-secret handle with the WebAuthn challenge, not the original bearer invite.
      return {digest};
    },
    async pending(digest: string){
      if(!secretPattern.test(digest)) throw unavailable();
      const row=await db.prepare("SELECT user_id FROM account_enrollment WHERE digest=? AND redeemed_at IS NULL AND expires_at>?").bind(digest,Date.now()).first<{user_id:string}>();
      if(!row) throw unavailable();
      return {id:row.user_id,name:"Mina caregiver "+row.user_id.slice(0,8)};
    },
    async redeem(digest: unknown,userId: string){
      if(typeof digest!=="string"||!secretPattern.test(digest)) throw unavailable();
      const now=Date.now();
      // The trigger provisions the identity in the same atomic statement. Enrollment alone never grants profile access.
      const result=await db.prepare("UPDATE account_enrollment SET redeemed_at=? WHERE digest=? AND user_id=? AND redeemed_at IS NULL AND expires_at>?")
        .bind(now,digest,userId,now).run();
      if(!result.meta.changes) throw unavailable();
      return {userId};
    },
  };
}
