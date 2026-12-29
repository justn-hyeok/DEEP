import { childrenClear } from './worker-children'
import { basename } from 'node:path'
import { locked, p, read_json, read_jsonl, write_json, run, runtime, type Row } from './core'
import { hc, hc_get, hc_json } from './terminal'
import type { Message, Workers, Gate, Terminal } from './records'
import type { Task } from './tasks'

type Snapshot = { key:string; since:number; requested?:number; result?:string }
type Live = Terminal & {parent?:string; pid:number}
export function grace(old:Snapshot|undefined, key:string|null, now:number) {
  if (old?.requested) return old
  if (!key) return undefined
  if (!old || old.key!==key || now<old.since) return {key,since:now}
  return now-old.since>=300_000 ? {...old,requested:now} : old
}

export function handoff(messages:Message[], name:string, bot:string, id:string) {
  const last=messages.filter(m=>m.from===name && m.to===bot).at(-1)
  return last?.workerRun===id && last.type==='status' && last.read===true && last.readyToExit===true &&
    !last.error && !last.archived && !last.dismissed ? last.id : null
}

export function exitCommand(t:Live|null, name:string, id:string, address:string) {
  if (!t || t.address!==address || !/^(?:[a-zA-Z0-9_-]+\/)?t[a-z0-9]+$/.test(address) || t.state!=='live' ||
      t.labels?.['hb.worker']!==name || t.labels['deep.run']!==id || !t.foreground?.pid ||
      typeof t.status!=='object' || !['idle','done'].includes(t.status?.state??'') || !Number.isInteger(t.turn)) return null
  const bin=t.foreground.argv?.[0]?.split('/').pop()
  if (t.status.app==='claude-code' && bin==='claude') return '/exit'
  if (t.status.app==='codex' && bin==='codex') return '/quit'
  return null
}

// No signals, no deletion, no retries on ambiguous receipts. Unregistered sessions
// and remote workers cannot prove local ownership of all descendants.
export function retireWorkers() {
  if (runtime()!=='herdr') return
  const path=p('_worker-retirement.json')
  locked(path,()=>{
    const book=read_json<Record<string,Snapshot>>(path,{})
    const workers=read_json<Workers>(p('_workers.json'),{})
    if(!Object.values(workers).some(w=>w?.runId && !book[w.runId]?.requested)) return
    const tasks=read_jsonl<Task>(p('_tasks.jsonl'))
    for(const [name,w] of Object.entries(workers)) {
      const {runId:id,terminal:address,ticket,bot}=w
      if (!id || !address || !ticket || w.split || w.runtime==='local' || book[id]?.requested) continue
      const probe=()=>{
        const task=tasks.find(t=>t.id===ticket)
        if(task?.status!=='done' || task.owner!==bot || task.waiting_on) return null
        const message=handoff(read_jsonl<Message>(p(bot,'inbox.jsonl')),name,bot,id)
        if(!message || read_jsonl<Gate>(p('_gates.jsonl')).some(g=>g.task===ticket && g.status==='open')) return null
        if(read_jsonl<Message>(p('_workers',name,'inbox.jsonl')).some(m=>!m.read)) return null
        const log=read_jsonl<Row>(p('_tasks',ticket,'log.jsonl'))
        if(log.filter(e=>e.runId===id && e.by===name && e.workerState).at(-1)?.workerState!=='review') return null
        if(Object.values(read_json<Workers>(p('_workers.json'),{})).some(c=>c.controller===address)) return null
        const t:Live=hc_get(address)
        const command=exitCommand(t,name,id,address)
        if(!command || !t.foreground) return null
        const tree=hc_json('ls').terminals
        if(!Array.isArray(tree) || !tree.some(c=>c.address===address && c.state==="live") || tree.some(c=>c.parent===address || c.labels?.['hb.controller']===address)) return null
        const machine=address.includes('/') ? address.split('/')[0] : null
        const ps=machine
          ? hc(['exec','--on',machine,'ps','-axo','pid=,ppid='],false)
          : run(['ps','-axo','pid=,ppid='],{timeout:2})
        const resolver=(pid:number,name:string)=>{
          const out=machine ? hc(['exec','--on',machine,'lsof','-nP','-a','-p',String(pid),'-d','txt','-Fn'],false) : run(['/usr/sbin/lsof','-nP','-a','-p',String(pid),'-d','txt','-Fn'],{timeout:2})
          if(out.returncode) return null
          const matches=out.stdout.split('\n').filter(line=>line.startsWith('n/') && basename(line)===name)
          return matches.length===1 ? matches[0].slice(1) : null
        }
        const pid=t.foreground.pid
        if(ps.returncode || !childrenClear(ps.stdout,pid,command==='/quit'?'codex':'claude',resolver)) return null
        return {command,key:JSON.stringify([address,t.created_ms,pid,t.turn,task.updated,message,command])}
      }
      try {
        const candidate=probe()
        const state=grace(book[id],candidate?.key??null,Date.now())
        if(!state) {
          if(book[id]) {delete book[id];write_json(path,book)}
          continue
        }
        book[id]=state
        write_json(path,book)
        if(!state.requested || !candidate) continue
        const current=read_json<Workers>(p('_workers.json'),{})[name]
        if(current?.runId!==id || current.terminal!==address || probe()?.key!==state.key ||
           !read_jsonl<Task>(p('_tasks.jsonl')).some(t=>t.id===ticket && t.status==='done' && t.owner===bot && !t.waiting_on)) continue
        const result=hc(['send',address,candidate.command,'--if','idle'],false)
        state.result=result.returncode?'unverified':'requested'
        write_json(path,book)
      } catch {
        if(book[id] && !book[id].requested) {delete book[id];write_json(path,book)}
      }
    }
  })
}
