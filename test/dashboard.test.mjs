import {test} from "node:test";
import assert from "node:assert/strict";
import {summarize} from "../src/dashboard.ts";
const row=(kind,occurred_at,details)=>({kind,occurred_at,details:JSON.stringify(details)});
test("Care dashboard follows Pacific calendar days across DST without inventing missing amounts",()=>{
  const now=Date.parse("2026-11-02T12:00:00Z");
  const rows=[
    row("sleep","2026-11-01T06:30:00Z",{endedAt:"2026-11-01T08:30:00Z"}),
    row("sleep","2026-11-01T08:00:00Z",{endedAt:"2026-11-01T09:00:00Z"}),
    row("sleep","2026-11-02T07:30:00Z",{endedAt:"2026-11-02T08:30:00Z"}),
    row("sleep","2026-11-02T10:00:00Z",{}),
    row("feeding","2026-11-02T09:00:00Z",{offeredMl:90,consumedMl:0,certainty:"measured"}),
    row("feeding","2026-11-02T09:10:00Z",{offeredMl:60,certainty:"unknown"}),
    row("feeding","2026-11-02T09:20:00Z",{consumedMl:40,certainty:"estimated"}),
    row("feeding","2026-11-02T13:00:00Z",{consumedMl:90,certainty:"measured"}),
    row("diaper","2026-11-02T10:01:00Z",{type:"both"})
  ];
  const weight=row("weight","2026-11-01T15:00:00Z",{value:7.3,unit:"lb"});
  const out=summarize("America/Los_Angeles",now,rows,[rows[6],rows[8],weight],[weight]);
  const [sat,sun,mon]=out.days.slice(-3);
  assert.equal(sat.date,"2026-10-31");assert.equal(sat.sleepMinutes,30);
  assert.equal(sun.date,"2026-11-01");assert.equal(sun.sleepMinutes,150);
  assert.equal(mon.date,"2026-11-02");assert.equal(mon.sleepMinutes,30);
  assert.deepEqual([mon.feeds,mon.measured,mon.estimated,mon.unknown,mon.consumedMl,mon.offeredMl],[3,1,1,1,40,150]);
  assert.deepEqual([mon.measuredMl,mon.estimatedMl],[0,40]);
  assert.deepEqual([mon.diapers,mon.wet,mon.soiled,mon.unendedSleep],[1,1,1,1]);
  assert.equal(out.lastWeight.value,7.3);
  assert.equal(out.days[0].measured,0);
});

test("Sleep totals separate estimates from known time and exclude an unknown end",()=>{
  const now=Date.parse("2026-12-22T23:00:00Z");
  const rows=[
    row("sleep","2026-12-22T18:00:00Z",{endedAt:"2026-12-22T19:00:00Z"}),
    row("sleep","2026-12-22T18:30:00Z",{endedAt:"2026-12-22T19:30:00Z",endEstimated:true}),
    row("sleep","2026-12-22T19:00:00Z",{endedAt:"2026-12-22T19:15:00Z",startEstimated:true}),
    row("sleep","2026-12-22T20:00:00Z",{})
  ];
  const last=summarize("America/Los_Angeles",now,rows,[],[]).days.at(-1);
  assert.equal(last.sleepMinutes,60);
  assert.equal(last.estimatedSleepMinutes,30);
  assert.equal(last.unendedSleep,1);
});
