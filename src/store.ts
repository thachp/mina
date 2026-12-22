import * as z from "zod";
const uuid = z.uuid();
const instant = z.iso.datetime({offset:true}).transform(x => new Date(x).toISOString());
const volume = z.number().positive().max(10000);
const drink = z.object({
  milk: z.string().trim().min(1).max(60).optional(),
  bottle: z.string().trim().min(1).max(60).optional(),
  offeredMl: volume.optional(), consumedMl: z.number().nonnegative().max(10000).optional(),
  certainty: z.enum(["measured","estimated","unknown"]),
  kcalPerFluidOz: z.number().positive().max(100).optional(),
}).strict().refine(d => (d.consumedMl === undefined) === (d.certainty === "unknown"), "Set consumed amount only if measured or estimated")
  .refine(d => d.offeredMl == null || d.consumedMl == null || d.consumedMl <= d.offeredMl, "Consumed cannot exceed offered");
export const lengthMeasurement=z.object({
  value:z.number().positive(),unit:z.enum(["in","cm"]),source:z.enum(["home","clinic","unknown"]).default("unknown"),
}).strict().refine(d=>d.value*(d.unit==="in"?2.54:1)<=300,"Length is outside the supported range");
const time = { occurredAt: instant };
const careEvent=z.discriminatedUnion("kind", [
    z.object({...time,kind:z.literal("feeding"),details:drink}).strict(),
    z.object({...time,kind:z.literal("diaper"),details:z.object({type:z.enum(["wet","soiled","both"])}).strict()}).strict(),
    z.object({...time,kind:z.literal("sleep"),details:z.object({endedAt:instant.optional(),startEstimated:z.boolean().optional(),endEstimated:z.boolean().optional()}).strict().refine(d=>!d.endEstimated||!!d.endedAt,"An estimated end requires a time")}).strict(),
    z.object({...time,kind:z.literal("weight"),details:z.object({value:z.number().positive().max(500),unit:z.enum(["kg","lb","oz"])}).strict()}).strict(),
    z.object({...time,kind:z.literal("length"),details:lengthMeasurement}).strict(),
    z.object({...time,kind:z.literal("observation"),details:z.object({note:z.string().trim().min(1).max(500)}).strict()}).strict(),
  ]);
const validSleep=({event:e}:{event:z.infer<typeof careEvent>})=>e.kind!=="sleep"||!e.details.endedAt||e.details.endedAt>e.occurredAt;
export const eventInput = z.object({childId:uuid,idempotencyKey:uuid,event:careEvent}).strict().refine(validSleep,"Sleep end must follow start");
export const editInput = z.object({childId:uuid,eventId:uuid,expectedVersion:z.number().int().min(0).max(1_000_000),event:careEvent}).strict().refine(validSleep,"Sleep end must follow start");
export const mcpEventInput=eventInput.safeExtend({attachImage:z.boolean().optional()});
export const photoInput=z.object({eventId:uuid}).strict();
export const queryInput = z.object({
  childId:uuid, from:instant, to:instant,
  kind:z.enum(["feeding","diaper","sleep","weight","length","observation"]).optional(),
  cursor:z.object({at:instant,id:uuid}).strict().optional(),
  limit:z.number().int().min(1).max(100).default(50),
}).strict().refine(q => Date.parse(q.to) > Date.parse(q.from) && Date.parse(q.to)-Date.parse(q.from) <= 93*86400000, "Choose a date range of at most 93 days");
export const profileInput=z.object({label:z.string().trim().min(1).max(60),timezone:z.string().max(80).refine(x=>{try{new Intl.DateTimeFormat("en",{timeZone:x});return true;}catch{return false;}})}).strict();
const accountIdInput=z.string().trim().min(1).max(128);
export const inviteInput=z.object({childId:uuid,accountId:accountIdInput}).strict();
export const archiveInput=z.object({childId:uuid,confirmed:z.literal(true)}).strict();
export const acceptInput=z.object({code:uuid}).strict();
const id = () => crypto.randomUUID();
const digest = async (x: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(x))),b=>b.toString(16).padStart(2,"0")).join("");
export class Failure extends Error { readonly status: number; constructor(status: number,message: string){super(message);this.status=status;} }
const deny = () => new Failure(403,"Access denied");
interface EventRow {
  id: string; kind: string; occurred_at: string; recorded_at: string; actor_id: string; details: string; has_photo?: number; remove_photo?: number; version?: number; can_edit?: number;
}
export function tracker(db: D1Database, actor: string, channel:"manage"|"mcp"|"web"="manage",connection=""){
  const stmt = (sql: string,...args: (string | number)[])=>db.prepare(sql).bind(...args);
  const active=" AND c.archived_at IS NULL";
  const owner="EXISTS(SELECT 1 FROM membership WHERE child_id=? AND actor_id=? AND role='owner')";
  const mode=active+(channel==="mcp"?" AND c.web_only=0":channel==="web"?" AND c.web_only=1":"");
  const connected = `EXISTS(SELECT 1 FROM "oauthConsent" o JOIN "oauthClient" oc ON oc."clientId"=o."clientId"
      WHERE o."userId"=m.actor_id AND o."clientId"=? AND COALESCE(oc.disabled,0)=0
      AND EXISTS(SELECT 1 FROM json_each(o.scopes) WHERE value='mcp:access'))`;
  const readGrant = `m.role='owner' AND ${connected} AND EXISTS(SELECT 1 FROM profile_mcp_read_access g
      WHERE g.child_id=c.id AND g.actor_id=m.actor_id AND g.client_id=?)`;
  // Browser members may read either profile mode. Mutation predicates still use mode.
  const readMode=channel==="web"?active:channel==="mcp"&&connection?active+` AND (c.web_only=0 OR (${readGrant}))`:mode;
  const readArgs=channel==="mcp"&&connection?[connection,connection]:[];
  const access=(childCondition:string,reading=false)=>"EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id WHERE "+childCondition+" AND m.actor_id=?"+(reading?readMode:mode)+")";
  const versionSql="COALESCE((SELECT MAX(r.version) FROM event_revision r WHERE r.event_id=event.id),0)";
  const editAccess=`EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id
    WHERE m.child_id=event.child_id AND m.actor_id=? AND (m.role='owner' OR event.actor_id=m.actor_id)${mode})`;
  return {
    async list(){
      const state=channel==="mcp"?"":",c.web_only AS webOnly";
      const where=channel==="mcp"?readMode:active;
      return (await stmt("SELECT c.id,c.label,c.timezone,m.role"+state+" FROM child c JOIN membership m ON m.child_id=c.id WHERE m.actor_id=?"+where+" ORDER BY c.id",actor,...readArgs).all()).results;
    },
    async create(input: unknown){
      const {label,timezone}=profileInput.parse(input);
      const childId=id();
      await db.batch([stmt("INSERT INTO child (id,label,timezone,web_only) VALUES (?,?,?,?)",childId,label,timezone,channel==="web"?1:0),stmt("INSERT INTO membership VALUES (?,?,'owner')",childId,actor)]);
      return {childId,label,timezone};
    },
    async listArchived(){
      if(channel!=="manage")throw deny();
      return (await stmt("SELECT c.id,c.label,c.archived_at AS archivedAt FROM child c JOIN membership m ON m.child_id=c.id WHERE m.actor_id=? AND m.role='owner' AND c.archived_at IS NOT NULL ORDER BY c.archived_at DESC",actor).all()).results;
    },
    async archive(input:unknown){
      if(channel==="mcp"&&!connection)throw deny();
      const {childId}=archiveInput.parse(input);
      const [profile]=await db.batch<{archivedAt:string}>([
        stmt("UPDATE child SET archived_at=COALESCE(archived_at,?) WHERE id=? AND "+owner+" RETURNING archived_at AS archivedAt",new Date().toISOString(),childId,childId,actor),
        stmt("DELETE FROM invitation WHERE child_id=? AND accepted_at IS NULL AND "+owner,childId,childId,actor),
        stmt("DELETE FROM profile_mcp_read_access WHERE child_id=? AND "+owner,childId,childId,actor),
      ]);
      if(!profile.results.length)throw deny();
      return {archived:true,archivedAt:profile.results[0].archivedAt};
    },
    async restore(input:unknown){
      if(channel!=="manage")throw deny();
      const {childId}=archiveInput.parse(input);
      const result=await stmt("UPDATE child SET archived_at=NULL WHERE id=? AND archived_at IS NOT NULL AND "+owner,childId,childId,actor).run();
      if(!result.meta.changes)throw deny();
      return {restored:true};
    },
    async makeWebOnly(child:unknown){
      if(channel!=="web")throw deny();
      const childId=uuid.parse(child);
      const result=await stmt("UPDATE child SET web_only=1 WHERE id=? AND archived_at IS NULL AND EXISTS(SELECT 1 FROM membership WHERE child_id=? AND actor_id=? AND role='owner')",childId,childId,actor).run();
      if(!result.meta.changes)throw deny();
      return {webOnly:true};
    },
    async connections(child:unknown){
      if(channel!=="web")throw deny();
      const childId=uuid.parse(child);
      const options = await stmt(`SELECT DISTINCT o."clientId" AS id, oc.name, oc."redirectUris" AS redirects,
        EXISTS(SELECT 1 FROM profile_mcp_read_access g WHERE g.child_id=c.id AND g.actor_id=m.actor_id AND g.client_id=o."clientId") AS enabled
        FROM membership m JOIN child c ON c.id=m.child_id JOIN "oauthConsent" o ON o."userId"=m.actor_id
        JOIN "oauthClient" oc ON oc."clientId"=o."clientId"
        WHERE c.id=? AND c.archived_at IS NULL AND c.web_only=1 AND m.actor_id=? AND m.role='owner' AND COALESCE(oc.disabled,0)=0
        AND EXISTS(SELECT 1 FROM json_each(o.scopes) WHERE value='mcp:access') ORDER BY id`,childId,actor).all();
      return {connections:options.results.map(({id,name,redirects,enabled})=>{
        const callbacks=JSON.parse(String(redirects)) as string[];
        return {id,name,enabled,hosts:[...new Set(callbacks.map(uri=>new URL(uri).hostname))].join(", ")};
      })};
    },
    async setConnection(input:unknown){
      if(channel!=="web")throw deny();
      const {childId,clientId,enabled,confirmed}=z.object({childId:uuid,clientId:z.string().min(1).max(256),enabled:z.boolean(),confirmed:z.literal(true).optional()}).strict().parse(input);
      if(enabled&&!confirmed)throw new Failure(400,"Confirm read access for this connection.");
      if(!enabled){
        await stmt("DELETE FROM profile_mcp_read_access WHERE child_id=? AND actor_id=? AND client_id=?",childId,actor,clientId).run();
        return {enabled};
      }
      const result=await stmt(`INSERT OR IGNORE INTO profile_mcp_read_access
        SELECT c.id,m.actor_id,? FROM membership m JOIN child c ON c.id=m.child_id
        WHERE c.id=? AND c.archived_at IS NULL AND c.web_only=1 AND m.actor_id=? AND m.role='owner' AND ${connected}`,clientId,childId,actor,clientId).run();
      if(!result.meta.changes && !(await this.connections(childId)).connections.some(x=>x.id===clientId&&x.enabled===1))throw deny();
      return {enabled};
    },
    async prepareInvite(input:unknown,web:string){
      const {childId,accountId}=inviteInput.parse(input);
      if(accountId===actor)throw new Failure(400,"Choose the other caregiver's account ID");
      const allowed=await stmt("SELECT 1 AS allowed FROM membership m JOIN child c ON c.id=m.child_id WHERE m.child_id=? AND m.actor_id=? AND m.role='owner'"+active,childId,actor).first();
      if(!allowed)throw deny();
      const review=new URL("/manage",web);
      review.hash=new URLSearchParams({inviteProfile:childId,inviteAccount:accountId}).toString();
      return {reviewUrl:review.href,status:"Owner confirmation required. No invitation created or sent."};
    },
    async invite(childId: string,input: unknown){
      const {accountId}=z.object({accountId:accountIdInput}).strict().parse(input);
      if(accountId===actor) throw new Failure(400,"Choose the other caregiver's account ID");
      const code=id(), expires=Date.now()+86400000;
      const result=await stmt("INSERT INTO invitation(digest,child_id,invitee,expires_at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id WHERE m.child_id=? AND m.actor_id=? AND m.role='owner'"+active+")",await digest(code),childId,accountId,expires,childId,actor).run();
      if(!result.meta.changes) throw deny();
      return {code,expiresAt:new Date(expires).toISOString()};
    },
    async accept(input: unknown){
      const {code}=acceptInput.parse(input);
      const row=await stmt("UPDATE invitation SET accepted_at=? WHERE digest=? AND invitee=? AND accepted_at IS NULL AND expires_at>? AND EXISTS(SELECT 1 FROM child WHERE child.id=invitation.child_id AND child.archived_at IS NULL) RETURNING child_id",Date.now(),await digest(code),actor,Date.now()).first();
      if(!row) throw deny();
      return {childId:row.child_id};
    },
    async revoke(childId: string,input: unknown){
      const {accountId}=z.object({accountId:accountIdInput}).strict().parse(input);
      const allowed="EXISTS(SELECT 1 FROM membership WHERE child_id=? AND actor_id=? AND role='owner')";
      const [owner]=await db.batch([
        stmt("SELECT 1 AS allowed WHERE "+allowed,childId,actor),
        stmt("DELETE FROM invitation WHERE child_id=? AND invitee=? AND "+allowed,childId,accountId,childId,actor),
        stmt("DELETE FROM membership WHERE child_id=? AND actor_id=? AND role='caregiver' AND "+allowed,childId,accountId,childId,actor)
      ]);
      if(!owner.results.length) throw deny();
      return {ok:true};
    },
    async photoLink(input:unknown,web:string){
      const {eventId}=photoInput.parse(input);
      if(channel!=="mcp"||!connection)throw deny();
      const row=await stmt("SELECT 1 AS allowed FROM event WHERE id=? AND "+access("m.child_id=event.child_id",true),eventId,actor,...readArgs).first();
      if(!row)throw deny();
      return {uploadUrl:new URL("/log/attach/"+eventId,web).href,photoAttached:false};
    },
    async log(input: unknown){
      const {childId,idempotencyKey:key,event:{kind,occurredAt,details}}=eventInput.parse(input);
      const payload=JSON.stringify(details), rowId=id();
      const [,found]=await db.batch([
        stmt("INSERT INTO event SELECT ?,?,?,?,?,?,?,? WHERE "+access("m.child_id=?")+" ON CONFLICT(child_id,actor_id,key) DO NOTHING",rowId,childId,actor,kind,occurredAt,new Date().toISOString(),key,payload,childId,actor),
        stmt("SELECT id,kind,COALESCE((SELECT old_occurred_at FROM event_revision WHERE event_id=event.id AND version=1),occurred_at) AS occurred_at,COALESCE((SELECT old_details FROM event_revision WHERE event_id=event.id AND version=1),details) AS details FROM event WHERE child_id=? AND actor_id=? AND key=? AND "+access("m.child_id=?"),childId,actor,key,childId,actor)
      ]);
      const row=found.results[0] as EventRow | undefined;
      if(!row) throw deny();
      if(row.kind!==kind || row.occurred_at!==occurredAt || row.details!==payload) throw new Failure(409,"That logging key belongs to a different event");
      return {eventId:row.id,occurredAt};
    },
    async edit(input:unknown){
      if(channel!=="web"&&!(channel==="mcp"&&connection))throw deny();
      const {childId,eventId,expectedVersion,event:{kind,occurredAt,details}}=editInput.parse(input);
      if(channel==="web"&&kind==="observation")throw deny();
      const revision=id(),payload=JSON.stringify(details),now=new Date().toISOString();
      const match="id=? AND child_id=? AND "+editAccess;
      const [prior,change,known]=await db.batch<EventRow>([
        stmt(`INSERT INTO event_revision(revision_id,event_id,version,old_occurred_at,old_details,changed_at,changed_by)
          SELECT ?,id,?+1,occurred_at,details,?,? FROM event WHERE ${match}
          AND kind=? AND ${versionSql}=? AND (occurred_at<>? OR details<>?)
          RETURNING event_id AS id`,revision,expectedVersion,now,actor,eventId,childId,actor,kind,expectedVersion,occurredAt,payload),
        stmt(`UPDATE event SET occurred_at=?,details=? WHERE ${match}
          AND EXISTS(SELECT 1 FROM event_revision r WHERE r.revision_id=? AND r.event_id=event.id)
          RETURNING id`,occurredAt,payload,eventId,childId,actor,revision),
        stmt(`SELECT kind,occurred_at,details,${versionSql} AS version FROM event WHERE ${match}`,eventId,childId,actor)
      ]);
      if(prior.results.length&&change.results.length)return {eventId,version:expectedVersion+1,updated:true};
      const current=known.results[0];
      if(!current)throw deny();
      if(current.kind!==kind)throw new Failure(400,"An edit cannot change the event type.");
      if(current.version!==expectedVersion)throw new Failure(409,"This entry changed since you opened it. Refresh and review it before editing.");
      return {eventId,version:expectedVersion,updated:false};
    },
    async query(input: unknown){
      const q=queryInput.parse(input);
      const args: (string | number)[]=[q.childId,q.from,q.to,actor,...readArgs];
      let filter=channel==="mcp"&&connection?" AND (kind IN ('feeding','diaper','sleep','weight') OR EXISTS(SELECT 1 FROM child legacy WHERE legacy.id=event.child_id AND legacy.web_only=0))":"";
      if(q.kind){filter+=" AND kind=?";args.push(q.kind);}
      const descending=channel==="web";
      if(q.cursor){filter+=descending?" AND (occurred_at,id)<(?,?)":" AND (occurred_at,id)>(?,?)";args.push(q.cursor.at,q.cursor.id);}
      const photos=channel==="web"?`,EXISTS(SELECT 1 FROM care_entry_photo p WHERE p.event_id=event.id) AS has_photo,
        EXISTS(SELECT 1 FROM care_entry_photo p JOIN membership m ON m.child_id=event.child_id
          WHERE p.event_id=event.id AND m.actor_id=? AND (p.uploader_id=m.actor_id OR m.role='owner')) AS remove_photo,
         ${editAccess} AS can_edit`:"";
      const [permission,data]=await db.batch([
        stmt("SELECT c.timezone FROM membership m JOIN child c ON c.id=m.child_id WHERE m.child_id=? AND m.actor_id=?"+readMode,q.childId,actor,...readArgs),
        stmt("SELECT id,kind,occurred_at,recorded_at,actor_id,details,"+versionSql+" AS version"+photos+" FROM event WHERE child_id=? AND occurred_at>=? AND occurred_at<? AND "+access("m.child_id=event.child_id",true)+filter+(descending?" ORDER BY occurred_at DESC,id DESC LIMIT ?":" ORDER BY occurred_at,id LIMIT ?"),...(channel==="web"?[actor,actor]:[]),...args,q.limit+1)
      ]);
      if(!permission.results.length) throw deny();
      const page=(data.results as unknown as EventRow[]).slice(0,q.limit);
      const last=page.at(-1);
      return {timezone:(permission.results[0] as {timezone: string}).timezone,events:page.map(e=>({id:e.id,kind:e.kind,occurredAt:e.occurred_at,recordedAt:e.recorded_at,recordedBy:e.actor_id,version:e.version,details:JSON.parse(e.details),...(channel==="web"?{hasPhoto:!!e.has_photo,canRemovePhoto:!!e.remove_photo,canEdit:!!e.can_edit&&e.kind!=="observation"}:{})})),nextCursor:last&&data.results.length>q.limit?{at:last.occurred_at,id:last.id}:null};
    }
  };
}
