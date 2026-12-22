import * as z from "zod";
import {Failure} from "./store.ts";

export const sleepStatusInput=z.object({childId:z.uuid()}).strict();
export const startSleepInput=sleepStatusInput.extend({idempotencyKey:z.uuid()}).strict();
export const endSleepInput=sleepStatusInput.extend({timerId:z.uuid()}).strict();
type Timer={id:string;started_at:string;ended_at:string|null};
// Read-only MCP grants do not enable timer actions or disclose active timers.
const member="EXISTS(SELECT 1 FROM child c JOIN membership m ON m.child_id=c.id WHERE c.id=? AND c.archived_at IS NULL AND c.web_only=0 AND m.actor_id=?)";
const forbidden=()=>new Failure(403,"Sleep timer unavailable. Check profile access or use an MCP-enabled profile.");
const result=(t:Timer)=>({timerId:t.id,startedAt:t.started_at,endedAt:t.ended_at,status:t.ended_at?"ended":"running",...(t.ended_at?{eventId:t.id}:{})});

export function sleepTimers(db:D1Database,actor:string){
  const sql=(s:string,...args:(string|number)[])=>db.prepare(s).bind(...args);
  return {
    async get(input:unknown){
      const {childId}=sleepStatusInput.parse(input);
      const row=await sql(`SELECT t.id,t.started_at,t.ended_at FROM child c
        LEFT JOIN sleep_timer t ON t.child_id=c.id AND t.ended_at IS NULL
        WHERE c.id=? AND ${member}`,childId,childId,actor).first<{id:string|null,started_at:string|null,ended_at:null}>();
      if(!row)throw forbidden();
      return {timer:row.id&&row.started_at?result({id:row.id,started_at:row.started_at,ended_at:null}):null};
    },
    async start(input:unknown){
      const {childId,idempotencyKey:key}=startSleepInput.parse(input);
      const now=new Date().toISOString(),timerId=crypto.randomUUID();
      const [insert,,found]=await db.batch<Timer>([
        sql(`INSERT INTO sleep_timer(id,child_id,started_by,started_at)
          SELECT ?,?,?,? WHERE ${member}
          AND NOT EXISTS(SELECT 1 FROM sleep_timer_request WHERE child_id=? AND actor_id=? AND key=?)
          ON CONFLICT DO NOTHING RETURNING id`,timerId,childId,actor,now,childId,actor,childId,actor,key),
        // Bind even an attempt that found an existing active timer, so a replay
        // after that timer finishes cannot start a different nap.
        sql(`INSERT INTO sleep_timer_request(child_id,actor_id,key,timer_id)
          SELECT ?,?,?,id FROM sleep_timer WHERE child_id=? AND ended_at IS NULL AND ${member}
          ON CONFLICT DO NOTHING`,childId,actor,key,childId,childId,actor),
        sql(`SELECT t.id,t.started_at,t.ended_at FROM sleep_timer_request r JOIN sleep_timer t ON t.id=r.timer_id
          WHERE r.child_id=? AND r.actor_id=? AND r.key=? AND ${member}`,childId,actor,key,childId,actor)
      ]);
      if(!found.results[0])throw forbidden();
      return {...result(found.results[0]),started:!!insert.results.length};
    },
    async end(input:unknown){
      const {childId,timerId}=endSleepInput.parse(input);
      const now=new Date().toISOString(),eventKey=crypto.randomUUID();
      const [closed,,found]=await db.batch<Timer>([
        sql(`UPDATE sleep_timer SET ended_at=?,ended_by=?
          WHERE id=? AND child_id=? AND ended_at IS NULL AND started_at<? AND ${member} RETURNING id`,now,actor,timerId,childId,now,childId,actor),
        sql(`INSERT INTO event(id,child_id,actor_id,kind,occurred_at,recorded_at,key,details)
          SELECT id,child_id,started_by,'sleep',started_at,ended_at,?,json_object('endedAt',ended_at)
          FROM sleep_timer WHERE id=? AND child_id=? AND ended_at IS NOT NULL AND ${member}
          ON CONFLICT(id) DO NOTHING`,eventKey,timerId,childId,childId,actor),
        sql(`SELECT id,started_at,ended_at FROM sleep_timer WHERE id=? AND child_id=? AND ${member}`,timerId,childId,childId,actor),
      ]);
      const timer=found.results[0];
      if(!timer)throw forbidden();
      if(!timer.ended_at)throw new Failure(409,"The timer just started. Try ending it again in a moment.");
      return {...result(timer),ended:!!closed.results.length};
    }
  };
}
