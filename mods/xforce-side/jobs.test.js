import {test,expect} from "bun:test";
import {jobUpdates,workerDetails} from "./jobs.js";

const now = Date.now();
const worker = {id:"t1",name:"a",bot:"planner",ticket:"k1",runId:"current",started:now-9000,state:"working"};
const ticket = {id:"k1",status:"doing",owner:"planner",links:["worker:a"],
  worker_runs:{a:{runId:"current",terminal:"t1",state:"running"}}};
const report = {task:"k1",who:"a",kind:"comment",ts:new Date(now-1000).toISOString()};
const updates = jobUpdates([
  {...report,runId:"old",text:"[BLOCKED] stale"},
  {...report,runId:"current",text:"[진행] 검증 3/5 private"},
]);
const detail = task=>workerDetails(worker,[task],updates,id=>id);

test("reports stay scoped to the current run without exposing raw text",()=>{
  const job=detail(ticket);
  expect(job).toMatchObject({ticket:"k1",runId:"current",phase:"검증",progress:"3/5",updatedAt:now-1000});
  expect(JSON.stringify(job)).not.toContain("private");
  expect(detail({...ticket,status:"waiting",worker_runs:{a:{...ticket.worker_runs.a,state:"review"}}}).outcome).toBe("검토 대기");
});
test("a stale assignment never falls back to a matching worker name",()=>{
  for (const changed of [{runId:"old"},{terminal:"t2"}]) {
    const job=detail({...ticket,worker_runs:{a:{...ticket.worker_runs.a,...changed}}});
    expect(job.ticket).toBeUndefined();
    expect(job.phase).toBeUndefined();
  }
});
