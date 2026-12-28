import type { Automation, Run, RunEvent, Message } from './records'
import { errorText } from './errors'
import { closeSync, mkdirSync, openSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { constants } from 'node:os'
import {
  type Row, HOME, HC, HB_PATH, READY, HbError, say, p, now_iso, new_id, read_text, read_jsonl,
  update_jsonl, load_bot, runtime,
} from './core'
import { bot_up } from './bots'
import { send_message, all_messages, deliveryStatus, inbox_path } from './delivery'
import {
  RUNS, DEFAULT_TIMEOUT, proc_start, run_alive, kill_run, add_run, set_run,
} from './automation-state'

export function cmd_argv(au: Automation): string[] {
  if (!au.cmd) throw new HbError('missing automation command')
  const cmd = ['sh', '-c', au.cmd]
  if (!au.on) return cmd
  if (runtime() === 'local') throw new HbError('--on requires Herdr')
  return [HC, 'run', '--rm', '--no-parent', '--no-notify', '--on', au.on,
    '--timeout', String(60 * (au.timeout || DEFAULT_TIMEOUT)), '--', ...cmd]
}

// Commands can outlive the daemon. The next daemon recovers the status from this file.
export const RC_WRAP = '"$@"; rc=$?; echo $rc > "$HB_RC"; exit $rc'

export function rc_path(rid: string) {
  return p('_runs', rid + '.rc')
}

function delivery(rec: Run, m?: Message) {
  rec.result = deliveryStatus(m)
  if (rec.result === 'failed') rec.error = m?.error || 'hc send failed'
  if (rec.result !== 'queued' && rec.result !== 'failed') delete rec.waiting
}

// Older runs wrote ok on enqueue. Resolve these and delayed deliveries without replaying or rewriting history.
export function refresh_deliveries(runs: Run[]) {
  let messages: Record<string, Message> | undefined
  for (const r of runs) {
    const retry = r.result === 'failed' && r.waiting
    if (!r.message || (!retry && !['ok', 'queued', 'unverified'].includes(r.result))) continue
    messages ??= all_messages()
    const receipt = messages[r.message]
    if (retry && !receipt?.pushed) continue
    if (retry) delete r.error
    delivery(r, receipt)
  }
}

export function send_run(au: Automation, rec: Run, body: string) {
  const to = au.to, chat = au.chat || 'home'
  if (!to) throw new HbError('missing automation recipient')
  const m = send_message('automation:' + au.name, to, 'handoff', body, chat)
  rec.message = m.id
  if (m.waiting) rec.waiting = m.waiting
  delivery(rec, m)
  if (rec.result !== 'queued' || (m.waiting !== 'down' && m.waiting !== 'shell')) return
  if (runtime() === 'local' || load_bot(to).delivery !== 'push') return
  let up: {waiting?:string;status?:string}
  try { [up] = bot_up(to, chat) }
  catch (e) {
    rec.result = 'failed'
    rec.error = `${to}/${chat} was ${m.waiting} and did not start: ${errorText(e)}; the message waits in its inbox`
    return
  }
  rec.brought_up = true
  const receipt = read_jsonl<Message>(inbox_path(to)).find(x => x.id === m.id)
  rec.waiting = up.waiting || (READY.includes(up.status ?? '') ? 'busy' : up.status)
  if (receipt?.read === false && up.waiting === 'send-failed') receipt.waiting = up.waiting
  delivery(rec, receipt)
}

function spawn_command(au: Automation, rec: Run, event: RunEvent | null) {
  if (!rec.log) throw new HbError('missing command log')
  const log = openSync(rec.log, 'w')
  try {
    return Bun.spawn(['sh', '-c', RC_WRAP, 'hb-run', ...cmd_argv(au)], {
      cwd: HOME, stdin: 'ignore', stdout: log, stderr: log, detached: true,
      env: {
        ...process.env, HB_HOME: HOME, HB_RC: rc_path(rec.id),
        ...(event ? { HB_EVENT: event.type, HB_EVENT_FILE: event.file } : {}),
        PATH: `${dirname(HB_PATH)}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      },
    })
  } finally { closeSync(log) }
}

type Command = ReturnType<typeof spawn_command>
export type Processes = Record<string, [Run, Command]>

// A pending record may have reached an external system. Never replay it on restart.
export function record_intent(au: Automation, trigger: string, slot: string | null, event: RunEvent | null): Run {
  const rec: Run = {
    id: new_id('r'), automation: au.name, aid: au.id ?? null, trigger, slot,
    started: now_iso(), ended: null, result: 'pending', t: Date.now() / 1000,
  }
  if (event) rec.event = event
  add_run(rec)
  return rec
}

export function start_run(au: Automation, trigger: string, slot: string | null = null, event: RunEvent | null = null): [Run, Command | null] {
  return dispatch_run(au, record_intent(au, trigger, slot, event))
}

export function dispatch_run(au: Automation, rec: Run): [Run, Command | null] {
  const event = rec.event ?? null
  rec.result = 'running'
  let proc: Command | null = null
  if (au.to) {
    const suffix = event ? `\n\n[deep event ${event.type}] ${event.summary}\npayload: ${event.file}\n`
      : au.event ? `\n\n[deep manual run] no ${au.event} event: started by deep automations run\n` : ''
    try { send_run(au, rec, au.body + suffix) }
    catch (e) { Object.assign(rec, { result: 'failed', error: errorText(e) }) }
    rec.ended = now_iso()
  } else {
    mkdirSync(p('_runs'), { recursive: true })
    rec.log = p('_runs', rec.id + '.log')
    try { proc = spawn_command(au, rec, event) }
    catch (e) { Object.assign(rec, { result: 'failed', error: errorText(e), ended: now_iso() }) }
    if (proc) Object.assign(rec, { pid: proc.pid, pid_start: proc_start(proc.pid), timeout: au.timeout || DEFAULT_TIMEOUT })
  }
  set_run(rec.id, rec)
  return [rec, proc]
}

export function end_run(rid: string, fields: Row): Row {
  let done: Row = {}
  update_jsonl(p(RUNS), r => {
    if (r.id !== rid) return r
    done = r.result === 'running' ? { ...r, ended: now_iso(), ...fields } : r
    return done
  })
  return done
}

export function finish_run(rec: Run, code: number) {
  Object.assign(rec, end_run(rec.id, { result: code === 0 ? 'ok' : 'failed', exit_code: code }))
  say(`${now_iso()} ${rec.automation}: ${rec.result}` + (rec.exit_code != null ? ` (exit ${code})` : ''))
  return rec
}

export function overdue(r: Run) {
  return r.t != null && Date.now() / 1000 - r.t > 60 * (r.timeout || DEFAULT_TIMEOUT)
}

export function time_out(r: Run) {
  const sent = kill_run(r)
  const detail = sent ? "termination requested" : "termination unverified"
  end_run(r.id, { result: "failed", error: `timed out after ${r.timeout || DEFAULT_TIMEOUT}m, ${detail}` })
  say(`${now_iso()} ${r.automation}: timed out, ${detail}`)
}

export function exit_code(proc: Command) {
  const signal = proc.signalCode
  if (signal == null) return proc.exitCode
  return typeof signal === 'number' ? -signal : -constants.signals[signal]
}

export function reap_procs(procs: Processes) {
  for (const [rid, [rec, proc]] of Object.entries(procs)) {
    const code = exit_code(proc)
    if (code != null) {
      finish_run(rec, code)
      delete procs[rid]
    } else if (overdue(rec)) time_out(rec)
  }
}

export function reap(procs: Processes) {
  reap_procs(procs)
  for (const r of read_jsonl<Run>(p(RUNS))) {
    if (r.result !== 'running' || Object.hasOwn(procs, r.id)) continue
    if (run_alive(r)) {
      if (overdue(r)) time_out(r)
      continue
    }
    const path = rc_path(r.id)
    const rc = read_text(path)?.trim()
    if (!rc || !/^\d+$/.test(rc)) {
      end_run(r.id, { result: 'lost' })
      continue
    }
    const code = Number(rc), result = code === 0 ? 'ok' : 'failed'
    const date = statSync(path).mtime
    const offset = -date.getTimezoneOffset()
    const zone = new Date(Math.abs(offset) * 60000).toISOString().slice(11, 16)
    const ended = new Date(+date + offset * 60000).toISOString().slice(0, 19) + (offset < 0 ? '-' : '+') + zone
    end_run(r.id, { result, exit_code: code, ended })
    say(`${now_iso()} ${r.automation}: ${result} (exit ${code}, ended after its daemon stopped)`)
  }
}
