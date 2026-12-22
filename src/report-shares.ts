import * as z from "zod";
import {Failure} from "./store.ts";
import {pediatricianReport} from "./dashboard.ts";
import {INVITE_FROM} from "./email-invite.ts";
import {type ProfileEmailEnv} from "./profile-email.ts";
import {sharedReportPage,sharedReportJs} from "./pediatrician-report.ts";
import {pediatricianContact,pediatricianEmail} from "./pediatrician-contact.ts";

const day=86400000,minute=60000,ttl=7*day;
const enc=new TextEncoder(),dec=new TextDecoder();
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
const unhex=(s:string)=>Uint8Array.from(s.match(/../g)??[],x=>parseInt(x,16));
const random=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const sha=async(s:string)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(s))));
const key=async(secret:string,purpose:string)=>new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(secret+"\0"+purpose)));
async function seal(secret:string,context:string,value:string){
  const iv=crypto.getRandomValues(new Uint8Array(12)),k=await crypto.subtle.importKey("raw",await key(secret,"mina-report-v1"),"AES-GCM",false,["encrypt"]);
  return hex(iv)+":"+hex(new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(context)},k,enc.encode(value))));
}
async function open(secret:string,context:string,cipher:string){
  const [iv,data]=cipher.split(":"),k=await crypto.subtle.importKey("raw",await key(secret,"mina-report-v1"),"AES-GCM",false,["decrypt"]);
  return dec.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unhex(iv),additionalData:enc.encode(context)},k,unhex(data)));
}
async function hmac(secret:string,purpose:string,value:string){
  const k=await crypto.subtle.importKey("raw",await key(secret,purpose),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC",k,enc.encode(value))));
}
const address=pediatricianEmail;
const token=z.string().regex(/^[a-f0-9]{64}$/);
const createInput=z.object({childId:z.uuid(),from:z.iso.date(),to:z.iso.date(),revision:token,email:address,units:z.enum(["us","metric"]),includeNotes:z.boolean().default(false),contactRevision:z.uuid().optional(),confirmed:z.literal(true)}).strict();
const shareInput=z.object({token}).strict();
const unavailable=()=>new Failure(403,"Report link unavailable, expired, revoked, or already used. Ask the sender for a new link.");
const currentIssuer="EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id WHERE m.child_id=report_share.child_id AND m.actor_id=report_share.issued_by AND c.archived_at IS NULL)";
const member="EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id WHERE m.child_id=report_share.child_id AND m.actor_id=? AND c.archived_at IS NULL AND (m.role='owner' OR m.actor_id=report_share.issued_by))";
const live="digest=? AND expires_at>? AND "+currentIssuer;
type Pending={id:string,digest:string,issued_by:string,recipient_hash:string,recipient_cipher:string,snapshot_cipher:string,expires_at:number};
export function reportShares(env:ProfileEmailEnv,web:string){
  const db=env.DB,secret=env.BETTER_AUTH_SECRET;
  const sender=()=>{if(web!=="https://wilhelmina.dev"||!env.PROFILE_EMAIL)throw new Failure(503,"Report email is unavailable.");return env.PROFILE_EMAIL;};
  const cleanup=async(now:number)=>db.prepare("DELETE FROM report_share WHERE expires_at<=?").bind(now).run();
  async function reserve(actor:string,hash:string,now:number){
    await db.prepare("DELETE FROM profile_email_attempt WHERE sent_at<?").bind(now-day).run();
    const r=await db.prepare(`INSERT INTO profile_email_attempt(id,actor_id,recipient_hash,sent_at) SELECT ?,?,?,?
      WHERE (SELECT count(*) FROM profile_email_attempt WHERE sent_at>?)<25
      AND (SELECT count(*) FROM profile_email_attempt WHERE sent_at>? AND actor_id=?)<5
      AND (SELECT count(*) FROM profile_email_attempt WHERE sent_at>? AND recipient_hash=?)<5`)
      .bind(crypto.randomUUID(),actor,hash,now,now-day,now-day,actor,now-day,hash).run();
    if(!r.meta.changes)throw new Failure(429,"Email limit reached. Try again later.");
  }
  return {
    async create(actor:string,input:unknown){
      const mail=sender(),q=createInput.parse(input),now=Date.now();
      if(q.contactRevision){
        const saved=(await pediatricianContact(db,secret,actor).get({childId:q.childId})).contact;
        if(!saved||saved.revision!==q.contactRevision||saved.email!==q.email)throw new Failure(409,"Saved pediatrician changed. Review the recipient again.");
      }
      const report=await pediatricianReport(db,actor,q.childId,q.from,q.to,now,q.includeNotes);
      if(report.revision!==q.revision)throw new Failure(409,"The report changed. Generate and review it again before sending.");
      const {revision,...snapshot}=report;
      const id=crypto.randomUUID(),secretToken=random(),digest=await sha(secretToken),recipientHash=await hmac(secret,"mina-email-v1-index",q.email);
      const recipientCipher=await seal(secret,digest+":recipient",q.email);
      const snapshotCipher=await seal(secret,digest+":snapshot",JSON.stringify({...snapshot,units:q.units}));
      await cleanup(now);await reserve(actor,recipientHash,now);
      const r=await db.prepare(`INSERT INTO report_share(id,digest,child_id,issued_by,recipient_hash,recipient_cipher,snapshot_cipher,date_from,date_to,created_at,expires_at,access_mode)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,'single' WHERE EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id WHERE c.id=? AND m.actor_id=? AND c.archived_at IS NULL)
        AND (SELECT count(*) FROM report_share WHERE child_id=? AND expires_at>? AND opened_at IS NULL)<20
        AND (? IS NULL OR EXISTS(SELECT 1 FROM profile_pediatrician WHERE child_id=? AND revision=?))`)
        .bind(id,digest,q.childId,actor,recipientHash,recipientCipher,snapshotCipher,q.from,q.to,now,now+ttl,q.childId,actor,q.childId,now,q.contactRevision??null,q.childId,q.contactRevision??null).run();
      if(!r.meta.changes)throw new Failure(409,"Unable to share this report. Revoke an existing link or check profile access.");
      const link=new URL("/shared-report",web);link.hash=new URLSearchParams({token:secretToken}).toString();
      try{await mail.send({from:INVITE_FROM,to:q.email,subject:"A private Wilhelmina care report",text:"A caregiver has shared a private care report with you. Open this secure link and select View report. No account or second email is required.\n\n"+link.href+"\n\nThe report is a fixed snapshot. This link works once and expires in 7 days. Save or print the report before closing it. Anyone with the link could open it first, so do not forward it. If unexpected, ignore this email."});}
      catch{await db.prepare("DELETE FROM report_share WHERE id=?").bind(id).run();throw new Failure(503,"Email delivery could not be confirmed. The report link was disabled.");}
      return {sent:true,expiresAt:new Date(now+ttl).toISOString()};
    },
    async list(actor:string,input:unknown){
      const {childId}=z.object({childId:z.uuid()}).strict().parse(input),now=Date.now();
      await cleanup(now);
      const rows=(await db.prepare("SELECT id,digest,recipient_cipher,date_from,date_to,expires_at,opened_at FROM report_share WHERE child_id=? AND expires_at>? AND "+currentIssuer+" AND "+member+" ORDER BY opened_at IS NOT NULL,created_at DESC LIMIT 40").bind(childId,now,actor).all()).results;
      const shares=await Promise.all(rows.map(async r=>({id:r.id,email:await open(secret,r.digest+":recipient",String(r.recipient_cipher)),from:r.date_from,to:r.date_to,expiresAt:new Date(Number(r.expires_at)).toISOString(),openedAt:r.opened_at?new Date(Number(r.opened_at)).toISOString():null})));
      return {shares};
    },
    async revoke(actor:string,input:unknown){
      const {id}=z.object({id:z.uuid()}).strict().parse(input);
      const r=await db.prepare("DELETE FROM report_share WHERE id=? AND "+member).bind(id,actor).run();
      if(!r.meta.changes)throw unavailable(); return {revoked:true};
    },
    async request(input:unknown){
      const mail=sender(),{token:t}=shareInput.parse(input),digest=await sha(t),now=Date.now();
      await cleanup(now);
      const row=await db.prepare("SELECT id,digest,issued_by,recipient_hash,recipient_cipher FROM report_share WHERE "+live+" AND access_mode='verified' AND challenge_count<3 AND (challenge_sent_at IS NULL OR challenge_sent_at<=?)").bind(digest,now,now-minute).first<Pending>();
      if(!row)throw unavailable();
      const email=await open(secret,digest+":recipient",row.recipient_cipher),code=random(),proof=await sha(digest+":"+code);
      await reserve(row.issued_by,row.recipient_hash,now);
      const changed=await db.prepare("UPDATE report_share SET challenge_digest=?,challenge_expires=?,challenge_count=challenge_count+1,challenge_attempts=0,challenge_sent_at=? WHERE "+live+" AND access_mode='verified' AND challenge_count<3 AND (challenge_sent_at IS NULL OR challenge_sent_at<=?)").bind(proof,now+15*minute,now,digest,now,now-minute).run();
      if(!changed.meta.changes)throw unavailable();
      const link=new URL("/shared-report",web);link.hash=new URLSearchParams({token:t,verify:code}).toString();
      try{await mail.send({from:INVITE_FROM,to:email,subject:"Verify access to your private care report",text:"Open this link and select View report. No account is needed. The verification link is single-use and expires in 15 minutes.\n\n"+link.href+"\n\nDo not forward this link. If you did not request it, ignore it."});}
      catch{await db.prepare("UPDATE report_share SET challenge_digest=NULL,challenge_expires=0 WHERE digest=? AND challenge_digest=?").bind(digest,proof).run();throw new Failure(503,"Verification email could not be confirmed. Try again in a minute.");}
      return {sent:true};
    },
    async view(input:unknown){
      const {token:t,code}=shareInput.extend({code:token.optional()}).parse(input),digest=await sha(t),now=Date.now();
      await cleanup(now);
      if(!code){
        // Only shares explicitly created in single-use mode are eligible.
        // A D1 batch reads and consumes the encrypted snapshot atomically.
        // Concurrent opens, scanners (GET only), and replay cannot obtain it.
        const condition=live+" AND access_mode='single' AND opened_at IS NULL";
        const [read,consume]=await db.batch<{snapshot_cipher:string}>([
          db.prepare("SELECT snapshot_cipher FROM report_share WHERE "+condition).bind(digest,now),
          db.prepare("UPDATE report_share SET opened_at=?,snapshot_cipher='' WHERE "+condition).bind(now,digest,now)
        ]);
        const row=read.results[0];
        if(row&&consume.meta.changes===1)return JSON.parse(await open(secret,digest+":snapshot",row.snapshot_cipher));
        // Previously sent report links retain their original verification policy.
        if(await db.prepare("SELECT 1 FROM report_share WHERE "+live+" AND access_mode='verified'").bind(digest,now).first())return {verificationRequired:true};
        throw unavailable();
      }
      const proof=await sha(digest+":"+code);
      const [attempt,match]=await db.batch<{snapshot_cipher:string}>([
        db.prepare("UPDATE report_share SET challenge_attempts=challenge_attempts+1 WHERE "+live+" AND access_mode='verified' AND challenge_expires>? AND challenge_attempts<5 AND challenge_digest IS NOT NULL AND challenge_digest<>?").bind(digest,now,now,proof),
        db.prepare("UPDATE report_share SET challenge_digest=NULL,challenge_expires=0 WHERE "+live+" AND access_mode='verified' AND challenge_expires>? AND challenge_attempts<5 AND challenge_digest=? RETURNING snapshot_cipher").bind(digest,now,now,proof)
      ]);
      const row=match.results[0];if(!row||attempt.meta.changes)throw unavailable();
      return JSON.parse(await open(secret,digest+":snapshot",String(row.snapshot_cipher)));
    }
  };
}

const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow, noarchive","Cross-Origin-Resource-Policy":"same-origin"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers});
export async function sharedReportRoute(request:Request,env:ProfileEmailEnv,web:string,getActor:()=>Promise<string|null>){
  const path=new URL(request.url).pathname;
  if(request.method==="GET"&&path==="/shared-report")return new Response(sharedReportPage,{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}});
  if(request.method==="GET"&&path==="/shared-report/app.js")return new Response(sharedReportJs,{headers:{...headers,"Content-Type":"text/javascript; charset=utf-8"}});
  if(request.method!=="POST")return json({error:"Not found"},404);
  if(request.headers.get("Origin")!==web)return json({error:"Origin denied"},403);
  if(!["/shared-report/request","/shared-report/view","/shared-report/create","/shared-report/list","/shared-report/revoke","/shared-report/contact","/shared-report/save-contact","/shared-report/clear-contact"].includes(path))return json({error:"Not found"},404);
  const api=reportShares(env,web),isPublic=path.endsWith("/request")||path.endsWith("/view"),actor=isPublic?null:await getActor();
  if(!isPublic&&!actor)return json({error:"Sign in first"},401);
  const reader=request.body?.getReader();if(!reader)return json({error:"Invalid request"},400);
  const decoder=new TextDecoder();let raw="",size=0;
  try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>4096){await reader.cancel();return json({error:"Request too large"},413);}raw+=decoder.decode(next.value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
  let input;try{input=JSON.parse(raw);}catch{return json({error:"Invalid request"},400);}
  if(path.endsWith("/contact"))return json(await pediatricianContact(env.DB,env.BETTER_AUTH_SECRET,actor!).get(input));
  if(path.endsWith("/save-contact"))return json(await pediatricianContact(env.DB,env.BETTER_AUTH_SECRET,actor!).save(input));
  if(path.endsWith("/clear-contact"))return json(await pediatricianContact(env.DB,env.BETTER_AUTH_SECRET,actor!).clear(input));
  if(path.endsWith("/request"))return json(await api.request(input),202);
  if(path.endsWith("/view"))return json(await api.view(input));
  if(path.endsWith("/create"))return json(await api.create(actor!,input),202);
  if(path.endsWith("/list"))return json(await api.list(actor!,input));
  return json(await api.revoke(actor!,input));
}
