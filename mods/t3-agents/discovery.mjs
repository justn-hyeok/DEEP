// Read-only sidecar. No command lines, prompts, paths or tool output cross the boundary.
import {execFileSync} from "node:child_process";
import {homedir} from "node:os";
import {basename,join} from "node:path";
import {openSync,closeSync,readSync,fstatSync,readdirSync,readFileSync,constants} from "node:fs";

const engines={claude:"Claude",codex:"Codex",agy:"agy"};
const list=p=>{try{return readdirSync(p)}catch{return []}};
const read=p=>{try{return readFileSync(p,"utf8")}catch{return ""}};
const cmd=(bin,args)=>execFileSync(bin,args,{env:{...process.env,LC_ALL:"C"},encoding:"utf8",timeout:1500,maxBuffer:16<<20,stdio:["ignore","pipe","ignore"]});
export function processes(text) {
  const map=new Map();
  for(const line of text.split("\n")) {
    const m=line.match(/^\s*(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.+)$/);
    if(!m) continue;
    const [,pid,ppid,start,args]=m;
    const bin=basename(args.split(/\s/)[0]);
    const engine=Object.hasOwn(engines,bin) && !/\sapp-server(?:\s|$)/.test(args) ? engines[bin] : null;
    const target=bin==="ssh" && args.match(/^\S+\s+(?:-[^\s]+\s+)*([a-zA-Z][a-zA-Z0-9_-]{0,62})(?:\s|$)/)?.[1];
    map.set(+pid,{pid:+pid,ppid:+ppid,start,engine,target:target||null});
  }
  return map;
}
export function graph(ps,bindings,detached=new Map()) {
  const ids=new Map(bindings),rows=[],targets=new Map();
  const walk=p=>{
    const seen=new Set();
    while(p && !seen.has(p.pid)){
      seen.add(p.pid);
      if(ids.has(p.pid)) return ids.get(p.pid);
      p=ps.get(p.ppid);
    }
  };
  for(const p of ps.values()) if(p.engine && !ids.has(p.pid))
    ids.set(p.pid,"proc:"+p.pid+":"+Date.parse(p.start));
  for(const p of ps.values()) {
    if(p.target) {
      const owner=walk(p);
      if(owner) targets.set(owner,p.target);
    }
    if(!p.engine || bindings.has(p.pid)) continue;
    const parent=walk(ps.get(p.ppid));
    const label=detached.get(p.ppid);
    if(!parent && !label) continue;
    rows.push({id:ids.get(p.pid),parent,engine:p.engine,role:label||p.engine+" · "+p.pid,
      started:Date.parse(p.start),state:"unknown",pid:p.pid});
  }
  // Only descendants reachable from a terminal or verified detached launcher.
  const visible=new Set(bindings.values()),ordered=[];
  for(let count=-1;count!==visible.size;) {
    count=visible.size;
    for(const r of rows) if(!visible.has(r.id) && (!r.parent || visible.has(r.parent))) {
      visible.add(r.id);ordered.push({...r,target:targets.get(r.id)});
    }
  }
  return {ordered,ids,visible,targets};
}

function tail(path) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const stat=fstatSync(fd),b=Buffer.alloc(Math.min(stat.size,65536));
    const n=readSync(fd,b,0,b.length,stat.size-b.length);
    const events=[];
    for(const line of b.toString("utf8",0,n).split("\n").reverse()){
      try { events.push(JSON.parse(line)); } catch {}
    }
    return {events,updated:stat.mtimeMs};
  } finally {closeSync(fd)}
}
export function claudeRows(root,session,parent) {
  const rows=[];
  if(!/^[a-f0-9-]{36}$/.test(session)) return rows;
  for(const project of list(root)) {
    const dir=join(root,project,session,"subagents");
    for(const file of list(dir)) {
      const id=file.match(/^agent-([a-f0-9]+)\.jsonl$/)?.[1];
      if(!id) continue;
      try {
        const {events,updated}=tail(join(dir,file));
        const e=events.find(x=>x.sessionId===session && x.agentId===id && x.isSidechain && x.type==="assistant");
        if(!e)continue;
        const stop=e.message?.stop_reason;
        const state=e.isApiErrorMessage?"error":stop==="end_turn"?"done":Date.now()-updated<90000?"working":"unknown";
        rows.push({id:"claude:"+session+":"+id,parent,role:"Agent · "+id.slice(0,8),engine:"Claude",updated,state});
      } catch {}
    }
  }
  return rows;
}
export function discover(addresses,home=homedir()) {
  const ps=processes(cmd("ps",["-axww","-o","pid=,ppid=,lstart=,args="]));
  const bindings=new Map(),detached=new Map();
  for(const spec of new Set(addresses)) {
    const [address,hint]=spec.split(":");
    if(!/^t[a-z0-9]+$/.test(address)) continue;
    if(+hint && ps.has(+hint)) {
      bindings.set(+hint,address);
      continue;
    }
    try {
      const t=JSON.parse(cmd("hc",["get",address,"--json"]));
      if(t.address!==address || t.state!=="live") continue;
      const pid=t.foreground?.pid ?? t.pid;
      if(ps.has(pid)) bindings.set(pid,address);
    } catch {}
  }
  const dir=join(home,".agents/run/detached");
  for(const file of list(dir)) {
    if(!/^[\w-]{1,80}\.pid$/.test(file))continue;
    const pid=Number(read(join(dir,file))),p=ps.get(pid);
    const since=Date.parse(read(join(dir,file.replace(/pid$/,"since"))).trim().replace(" ","T"));
    if(p && Math.abs(Date.parse(p.start)-since)<3000) detached.set(pid,file.slice(0,-4));
  }
  const {ordered,ids,visible,targets}=graph(ps,bindings,detached);
  const sessions=join(home,".claude/sessions");
  for(const file of list(sessions)) {
    if(!/^\d+\.json$/.test(file))continue;
    try {
      const s=JSON.parse(read(join(sessions,file))),p=ps.get(s.pid),parent=ids.get(s.pid);
      if(p?.engine!=="Claude" || !visible.has(parent) || Date.parse(s.procStart)!==Date.parse(p.start))continue;
      ordered.push(...claudeRows(join(home,".claude/projects"),s.sessionId,parent));
    } catch {}
  }
  return {ordered,targets:Object.fromEntries([...targets].filter(([id])=>visible.has(id)))};
}
if(import.meta.main) console.log(JSON.stringify(discover(process.argv.slice(2))));
