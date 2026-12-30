const assert = require("node:assert/strict");
const {jobUpdates} = require("./jobs.js");
const {botRows} = require("./bot-status.js");
const now = Date.now();
const next = new Date(now + 3600000).toISOString();
const time = next.slice(11,16);
const auto = {enabled:true, next, body:"k1 worker-a 한도 해제 후 재개 확인"};
const report = {kind:"comment",who:"worker-a",task:"k1",ts:new Date(now-1000).toISOString(),text:"[BLOCKED] "+time+" 기존 재개 확인"};
function row(schedule={},task={},status="idle",text=report.text,needs=[],reviewing=false) {
  const terms = [{address:"office/t2",state:"live",status:"done"},{address:"office/t1",state:"live",status,created_ms:now-5000,name:"worker-a"}];
  if (reviewing) terms.push({address:"office/t3",state:"live",status:"working",name:"judge"});
  return botRows([{name:"planner",sessions:[{terminal:"t2"}]}],[],terms,
    {"worker-a":{terminal:"t1",bot:"planner"},judge:{terminal:"t3",bot:"planner"}},id=>"office/"+id,needs,[{...auto,...schedule}],"/bots",
    [{id:"k1",owner:"planner",links:["worker:worker-a"],status:"doing",needs_you:false,...task}],
    jobUpdates([{...report,text}])).get("planner");
}
const wait = row();
assert.equal(wait.state,"idle");
assert.equal(wait.label,"재개 대기 "+time);
assert.equal(wait.subs.find(s=>s.worker).resume,wait.label);
assert.equal(wait.jobs[0].phase,wait.label);
const review = row({}, {}, "idle", "[BLOCKED] 독립 심사 요청", [], true);
assert.equal(review.state,"working");
assert.equal(review.workerTarget,"judge");
assert.equal(review.jobs.find(j=>j.name==="worker-a").state,"paused");
for (const a of [{enabled:false},{daemon_down:true},{next:new Date(now-1000).toISOString()},
  {body:"k10 worker-a 재개"},{body:"k1 worker-ab 재개"},{body:"k1 worker-a 알림"}])
  assert.equal(row(a).state,"paused");
assert.equal(row({}, {needs_you:true}).state,"blocked");
assert.equal(row({}, {}, "blocked").state,"blocked");
assert.equal(row({}, {}, "working").state,"working");
assert.equal(row({}, {}, "idle", "[BLOCKED] 승인 필요").state,"paused");
assert.equal(row({}, {needs_you:true}, "idle", "[BLOCKED] 승인 필요", [], true).label,"확인 필요 · 진행 1");
assert.equal(row({}, {}, "idle", report.text,[{from:"planner"}]).label,"결정 대기");
console.log("resume checks passed");
{
  const b = {name:"deepbot",chats:{},conversations:[{terminal:"t77",state:"working"}]};
  const t = {address:"t77",state:"live",status:"working"};
  const rows = botRows([b],[],[t],{},id=>id,[],[],"/bots");
  assert.deepEqual(rows.get(b.name).chatIds,["t77"]);
  assert.equal(rows.get(b.name).state,"working");
}
