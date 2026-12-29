import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {processes,graph,claudeRows} from "./discovery.mjs";

const table=processes([
  "10 1 /bin/claude","11 10 /bin/bash","12 11 codex exec private-prompt",
  "13 12 /usr/bin/ssh home echo secret","14 12 claude -p private",
  "15 14 agy","16 1 bash","17 16 codex exec","18 1 codex app-server",
  "19 1 claude -p orphan","20 10 codex","21 20 ssh build-host true",
].map(line=>line.replace(/^(\d+ \d+) /,"$1 Tue Dec 29 16:09:13 2026 ")).join("\n"));
const g=graph(table,new Map([[10,"t1"],[20,"t2"]]),new Map([[16,"job"]]));
assert.deepEqual(g.ordered.map(x=>x.engine),["Codex","Claude","agy","Codex"]);
assert.equal(g.ordered[0].target,"home");
assert.equal(g.ordered[1].parent,g.ordered[0].id);
assert.equal(g.ordered[2].parent,g.ordered[1].id);
assert.equal(g.ordered[3].parent,undefined);
assert.equal(g.targets.get("t2"),"build-host");
assert.doesNotMatch(JSON.stringify(g.ordered),/secret|private/);
const root=mkdtempSync(join(tmpdir(),"deep-discovery-"));
try {
  const session="a".repeat(36),dir=join(root,"project",session,"subagents");
  mkdirSync(dir,{recursive:true});
  const e={type:"assistant",agentId:"abc",isSidechain:true,sessionId:session,message:{stop_reason:"end_turn",content:"private"}};
  writeFileSync(join(dir,"agent-abc.jsonl"),JSON.stringify(e)+"\n{");
  writeFileSync(join(dir,"agent-def.jsonl"),JSON.stringify(e));
  const rows=claudeRows(root,session,"t1");
  assert.equal(rows.length,1);
  assert.equal(rows[0].state,"done");
  assert.equal(rows[0].parent,"t1");
  assert.doesNotMatch(JSON.stringify(rows),/private/);
} finally {rmSync(root,{recursive:true,force:true})}
console.log("Discovery checks passed");
