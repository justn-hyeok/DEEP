import { gateBody } from './gate-body'
import type { Gate } from './records'
import type { Workers, Worker } from './records'
import { constants, copyFileSync, mkdirSync, statSync, utimesSync } from 'node:fs'
import { basename, join, normalize } from 'node:path'
import {
  type Args, type Row, taskLogs, HbError, MAX_TITLE, append_jsonl, bot_names, find_id, ledgerTransaction, load_bot,
  new_id, now_iso, p, plain, read_json, read_jsonl, repr, say, update_jsonl,
} from './core'
import { body_text, caller } from './message-input'
import { task_log, task_changes, task_ids, workerHistory } from './task-history'
import { marked_options, waiting_gate } from './gates'

export {
  TASK_LOGGED, task_log, task_changes, task_ids,
} from './task-history'
export {
  cmd_gate_create, marked_options, gate_line, cmd_gate_list, gate_id, cmd_gate_show, close_gate,
  cmd_gate_resolve, cmd_gate_cancel, age_text, written_at, needs_you, cmd_needs_you,
  needs_you_item, cmd_answer, cmd_dismiss,
} from './gates'

type Status = Args<'cmd_task_add'>['status']
type WorkerRun = {runId: string; terminal: string; state: Outcome | 'running'}
export type Task = {
  id: string
  title: string
  status: Status
  owner?: string | null
  deps?: string[]
  ts?: string
  created_by?: string
  updated?: string
  note?: string | null
  done_means?: string | null
  waiting_on?: string | null
  project?: string | null
  links?: string[]
  files?: string[]
  worker_runs?: Record<string, WorkerRun>
}

export const TASK_STATUS = ['todo', 'doing', 'waiting', 'blocked', 'done']
export const LIST_ORDER = ['doing', 'waiting', 'blocked', 'todo', 'done']
export function check_deps(tid: string, deps: string[], tasks: Task[]) {
  const byId = new Map(tasks.map(t => [t.id, t]))
  const missing = deps.filter(d => !byId.has(d))
  if (missing.length) throw new HbError(`no task ${missing.join(', ')} (deep task list --all)`)
  const seen = new Set<string>()
  const todo = [...deps]
  while (todo.length) {
    const d = todo.pop()!
    if (d === tid) throw new HbError(`--dep would make a cycle through ${tid}`)
    if (seen.has(d)) continue
    seen.add(d)
    const next = byId.get(d)?.deps
    if (Array.isArray(next)) todo.push(...next)
  }
  return [...new Set(deps)]
}

export function check_owner(owner: string | null) {
  if (owner && owner !== 'user' && !bot_names().includes(owner) && !Object.hasOwn(read_json(p('_workers.json'), {}), owner)) {
    throw new HbError(`--owner ${repr(owner)} is not a bot, a worker or user (deep bot list)`)
  }
  return owner ?? null
}

export function task_project(v: string | null) {
  if (v == null) return null
  const path = plain(v.trim(), '--project')
  if (!path) return ''
  if (!path.startsWith('/')) throw new HbError(`--project ${repr(path)}: give the project's absolute folder path`)
  // Python's POSIX normpath preserves exactly two leading slashes.
  const prefix = /^\/\/(?!\/)/.test(path) ? '/' : ''
  return prefix + (normalize(path).replace(/\/$/, '') || '/')
}

export function task_text(v: string | null, flag: string) {
  if (v == null) return null
  const text = plain(v.trim(), flag)
  const length = [...text].length
  const limit = ['--note', '--done-means', '--waiting-on'].includes(flag) ? MAX_TITLE * 5 : MAX_TITLE
  if (length > limit) throw new HbError(`${flag} is too long (${length} chars)`)
  return text
}

function task_id(ident: string, ids = task_ids()) {
  return find_id(ids, ident, `no task ${ident} (deep task list --all)`)
}

export function cmd_task_add(a: Args<'cmd_task_add'>) {
  const title = task_text(a.title, 'task title'), note = task_text(a.note, '--note')
  if (!title) throw new HbError('task title is empty')
  if (a.status === 'waiting') throw new HbError('--status waiting needs what it waits on: add it, then deep task update <id> --status waiting --waiting-on <what>')
  const id = new_id('k')
  const tasks = read_jsonl<Task>(p('_tasks.jsonl'))
  const ids = tasks.map(t => t.id)
  const deps = (a.dep ?? []).map((d: string) => task_id(d, ids))
  const t: Task = { id, ts: now_iso(), created_by: caller(), title, owner: check_owner(a.owner), status: a.status,
    deps: check_deps(id, deps, tasks), note, updated: now_iso(), done_means: task_text(a.done_means, '--done-means') || null,
    waiting_on: null, links: [], files: [], project: task_project(a.project) || null }
  append_jsonl(p('_tasks.jsonl'), t)
  say(id)
  return t
}

export function with_blocks(tasks: Task[]) {
  const done = new Set(tasks.filter(t => t.status === 'done').map(t => t.id))
  const asks = new Map<string, string[]>()
  for (const g of read_jsonl<Gate>(p('_gates.jsonl'))) {
    if (g.status !== 'open' || !g.task) continue
    const gates = asks.get(g.task) ?? []
    gates.push(g.id)
    asks.set(g.task, gates)
  }
  return tasks.map(t => {
    const waiting = Array.isArray(t.deps) ? t.deps.filter(d => !done.has(d)) : []
    const status: Status = waiting.length && t.status !== 'done' ? 'blocked' : t.status
    const gates = asks.get(t.id) ?? []
    return { done_means: null, waiting_on: null, links: [], files: [], project: null, ...t,
      status, set_status: t.status, blocked_by: waiting, needs_you: gates.length > 0, gates }
  })
}

export function list_rank(t: ReturnType<typeof with_blocks>[number]) {
  if (t.needs_you && t.status !== 'done') return 0
  const rank = LIST_ORDER.indexOf(t.status)
  return 1 + (rank < 0 ? LIST_ORDER.length : rank)
}

// A notice asks only to be read and belongs to a bot marked "automationBot" in its bot.json. Both must hold, so real work is never hidden.
export function noticeFilter() {
  const owners = new Set(bot_names().filter(name => {
    try { return load_bot(name).automationBot === true }
    catch { return false }
  }))
  return (t: Task) => !!t.owner && owners.has(t.owner) && t.done_means === '알림 확인 완료'
}

export function cmd_task_list(a: Args<'cmd_task_list'>) {
  const project = task_project(a.project) || null, isNotice = noticeFilter()
  const tasks = with_blocks(read_jsonl<Task>(p('_tasks.jsonl'))).filter(t =>
    (!a.kind || isNotice(t) === (a.kind === 'notice')) &&
    (a.all || t.status !== 'done') && (!a.owner || t.owner === a.owner) &&
    (!a.status || t.status === a.status) && (a.project == null || t.project === project))
  tasks.sort((a, b) => list_rank(a) - list_rank(b))
  for (const t of tasks) {
    const deps = t.deps?.length ? ` after ${t.deps.join(',')}` : ''
    const wait = t.blocked_by.length ? ` (blocked by ${t.blocked_by.join(',')})` : ''
    const on = t.status === 'waiting' && t.waiting_on ? ` (waiting on: ${t.waiting_on})` : ''
    say(`[${t.id}] ${t.needs_you ? 'needs-you ' : ''}${t.status}\t${t.owner || '-'}\t${t.title}${deps}${wait}${on}${t.note ? ' — ' + t.note : ''}`)
  }
  if (!tasks.length) say('no tasks' + (a.all ? '' : ' open (deep task list --all)'))
  return tasks
}

export function one_task(ident: string) {
  const tid = task_id(ident)
  const task = with_blocks(read_jsonl<Task>(p('_tasks.jsonl'))).find(t => t.id === tid)
  if (!task) throw new HbError(`no task ${ident} (deep task list --all)`)
  return task
}

export function cmd_task_update(a: Args<'cmd_task_update'>) {
  const tid = ledgerTransaction(() => updateTask(a))
  say(`${tid}: updated`)
  return one_task(tid)
}

function updateTask(a: Args<'cmd_task_update'>) {
  const tasks = read_jsonl<Task>(p('_tasks.jsonl'))
  const ids = tasks.map(t => t.id)
  const tid = task_id(a.id, ids)
  if ([a.status, a.owner, a.note, a.title, a.dep, a.done_means, a.waiting_on, a.project].every(v => v == null)) {
    throw new HbError('nothing to change: give --status, --owner, --note, --title, --dep, --done-means, --waiting-on or --project')
  }
  const title = task_text(a.title, '--title'), note = task_text(a.note, '--note')
  const done_means = task_text(a.done_means, '--done-means'), waiting_on = task_text(a.waiting_on, '--waiting-on')
  const project = task_project(a.project)
  if (title === '') throw new HbError('--title is empty')
  const owner = check_owner(a.owner)
  const deps = a.dep == null ? null : check_deps(tid, a.dep.filter(Boolean).map((d: string) => task_id(d, ids)), tasks)
  const changes: Partial<Task> = {}
  if (a.status != null) changes.status = a.status
  if (owner != null) changes.owner = owner
  if (note != null) changes.note = note
  if (title != null) changes.title = title
  if (deps != null) changes.deps = deps
  if (done_means != null) changes.done_means = done_means || null
  if (waiting_on != null) changes.waiting_on = waiting_on || null
  if (project != null) changes.project = project || null
  const hit: [Task, Task][] = []
  update_jsonl<Task>(p('_tasks.jsonl'), t => {
    if (t.id !== tid) return t
    const updated: Task = { ...t, ...changes, updated: now_iso() }
    // Manual state/owner decisions supersede pending worker events.
    if (updated.status !== t.status || updated.owner !== t.owner) delete updated.worker_runs
    if (updated.status === 'waiting' && !updated.waiting_on) throw new HbError('--status waiting needs --waiting-on <what it waits on>')
    if (updated.status === 'waiting' && waiting_on) {
      const gate = waiting_gate(updated, read_jsonl<Gate>(p('_gates.jsonl')))
      if (gate && gate.status !== 'open') throw new HbError(`gate ${gate.id} is already ${gate.status}`)
    }
    if (updated.status !== 'waiting' && changes.status != null && waiting_on == null) updated.waiting_on = null
    hit.push([t, updated])
    return updated
  })
  if (!hit[0]) throw new HbError(`no task ${a.id}`)
  task_changes(tid, ...hit[0])
  return tid
}

export function cmd_task_show(a: Args<'cmd_task_show'>) {
  const t = one_task(a.id)
  const gates = read_jsonl<Gate>(p('_gates.jsonl')).filter(g => g.task === t.id).map(g => ({ ...g, body: gateBody(g) }))
  const log = read_jsonl(p('_tasks', t.id, 'log.jsonl'))
  say(`[${t.id}] ${t.title}`)
  say(`status: ${t.status}${t.needs_you ? ' (needs you)' : ''}    owner: ${t.owner || '-'}`)
  if (t.project) say(`project: ${t.project}`)
  for (const [label, value] of [['done means', t.done_means], ['waiting on', t.waiting_on], ['note', t.note],
    ['deps', (t.deps || []).join(', ')], ['links', t.links.join(', ')], ['files', t.files.join(', ')]]) {
    if (value) say(`${label}: ${value}`)
  }
  for (const g of gates) {
    if (g.status !== 'open') continue
    say(`open question [${g.id}] ${g.title}` + (g.options.length ? `  options: ${marked_options(g).join(' | ')}` : ''))
    if (g.body.trim()) say('  ' + g.body.trimEnd().replaceAll('\n', '\n  '))
  }
  for (const e of log) say(`${e.ts ?? ''}  ${e.by ?? '?'}  ${log_line(e)}`)
  const attempts = workerHistory(log)
  for (const run of attempts) say("run", run.worker, "#"+run.attempt, run.runId, run.state, run.lastActivity, run.reason ?? "")
  return { ...t, questions: gates, log, ...(attempts.length ? {workerHistory:attempts} : {}) }
}

export function cmd_task_recent(a: Args<'cmd_task_recent'>) {
  // Keep one database connection and snapshot for every ticket in this refresh.
  return ledgerTransaction(() => recentRows(a))
}

function recentRows(a: Args<'cmd_task_recent'>) {
  if (a.limit > 50) throw new HbError('--limit must be at most 50')
  const entries: { stamp: number, n: number, row: Row }[] = []
  const tasks = read_jsonl<Task>(p('_tasks.jsonl'))
  const logs = taskLogs(tasks.map(t => t.id))
  for (const t of tasks) {
    for (const [n, e] of logs(t.id).entries()) {
      if (typeof e.ts !== 'string' || !('kind' in e) || !('by' in e)) continue
      const stamp = Date.parse(e.ts)
      if (!Number.isFinite(stamp)) continue
      let text = e.text
      if (e.kind === 'change') {
        if (!('field' in e)) continue
        text = `${e.field}: ${e.from || '-'} → ${e.to || '-'}`
      } else if (e.kind === 'gate') {
        if (!('title' in e)) continue
        const action = e.status === 'open' ? '질문함' : e.status === 'resolved' ? `답: ${e.choice ?? 'None'}` : e.status === 'cancelled' ? '취소함' : null
        if (!action) continue
        text = `${e.title} · ${action}`
      }
      if (typeof text !== 'string') continue
      const row = { ...(e.runId ? {runId:e.runId, workerState:e.workerState} : {}), ts: e.ts, task: t.id, title: t.title, kind: e.kind, who: e.by, text: text.split(/[\r\n\v\f\x1c-\x1e\x85\u2028\u2029]/, 1)[0] }
      entries.push({ stamp, n, row })
    }
  }
  entries.sort((a, b) => b.stamp - a.stamp || b.n - a.n)
  const rows = entries.slice(0, a.limit).map(e => e.row)
  for (const r of rows) say(`${r.ts}  [${r.task}] ${r.title}  ${r.who}  ${r.text}`)
  return rows
}

export function log_line(e: Row & {files?: string[]; text?:string}) {
  if (e.kind === 'change') return `${e.field ?? 'None'}: ${e.from || '-'} -> ${e.to || '-'}`
  if (e.kind === 'gate') {
    const what = e.status === 'open' ? 'asked' : e.status === 'resolved' ? `answered: ${e.choice ?? 'None'}` : e.status ?? 'None'
    return `question ${e.gate ?? 'None'} (${e.title ?? 'None'}) ${what}` + (e.note ? ` — ${e.note}` : '')
  }
  const files = (e.files || []).map((f: string) => `\n    file: ${f}`).join('')
  return `comment: ${(e.text || '').trimEnd()}${files}`
}

export function cmd_task_comment(a: Args<'cmd_task_comment'>) {
  const tid = task_id(a.id)
  const text = body_text({ body_file: a.text_file, body: a.text }, ['--text-file', '--text'], 'comment')
  const files: string[] = a.file ?? []
  if (a.worker_state && files.length) throw new HbError('attach files separately before reporting worker state')
  const sources = files.map(file => {
    const stat = statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile()) throw new HbError(`--file ${file}: not a file`)
    return { file, stat }
  })
  const kept: string[] = []
  if (sources.length) {
    const folder = p('_tasks', tid, 'files')
    mkdirSync(folder, { recursive: true })
    for (const { file, stat } of sources) {
      let dst = join(folder, basename(file))
      try {
        copyFileSync(file, dst, constants.COPYFILE_EXCL)
      } catch (e) {
        if (!(e instanceof Error && 'code' in e && e.code === 'EEXIST')) throw e
        const d = new Date()
        const stamp = [d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join('')
        dst = join(folder, `${stamp}-${crypto.randomUUID().slice(0, 4)}-${basename(file)}`)
        copyFileSync(file, dst, constants.COPYFILE_EXCL)
      }
      utimesSync(dst, stat.atime, stat.mtime)
      kept.push(dst)
    }
  }
  ledgerTransaction(() => {
    if (kept.length) update_jsonl<Task>(p('_tasks.jsonl'), t => t.id === tid ? { ...t, files: [...(t.files ?? []), ...kept] } : t)
    if (a.worker_state) {
      const name = caller(), binding = read_json<Workers>(p('_workers.json'), {})[name]
      if (!binding?.runId || binding.runId !== process.env.HB_WORKER_RUN || binding.ticket !== tid)
        throw new HbError('only the assigned worker run can report its state')
      recordAssignment(name, binding, a.worker_state, true)
    }
    const worker = process.env.HB_WORKER_RUN ? read_json<Workers>(p("_workers.json"), {})[caller()] : undefined
    const runId = worker?.ticket === tid && worker.runId === process.env.HB_WORKER_RUN ? worker.runId : undefined
    task_log(tid, { kind: 'comment', text, files: kept, ...(runId ? {runId} : {}) })
  })
  say(`${tid}: commented` + (kept.length ? `, ${kept.length} file(s) kept` : ''))
  return one_task(tid)
}

export function cmd_task_link(a: Args<'cmd_task_link'>) {
  const tid = task_id(a.id)
  const refs: string[] = a.ref.map((r: string) => plain(r.trim(), 'a link'))
  if (refs.includes('')) throw new HbError('a link is empty')
  update_jsonl<Task>(p('_tasks.jsonl'), t => t.id === tid ? { ...t, links: [...new Set([...(t.links ?? []), ...refs])] } : t)
  say(`${tid}: linked ${refs.length}`)
  return one_task(tid)
}

// Only explicit bindings participate. Historical links alone cannot identify a run.
export function checkAssignment(id: string, owner: string) {
  const t = with_blocks(read_jsonl<Task>(p('_tasks.jsonl'))).find(t => t.id === id)
  if (!t || t.owner !== owner || !['todo', 'doing'].includes(t.status) || t.needs_you)
    throw new HbError('expected a full ticket ID owned by ' + owner + ' in todo/doing without pending decisions or dependencies')
  return t
}

type Outcome = 'review' | 'blocked' | 'stopped'
export function assignment(name: string, w: Worker, state: Outcome | 'running', strict = false) {
  return ledgerTransaction(() => recordAssignment(name, w, state, strict))
}

function recordAssignment(name: string, w: Worker, state: Outcome | 'running', strict: boolean) {
  if (!w.runId || !w.ticket || !w.terminal) throw new HbError('worker has no active ticket binding')
  const { ticket: id, runId, terminal } = w
  const changes: [Task, Task][] = []
  if (state !== 'running' && !strict) {
    const run = read_jsonl<Task>(p('_tasks.jsonl')).find(t => t.id === id)?.worker_runs?.[name]
    if (!run || run.runId !== w.runId || run.state !== 'running') return false
  }
  update_jsonl<Task>(p('_tasks.jsonl'), t => {
    if (t.id !== id || t.owner !== w.bot) return t
    const runs = { ...t.worker_runs }
    const next: Task = { ...t, updated: now_iso(), worker_runs: runs }
    if (state === 'running') {
      if (!['todo','doing'].includes(t.status)) return t
      if (t.status === 'todo') next.status = 'doing'
      runs[name] = { runId, terminal, state }
      next.links = [...new Set([...(t.links ?? []), 'worker:' + name, 'terminal:' + w.terminal])]
    } else {
      const run = runs[name]
      if (t.status !== 'doing' || run?.runId !== w.runId || run.terminal !== w.terminal || run.state !== 'running') return t
      runs[name] = { ...run, state }
      const states = Object.values(runs).map(r => r.state)
      if (!states.includes('running')) {
        if (states.includes('blocked')) next.status = 'blocked'
        else {
          next.status = 'waiting'
          next.waiting_on = states.includes('stopped') ? '작업자 종료 · 남은 작업과 재개 여부 확인' : '담당 봇이 결과와 완료 조건 검토'
        }
      }
    }
    changes.push([t,next])
    return next
  })
  if (!changes.length) {
    if (strict) throw new HbError('ticket changed or assignment already closed; check deep task show ' + id)
    return false
  }
  task_changes(id, ...changes[0], name)
  task_log(id, {kind:'comment', runId, workerState:state, text:(w.runtime==='local' ? '[Local] ' : '[Herdr] ') + name + ' · ' + w.terminal + ' · ' + state, files:[]}, name)
  return true
}
