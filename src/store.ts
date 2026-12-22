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
const time = { occurredAt: instant };
export const eventInput = z.object({
  childId: uuid, idempotencyKey: uuid,
  event: z.discriminatedUnion("kind", [
    z.object({...time,kind:z.literal("feeding"),details:drink}).strict(),
    z.object({...time,kind:z.literal("diaper"),details:z.object({type:z.enum(["wet","soiled","both"])}).strict()}).strict(),
    z.object({...time,kind:z.literal("sleep"),details:z.object({endedAt:instant.optional()}).strict()}).strict(),
    z.object({...time,kind:z.literal("weight"),details:z.object({value:z.number().positive().max(500),unit:z.enum(["kg","lb","oz"])}).strict()}).strict(),
    z.object({...time,kind:z.literal("observation"),details:z.object({note:z.string().trim().min(1).max(500)}).strict()}).strict(),
  ]),
}).strict().refine(({event:e}) => e.kind !== "sleep" || !e.details.endedAt || e.details.endedAt > e.occurredAt, "Sleep end must follow start");
export const queryInput = z.object({
  childId:uuid, from:instant, to:instant,
  kind:z.enum(["feeding","diaper","sleep","weight","observation"]).optional(),
  cursor:z.object({at:instant,id:uuid}).strict().optional(),
  limit:z.number().int().min(1).max(100).default(50),
}).strict().refine(q => Date.parse(q.to) > Date.parse(q.from) && Date.parse(q.to)-Date.parse(q.from) <= 93*86400000, "Choose a date range of at most 93 days");
const id = () => crypto.randomUUID();
const digest = async (x: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(x))),b=>b.toString(16).padStart(2,"0")).join("");
export class Failure extends Error { readonly status: number; constructor(status: number,message: string){super(message);this.status=status;} }
const deny = () => new Failure(403,"Access denied");
interface EventRow {
  id: string; kind: string; occurred_at: string; recorded_at: string; actor_id: string; details: string;
}
export function tracker(db: D1Database, actor: string, channel:"manage"|"mcp"|"web"="manage"){
  const stmt = (sql: string,...args: (string | number)[])=>db.prepare(sql).bind(...args);
  const mode=channel==="mcp"?" AND c.web_only=0":channel==="web"?" AND c.web_only=1":"";
  const access=(childCondition:string)=>"EXISTS(SELECT 1 FROM membership m JOIN child c ON c.id=m.child_id WHERE "+childCondition+" AND m.actor_id=?"+mode+")";
  return {
    async list(){
      const state=channel==="mcp"?"":",c.web_only AS webOnly";
      const where=channel==="mcp"?" AND c.web_only=0":"";
      return (await stmt("SELECT c.id,c.label,c.timezone,m.role"+state+" FROM child c JOIN membership m ON m.child_id=c.id WHERE m.actor_id=?"+where+" ORDER BY c.id",actor).all()).results;
    },
    async create(input: unknown){
      const {label,timezone}=z.object({label:z.string().trim().min(1).max(60),timezone:z.string().max(80).refine(x=>{try{new Intl.DateTimeFormat("en",{timeZone:x});return true;}catch{return false;}})}).strict().parse(input);
      const childId=id();
      await db.batch([stmt("INSERT INTO child (id,label,timezone,web_only) VALUES (?,?,?,?)",childId,label,timezone,channel==="web"?1:0),stmt("INSERT INTO membership VALUES (?,?,'owner')",childId,actor)]);
      return {childId,label,timezone};
    },
    async makeWebOnly(child:unknown){
      if(channel!=="web")throw deny();
      const childId=uuid.parse(child);
      const result=await stmt("UPDATE child SET web_only=1 WHERE id=? AND EXISTS(SELECT 1 FROM membership WHERE child_id=? AND actor_id=? AND role='owner')",childId,childId,actor).run();
      if(!result.meta.changes)throw deny();
      return {webOnly:true};
    },
    async invite(childId: string,input: unknown){
      const {accountId}=z.object({accountId:z.string().min(1).max(128)}).strict().parse(input);
      if(accountId===actor) throw new Failure(400,"Choose the other caregiver's account ID");
      const code=id(), expires=Date.now()+86400000;
      const result=await stmt("INSERT INTO invitation(digest,child_id,invitee,expires_at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM membership WHERE child_id=? AND actor_id=? AND role='owner')",await digest(code),childId,accountId,expires,childId,actor).run();
      if(!result.meta.changes) throw deny();
      return {code,expiresAt:new Date(expires).toISOString()};
    },
    async accept(input: unknown){
      const {code}=z.object({code:uuid}).strict().parse(input);
      const row=await stmt("UPDATE invitation SET accepted_at=? WHERE digest=? AND invitee=? AND accepted_at IS NULL AND expires_at>? RETURNING child_id",Date.now(),await digest(code),actor,Date.now()).first();
      if(!row) throw deny();
      return {childId:row.child_id};
    },
    async revoke(childId: string,input: unknown){
      const {accountId}=z.object({accountId:z.string().min(1).max(128)}).strict().parse(input);
      const allowed="EXISTS(SELECT 1 FROM membership WHERE child_id=? AND actor_id=? AND role='owner')";
      const [owner]=await db.batch([
        stmt("SELECT 1 AS allowed WHERE "+allowed,childId,actor),
        stmt("DELETE FROM invitation WHERE child_id=? AND invitee=? AND "+allowed,childId,accountId,childId,actor),
        stmt("DELETE FROM membership WHERE child_id=? AND actor_id=? AND role='caregiver' AND "+allowed,childId,accountId,childId,actor)
      ]);
      if(!owner.results.length) throw deny();
      return {ok:true};
    },
    async log(input: unknown){
      const {childId,idempotencyKey:key,event:{kind,occurredAt,details}}=eventInput.parse(input);
      const payload=JSON.stringify(details), rowId=id();
      const [,found]=await db.batch([
        stmt("INSERT INTO event SELECT ?,?,?,?,?,?,?,? WHERE "+access("m.child_id=?")+" ON CONFLICT(child_id,actor_id,key) DO NOTHING",rowId,childId,actor,kind,occurredAt,new Date().toISOString(),key,payload,childId,actor),
        stmt("SELECT id,kind,occurred_at,details FROM event WHERE child_id=? AND actor_id=? AND key=? AND "+access("m.child_id=?"),childId,actor,key,childId,actor)
      ]);
      const row=found.results[0] as EventRow | undefined;
      if(!row) throw deny();
      if(row.kind!==kind || row.occurred_at!==occurredAt || row.details!==payload) throw new Failure(409,"That logging key belongs to a different event");
      return {eventId:row.id,occurredAt};
    },
    async query(input: unknown){
      const q=queryInput.parse(input);
      const args: (string | number)[]=[q.childId,q.from,q.to,actor];
      let filter="";
      if(q.kind){filter+=" AND kind=?";args.push(q.kind);}
      const descending=channel==="web";
      if(q.cursor){filter+=descending?" AND (occurred_at,id)<(?,?)":" AND (occurred_at,id)>(?,?)";args.push(q.cursor.at,q.cursor.id);}
      const [permission,data]=await db.batch([
        stmt("SELECT c.timezone FROM membership m JOIN child c ON c.id=m.child_id WHERE m.child_id=? AND m.actor_id=?"+mode,q.childId,actor),
        stmt("SELECT id,kind,occurred_at,recorded_at,actor_id,details FROM event WHERE child_id=? AND occurred_at>=? AND occurred_at<? AND "+access("m.child_id=event.child_id")+filter+(descending?" ORDER BY occurred_at DESC,id DESC LIMIT ?":" ORDER BY occurred_at,id LIMIT ?"),...args,q.limit+1)
      ]);
      if(!permission.results.length) throw deny();
      const page=(data.results as unknown as EventRow[]).slice(0,q.limit);
      const last=page.at(-1);
      return {timezone:(permission.results[0] as {timezone: string}).timezone,events:page.map(e=>({id:e.id,kind:e.kind,occurredAt:e.occurred_at,recordedAt:e.recorded_at,recordedBy:e.actor_id,details:JSON.parse(e.details)})),nextCursor:last&&data.results.length>q.limit?{at:last.occurred_at,id:last.id}:null};
    }
  };
}
