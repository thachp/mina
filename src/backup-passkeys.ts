import {betterAuth} from "better-auth";
import {APIError} from "better-auth/api";
import {passkey} from "@better-auth/passkey";
import * as z from "zod";
import {assertProfileId,requireOwner} from "./profile-data.ts";
import {Failure} from "./store.ts";

const proofAge=3*60_000;
const cookieAuth="mina-backup-reauth";
const cookieRegister="mina-backup-register";
const passkeyResponse=z.object({response:z.object({id:z.string().min(1).max(2000)}).passthrough()}).strict();
const json=(data:unknown,status=200,source?:Response)=>{
  const headers=new Headers({"Cache-Control":"no-store","Content-Type":"application/json"});
  for(const c of source?.headers.getSetCookie()??[])headers.append("Set-Cookie",c);
  return new Response(JSON.stringify(data),{status,headers});
};
async function credentialBody(request:Request){
  const body=request.body?.getReader();
  if(!body)throw new Failure(400,"A passkey response is required.");
  const decoder=new TextDecoder();
  let raw="",size=0;
  try{
    for(;;){const part=await body.read();if(part.done)break;size+=part.value.byteLength;if(size>80_000){await body.cancel();throw new Failure(413,"Passkey response is too large.");}raw+=decoder.decode(part.value,{stream:true});}
    raw+=decoder.decode();
  }finally{body.releaseLock();}
  let value:unknown;try{value=JSON.parse(raw);}catch{throw new Failure(400,"Invalid passkey response.");}
  return passkeyResponse.parse(value);
}

export async function backupPasskeys(request:Request,db:D1Database,options:Parameters<typeof betterAuth>[0],rpID:string,actor:string,sessionId:string){
  const url=new URL(request.url),path=url.pathname,origin=url.origin;
  const deleting=path==="/manage/data/delete-reauth-options"||path==="/manage/data/delete-reauth";
  const routes=["/manage/passkeys/reauth-options","/manage/passkeys/reauth","/manage/passkeys/register-options","/manage/passkeys/register"];
  if(!deleting&&!routes.includes(path))return json({error:"Not found"},404);
  const reauth=deleting||path.includes("/reauth");
  const childId=deleting?assertProfileId(url.searchParams.get("profile")):null;
  if(childId)await requireOwner(db,childId,actor);
  const start=path.endsWith("-options");
  if(!reauth&&!(await db.prepare("SELECT 1 AS valid FROM backup_passkey_proof WHERE session_id=? AND actor_id=? AND expires_at>?")
    .bind(sessionId,actor,Date.now()).first()))throw new Failure(403,"First confirm your current passkey.");
  const secure=betterAuth({...options,session:{freshAge:180},plugins:[passkey({
    rpID,rpName:"Mina",origin,
    advanced:{webAuthnChallengeCookie:childId?"mina-delete-"+childId:reauth?cookieAuth:cookieRegister},
    authenticatorSelection:{residentKey:"required",userVerification:"required"},
    registration:{
      requireSession:true,
      afterVerification:async({user,context})=>{
        if(reauth||user.id!==actor||context!==sessionId)throw new APIError("FORBIDDEN",{message:"Backup enrollment expired. Confirm your current passkey again."});
        const result=await db.prepare(`DELETE FROM backup_passkey_proof
          WHERE session_id=? AND actor_id=? AND expires_at>?
          AND (SELECT COUNT(*) FROM passkey WHERE userId=?)<5`).bind(sessionId,actor,Date.now(),actor).run();
        if(!result.meta.changes)throw new APIError("FORBIDDEN",{message:"Confirmation expired, or you already have five passkeys."});
        return {userId:actor,name:"Backup passkey"};
      }
    }
  })]});
  const common="/api/auth/passkey/";
  if(start){
    const target=new URL(common+(reauth?"generate-authenticate-options":"generate-register-options"),origin);
    if(!reauth)target.searchParams.set("context",sessionId);
    const r=await secure.handler(new Request(target,{headers:request.headers}));
    const h=new Headers(r.headers);h.set("Cache-Control","no-store");
    return new Response(r.body,{status:r.status,headers:h});
  }
  const data=await credentialBody(request);
  if(reauth){
    const owns=await db.prepare("SELECT 1 AS allowed FROM passkey WHERE credentialID=? AND userId=?").bind(data.response.id,actor).first();
    if(!owns)throw new Failure(403,"Use a passkey for this same Mina account.");
  }
  const target=new URL(common+(reauth?"verify-authentication":"verify-registration"),origin);
  const r=await secure.handler(new Request(target,{method:"POST",headers:request.headers,body:JSON.stringify(data)}));
  if(!r.ok){const b=await r.json<{message?:string}>();return json({error:b.message??"Passkey verification failed."},r.status,r);}
  if(!reauth)return json({added:true},200,r);
  const verified=await r.json<{user?:{id?:string};session?:{id?:string;userId?:string}}>();
  const {session,user}=verified;
  if(!session?.id||session.userId!==actor||user?.id!==actor)throw new Failure(403,"Use a passkey for this same Mina account.");
  const now=Date.now();
  if(childId){
    await db.batch([
      db.prepare("DELETE FROM profile_delete_proof WHERE expires_at<=?").bind(now),
      db.prepare("INSERT INTO profile_delete_proof(session_id,child_id,actor_id,expires_at) VALUES (?,?,?,?)").bind(session.id,childId,actor,now+proofAge)
    ]);
    return json({verified:true},200,r);
  }
  await db.batch([
    db.prepare("DELETE FROM backup_passkey_proof WHERE expires_at<=?").bind(now),
    db.prepare("INSERT INTO backup_passkey_proof(session_id,actor_id,expires_at) VALUES (?,?,?)").bind(session.id,actor,now+proofAge)
  ]);
  return json({verified:true},200,r);
}
