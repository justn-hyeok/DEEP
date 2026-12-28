import type { Automations, Heartbeat, Run } from './records'
import { lstatSync, statSync, unlinkSync } from 'node:fs'
import {
  type Row, p, locked, afterLedgerCommit, write_atomic, read_json, jsonl_lines, read_jsonl,
  append_jsonl, update_jsonl, run, runtime,
} from './core'

export const AUTOS = '_automations.json'
export const RUNS = '_runs.jsonl'
export const DAEMON = 'hb-daemon'
export const GRACE = 3600_000
export const KST = 'Asia/Seoul'
export const MAX_RUNS_BYTES = 2_000_000
export const KEEP_RUNS = 5000
export const DEFAULT_TIMEOUT = 60

export function beat_pid_gone(beat: Heartbeat) {
  if (beat.pid == null || !Number.isInteger(beat.pid) || beat.pid <= 0) return false
  try { process.kill(beat.pid, 0) }
  catch (e) { return e instanceof Error && 'code' in e && e.code === 'ESRCH' }
  return false
}

export function stale_age(beat: Heartbeat) {
  const age = (Date.now() - Date.parse(beat.last_tick ?? '')) / 1000
  return age > 3 * (beat.tick ?? 20) + 5 ? Math.floor(age) : null
}

export function automations(): Automations {
  return read_json(p(AUTOS), {})
}

export function daemon_down() {
  if (!Object.values(automations()).some(au => au.enabled ?? true)) return null
  const beat: Heartbeat = read_json(p('_daemon.json'), {})
  if (!beat.pid) return 'not started'
  if (beat_pid_gone(beat) || (runtime() === 'local' && !local_alive(beat))) return 'its process is gone'
  const age = stale_age(beat)
  return age == null ? null : `no tick for ${age}s`
}

export function proc_start(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  return run(['ps', '-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C' } }).stdout.trim() || null
}

export function run_alive(r: Heartbeat) {
  return !!r.pid_start && r.pid != null && proc_start(r.pid) === r.pid_start
}

export function busy_run(name: string, procs: Row = {}) {
  return read_jsonl<Run>(p(RUNS)).find(r => r.automation === name && r.result === 'running'
    && (Object.hasOwn(procs, r.id) || run_alive(r))) ?? null
}

export function kill_run(r: Heartbeat) {
  if (r.pid == null || !Number.isInteger(r.pid) || r.pid <= 1 || !run_alive(r)) return false
  try { process.kill(-r.pid, "SIGTERM"); return true } catch { return false }
}

export function add_run(rec: Run) {
  const path = p(RUNS)
  append_jsonl(path, rec)
  if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) <= MAX_RUNS_BYTES) return
  locked(path, () => {
    const lines = jsonl_lines<Run>(path)
    const keep = lines.filter(([, r], i) => i >= lines.length - KEEP_RUNS || r?.result === 'pending' || r?.result === 'running')
    const retained = new Set(keep)
    for (const line of lines) {
      if (retained.has(line)) continue
      const [, old] = line
      // Event files have their own retention policy. Never follow a path supplied by a row.
      if (!old || typeof old.id !== 'string' || !/^r[0-9]{10}-[a-f0-9]{6}$/.test(old.id)) continue
      const file = p('_runs', old.id + '.log')
      if (old.log !== file) continue
      afterLedgerCommit(() => {
        try {
          if (lstatSync(p('_runs')).isDirectory() && lstatSync(file).isFile()) unlinkSync(file)
        } catch { /* best effort */ }
      })
    }
    write_atomic(path, Buffer.concat(keep.map(([line]) => line)))
  })
}

export function set_run(rid: string, fields: Row) {
  update_jsonl(p(RUNS), r => r.id === rid ? { ...r, ...fields } : r)
}

export function local_alive(beat: Heartbeat) {
  return beat.runtime === 'local' && !beat_pid_gone(beat) && run_alive(beat)
}
