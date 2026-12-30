import type { Bot } from './records'
import { makeLedger, required } from './ledger'
import * as fs from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { dlopen } from 'bun:ffi'

import type { Args } from './cli-types'

export type Row = Record<string, unknown>
export type { Args }
const env = process.env
export const expanduser = (s: string) => s.replace(/^~(?=\/|$)/, homedir())
export const quote = (s: string) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'"'"'`)}'`
export function repr(s: string) {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'"
  return q +
    s.replaceAll('\\', '\\\\').replaceAll(q, '\\' + q).replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll(
      '\t',
      '\\t',
    ) + q
}
export const HOME = expanduser(env.HB_HOME ?? '~/.agents/bots')
export const HC = env.HB_HC ?? 'hc', HERDR_APP = env.HB_HERDR_APP ?? 'herdr-app'
export const CLAUDE_PROJECTS = expanduser(env.HB_CLAUDE_PROJECTS ?? '~/.claude/projects')
export const CLAUDE_JSON = expanduser(env.HB_CLAUDE_JSON || join(env.CLAUDE_CONFIG_DIR || '~', '.claude.json'))
// Compiled Bun reports a virtual /$bunfs path in argv[1]. Hooks need the disk executable.
export const HB_PATH = process.execPath, HB_CMD = quote(HB_PATH)
export const UP_WAIT = Number(env.HB_UP_WAIT ?? 20), JSON_OUT = process.argv.slice(2).includes('--json')
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,24}$/
export const READY = ['idle', 'done'], RESERVED = new Set(['user', 'cron', 'daemon']), BOTS_SPACE = 'Bots'
export const TYPES = ['handoff', 'question', 'status', 'reply']
export const MAX_TITLE = 200, MAX_BODY = 200_000, MAX_BATCH = 400_000
export const REPAIRABLE = ['_automations.json', '_daemon.json', '_seen.json']
export class HbError extends Error {
  override toString() {
    return this.message
  }
}
export class LockBusy extends HbError {}
export class BrokenBot extends HbError {}
export class PartialFailure extends HbError {
  constructor(message: string, public data: unknown) {
    super(message)
  }
}
export function say(...args: unknown[]) {
  if (!JSON_OUT) console.log(args.join(' '))
}
export const sleep = (seconds: number) => Bun.sleepSync(seconds * 1000)
export function run(
  argv: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): { stdout: string; stderr: string; returncode: number } {
  const r = Bun.spawnSync(argv, {
    ...opts,
    timeout: opts.timeout && opts.timeout * 1000,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (r.exitedDueToTimeout) throw new HbError(`timed out after ${opts.timeout} seconds`)
  return { stdout: r.stdout.toString(), stderr: r.stderr.toString(), returncode: r.exitCode ?? 1 }
}
export const p = (...parts: string[]) => join(HOME, ...parts)
const pad = (n: number) => String(n).padStart(2, '0')
export function now_iso() {
  const d = new Date(), z = -d.getTimezoneOffset(), m = Math.abs(z)
  return new Date(+d + z * 60000).toISOString().slice(0, 19) + (z < 0 ? '-' : '+') + pad(Math.floor(m / 60)) +
    ':' + pad(m % 60)
}
export function new_id(prefix: string) {
  return prefix + now_iso().slice(5, 19).replace(/\D/g, '') + '-' + crypto.randomUUID().slice(0, 6)
}
export function find_id(ids: Iterable<string>, ident: string, missing: string) {
  const all = [...ids].filter((i) => typeof i === 'string')
  if (all.includes(ident)) return ident
  const hits = all.filter((i) => ident && i.startsWith(ident))
  if (hits.length > 1) {
    throw new HbError(`${ident} matches ${hits.length} ids: ${hits.slice(0, 5).join(', ')}; give more of it`)
  }
  if (!hits.length) throw new HbError(missing)
  return hits[0]
}
export function plain(v: string, flag: string, oneLine = true) {
  if (v.includes('`') || v.includes('$(')) {
    throw new HbError(`${flag} has a backtick or $( : leave them out (long text goes in --body-file)`)
  }
  if (oneLine && /[\r\n]/.test(v)) throw new HbError(`${flag} must be one line (long text goes in --body-file)`)
  return v
}

// Use the same kernel lock as Python, including during mixed-version upgrades.
const libc = process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6'
const { flock } = dlopen(libc, { flock: { args: ['i32', 'i32'], returns: 'i32' } }).symbols
const ledger = makeLedger(HOME, fn => fileLock(p('.deep'),fn))
export const moveMailbox = ledger.moveMailbox
export const hasMail = ledger.hasMail
export const afterLedgerCommit = ledger.afterCommit
export const ledgerTransaction = ledger.transaction
export function cmd_storage(a:Args<'cmd_storage'>) {
  const result = ledger.storage(a.action)
  say(JSON.stringify(result,null,2))
  return result
}
export function locked<T>(path:string, fn:()=>T, timeout?:number|null):T {
  if (ledger.managed(path)) return ledgerTransaction(fn)
  return fileLock(path,fn,timeout)
}
function fileLock<T>(path: string, fn: () => T, timeout?: number | null): T {
  fs.mkdirSync(dirname(path), { recursive: true })
  const fd = fs.openSync(path + '.lock', 'a')
  try {
    const end = performance.now() + (timeout ?? 0) * 1000
    while (flock(fd, timeout == null ? 2 : 6) !== 0) {
      if (performance.now() >= end) throw new LockBusy(`${path} is locked by another deep process`)
      sleep(.02)
    }
    return fn()
  } finally {
    fs.closeSync(fd)
  }
}
export function write_atomic(path: string, text: string | Buffer) {
  if (ledger.managed(path) && ledger.write(path,text.toString())) return
  const tmp = path + '.tmp' + process.pid
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, path)
}

// Publish a complete file without replacing an existing name, even under a race.
export function create_once(path: string, data: Buffer | string) {
  const dir = dirname(path)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!fs.lstatSync(dir).isDirectory()) throw new HbError('unsafe gate directory')
  const tmp = path + '.tmp-' + crypto.randomUUID()
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
    fs.linkSync(tmp, path)
  } finally {
    fs.closeSync(fd)
    fs.unlinkSync(tmp)
  }
}

export function gate_paths(id: string) {
  if (typeof id !== 'string' || !/^g[a-zA-Z0-9-]+$/.test(id)) throw new HbError('invalid gate id')
  return { body: p('_gates', id + '.md'), backup: p('_gate_backups', id + '.json') }
}

export function gate_snapshot(id: string, data: Buffer) {
  return JSON.stringify({ id, sha256: createHash('sha256').update(data).digest('hex'), body: data.toString('base64') }) + '\n'
}

export function write_gate_body(id: string, text: string) {
  const { body, backup } = gate_paths(id)
  if (fs.lstatSync(body, { throwIfNoEntry: false })) throw new HbError('gate body exists')
  const data = Buffer.from(text)
  create_once(backup, gate_snapshot(id, data))
  create_once(body, data)
  return body
}
export function bytes(path: string) {
  if (ledger.managed(path)) {
    const data = ledger.read(path)
    return data===null ? null : Buffer.from(data)
  }
  try {
    return fs.readFileSync(path)
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return null
    throw e
  }
}
export const read_text = (path: string) => bytes(path)?.toString() ?? null
export function read_json<T = Row>(path: string, fallback: NoInfer<T>): T {
  const text = read_text(path)
  if (text === null) return fallback
  try {
    return JSON.parse(text)
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e
    const fix = REPAIRABLE.includes(basename(path)) ? 'deep repair moves it aside' : 'fix or remove it by hand'
    throw new HbError(`broken ${path}: ${e.message} (${fix})`)
  }
}
export const write_json = (path: string, obj: unknown) => write_atomic(path, JSON.stringify(obj, null, 2) + '\n')
export function edit_json<T, D extends Row = Row>(path: string, fallback: NoInfer<D>, fn: (obj: D) => T) {
  return locked(path, () => {
    const obj = read_json<D>(path, fallback)
    const result = fn(obj)
    write_json(path, obj)
    return result
  })
}
const warned = new Set<string>()
export function taskLogs(ids: string[]) {
  const logs = ledger.taskLogs(ids)
  return (id: string) => {
    const path = p('_tasks', id, 'log.jsonl')
    if (!logs) return read_jsonl(path)
    const text = logs.get('_tasks/'+id+'/log.jsonl')
    if (!text) return []
    // SQLite contains only validated JSONL records. The digest was checked before parsing.
    return text.trimEnd().split('\n').map((line): Row => JSON.parse(line))
  }
}

export function jsonl_lines<T extends Row = Row>(path: string) {
  const need = required[basename(path)] ?? []
  const data = bytes(path), out: [Buffer, T | null][] = []
  if (!data) return out
  for (let i = 0; i < data.length;) {
    const end = data.indexOf(10, i), start = i
    i = end < 0 ? data.length : end + 1
    const raw = data.subarray(start, i), line = raw.toString().trim()
    if (!line) continue
    let rec: T | null = null
    try {
      rec = JSON.parse(line)
    } catch { /* preserve corrupt bytes through updates */ }
    const parsed = rec
    if (
      !parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      !need.every((k) => Object.hasOwn(parsed, k))
    ) {
      const n = out.length + 1, key = `${path}:${n}`
      if (!warned.has(key)) {
        console.error(`deep: warning: skipped broken line ${n} in ${path} (deep repair moves it aside)`)
      }
      warned.add(key)
      rec = null
    }
    out.push([raw, rec])
  }
  return out
}
export const read_jsonl = <T extends Row = Row>(path: string): T[] => jsonl_lines<T>(path).flatMap(([, rec]) => rec ? [rec] : [])
export function append_jsonl(path: string, rec: Row, duplicate?: (row: Row) => boolean) {
  locked(path, () => {
    if (duplicate && read_jsonl(path).some(duplicate)) return
    if (ledger.managed(path)) {
      const prev = read_text(path) ?? ''
      const separator = prev && !prev.endsWith('\n') ? '\n' : ''
      if (ledger.write(path,prev + separator + JSON.stringify(rec) + '\n')) return
    }
    fs.mkdirSync(dirname(path),{recursive:true})
    fs.appendFileSync(path, JSON.stringify(rec) + '\n')
  })
}
export function update_jsonl<T extends Row = Row>(path: string, fn: (rec: T) => T, timeout?: number | null) {
  locked(
    path,
    () =>
      write_atomic(
        path,
        Buffer.concat(
          jsonl_lines<T>(path).map(([raw, rec]) => rec ? Buffer.from(JSON.stringify(fn(rec)) + '\n') : raw),
        ),
      ),
    timeout,
  )
}
export function load_bot(name: string): Bot {
  let bot
  try {
    bot = read_json<Bot | null>(p(name, 'bot.json'), null)
  } catch (e) {
    if (!(e instanceof HbError)) throw e
    throw new BrokenBot(`bot ${name}: ${e.message}`)
  }
  if (bot === null) throw new HbError(`no bot ${repr(name)} (deep bot list)`)
  return bot
}
export function bot_names() {
  return fs.existsSync(HOME)
    ? fs.readdirSync(HOME).filter((n) => !n.startsWith('.') && fs.existsSync(p(n, 'bot.json'))).sort()
    : []
}
/** The bot id for a shown name like 비서. An id, a worker or an unknown name comes back unchanged. */
export function bot_id(value: string) {
  if (RESERVED.has(value) || (NAME_RE.test(value) && fs.existsSync(p(value, 'bot.json'))) ||
    Object.hasOwn(read_json(p('_workers.json'), {}), value)) return value
  const found = bot_names().filter(n => read_bot_label(n) === value.trim())
  return found.length === 1 ? found[0] : value
}
export function read_bot_label(name: string): string | null {
  try { return load_bot(name).displayName?.trim() || null }
  catch (e) {
    if (e instanceof HbError) return null
    throw e
  }
}
export const inbox_bot_names = () =>
  bot_names().filter((n) => {
    try {
      return load_bot(n).delivery === 'inbox'
    } catch {
      return false
    }
  })

// Never guess a fallback when a backend is unavailable.
export function runtime(): 'herdr' | 'local' {
  const value = process.env.HB_RUNTIME ?? read_json(p('_config.json'), {})?.runtime ?? 'herdr'
  if (value !== 'local' && value !== 'herdr') throw new HbError('runtime must be herdr or local')
  return value
}

export async function daemonLease<T>(fn:()=>T | Promise<T>) {
  return processLease('.daemon-owner.lock','daemon already running',fn)
}

export async function processLease<T>(key:string,message:string,fn:()=>T | Promise<T>) {
  fs.mkdirSync(HOME,{recursive:true})
  const fd=fs.openSync(p(key),'a',0o600)
  try {
    if (flock(fd,6)!==0) throw new HbError(message)
    return await fn()
  } finally { fs.closeSync(fd) }
}
