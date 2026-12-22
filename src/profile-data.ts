import {strToU8,zipSync,type Zippable} from "fflate";
import * as z from "zod";
import {Failure} from "./store.ts";

const capPhotos=4*1024*1024,capEntries=5000;
const owner="EXISTS(SELECT 1 FROM membership WHERE child_id=c.id AND actor_id=? AND role='owner')";
export function assertProfileId(id:unknown){return z.uuid().parse(id);}
export async function requireOwner(db:D1Database,childId:string,actor:string){
  const result=await db.prepare("SELECT id,label,timezone,archived_at FROM child c WHERE c.id=? AND "+owner)
    .bind(childId,actor).first<{id:string,label:string,timezone:string,archived_at:string|null}>();
  if(!result)throw new Failure(404,"Owned profile unavailable.");
  return result;
}

type Entry={id:string;kind:string;occurred_at:string;recorded_at:string;details:string};
type Image={event_id:string;photo:number[]};
type Bounds={childId:string;from?:string;through?:string};
const rangeSchema=z.object({childId:z.uuid(),from:z.iso.date().optional(),through:z.iso.date().optional()}).strict()
  .refine(({from,through})=>!from||!through||from<=through,"The end date must be on or after the start date");

export async function exportProfile(db:D1Database,actor:string,input:Bounds){
  const {childId,from,through}=rangeSchema.parse(input);
  const low=from?from+"T00:00:00.000Z":"0000-01-01T00:00:00.000Z";
  const high=through?through+"T23:59:59.999Z":"9999-12-31T23:59:59.999Z";
  const profile=db.prepare("SELECT id,label,timezone,archived_at FROM child c WHERE c.id=? AND "+owner).bind(childId,actor);
  const accessible=" FROM event e JOIN child c ON c.id=e.child_id WHERE e.child_id=? AND e.occurred_at BETWEEN ? AND ? AND "+owner;
  const photos=" FROM care_entry_photo p JOIN event e ON e.id=p.event_id JOIN child c ON c.id=e.child_id WHERE e.child_id=? AND e.occurred_at BETWEEN ? AND ? AND "+owner;
  const args=[childId,low,high,actor];
  const [p,count,bytes,entries,images]=await db.batch([
    profile,
    db.prepare("SELECT count(*) AS n"+accessible).bind(...args),
    db.prepare("SELECT COALESCE(sum(length(p.photo)),0) AS n"+photos).bind(...args),
    db.prepare("SELECT e.id,e.kind,e.occurred_at,e.recorded_at,e.details"+accessible+" ORDER BY e.occurred_at,e.id LIMIT ?").bind(...args,capEntries+1),
    db.prepare("SELECT p.event_id,p.photo"+photos+" AND (SELECT COALESCE(sum(length(p.photo)),0)"+photos+")<=?").bind(...args,...args,capPhotos),
  ]);
  if(!p.results.length)throw new Failure(404,"Owned profile unavailable.");
  if(Number((count.results[0] as {n:number}).n)>capEntries||Number((bytes.results[0] as {n:number}).n)>capPhotos){
    throw new Failure(413,"This export is too large. Choose a shorter date range.");
  }
  const fileNames=new Map((images.results as unknown as Image[]).map(x=>[x.event_id,"photos/"+assertProfileId(x.event_id)+".jpg"]));
  const archive:Zippable=Object.create(null);
  for(const x of images.results as unknown as Image[])archive[fileNames.get(x.event_id)!]=Uint8Array.from(x.photo);
  archive["care-entries.json"]=strToU8(JSON.stringify({
    format:"wilhelmina-care-export",formatVersion:1,exportedAt:new Date().toISOString(),
    profile:p.results[0],range:{from:from??null,through:through??null,timeZone:"UTC"},
    events:(entries.results as unknown as Entry[]).map(e=>({
      id:e.id,type:e.kind,occurredAt:e.occurred_at,recordedAt:e.recorded_at,details:JSON.parse(e.details),photo:fileNames.get(e.id)??null,
    })),
  },null,2));
  const zip=zipSync(archive,{level:0});
  return new Response(new Uint8Array(zip),{headers:{
    "Cache-Control":"private, no-store","Content-Type":"application/zip","Content-Disposition":'attachment; filename="wilhelmina-care-export.zip"',
    "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Cross-Origin-Resource-Policy":"same-origin",
  }});
}

export async function deleteProfile(db:D1Database,actor:string,sessionId:string,input:unknown){
  const {childId,confirm}=z.object({childId:z.uuid(),confirm:z.literal("DELETE")}).strict().parse(input);
  const op=crypto.randomUUID(),now=Date.now();
  const granted=" AND EXISTS(SELECT 1 FROM profile_deletion d WHERE d.child_id=? AND d.operation_id=?)";
  const [mark,,,,,removed]=await db.batch([
    db.prepare(`INSERT INTO profile_deletion(child_id,operation_id,deleted_at)
      SELECT c.id,?,? FROM child c WHERE c.id=? AND ${owner} AND EXISTS(
        SELECT 1 FROM profile_delete_proof p WHERE p.child_id=c.id AND p.actor_id=? AND p.session_id=? AND p.expires_at>?)
      ON CONFLICT DO NOTHING RETURNING child_id`).bind(op,new Date(now).toISOString(),childId,actor,actor,sessionId,now),
    db.prepare("DELETE FROM profile_mcp_read_access WHERE child_id=?"+granted).bind(childId,childId,op),
    db.prepare("DELETE FROM invitation WHERE child_id=?"+granted).bind(childId,childId,op),
    db.prepare("DELETE FROM event WHERE child_id=?"+granted).bind(childId,childId,op),
    db.prepare("DELETE FROM membership WHERE child_id=?"+granted).bind(childId,childId,op),
    db.prepare("DELETE FROM child WHERE id=?"+granted+" RETURNING id").bind(childId,childId,op),
  ]);
  if(!mark.results.length||!removed.results.length){
    await requireOwner(db,childId,actor);
    throw new Failure(403,"Confirm your passkey for this profile again before deleting.");
  }
  return {deleted:confirm==="DELETE"};
}
