import type { Worker, Workers } from './records'
import { appendFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  moveMailbox, runtime, type Args, type Row, HB_CMD, HOME, JSON_OUT, NAME_RE, RESERVED, HbError,
  bot_names, edit_json, expanduser, load_bot, locked, now_iso, p, read_json,
  read_text, read_jsonl, repr, run, say,
} from './core'
import { hc, hc_json, term_status, trust_folder, untrust_folder, wait_settled } from './terminal'
import { DEFAULT_MODEL, check_effort, check_model, worker_argv } from './engines'
import { batchCommand, launchLocal, localInfo, localTail, stopLocal } from './local-worker'
import { worker_info, worker_stopped } from './worker-status'
export { worker_info, worker_stopped } from './worker-status'
export { worker_argv } from './engines'
import { body_text, caller, check_sender } from './message-input'
import { type Task, assignment, checkAssignment } from './tasks'
import { controllerLabel, nameWorkerTab, placement, workerController } from './worker-space'

function is_dir(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

export function git(repo: string, args: string[], on: string | null = null): string {
  const cmd = ['git', '-C', repo, ...args]
  const r = on ? hc(['exec', '--on', on, ...cmd], false) : run(cmd)
  if (r.returncode !== 0) throw new HbError(`git ${args.join(' ')}: ${r.stderr.trim() || r.stdout.trim()}`)
  return r.stdout
}

export function max_workers(): number {
  const path = p('_config.json')
  let config: Row
  try {
    config = read_json(path, {})
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      const type = config === null ? 'NoneType' : Array.isArray(config) ? 'list' :
        typeof config === 'string' ? 'str' : typeof config === 'boolean' ? 'bool' : Number.isInteger(config) ? 'int' : 'float'
      throw new Error(`'${type}' object has no attribute 'get'`)
    }
  } catch (e) {
    throw new HbError(`${path} is not a JSON object: ${e instanceof Error ? e.message : e}`)
  }
  const n = Object.hasOwn(config, 'max_workers_per_bot') ? config.max_workers_per_bot : 2
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
    const value = typeof n === 'string' ? repr(n) : n === null ? 'None' : n === true ? 'True' : n === false ? 'False' : JSON.stringify(n)
    throw new HbError(`_config.json: max_workers_per_bot must be a whole number >= 1, not ${value}`)
  }
  return n
}

export function worker_dirty(w: Worker): boolean | null {
  if (!w.on && !is_dir(w.worktree)) return null
  try {
    return !!git(w.worktree, ['status', '--porcelain'], w.on).trim()
  } catch (e) {
    if (!(e instanceof HbError)) throw e
    return null
  }
}

function prepare_worktree(top: string, wt: string, a: Args<'cmd_worker_start'>, old?: Worker): string {
  const local = (...args: string[]) => git(top, args, a.on)
  const exists = local('worktree', 'list', '--porcelain').includes(`worktree ${wt}\n`)
  let base = (exists && old?.base) || a.base
  if (base === 'HEAD') {
    try {
      base = local('symbolic-ref', '--short', '-q', 'HEAD').trim()
    } catch (e) {
      if (!(e instanceof HbError)) throw e
      base = local('rev-parse', 'HEAD').trim()
    }
  }
  if (exists) return base
  try {
    local('rev-parse', '--verify', '-q', `${base}^{commit}`)
  } catch (e) {
    if (!(e instanceof HbError)) throw e
    try {
      local('rev-parse', '--verify', '-q', 'HEAD')
    } catch (err) {
      if (!(err instanceof HbError)) throw err
      throw new HbError(`${top} has no commits yet; make a first commit, then start the worker`)
    }
    throw new HbError(`--base ${base}: not a commit in ${top}`)
  }
  if (local('branch', '--list', a.name).trim()) {
    throw new HbError(`branch ${a.name} already exists in ${top}; pick another worker name`)
  }
  local('worktree', 'add', '-b', a.name, wt, base)
  return base
}

export function cmd_worker_start(a: Args<'cmd_worker_start'>) {
  const { name, agent, effort } = a
  const on = a.on ?? null
  if (!NAME_RE.test(name) || name.startsWith('hb-') || RESERVED.has(name)) {
    throw new HbError('worker name: a-z 0-9 -, up to 25 chars, not hb-* or user/cron/daemon')
  }
  const bots = bot_names()
  if (bots.includes(name)) throw new HbError(`${name} is a bot; deep send --to ${name} would reach the bot, not the worker`)
  const model = a.model ?? DEFAULT_MODEL[agent]
  check_model(agent, model)
  check_effort(agent, effort)
  const local = runtime() === 'local'
  if (local && on) throw new HbError('--on requires Herdr')
  const batch = local ? batchCommand(agent,model,effort) : null
  if (batch && !Bun.which(batch[0])) throw new HbError('missing local engine: '+agent)
  const parent = caller()
  let sender = check_sender(a.sender || parent)
  const path = p('_workers.json')
  for (const who of new Set([sender, parent])) {
    if (!bots.includes(who) && Object.hasOwn(read_json(path, {}), who)) {
      throw new HbError(`${who} is a worker; workers can't start workers. Ask the bot it reports to`)
    }
  }
  if (sender === 'user') {
    const inbox = bots.filter(n => load_bot(n).delivery === 'inbox')
    if (inbox.length !== 1) {
      throw new HbError('worker-start outside a bot: give --from <bot> so the worker has a bot to report to' +
        (inbox.length ? ` (${inbox.join(', ')})` : ' (deep bot list)'))
    }
    sender = inbox[0]
  }
  if (a.ticket) checkAssignment(a.ticket, sender)
  const limit = max_workers()
  const task = body_text({ body_file: a.task_file, body: a.task }, ['--task-file', '--task'], 'task')
  const repo = on ? a.repo : resolve(expanduser(a.repo))
  if (!on && !is_dir(repo)) throw new HbError(`--repo ${a.repo}: no such folder`)
  let top: string
  try {
    top = git(repo, ['rev-parse', '--show-toplevel'], on).trim()
  } catch (e) {
    if (!(e instanceof HbError)) throw e
    throw new HbError(`--repo ${a.repo}: not a git repo`)
  }
  const wt = `${top}/.claude/worktrees/${name}`
  const controller = local ? undefined : workerController(sender)
  // Count and launch under one lock so concurrent starts cannot exceed the limit.
  const rec = locked(p('_workers.json.start'), () => {
    const workers: Workers = read_json(path, {})
    const old = Object.hasOwn(workers, name) ? workers[name] : undefined
    if (Object.values(workers).some(w => w.split && w.ticket && (a.ticket === w.ticket || task.includes(w.ticket))))
      throw new HbError('ticket already reserved for split transfer; check deep split list')
    if (old?.split || /^split-[a-f0-9]{18}$/.test(name)) throw new HbError('reserved split worker; check deep split list')
    if (old && worker_info(name, old)) throw new HbError(`worker ${name} is already running as ${old.terminal}`)
    if (old && (old.repo !== top || (old.on ?? null) !== on)) {
      throw new HbError(`worker ${name} still has a worktree in ${old.repo}; remove it first with ` +
        `deep worker-stop ${name} --remove-worktree, or pick another name`)
    }
    const live = Object.keys(workers).filter(n => workers[n].bot === sender && n !== name &&
      ((workers[n].split && !workers[n].accepted) || worker_info(n, workers[n]))).sort()
    if (live.length >= limit) {
      throw new HbError(`${sender} already has ${live.length} live worker${live.length === 1 ? '' : 's'} ` +
        `(${live.join(', ')}); the limit is ${limit} per bot. Stop one with deep worker-stop ` +
        `<name>, or raise max_workers_per_bot in ${p('_config.json')}`)
    }
    if (a.ticket) checkAssignment(a.ticket, sender)
    const base = prepare_worktree(top, wt, a, old)
    const record: Worker = { terminal: null, repo: top, worktree: wt, branch: name, base, bot: sender, controller, on, ts: now_iso() }
    if (a.ticket) Object.assign(record, {ticket:a.ticket, runId:crypto.randomUUID()})
    if (local) Object.assign(record,{runtime:'local',executionId:record.runId??crypto.randomUUID(),agent,model})
    const save = () => edit_json(path, {}, (w: Workers) => { w[name] = record })
    if (old?.runId && old.terminal && old.ticket !== a.ticket) assignment(name, old, 'stopped')
    save() // A failed launch must still be removable with worker-stop.
    if (!on) {
      const exclude = resolve(top, git(top, ['rev-parse', '--git-path', 'info/exclude']).trim())
      const have = read_text(exclude) ?? ''
      if (!have.split(/\r?\n/).includes('/.claude/worktrees/')) {
        mkdirSync(dirname(exclude), { recursive: true })
        appendFileSync(exclude, (have && !have.endsWith('\n') ? '\n' : '') + '/.claude/worktrees/\n')
      }
    }
    const report = p('_workers', name, 'report.md')
    mkdirSync(dirname(report), { recursive: true })
    const progress = /\bk\d{10}-[0-9a-f]{6}\b/.test(task)
      ? `Only for a local deep ticket explicitly assigned in this task, on an actual phase change run as yourself: ` +
        `${HB_CMD} task comment <ticket-id> --text '[진행] 검증 3/5'. Use 분석/설계/구현/수정/검토/빌드/검증/테스트/정리 as appropriate. ` +
        `Omit counts unless measured. Do not send separate progress chats. `
      : ''
    const blocked = load_bot(sender).sessionOnly
      ? `If blocked, record [BLOCKED] and the reason on the linked ticket. ` +
        (controller ? `Only if ${HB_CMD} bot status ${sender} still confirms the original session, ask it with ` +
          `${HB_CMD} send --from ${name} --to ${sender} --chat terminal:${controller} --type question --body-file ${report}. ` : '') +
        `If the original session is unknown or uncertain, leave only the ticket update. Never guess or fall back to another session. `
      : `If blocked or needing intervention, use --type question or --type handoff instead and start with [BLOCKED]. `
    const lifecycle = a.ticket
      ? `Your assigned ticket is ${a.ticket}. Before the completion report, run ${HB_CMD} task comment ${a.ticket} --worker-state review --text-file ${report} with your evidence. If blocked, use --worker-state blocked with the reason instead. Never close the whole ticket. Only after all work, child agents and remote commands have finished successfully with no pending input, end the final status report with a separate line [DEEP:COMPLETE] to allow graceful exit after review. `
      : ''
    const instruction = `You are worker ${name}, working only in ${wt}. Do not start other agents. ` + lifecycle + progress + blocked +
      `For completion, use --type status. Write your report to ${report} and run: ` +
      `${HB_CMD} send --from ${name} --to ${sender} --type status --body-file ${report}\n\nTask:\n\n${task}`
    let release: (()=>void) | undefined
    try {
      if (batch) {
        release = launchLocal(name, record, batch, instruction)
      } else {
        const argv = worker_argv(agent, model, effort, instruction, wt)
        const quiet = [sender, parent].some(n => bots.includes(n) && load_bot(n).delivery === 'inbox')
        const { labels, ids } = placement(top, on)
        const args = ['run', '--bg', '--no-parent', '--outlive-parent', '--name', name, '--cwd', wt,
          '--label', `hb.worker=${name}`, ...labels,
          ...(record.runId ? ['--label', `deep.run=${record.runId}`] : []),
          ...(controller ? ['--label', `hb.controller=${controllerLabel(controller)}`] : []),
          ...(on ? ['--on', on] : []), ...(quiet ? ['--no-notify'] : []),
          '--', 'env', `HB_HOME=${HOME}`, `HB_BOT=${name}`, ...(record.runId ? [`HB_WORKER_RUN=${record.runId}`] : []), ...argv]
        if (agent === 'claude' && !on) trust_folder(wt)
        record.terminal = hc_json(...args).address
        Object.assign(record, ids)
      }
    } catch (e) {
      if (old?.runId && old.terminal && old.ticket === a.ticket) assignment(name, old, 'stopped')
      if (!(e instanceof HbError)) throw e
      throw new HbError(`${e.message}. The worktree ${wt} is kept: run worker-start with the same name again, ` +
        `or remove it with deep worker-stop ${name} --remove-worktree`)
    }
    try { save() } catch (e) {
      if (local) stopLocal(record)
      throw e
    }
    if (record.runId) {
      try { assignment(name, record, 'running', true) }
      catch (err) {
        record.bindingWarning = `worker already launched as ${record.terminal}, do not retry start: ${String(err)}`
      }
    }
    release?.()
    return record
  })
  if (!rec.terminal) throw new HbError('worker started without a terminal binding; check worker-list before retrying')
  const status = local ? (localInfo(rec) ? "running" : "down") : wait_settled(rec.terminal)
  if (!local) nameWorkerTab(rec, name)
  let warning = local || rec.space ? null : `No unambiguous Herdr Space for ${top}. Worker runs independently: deep worker-read ${name}`
  if (status === 'blocked') warning = `worker ${name} is stuck on a prompt at start. Look with: deep worker-read ${name}`
  else if (status === 'down') warning = `worker ${name} exited right after start. Look with: deep worker-read ${name}`
  if (rec.runId && status === 'down') {
    try { if (!worker_info(name, rec)) assignment(name, rec, 'stopped') }
    catch (err) { warning += ' · ' + String(err) }
  }
  if (!warning && !local && !controller && (process.env.CODEX_THREAD_ID || process.env.CLAUDECODE === '1')) {
    const thread = process.env.CODEX_THREAD_ID
    warning = `your session was not identified, so ${name} is not shown under it. With tN as your own terminal (hc ls): ` +
      (thread ? `hc label tN hb.thread=${thread} (once per session), then ` : '') +
      `hc label ${rec.terminal} hb.controller=${controllerLabel('tN')}`
  }
  if (rec.bindingWarning) warning = rec.bindingWarning
  say(`worker ${name}: ${rec.terminal} in ${wt}, ${status}`)
  if (warning) console.error(`deep: warning: ${warning}`)
  return { name, ...rec, status, warning, blocked: status === 'blocked' }
}

// A daemon tick checks only current assignments, never old worker links or Git trees.
export function reconcileAssignments() {
  const workers = read_json<Workers>(p('_workers.json'), {})
  if (!Object.values(workers).some(w => w?.runId)) return
  for (const t of read_jsonl<Task>(p('_tasks.jsonl'))) {
    if (t.status !== 'doing' || !t.worker_runs) continue
    for (const [name, run] of Object.entries(t.worker_runs)) {
      const w = workers[name]
      if (runtime()==='local' && w?.runtime!=='local') continue
      if (!w?.runId || !w.terminal || w.ticket !== t.id || w.bot !== t.owner ||
          run?.state !== 'running' || run.runId !== w.runId || run.terminal !== w.terminal) continue
      try {
        if (!worker_info(name, w)) assignment(name, w, 'stopped')
      } catch (err) {
        console.error(`deep: cannot reconcile ${name}: ${String(err)}`)
      }
    }
  }
}

export function cmd_worker_list(_a: Args<'cmd_worker_list'>) {
  const workers: Workers = read_json(p('_workers.json'), {})
  return Object.entries(workers).map(([name, w]) => {
    let attention: string | null = null
    let state, verifiedGone = false
    try {
      const info = worker_info(name, w)
      verifiedGone = info === null
      state = term_status(info, 'gone')
      if (_a.attention && info && w.terminal && !w.split && w.runtime !== 'local') {
        const r = hc(['read', w.terminal, '--lines', '20'], false)
        if (r.returncode) attention = 'unverified'
        else if (r.stdout.includes('Sign in with Device Code') && r.stdout.includes('Press enter to continue'))
          attention = 'login-screen'
      }
    }
    catch (e) {
      if (!(e instanceof HbError)) throw e
      state = 'unverified'
    }
    if (_a.reconcile && verifiedGone && w.terminal && w.runId) assignment(name, w, 'stopped')
    const dirty = worker_dirty(w)
    const started = typeof w.ts === 'string' && /(?:Z|[+-]\d\d:?\d\d)$/.test(w.ts) ? Date.parse(w.ts) : NaN
    const age = Number.isFinite(started) ? Math.trunc((Date.now() - started) / 1000) : null
    const elapsed = age === null ? '?' : `${Math.floor(age / 3600)}h${String((Math.floor(age / 60) % 60 + 60) % 60).padStart(2, '0')}m`
    say(`${name}\t${state}\t${dirty === null ? '?' : dirty ? 'dirty' : 'clean'}\t${elapsed}\t${w.branch}\t` +
      `${w.repo}\tfor ${w.bot}\t${w.terminal ?? 'None'}`)
    if (attention) say(name, attention)
    return { name, ...w, ...(_a.attention ? {attention} : {}), status: state, state, dirty, started: w.ts ?? null, age_seconds: age }
  })
}

export function cmd_worker_read(a: Args<'cmd_worker_read'>) {
  const workers: Workers = read_json(p('_workers.json'), {})
  if (!Object.hasOwn(workers, a.name)) throw new HbError(`no worker ${a.name}`)
  const w = workers[a.name]
  if (w.runtime === 'local') {
    const text = localTail(a.name,w,a.lines)
    if (!JSON_OUT) process.stdout.write(text)
    return {name:a.name,terminal:w.terminal,text}
  }
  if (!w.terminal || !worker_info(a.name, w)) throw new HbError(worker_stopped(a.name, w))
  const screen = hc(['read', w.terminal, '--lines', String(a.lines + 40)]).stdout.trimEnd()
  const text = strip_footer(screen.split(/\r\n|[\r\n\v\f\x1c-\x1e\x85\u2028\u2029]/)).slice(-a.lines).join('\n') + '\n'
  if (!JSON_OUT) process.stdout.write(text)
  return { name: a.name, terminal: w.terminal, text }
}

export function strip_footer(rows: string[]): string[] {
  let end = rows.length
  for (let i = rows.length - 1; i > 0; i--) {
    if (/^[❯›>]/.test(rows[i].trimStart()) && /^[─╭╮│ ]+$/.test(rows[i - 1].trim())) {
      end = i - 1
      break
    }
  }
  if (end === rows.length) return rows
  const out: string[] = []
  let blanks = 0, gap = -1
  for (const row of rows.slice(0, end)) {
    if (!row.trim()) {
      blanks++
      continue
    }
    if (blanks >= 3 && out.length) gap = out.length
    if (blanks && out.length) out.push('')
    blanks = 0
    out.push(row)
  }
  if (gap >= 0 && out.slice(gap).filter(Boolean).length <= 3) return out.slice(0, gap)
  return out
}

export function cmd_worker_stop(a: Args<'cmd_worker_stop'>) {
  return locked(p('_workers.json.start'), () => stopWorker(a))
}

function stopWorker(a: Args<'cmd_worker_stop'>) {
  const { name, force, remove_worktree } = a
  if (force && !remove_worktree) {
    throw new HbError("--force only goes with --remove-worktree (it throws away the worktree's unsaved work)")
  }
  const kept = edit_json(p('_workers.json'), {}, (workers: Workers) => {
    if (!Object.hasOwn(workers, name)) throw new HbError(`no worker ${name}`)
    const w = workers[name]
    const gone = !w.on && !is_dir(w.worktree)
    if (remove_worktree && !force && !gone) {
      if (worker_dirty(w) !== false) {
        throw new HbError(`worker ${name}: ${w.worktree} has uncommitted changes (or git can't read it); ` +
          'kept. Commit them, or add --force to throw them away')
      }
      const base = w.base || 'HEAD'
      let count = ''
      try {
        count = git(w.repo, ['rev-list', '--count', `${base}..${w.branch}`], w.on).trim()
      } catch (e) {
        if (!(e instanceof HbError)) throw e
      }
      if (!/^\d+$/.test(count)) {
        throw new HbError(`worker ${name}: can't compare ${w.branch} with its base ${base}; kept. Add --force to remove it anyway`)
      }
      if (Number(count)) {
        throw new HbError(`worker ${name}: branch ${w.branch} has ${count} commit(s) not in ${base}; kept. ` +
          'Merge them, or add --force to delete them')
      }
    }
    if (w.terminal && worker_info(name, w)) {
      if (w.runtime==='local') stopLocal(w)
      else hc(['kill', w.terminal])
      if (worker_info(name, w)) throw new HbError(`worker ${name} still live after kill`)
    }
    if (w.runId && w.terminal) assignment(name, w, 'stopped')
    if (w.terminal && w.runtime!=='local') hc(['rm', w.terminal], false)
    if (!remove_worktree) return null
    if (!w.on && w.runtime!=='local') untrust_folder(w.worktree)
    if (gone) git(w.repo, ['worktree', 'prune'], w.on)
    else git(w.repo, ['worktree', 'remove', ...(force ? ['--force'] : []), w.worktree], w.on)
    let branch = null
    try {
      git(w.repo, ['branch', force ? '-D' : '-d', w.branch], w.on)
    } catch (e) {
      if (!(e instanceof HbError)) throw e
      branch = w.branch
    }
    delete workers[name]
    return branch
  })
  if (remove_worktree && is_dir(p('_workers', name))) {
    mkdirSync(p('_trash'), { recursive: true })
    const stamp = now_iso().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
    moveMailbox(p('_workers', name), p('_trash', `worker-${name}-${stamp}`))
  }
  say(`worker ${name}: stopped${remove_worktree ? ' and worktree removed' : ''}` +
    (kept ? `; branch ${kept} has unmerged commits, kept` : ''))
  return { name, stopped: true, worktree_removed: remove_worktree, branch_kept: kept }
}
