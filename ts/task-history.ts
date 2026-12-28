import { type Row, append_jsonl, now_iso, p, read_jsonl } from './core'
import type { Task } from './tasks'
import { caller } from './message-input'

export const TASK_LOGGED = ['status', 'owner', 'title', 'done_means', 'waiting_on', 'project'] as const

export function task_log(tid: string, rec: Row, by: string | null = null) {
  append_jsonl(p('_tasks', tid, 'log.jsonl'), { ts: now_iso(), by: by || caller(), ...rec })
}

export function task_changes(tid: string, old: Partial<Task>, updated: Partial<Task>, by: string | null = null) {
  for (const field of TASK_LOGGED) {
    const from = old[field] ?? null, to = updated[field] ?? null
    if (from !== to) task_log(tid, { kind: 'change', field, from, to }, by)
  }
}

export function task_ids(): string[] {
  return read_jsonl<Task>(p('_tasks.jsonl')).map(t => t.id)
}

type Attempt = {
  runId:string
  worker:string
  attempt:number
  state:string
  started:string
  lastActivity:string
  ended?:string
  reason?:string
}

// Older logs have no run identifier. Never guess their assignment from the display name.
export function workerHistory(log: Row[]) {
  const runs = new Map<string,Attempt>()
  const counts = new Map<string,number>()
  for (const {runId,by,ts,workerState,text} of log) {
    if (typeof runId !== 'string' || typeof by !== 'string' || typeof ts !== 'string') continue
    if (workerState === 'running' && !runs.has(runId)) {
      const attempt = (counts.get(by) ?? 0) + 1
      counts.set(by,attempt)
      runs.set(runId,{runId,worker:by,attempt,state:'running',started:ts,lastActivity:ts})
    }
    const run = runs.get(runId)
    if (!run || run.worker !== by) continue
    if (!run.ended) {
      run.lastActivity = ts
      if (workerState === 'blocked' || workerState === 'review' || workerState === 'stopped') {
        run.state = workerState
        run.ended = ts
      }
    } else if (run.state === 'blocked' && !workerState && typeof text === 'string' && !run.reason) {
      run.reason = text.split(/[\r\n]/,1)[0].slice(0,200)
    }
  }
  return [...runs.values()]
}
