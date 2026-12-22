import {enrollment} from "./enrollment.ts";
import {Failure} from "./store.ts";

export const INVITE_FROM="invites@wilhelmina.dev";
export interface EmailInviteEnv {
  DB:D1Database;
  EMAIL?:SendEmail;
  EMAIL_INVITE_TO?:string;
  EMAIL_INVITE_OWNER_ID?:string;
}
export function emailRecipient(env:EmailInviteEnv,actor:string){
  const value=env.EMAIL_INVITE_TO?.trim();
  if(!env.EMAIL||!env.EMAIL_INVITE_OWNER_ID||actor!==env.EMAIL_INVITE_OWNER_ID||
     !value||value.length>254||!(/^[a-z0-9_+.-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value)))return null;
  return value;
}
export async function emailInvite(env:EmailInviteEnv,actor:string,webOrigin:string){
  const to=emailRecipient(env,actor);
  if(!to||!env.EMAIL)throw new Failure(403,"Email invites are not available for this account. You can still copy a link.");
  if(webOrigin!=="https://wilhelmina.dev")throw new Failure(503,"The branded invite domain is not configured.");
  const store=enrollment(env.DB);
  const invite=await store.issue(actor,true);
  const link=new URL("/onboard#"+invite.code,webOrigin).href;
  const subject="Your Wilhelmina test invite";
  const text="You've been invited to set up a Wilhelmina test account. Open this private link to create a passkey:\n\n"+link+"\n\nThis link works once and expires in 30 minutes. It does not share any profile or records. Please don’t forward it. If you weren’t expecting an invitation, you can ignore this email.";
  const html='<p>You’ve been invited to set up a Wilhelmina test account.</p><p><a href="'+link+'">Create your passkey</a></p><p>This private link works once and expires in 30 minutes. It does not share any profile or records. Please don’t forward it. If you weren’t expecting an invitation, you can ignore this email.</p>';
  try{
    await env.EMAIL.send({from:INVITE_FROM,to,subject,text,html});
  }catch{
    await store.revokeUnredeemed(invite.code,actor);
    throw new Failure(503,"Email sending couldn’t be confirmed. That link was disabled; copy a fresh invite link instead.");
  }
  return {accepted:true,expiresAt:invite.expiresAt};
}
