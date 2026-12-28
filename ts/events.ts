import type { Automation, Run } from './records'
import type { Message } from './records'
import type { Processes } from './automation-runs'
import { errorText } from './errors'
import { createHash } from 'node:crypto'
import { readdirSync, lstatSync, statSync, unlinkSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { type Args, type Row, HOME, HbError, edit_json, ledgerTransaction, expanduser, load_bot, new_id, now_iso,
  p, plain, read_json, read_jsonl, repr, run, say, write_json } from './core'
import { one_line } from './message-input'
import { inbox_path, message_body } from './delivery'
import { add_run, automations, busy_run, RUNS } from './automation-state'
import { dispatch_run, record_intent } from './automation-runs'

export const SEEN = '_seen.json'
export const MAX_SEEN = 2000, MAX_FIRES = 10
export const GH = process.env.HB_GH ?? 'gh'
export const GITHUB = ['pr_opened', 'pr_updated', 'review_requested', 'ci_failed', 'issue_opened']
export const EVENTS = ['watch.command', 'watch.file', ...GITHUB.map(e => `github.${e}`), 'bot.message']
export const EVERY: Record<string, number> = { 'watch.command': 60, 'watch.file': 0, github: 300, 'bot.message': 0 }
export const WATCH_TIMEOUT = 60, MAX_WATCH_FILES = 2000, GITHUB_MIN_EVERY = 60, EVENT_KEEP_DAYS = 14
export const HWM: Record<string, 'number'> = { 'github.pr_opened': 'number', 'github.issue_opened': 'number' }
export const FLOOR: Record<string, 'createdAt'> = { 'github.ci_failed': 'createdAt' }
export const MAX_EVERY = 7 * 86400
export const EVENT_ARGS: Record<string, [Set<keyof Args<'cmd_auto_add'>>, Set<keyof Args<'cmd_auto_add'>>]> = {
  'watch.command': [new Set(['watch_cmd']), new Set(['exit_code'])],
  'watch.file': [new Set(['path']), new Set()],
  'bot.message': [new Set(['bot']), new Set(['msg_type', 'msg_from'])],
  ...Object.fromEntries(GITHUB.map(e => [`github.${e}`, [new Set(['repo']), new Set()]])),
}
export const PR_FIELDS = 'number,title,url,author,headRefName,headRefOid,updatedAt,createdAt'
const openPRs = ['pr', 'list', '--state', 'open']
const prFields = ['--limit', '30', '--json', PR_FIELDS]
export const GH_LIST: Record<string, [string[], (x: Row) => string]> = {
  pr_opened: [[...openPRs, ...prFields], x => `pr#${x.number}`],
  pr_updated: [[...openPRs, ...prFields], x => `pr#${x.number}@${x.headRefOid}`],
  review_requested: [[...openPRs, '--search', 'review-requested:@me', ...prFields], x => `rr#${x.number}`],
  ci_failed: [['run', 'list', '--status', 'failure', '--limit', '20', '--json',
    'databaseId,name,displayTitle,headBranch,headSha,event,url,createdAt'], x => `run${x.databaseId}`],
  issue_opened: [['issue', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,url,author,createdAt'],
    x => `issue#${x.number}`],
}
export const GH_LIMIT = Object.fromEntries(Object.entries(GH_LIST).map(([e, [argv]]) =>
  [`github.${e}`, Number(argv[argv.indexOf('--limit') + 1])]))
export const GH_READ = [['pr', 'list'], ['pr', 'view'], ['pr', 'checks'], ['run', 'list'], ['run', 'view'],
  ['issue', 'list'], ['issue', 'view']]
export const GH_API_WRITE = ['-X', '--method', '-f', '-F', '--field', '--raw-field', '--input']

export function gh_read_only(argv: string[]): boolean {
  if (argv[0] === 'api') {
    return !argv.slice(1).some(x => GH_API_WRITE.some(f => x === f || x.startsWith(f.startsWith('--') ? f + '=' : f)))
  }
  return GH_READ.some(([group, verb]) => argv[0] === group && argv[1] === verb)
}

export function gh(...argv: string[]): unknown {
  if (!gh_read_only(argv)) throw new HbError(`deep only reads GitHub; refused: gh ${argv.join(' ')}`)
  const label = `gh ${argv[0]} ${argv[1]}`
  let r
  try {
    r = run([GH, ...argv], { timeout: 60 })
  } catch (e) {
    throw new HbError(`${label}: ${e instanceof Error ? e.message : e}`)
  }
  if (r.returncode) throw new HbError(`${label} failed (exit ${r.returncode}): ${(r.stderr || r.stdout).trim().slice(0, 300)}`)
  try {
    return JSON.parse(r.stdout || 'null')
  } catch {
    throw new HbError(`${label}: not JSON: ${repr(r.stdout.slice(0, 200))}`)
  }
}

export function parse_every(s: string): number {
  const m = /^(\d+)\s*([smh]?)$/.exec((s || '').trim().toLowerCase())
  if (!m) throw new HbError('--every like 30s, 5m or 1h')
  const n = Number(m[1]) * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1)
  if (n > MAX_EVERY) throw new HbError(`--every is at most ${MAX_EVERY / 86400} days (${MAX_EVERY / 3600}h)`)
  return n
}

const magic = /[*?\[]/
export function glob_base(path: string): string {
  const parts = path.split('/')
  return parts.slice(0, parts.findIndex(x => magic.test(x))).join('/') || '/'
}

type Files = Record<string, [ReturnType<typeof JSON.rawJSON>, number]>

export function watch_files(path: string): Files {
  const base = glob_base(path)
  if (!statSync(base, { throwIfNoEntry: false })?.isDirectory()) {
    throw new HbError(`nothing matches ${path}: ${base} is not a folder`)
  }
  const paths = magic.test(path) ? new Bun.Glob(path).scanSync({ onlyFiles: false, followSymlinks: true }) : [path]
  const files = new Map<string, Files[string]>()
  for (const f of paths) {
    if (files.size >= MAX_WATCH_FILES) throw new HbError(`${path} matches over ${MAX_WATCH_FILES} files; watch a narrower --path`)
    const s = statSync(f, { bigint: true, throwIfNoEntry: false })
    // Keep Python's nanosecond integer in the digest and persisted JSON, beyond Number precision.
    if (s) files.set(f, [JSON.rawJSON(s.mtimeNs.toString()), Number(s.size)])
  }
  return Object.fromEntries([...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}

// Match json.dumps(sort_keys=True), including whitespace and ASCII escapes, across engine switches.
function python_json(obj: unknown): string {
  if (Array.isArray(obj)) return '[' + obj.map(python_json).join(', ') + ']'
  if (obj && typeof obj === 'object' && !JSON.isRawJSON(obj)) {
    return '{' + Object.entries(obj).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([k, v]) => `${python_json(k)}: ${python_json(v)}`).join(', ') + '}'
  }
  return JSON.stringify(obj).replace(/[\x7f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

export function digest(obj: unknown): string {
  return createHash('sha256').update(python_json(obj)).digest('hex').slice(0, 16)
}

export type WatchState = {
  files?: Files
  last?: string
  keys?: string[]
  since?: number
  polled?: number
  error?: string | null
  hwm?: number
  floor?: string
  baseline?: boolean
}
type Fire = [key: string, summary: string, payload: Row & {number?:number; createdAt?:string; databaseId?:number; t?:number}]
type Item = [...Fire, fires: boolean]
type Reading = ['value', ...Item, files?: Files] | ['items', Item[]]

export function observe(au: Automation, st: WatchState): Reading {
  const ev = au.event
  if (!ev) throw new HbError("missing event")
  if (ev === 'watch.command') {
    if (!au.watch_cmd) throw new HbError('missing watch command')
    let r
    try {
      r = run(['sh', '-c', au.watch_cmd], { cwd: HOME, timeout: WATCH_TIMEOUT, env: { ...process.env, HB_HOME: HOME } })
    } catch (e) {
      if (e instanceof Error && /timed? ?out/i.test(e.message)) throw new HbError(`watch command took over ${WATCH_TIMEOUT}s`)
      throw e
    }
    const { stdout: out, stderr, returncode: code } = r
    if ([126, 127].includes(code) && ![126, 127].includes(au.exit_code ?? -1)) {
      throw new HbError(`watch command not found or not runnable (exit ${code}): ${one_line(stderr.trim(), 200)}`)
    }
    const payload = { exit_code: code, output: [...out].slice(-4000).join(''), stderr: [...stderr].slice(-2000).join('') }
    if (au.exit_code != null) {
      const hit = code === au.exit_code
      return ['value', hit ? 'match' : `exit${code}`, `exit code ${code}`, payload, hit]
    }
    return ['value', digest(out), `output changed (exit ${code}): ${one_line(out.trim(), 120)}`, payload, true]
  }
  if (ev === 'watch.file') {
    if (!au.path) throw new HbError('missing watch path')
    const files = watch_files(expanduser(au.path))
    const old = st.files || {}
    const added = Object.keys(files).filter(f => !(f in old))
    const removed = Object.keys(old).filter(f => !(f in files)).sort()
    const changed = Object.keys(files).filter(f => {
      if (!(f in old)) return false
      const [mtime, size] = old[f]
      const ns = files[f][0].rawJSON
      return size !== files[f][1] || (JSON.isRawJSON(mtime) ? mtime.rawJSON !== ns : mtime !== Number(ns))
    })
    const n = added.length + removed.length + changed.length
    return ['value', digest(files), `${n} file(s) changed under ${au.path}`, { added, removed, changed }, true, files]
  }
  const items: Item[] = []
  if (ev === 'bot.message') {
    if (!au.bot) throw new HbError('missing watch bot')
    load_bot(au.bot)
    const since = Math.max(st.since ?? 0, Date.parse(au.created) / 1000)
    for (const m of read_jsonl<Message>(inbox_path(au.bot))) {
      if (m.chat?.startsWith('session:') || m.archived || (m.t || 0) < since || m.from === `automation:${au.name}` ||
          (m.from.startsWith('automation:') && m.from !== au.msg_from)) continue
      if ((au.msg_type && m.type !== au.msg_type) || (au.msg_from && m.from !== au.msg_from)) continue
      const body = message_body(m)
      items.push([m.id, `${m.from} -> ${m.to}/${m.chat} ${m.type}: ${one_line(body.trim(), 120)}`,
        { ...m, body: [...body].slice(0, 4000).join('') }, true])
    }
    return ['items', items]
  }
  if (!au.repo) throw new HbError('missing watch repo')
  const kind = ev.split('.')[1]
  const [argv, key] = GH_LIST[kind]
  const rows = gh(...argv, '--repo', au.repo) ?? []
  if (!Array.isArray(rows)) throw new HbError(`gh ${argv[0]} list: expected a JSON array`)
  const seen = new Set((st.keys ?? []).map((k: string) => k.split('@')[0]))
  for (const x of rows.reverse()) {
    const title = x.displayTitle || x.title || x.name || ''
    const what = kind === 'ci_failed' ? `run ${x.databaseId} on ${x.headBranch ?? 'None'}` :
      `${kind === 'issue_opened' ? 'issue' : 'PR'} #${x.number}`
    const fires = kind !== 'pr_updated' || seen.has(`pr#${x.number}`)
    items.push([key(x), `${au.repo} ${what}: ${one_line(title, 120)} ${x.url ?? ''}`.trimEnd(), { ...x, repo: au.repo }, fires])
  }
  return ['items', items]
}

export function claim_events(au: Automation, found: Reading, st: WatchState): Fire[] {
  const fire: Fire[] = []
  if (found[0] === 'value') {
    const [, k, summary, payload, fires, files] = found
    if (st.last !== k) {
      if (('last' in st || au.exit_code != null) && fires) fire.push([k, summary, payload])
      st.last = k
      if (files) st.files = files
    }
    return fire
  }
  const items = found[1]
  let keys: string[] = st.keys ?? []
  if (!au.event) throw new HbError('missing event')
  const num = HWM[au.event], tf = FLOOR[au.event]
  let hwm = st.hwm ?? (num ? Math.max(0, ...keys.flatMap(k => (k.match(/\d+/g) ?? []).map(Number))) : 0)
  let floor = st.floor || ''
  if (num) items.sort((a, b) => (a[2][num] || 0) - (b[2][num] || 0))
  if (tf) items.sort((a, b) => (a[2][tf] || '').localeCompare(b[2][tf] || '') || (a[2].databaseId || 0) - (b[2].databaseId || 0))
  if (!st.baseline && au.event !== 'bot.message') {
    keys = items.map(i => i[0])
    if (num) hwm = Math.max(0, ...items.map(i => i[2][num] || 0))
    // A full list may hide older failures. A short one means every unseen run is new.
    floor = tf && items.length >= GH_LIMIT[au.event] ? items[0][2][tf] || '' : ''
  } else {
    const cap = au.cmd ? 1 : MAX_FIRES
    for (const [k, summary, payload, fires] of items) {
      if (keys.includes(k) || (fires && fire.length >= cap) || (num && (payload[num] || 0) <= hwm) ||
          (tf && (payload[tf] || '') < floor)) continue
      keys.push(k)
      if (num) hwm = payload[num] || 0
      if (fires) {
        fire.push([k, summary, payload])
        if (au.event === 'bot.message') st.since = Math.max(st.since ?? 0, payload.t || 0)
      }
    }
  }
  if (au.event === 'github.review_requested') {
    const current = new Set(items.map(i => i[0]))
    keys = keys.filter(k => current.has(k))
  }
  st.baseline = true
  st.keys = keys.slice(-MAX_SEEN)
  if (num) st.hwm = hwm
  if (tf) st.floor = floor
  return fire
}

export function event_tick(au: Automation, now: Date, procs: Processes): Row[] {
  const { name, event } = au
  if (!au.to && !au.cmd) throw new HbError('broken entry: no --to or --cmd')
  if (!event || !EVENTS.includes(event)) throw new HbError(`broken entry: unknown event ${repr(String(event))}`)
  const previous = read_json<Record<string,WatchState>>(p(SEEN), {})
  const st = Object.hasOwn(previous, name) ? previous[name] : {}
  const stamp = now.getTime() / 1000
  if (stamp - (st.polled ?? 0) < (au.every ?? 0) || (au.cmd && busy_run(name, procs))) return []
  let found: Reading | null = null, err: string | null = null
  try {
    found = observe(au, st)
  } catch (e) {
    err = errorText(e)
  }
  const intents = ledgerTransaction(() => {
    // A watch command can finish after the user disabled, removed or replaced this job.
    const current = automations()[name]
    if (!current || current.enabled === false || current.id !== au.id ||
        current.created !== au.created || current.event !== event) return []
    return edit_json(p(SEEN), {}, (seen: Record<string,WatchState>) => {
      if (!Object.hasOwn(seen, name)) seen[name] = {}
      const state = seen[name]
      // Do not replace a newer observation with a slow poll that started earlier.
      if (state.polled !== st.polled || state.last !== st.last) return []
      const newErr = err && err !== state.error
      state.polled = stamp
      state.error = err
      if (newErr) add_run({ id: new_id('r'), automation: name, aid: au.id ?? null, trigger: 'event', slot: null,
        started: now_iso(), ended: now_iso(), result: 'failed', error: `watch failed: ${err}` })
      const fire = found ? claim_events(au, found, state) : []
      if (!fire.length) return []
      mkdirSync(p('_events'), { recursive: true })
      const events = fire.map(([key, summary, payload]) => {
        const file = p('_events', new_id('e') + '.json')
        write_json(file, { event, automation: name, key, summary, at: now_iso(), payload })
        return { type: event, key, summary, file }
      })
      return events.map(item => record_intent(au, 'event', null, item))
    })
  })
  if (err) throw new HbError(err)
  const ran: Row[] = []
  for (const intent of intents) {
    const summary = intent.event?.summary
    const [rec, proc] = dispatch_run(au, intent)
    if (proc) procs[rec.id] = [rec, proc]
    say(`${now_iso()} ${name}: ${event} ${summary}: ${rec.result}`)
    ran.push(rec)
  }
  if (intents.length) prune_events()
  return ran
}

export function prune_events() {
  const cut = Date.now() - EVENT_KEEP_DAYS * 86400000
  let entries
  try {
    if (!lstatSync(p('_events')).isDirectory()) return
    entries = readdirSync(p('_events'))
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return
    throw e
  }
  const pending = new Set(read_jsonl<Run>(p(RUNS)).filter(r => r.result === 'pending' || r.result === 'running').map(r => r.event?.file))
  for (const entry of entries) {
    if (!/^e[0-9]{10}-[a-f0-9]{6}\.json$/.test(entry)) continue
    const file = p('_events', entry)
    try {
      const info = lstatSync(file)
      if (info.isFile() && !pending.has(file) && info.mtimeMs < cut) unlinkSync(file)
    } catch { /* best-effort cleanup */ }
  }
}

export function event_fields(a: Args<'cmd_auto_add'>): Row {
  const fields: (keyof Args<'cmd_auto_add'>)[] = ['watch_cmd', 'exit_code', 'path', 'repo', 'bot', 'msg_type', 'msg_from', 'every']
  const given = fields.filter(k => a[k] != null)
  if (!a.on_event) {
    if (given.length) throw new HbError(`--${given.sort()[0].replace('_', '-')} goes with --on-event`)
    return {}
  }
  const [need, also] = EVENT_ARGS[a.on_event]
  const flag = (k: string) => k.replace(/^msg_/, '').replace('_', '-')
  for (const k of need) if (!given.includes(k)) throw new HbError(`--on-event ${a.on_event} needs --${flag(k)}`)
  for (const k of given) {
    if (!need.has(k) && !also.has(k) && k !== 'every') throw new HbError(`--${flag(k)} does not go with --on-event ${a.on_event}`)
  }
  if (a.repo != null && !/^[\p{L}\p{N}_.-]+\/[\p{L}\p{N}_.-]+$/u.test(a.repo)) throw new HbError('--repo owner/name')
  if (a.bot != null) load_bot(a.bot)
  if (a.msg_from != null) plain(a.msg_from, '--from')
  if (a.watch_cmd != null) {
    if (!a.watch_cmd.trim()) throw new HbError('--watch-cmd is empty: give the shell line to run each poll')
    if (a.watch_cmd.includes('`') || a.watch_cmd.includes('$(')) {
      throw new HbError("--watch-cmd has a backtick or $( : put the command in a script file and pass --watch-cmd 'sh /path/to/script'")
    }
  }
  if (a.exit_code != null && !(a.exit_code >= 0 && a.exit_code <= 255)) throw new HbError('--exit-code is 0-255 (what a process can exit with)')
  if (a.path != null) {
    if (!a.path.trim()) throw new HbError('--path is empty: give a file or glob to watch')
    a.path = resolve(expanduser(a.path))
    watch_files(a.path)
  }
  const every = a.every != null ? parse_every(a.every) : EVERY[a.on_event] ?? EVERY.github
  if (a.on_event.startsWith('github.') && every < GITHUB_MIN_EVERY) {
    throw new HbError(`github events poll at most once a minute (--every ${GITHUB_MIN_EVERY}s or more)`)
  }
  return { event: a.on_event, every, ...Object.fromEntries([...need, ...also].map(k => [k, a[k] ?? null])) }
}
