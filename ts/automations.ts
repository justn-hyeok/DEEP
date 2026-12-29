import { retireWorkers } from './lifecycle'
import type { Automation, Automations, Run, Heartbeat } from './records'
import type { Processes } from './automation-runs'
import { errorText } from './errors'
import { refreshBoard } from './board'
import { rmSync } from 'node:fs'
import {
  type Args, type Row, HOME, HB_PATH, NAME_RE, READY, HbError, PartialFailure, say, p, now_iso,
  new_id, locked, ledgerTransaction, edit_json, read_json, write_json, read_jsonl, load_bot,
  bot_names, repr, runtime, daemonLease,
} from './core'
import { hc, hc_json, hc_get, agent_gone, term_status, chat_info, chat_state } from './terminal'
import { reconcileAssignments } from './workers'
import { reconcileBotSessions } from './session-reconcile'
import { body_text, one_line } from './message-input'
import { unread, flush_pending } from './delivery'
import { due_slot, now_kst, iso_kst, parse_schedule, cron_slot, is_due } from './schedule'
import { type WatchState, event_tick, event_fields, EVENTS, SEEN } from './events'
import {
  AUTOS, RUNS, DAEMON, DEFAULT_TIMEOUT, beat_pid_gone, stale_age, automations, daemon_down, proc_start,
  run_alive, busy_run, kill_run, add_run, set_run, local_alive,
} from './automation-state'
import {
  refresh_deliveries, record_intent, start_run, dispatch_run, end_run, finish_run, time_out,
  exit_code, reap_procs, reap,
} from './automation-runs'

export {
  AUTOS, RUNS, DAEMON, GRACE, KST, MAX_RUNS_BYTES, KEEP_RUNS, DEFAULT_TIMEOUT, beat_pid_gone,
  daemon_down, proc_start, run_alive, busy_run, kill_run, add_run, set_run,
} from './automation-state'
export {
  cmd_argv, RC_WRAP, rc_path, send_run, record_intent, start_run, dispatch_run, end_run,
  finish_run, overdue, time_out, reap_procs, reap,
} from './automation-runs'

export const WARNED_AUTOS = new Set<string>()

export function skip_run(au: Automation, slot: Date | null, busy: Run): Run {
  const name = au.name, stamp = slot && iso_kst(slot)
  const last = read_jsonl<Run>(p(RUNS)).reverse().find(r => r.automation === name)
  if (last?.result === 'skipped' && last.busy_run === busy.id) {
    const n = (last.skipped_slots ?? 1) + 1
    set_run(last.id, { slot: stamp, ended: now_iso(), skipped_slots: n, error: `run ${busy.id} still running (${n} slots skipped)` })
    return { ...last, slot: stamp, skipped_slots: n }
  }
  const rec = { id: new_id('r'), automation: name, aid: au.id ?? null, trigger: 'schedule', slot: stamp,
    started: now_iso(), ended: now_iso(), result: 'skipped', busy_run: busy.id,
    skipped_slots: 1, error: `run ${busy.id} still running` }
  add_run(rec)
  return rec
}

export function warn_auto(name: string, e: unknown, ran: Row[]) {
  const error = errorText(e), key = JSON.stringify([name, error])
  ran.push({ automation: name, result: 'failed', error })
  if (WARNED_AUTOS.has(key)) return
  WARNED_AUTOS.add(key)
  say(`${now_iso()} ${name} failed: ${error} (fix or remove: deep automations show ${name})`)
}

function schedule_tick(name: string, snapshot: Automation, now: Date, procs: Processes): Row | null {
  if (!(snapshot.enabled ?? true)) return null
  const [due, late] = due_slot(snapshot, now)
  if (!due) return null
  // busy_run may invoke ps. Recheck the slot under lock after probing.
  const busy = late ? null : busy_run(name, procs)
  const claim = ledgerTransaction(() => edit_json(p(AUTOS), {}, (autos: Automations) => {
    const au = autos[name]
    if (!au || au.id !== snapshot.id || au.event || !(au.enabled ?? true)) return null
    const [slot, missed] = due_slot(au, now)
    if (!slot) return null
    au.last_slot = iso_kst(slot)
    if (missed) {
      const time = au.last_slot.slice(0, 16).replace('T', ' ')
      const rec = { id: new_id('r'), automation: name, aid: au.id ?? null, trigger: 'schedule',
        slot: au.last_slot, started: now_iso(), ended: now_iso(), result: 'missed',
        error: `slot ${time} passed more than an hour ago (Mac asleep or daemon down); not run late` }
      add_run(rec)
      return { au, rec }
    }
    if (busy) return { au, rec: skip_run(au, slot, busy) }
    return { au, rec: record_intent(au, 'schedule', au.last_slot, null) }
  }))
  if (!claim || claim.rec.result !== 'pending') return claim?.rec ?? null
  const [rec, proc] = dispatch_run(claim.au, claim.rec)
  if (proc) procs[rec.id] = [rec, proc]
  return rec
}

export function daemon_tick(procs: Processes, now = now_kst()) {
  const ran: Row[] = [], flushed: Row[] = []
  reap(procs)
  for (const [name, au] of Object.entries(automations())) {
    try {
      if (au.event) {
        if (au.enabled ?? true) ran.push(...event_tick(au, now, procs))
        continue
      }
      const rec = schedule_tick(name, au, now, procs)
      if (rec) {
        ran.push(rec)
        say(`${now_iso()} ${name}: ${rec.result}`)
      }
    } catch (e) { warn_auto(name, e, ran) }
  }
  for (const name of runtime() === 'local' ? [] : bot_names()) {
    try {
      const bot = load_bot(name)
      if (bot.delivery !== 'push') continue
      for (const chat of Object.keys(bot.chats)) {
        if (!unread(name, chat).length || !READY.includes(chat_state(chat_info(name, chat, bot.chats[chat])))) continue
        const [count] = flush_pending(name, chat)
        flushed.push({ bot: name, chat, count })
        say(`${now_iso()} delivered ${count} waiting message(s) to ${name}/${chat}`)
      }
    } catch (e) { say(`${now_iso()} ${name}: ${errorText(e)}`) }
  }
  try { reconcileBotSessions() }
  catch (e) { console.error('deep: session reconciliation failed: ' + errorText(e)) }
  try { reconcileAssignments() }
  catch (e) { console.error('deep: worker reconciliation failed: ' + errorText(e)) }
  try { retireWorkers() }
  catch (e) { console.error('deep: lifecycle unavailable: ' + errorText(e)) }
  return { ran, flushed }
}

export async function daemon_loop(tick: number, owner: Row = {}): Promise<never> {
  const procs: Processes = {}
  const beat = () => write_json(p('_daemon.json'), { ...owner, pid: process.pid, tick, last_tick: now_iso() })
  beat()
  for (;;) {
    try { daemon_tick(procs) }
    catch (e) { say(`${now_iso()} daemon error: ${errorText(e)}`) }
    try { beat() } catch { /* retry after the next tick */ }
    try { refreshBoard() } catch (e) { console.error('deep: dashboard refresh failed: ' + errorText(e)) }
    const end = performance.now() + tick * 1000
    for (;;) {
      try { reap_procs(procs) }
      catch (e) { say(`${now_iso()} daemon error: ${errorText(e)}`) }
      const left = end - performance.now()
      if (left <= 0) break
      await Bun.sleep(Math.min(1000, left))
    }
  }
}

export function daemon_info() {
  if (runtime() === 'local') return null
  const info = hc_get(DAEMON)
  if (info && info.labels?.['hb.daemon'] !== '1') {
    throw new HbError(`a terminal named ${DAEMON} that deep did not start is running (${info.address}); leaving it alone`)
  }
  return info
}

async function daemon_once() {
  const procs: Processes = {}
  let out
  try { out = daemon_tick(procs) }
  catch (e) { throw new HbError(`daemon: ${errorText(e)}`) }
  while (Object.keys(procs).length) {
    await Bun.sleep(50)
    reap_procs(procs)
  }
  reap(procs)
  return out
}

export function check_auto_name(name: string) {
  if (!NAME_RE.test(name) || name.length > 24) throw new HbError('automation name: a-z 0-9 -, up to 24 chars')
  return name
}

export function cmd_auto_add(a: Args<'cmd_auto_add'>) {
  check_auto_name(a.name)
  if (!!a.schedule === !!a.on_event) throw new HbError('give exactly one of --schedule (a time) or --on-event (a trigger)')
  const ev = event_fields(a)
  const sched = a.schedule ? parse_schedule(a.schedule) : null
  if (sched && !cron_slot(sched[1], now_kst(), false)) throw new HbError(`schedule ${repr(sched[0])} never comes up`)
  if (!!a.to === !!a.cmd) throw new HbError('give exactly one of --to (send a prompt to a bot) or --cmd (a shell line)')
  if (a.to && !Object.hasOwn(load_bot(a.to).chats, a.chat)) {
    throw new HbError(`bot ${a.to} has no chat ${repr(a.chat)} (deep chat new ${a.to} ${a.chat})`)
  }
  if (a.on && a.to) throw new HbError('--on runs a --cmd on another machine; a --to message always goes to a bot here')
  if (a.on) {
    if (runtime() === 'local') throw new HbError('--on requires Herdr')
    const machines = (hc_json('machine', 'ls').machines ?? []).map((m: Row) => m.name)
    if (!machines.includes(a.on)) throw new HbError(`--on ${a.on}: no such hc machine (have: ${machines.join(', ') || 'none'}; hc machine add)`)
  }
  const body = a.to ? body_text(a) : null
  const { au, replaced } = edit_json(p(AUTOS), {}, (autos:Automations) => {
    const old = Object.hasOwn(autos, a.name) && autos[a.name]
    if (old && !a.force) throw new HbError(`automation ${a.name} exists (${trigger_text(old)}); --force replaces it`)
    const au: Automation = { name: a.name, id: new_id('a'), schedule: sched?.[0] ?? null, ...ev,
      to: a.to ?? null, chat: a.chat, body, cmd: a.cmd ?? null, on: a.on ?? null, timeout: a.timeout,
      enabled: true, created: iso_kst(now_kst()), last_slot: null }
    autos[a.name] = au
    return { au, replaced: !!old }
  })
  forget_seen(a.name)
  say(`automation ${a.name}: ` + (au.event ? `on ${trigger_text(au)}` : `${au.schedule} (Asia/Seoul)`)
    + (replaced ? ' (replaced the old one)' : ''))
  return { ...au, replaced }
}

export function forget_seen(name: string) {
  edit_json(p(SEEN), {}, seen => { delete seen[name] })
}

export function trigger_text(au: Automation) {
  if (!au.event) return String(au.schedule ?? 'None')
  const target = au.event === 'watch.command' ? au.watch_cmd : au.event === 'watch.file' ? au.path
    : au.event === 'bot.message' ? au.bot : au.repo
  return [au.event, target ?? 'None', au.exit_code != null ? `exit ${au.exit_code}` : '',
    au.msg_type && `type ${au.msg_type}`, au.msg_from && `from ${au.msg_from}`,
    au.every && `every ${au.every}s`].filter(Boolean).join(' ')
}

export function own_run(au: Automation, r: Row) {
  return r.automation === au.name && (r.aid == null || r.aid === au.id)
}

export function runs_of(name: string) {
  const autos = automations()
  const au = Object.hasOwn(autos, name) && autos[name]
  return read_jsonl<Run>(p(RUNS)).reverse().filter(r => au ? own_run(au, r) : r.automation === name)
}

export function auto_view(au: Automation, now: Date, runs: Run[] | null = null): Row & {last:Run | null} {
  const last = (runs ?? runs_of(au.name))[0] ?? null
  if (!runs && last) refresh_deliveries([last])
  if (au.event) {
    const st = read_json<Record<string, WatchState>>(p(SEEN), {})[au.name] ?? {}
    const last_poll = st.polled ? iso_kst(new Date(Math.floor(st.polled) * 1000)) : st.polled ?? null
    const extra: Row = { last_poll, watch_error: st.error ?? null, seen: st.keys?.length || Number(Object.hasOwn(st, 'last')) }
    if (!EVENTS.includes(au.event)) extra.error = `unknown event ${repr(au.event)}`
    return { ...au, due: null, next: null, ...extra, last }
  }
  try {
    const due = is_due(au, now)
    const next = cron_slot(parse_schedule(au.schedule ?? '')[1], now, false)
    return { ...au, due, next: next && iso_kst(next), last }
  } catch (e) {
    return { ...au, due: null, next: null, error: errorText(e), last }
  }
}

export function get_auto(name: string): Automation {
  const autos = automations()
  if (!Object.hasOwn(autos, name) || autos[name] == null) throw new HbError(`no automation ${name} (deep automations list)`)
  return autos[name]
}

export function cmd_auto_list(_a: Args<'cmd_auto_list'>) {
  const now = now_kst(), out: Row[] = []
  const runs = read_jsonl<Run>(p(RUNS)).reverse()
  const down = daemon_down()
  const entries = Object.entries(automations()).map(([name, au]) => {
    const last = runs.find(r => own_run({ ...au, name }, r))
    return { name, au, last }
  })
  refresh_deliveries(entries.flatMap(({ last }) => last ? [last] : []))
  for (const { name, au, last } of entries) {
    const v = auto_view(au, now, last ? [last] : [])
    const what = au.to ? `send to ${au.to}` : `run ${au.cmd ?? 'None'}`
    const state = v.error ? `broken: ${v.error}` : !(au.enabled ?? true) ? 'off'
      : !au.event ? `next ${v.next ?? 'None'}` : v.watch_error ? `watch error: ${v.watch_error}` : `polled ${v.last_poll ?? 'None'}`
    const trigger = au.event ? `on ${trigger_text(au)}` : au.schedule ?? 'None'
    say(`${name}\t${trigger}\t${what}\t${state}\tlast ${v.last ? v.last.result + ' ' + v.last.started : '-'}`)
    out.push({ ...v, daemon_down: down })
  }
  if (down) say(`deep: the daemon is down (${down}): none of these run until deep daemon ${runtime() === 'local' ? 'run' : 'start'}`)
  return out
}

export function cmd_auto_show(a: Args<'cmd_auto_show'>) {
  const au = get_auto(a.name), runs = runs_of(a.name).slice(0, 5)
  refresh_deliveries(runs)
  const v = auto_view(au, now_kst(), runs)
  v.runs = runs
  const keys = ['name', ...(v.event ? ['event', 'repo', 'watch_cmd', 'exit_code', 'path', 'bot', 'msg_type', 'msg_from',
    'every', 'last_poll', 'watch_error'] : ['schedule']), ...(v.to ? ['to', 'chat'] : ['cmd', 'on', 'timeout']),
    'enabled', 'next', 'last_slot']
  for (const k of keys) {
    if (v[k] != null) say(`${k}: ${typeof v[k] === 'boolean' ? (v[k] ? 'True' : 'False') : v[k]}`)
  }
  if (v.body) say(`body: ${v.body}`)
  for (const r of runs) say('run ' + run_line(r) + (r.reply ? ` reply ${r.reply}` : ''))
  return v
}

export function run_line(r: Run, name = false) {
  const ev = r.event
  const what = ev ? `${ev.key ?? 'None'} ${one_line(ev.summary || '', 100)}`.trim() : r.slot || '-'
  return [...(name ? [r.automation] : []), r.id, r.trigger, what, r.started, r.ended || '-', r.result].join('\t')
    + (r.exit_code ? ` exit ${r.exit_code}` : '') + (r.error ? ` ${one_line(r.error, 300)}` : '')
}

export function cmd_auto_enable(a: Args<'cmd_auto_enable'>) {
  const au = edit_json(p(AUTOS), {}, (autos:Automations) => {
    if (!Object.hasOwn(autos, a.name)) throw new HbError(`no automation ${a.name}`)
    const au = autos[a.name]
    au.enabled = a.on_
    if (a.on_) au.created = iso_kst(now_kst())
    return au
  })
  if (a.on_ && au.event) forget_seen(a.name)
  say(`${a.name}: ${a.on_ ? 'enabled' : 'disabled'}`)
  return au
}

export async function cmd_auto_run(a: Args<'cmd_auto_run'>) {
  const au = get_auto(a.name)
  const busy = busy_run(a.name)
  if (busy) throw new HbError(`${a.name} is still running (run ${busy.id})`)
  const [rec, proc] = start_run(au, 'manual')
  if (proc) {
    const timer = setTimeout(() => time_out(rec), 60_000 * (rec.timeout ?? DEFAULT_TIMEOUT))
    try { await proc.exited }
    finally { clearTimeout(timer) }
    finish_run(rec, exit_code(proc) ?? 1)
  }
  say(`ran ${a.name}: ${rec.result}` + (rec.error ? ` (${rec.error})` : '')
    + (au.event ? ' (manual run: no event, the body is sent as is)' : ''))
  if (!['ok', 'archived', 'queued', 'delivered', 'unverified'].includes(rec.result)) {
    throw new PartialFailure(`${a.name}: ${rec.result}` + (rec.exit_code ? ` (exit ${rec.exit_code})` : '')
      + (rec.error ? `: ${rec.error}` : ''), rec)
  }
  return rec
}

export function cmd_auto_stop(a: Args<'cmd_auto_stop'>) {
  get_auto(a.name)
  const busy = busy_run(a.name)
  if (!busy) throw new HbError(`${a.name} has no run going`)
  if (!kill_run(busy)) throw new HbError("cannot confirm stop for run " + busy.id)
  const rec = end_run(busy.id, { result: 'stopped' })
  say(`stopped ${a.name} run ${busy.id}`)
  return rec
}

export function cmd_auto_history(a: Args<'cmd_auto_history'>) {
  const runs = (a.name ? runs_of(a.name) : read_jsonl<Run>(p(RUNS)).reverse()).slice(0, a.limit)
  if (a.name && !runs.length) get_auto(a.name)
  refresh_deliveries(runs)
  for (const r of runs) say(run_line(r, !a.name))
  return runs
}

export function cmd_auto_remove(a: Args<'cmd_auto_remove'>) {
  edit_json(p(AUTOS), {}, (autos:Automations) => {
    if (!Object.hasOwn(autos, a.name) || autos[a.name] == null) throw new HbError(`no automation ${a.name}`)
    delete autos[a.name]
  })
  forget_seen(a.name)
  const busy = busy_run(a.name)
  if (busy) {
    if (!kill_run(busy)) throw new HbError("automation removed, cannot confirm stop for run " + busy.id)
    end_run(busy.id, { result: 'stopped', error: 'automation removed' })
  }
  say(`removed ${a.name} (its history stays in ${RUNS})` + (busy ? `; stopped its run ${busy.id}` : ''))
  return { name: a.name, removed: true, stopped_run: busy?.id ?? null }
}

function already_running(info: Row) {
  say(`already running: ${info.address}`)
  return { terminal: info.address, already: true }
}

async function local_daemon(a: Args<'cmd_daemon'>) {
  const path = p('_daemon.json')
  if (a.sub === 'start' || a.sub === 'stop') {
    throw new HbError('local runtime: run deep daemon run in the foreground and use an external process manager to start or stop it')
  }
  if (a.sub === 'status') {
    const beat = read_json(path, {})
    const running = local_alive(beat)
    const out = { runtime: 'local', running, terminal: null, pid: running ? beat.pid : null,
      state: running ? 'running' : 'down', last_tick: beat.last_tick ?? null,
      stale: running && (!beat.last_tick || stale_age(beat) != null), automations_down: daemon_down() }
    say(`${DAEMON}: local ${running ? 'running pid ' + out.pid : 'down'}` + (out.stale ? ' (stale)' : ''))
    return out
  }
  const owner = { runtime: 'local', pid: process.pid, pid_start: proc_start(process.pid), tick: a.tick }
  if (!owner.pid_start) throw new HbError('cannot identify this process with ps')
  // Serialize the check and first heartbeat. Never hold a ledger lock across a tick.
  locked(path, () => {
    const beat = read_json(path, {})
    if (beat.pid && !beat_pid_gone(beat) && (!beat.pid_start || run_alive(beat))) {
      throw new HbError(`daemon already running (pid ${beat.pid})`)
    }
    write_json(path, { ...owner, last_tick: now_iso() })
  })
  try {
    return a.once ? await daemon_once() : await daemon_loop(a.tick, owner)
  } finally {
    locked(path, () => {
      const beat = read_json(path, {})
      if (beat.pid === owner.pid && beat.pid_start === owner.pid_start) rmSync(path, { force: true })
    })
  }
}

export function cmd_daemon(a: Args<'cmd_daemon'>) {
  if (a.sub === 'run') return daemonLease(async () => daemonRun(a))
  return daemonRun(a)
}

function daemonRun(a: Args<'cmd_daemon'>) {
  if (runtime() === 'local') return local_daemon(a)
  if (a.sub !== 'status' && local_alive(read_json(p('_daemon.json'),{}))) throw new HbError('local daemon already running')
  if (a.sub === 'run') return a.once ? daemon_once() : daemon_loop(a.tick)
  const info = daemon_info(), path = p('_daemon.json')
  const alive = !!info && !agent_gone(info) && !beat_pid_gone(read_json(path, {}))
  if (a.sub === 'start') {
    if (info && alive) return already_running(info)
    if (info) {
      hc(['kill', info.address], false)
      hc(['rm', info.address], false)
    }
    rmSync(path, { force: true })
    try {
      const out = hc_json('run', '--bg', '--keep', '--no-parent', '--outlive-parent', '--name', DAEMON,
        '--label', 'hb.daemon=1', '--cwd', HOME, '--', 'env', `HB_HOME=${HOME}`, HB_PATH,
        'daemon', 'run', '--tick', String(a.tick))
      say(`${DAEMON}: ${out.address}`)
      return { terminal: out.address, already: false }
    } catch (e) {
      if (e instanceof HbError && e.message.includes('taken')) {
        const other = daemon_info()
        if (other) return already_running(other)
      }
      throw e
    }
  }
  if (a.sub === 'stop') {
    if (info) {
      hc(['kill', info.address])
      hc(['rm', info.address], false)
      rmSync(path, { force: true })
    }
    say(info ? `stopped ${info.address}` : 'not running')
    return { stopped: info?.address ?? null }
  }
  const beat: Heartbeat = read_json(path, {})
  const out = {
    running: alive, terminal: info?.address ?? null,
    state: agent_gone(info) || (info && !alive) ? 'shell' : term_status(info), last_tick: beat.last_tick ?? null,
    stale: !!info && (!beat.last_tick || stale_age(beat) != null), automations_down: daemon_down(),
  }
  say(`${DAEMON}: ${alive ? 'running ' + out.terminal : out.state}`
    + (out.last_tick ? `, last tick ${out.last_tick}` : '') + (out.stale ? ' (stale: no tick lately)' : '')
    + (out.automations_down ? `\nautomations are not running: daemon ${out.automations_down} (deep daemon start)` : ''))
  return out
}
