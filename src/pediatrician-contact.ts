import * as z from "zod";
import {Failure} from "./store.ts";

export const pediatricianEmail=z.string().trim().max(254).email().refine(x=>/^[a-z0-9_+.-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(x)).transform(x=>x.toLowerCase());
const contactInput=z.object({name:z.string().trim().max(100),email:pediatricianEmail}).strict();
const enc=new TextEncoder(),dec=new TextDecoder();
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
const unhex=(s:string)=>Uint8Array.from(s.match(/../g)??[],x=>parseInt(x,16));
const key=async(secret:string,usage:KeyUsage)=>crypto.subtle.importKey("raw",await crypto.subtle.digest("SHA-256",enc.encode(secret+"\0mina-pediatrician-v1")),"AES-GCM",false,[usage]);
async function seal(secret:string,id:string,revision:string,data:string){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  return hex(iv)+":"+hex(new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(id+":"+revision)},await key(secret,"encrypt"),enc.encode(data))));
}
async function open(secret:string,id:string,revision:string,cipher:string){
  const [iv,data]=cipher.split(":");
  return contactInput.parse(JSON.parse(dec.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unhex(iv),additionalData:enc.encode(id+":"+revision)},await key(secret,"decrypt"),unhex(data)))));
}
const owner="EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id WHERE c.id=? AND m.actor_id=? AND m.role='owner' AND c.archived_at IS NULL)";
const denied=()=>new Failure(403,"Pediatrician contact unavailable for this profile.");
const conflict=()=>new Failure(409,"Contact changed or access is unavailable. Refresh and review it again.");
export function pediatricianContact(db:D1Database,secret:string,actor:string){
  return {
    async get(input:unknown,mcp=false){
      const {childId}=z.object({childId:z.uuid()}).strict().parse(input);
      const row=await db.prepare(`SELECT m.role,p.contact_cipher,p.revision FROM membership m JOIN child c ON c.id=m.child_id
        LEFT JOIN profile_pediatrician p ON p.child_id=c.id WHERE c.id=? AND m.actor_id=? AND c.archived_at IS NULL`+(mcp?" AND c.web_only=0":"")).bind(childId,actor).first<{role:string,contact_cipher:string|null,revision:string|null}>();
      if(!row)throw denied();
      const contact=row.contact_cipher&&row.revision?{...await open(secret,childId,row.revision,row.contact_cipher),revision:row.revision}:null;
      return {contact,canEdit:row.role==="owner"};
    },
    async save(input:unknown){
      const {childId,expectedRevision,name,email}=contactInput.extend({childId:z.uuid(),expectedRevision:z.uuid().nullable()}).parse(input);
      const revision=crypto.randomUUID(),cipher=await seal(secret,childId,revision,JSON.stringify({name,email}));
      const r=expectedRevision===null
        ?await db.prepare("INSERT OR IGNORE INTO profile_pediatrician(child_id,contact_cipher,revision,updated_at) SELECT ?,?,?,? WHERE "+owner).bind(childId,cipher,revision,Date.now(),childId,actor).run()
        :await db.prepare("UPDATE profile_pediatrician SET contact_cipher=?,revision=?,updated_at=? WHERE child_id=? AND revision=? AND "+owner).bind(cipher,revision,Date.now(),childId,expectedRevision,childId,actor).run();
      if(!r.meta.changes)throw conflict();
      return {contact:{name,email,revision},canEdit:true};
    },
    async clear(input:unknown){
      const {childId,expectedRevision}=z.object({childId:z.uuid(),expectedRevision:z.uuid()}).strict().parse(input);
      const r=await db.prepare("DELETE FROM profile_pediatrician WHERE child_id=? AND revision=? AND "+owner).bind(childId,expectedRevision,childId,actor).run();
      if(!r.meta.changes)throw conflict();
      return {contact:null,canEdit:true};
    }
  };
}
