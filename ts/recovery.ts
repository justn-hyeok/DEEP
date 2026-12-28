import { readFileSync } from 'node:fs'
import { readGate, regular } from './gate-body'
import type { Gate } from './records'
import {
  type Args, HbError, create_once, gate_snapshot, jsonl_lines, p, say,
} from './core'

function inspect(g: Gate, backup: boolean, restore: boolean) {
  const { id } = g
  const {paths, body} = readGate(g)
  if (!regular(paths.backup)) {
    if (body === null) return 'missing_both'
    if (!backup) return 'unprotected'
    create_once(paths.backup, gate_snapshot(id, body))
    return 'backed_up'
  }
  const raw = readFileSync(paths.backup, 'utf8')
  const data = Buffer.from(JSON.parse(raw).body, 'base64')
  if (gate_snapshot(id, data) !== raw) return 'corrupt_backup'
  if (body !== null) return data.equals(body) ? 'protected' : 'conflict'
  if (!restore) return 'recoverable'
  create_once(paths.body, data)
  return 'restored'
}

export function cmd_recovery(a: Args<'cmd_recovery'>) {
  if (a.backup && a.restore != null) throw new HbError('choose either --backup or --restore ID')
  const ledger = jsonl_lines<Gate>(p('_gates.jsonl'))
  const gates = ledger.flatMap(([, g]) => g ? [g] : [])
  const ids = new Set<string>(), duplicates = new Set<string>()
  for (const g of gates) {
    if (ids.has(g.id)) duplicates.add(g.id)
    ids.add(g.id)
  }
  if (a.restore != null && !ids.has(a.restore)) throw new HbError('use an exact gate id')
  const results = gates.map(g => {
    const id = g.id
    if (duplicates.has(id)) return { id, status: 'duplicate' }
    try {
      return { id, status: inspect(g, a.backup, id === a.restore) }
    } catch (e) {
      return { id, status: e instanceof SyntaxError ? 'corrupt_backup' : 'unsafe_or_unreadable' }
    }
  })
  const runs = jsonl_lines(p('_runs.jsonl'))
  const missing_logs: string[] = [], invalid_logs: string[] = []
  let broken_lines = ledger.length - gates.length
  for (const [, r] of runs) {
    if (!r) { broken_lines++; continue }
    if (r.log == null) continue // Message deliveries have no command log.
    if (typeof r.id !== 'string' || !/^r[a-zA-Z0-9-]+$/.test(r.id) || r.log !== p('_runs', r.id + '.log')) {
      invalid_logs.push(String(r.id))
      continue
    }
    try {
      if (!regular(r.log)) missing_logs.push(r.id)
    } catch { invalid_logs.push(String(r.id)) }
  }
  say(`gates ${results.length}, missing logs ${missing_logs.length}, invalid logs ${invalid_logs.length}, broken rows ${broken_lines}`)
  for (const g of results) say(g.id, g.status)
  for (const id of missing_logs.slice(0, 5)) say(id, 'missing log')
  if (missing_logs.length > 5) say('full list: --json')
  for (const id of invalid_logs) say(id, 'invalid log')
  const report = { gates: results, missing_logs, invalid_logs, broken_lines }
  if (a.restore != null) {
    const status = results.find(g => g.id === a.restore)?.status
    if (status !== 'restored') throw new HbError(`restore refused (${status})`)
  }
  return report
}
