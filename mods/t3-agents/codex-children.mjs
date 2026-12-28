// Read only local Codex metadata. Never export event bodies, prompts, paths to rollouts or tool output.
import {Database} from "bun:sqlite";
import {homedir} from "node:os";
import {join,resolve,sep} from "node:path";
import {openSync,closeSync,fstatSync,readSync,realpathSync} from "node:fs";

const home=resolve(process.env.CODEX_HOME || join(homedir(),".codex"));
function status(row) {
  if (row.status!=="open" || row.archived) return "closed";
  let fd;
  try {
    const path=realpathSync(row.rollout_path);
    if (!path.startsWith(realpathSync(join(home,"sessions"))+sep)) return "unknown";
    fd=openSync(path,"r");
    const stat=fstatSync(fd);
    if (!stat.isFile()) return "unknown";
    const buffer=Buffer.alloc(Math.min(stat.size,32768));
    const n=readSync(fd,buffer,0,buffer.length,stat.size-buffer.length);
    for (const line of buffer.toString("utf8",0,n).split("\n").reverse()) {
      if (!line.includes('"event_msg"')) continue;
      let event;
      try { event=JSON.parse(line); } catch { continue; }
      if (event.type!=="event_msg") continue;
      const type=event.payload?.type;
      if (type==="task_complete") return "done";
      if (type==="turn_aborted" || type==="error") return "paused";
      if (type==="task_started") break;
    }
    return Date.now()-stat.mtimeMs<90000 ? "working" : "unknown";
  } catch { return "unknown"; }
  finally { if (fd!==undefined) closeSync(fd); }
}

const db=new Database(join(home,"state_5.sqlite"),{readonly:true});
try {
  const ids=process.argv.slice(2).filter(id=>/^[0-9a-f-]{36}$/.test(id)).slice(0,64);
  if (!ids.length) {
    const roots=db.query(`SELECT t.id,t.name,t.cwd,
      (SELECT count(*) FROM threads u WHERE u.archived=0 AND u.name=t.name AND u.cwd=t.cwd)=1 AS uniqueName
      FROM threads t WHERE t.archived=0 AND t.id IN (SELECT parent_thread_id FROM thread_spawn_edges)
      ORDER BY t.updated_at DESC LIMIT 512`).all();
    console.log(JSON.stringify(roots));
  } else {
    const children=db.query(`SELECT t.id,t.agent_path,t.agent_nickname,t.archived,t.rollout_path,
      t.created_at*1000 AS started,t.updated_at*1000 AS updated,e.status
      FROM thread_spawn_edges e JOIN threads t ON t.id=e.child_thread_id
      WHERE e.parent_thread_id=? ORDER BY t.updated_at DESC LIMIT 100`);
    const seen=new Set(),result=[];
    for (const [i,parent] of ids.entries()) {
      if (i>=256 || seen.has(parent)) continue;
      seen.add(parent);
      for (const row of children.all(parent)) {
        if (result.length>=256) break;
        const role=row.agent_path?.split("/").pop();
        result.push({parent,id:row.id,role:/^[\w-]{1,64}$/.test(role)?role:"worker",
          name:row.agent_nickname?.slice(0,36),started:row.started,updated:row.updated,state:status(row)});
        ids.push(row.id);
      }
    }
    console.log(JSON.stringify(result));
  }
} finally { db.close(); }
