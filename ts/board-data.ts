import type { Workers, Automations, Run, Heartbeat } from './records'
import { existsSync } from 'node:fs'
import { noticeFilter, type Task } from './tasks'
import { HbError, bot_names, ledgerTransaction, load_bot, p, read_json, read_jsonl, runtime } from './core'

const text = (value: unknown) => typeof value === 'string' ? value : ''
const time = (value: string) => Date.parse(value) || 0

// The board reports the last recorded heartbeat, never probes a process or a terminal.
function heartbeat(now: number) {
  const beat = read_json<Heartbeat>(p('_daemon.json'), {})
  const lastTick = text(beat?.last_tick) || null
  if (!lastTick || !Number.isFinite(Date.parse(lastTick))) return { state: 'down', lastTick: null }
  const tick = typeof beat.tick === 'number' && Number.isFinite(beat.tick) && beat.tick > 0 ? beat.tick : 20
  const age = now - Date.parse(lastTick)
  return { state: age < -5000 || age > (3 * tick + 5) * 1000 ? 'stale' : 'running', lastTick }
}

function snapshot() {
  const now = new Date()
  const tasks = read_jsonl<Task>(p('_tasks.jsonl'))
  const done = new Set(tasks.filter(t => t.status === 'done').map(t => t.id))
  const registry = read_json<Workers>(p('_workers.json'), {})
  const workers: { name: string, owner: string, ticket: string, state: string }[] = []
  const isNotice = noticeFilter()
  const rows = tasks.map(t => {
    const id = text(t.id), owner = text(t.owner)
    const blocked = t.status !== 'done' && Array.isArray(t.deps) && t.deps.some((dep: string) => !done.has(dep))
    if (t.status !== 'done') {
      for (const [name, run] of Object.entries(t.worker_runs ?? {})) {
        const w = registry[name]
        if (!w?.runId || !w.terminal || w.ticket !== id || w.bot !== owner ||
          w.runId !== run?.runId || w.terminal !== run.terminal) continue
        workers.push({ name, owner, ticket: id, state: text(run.state) })
      }
    }
    return { id, title: text(t.title), owner, status: blocked ? 'blocked' : text(t.status),
      updated: text(t.updated) || text(t.ts), notice: isNotice(t) }
  }).sort((a, b) => time(b.updated) - time(a.updated))
  const tickets = rows.filter(t => t.status !== 'done').concat(rows.filter(t => t.status === 'done').slice(0, 30))
  const gates = read_jsonl(p('_gates.jsonl')).filter(g => g.status === 'open')
    .map(g => ({ id: text(g.id), title: text(g.title), to: text(g.to) }))

  const bots = bot_names().map(name => {
    const open = rows.filter(t => t.owner === name && !t.notice && t.status !== 'done').length
    const running = workers.filter(w => w.owner === name && w.state === 'running').length
    try {
      const bot = load_bot(name)
      return { name, label: text(bot.displayName) || name, agent: text(bot.agent), model: text(bot.model), open, running, broken: false }
    } catch { return { name, label: name, agent: '', model: '', open, running, broken: true } }
  })

  const autos = read_json<Automations>(p('_automations.json'), {})
  const latest = new Map<string, Run>()
  let pending = 0
  for (const r of read_jsonl<Run>(p('_runs.jsonl'))) {
    if (r.result === 'pending') pending++
    const au = autos[r.automation]
    if (!au || (r.aid != null && r.aid !== au.id)) continue
    const prior = latest.get(r.automation)
    if (!prior || time(text(r.started)) >= time(text(prior.started))) latest.set(r.automation, r)
  }
  const automations = Object.entries(autos).map(([name, au]) => {
    const last = latest.get(name)
    return { name, enabled: au.enabled !== false, result: text(last?.result) || 'never', at: text(last?.started) }
  })
  return { at: now.toISOString(), runtime: runtime(), storage: existsSync(p('.deep-store', 'ledger.sqlite')) ? 'sqlite' : 'json',
    daemon: heartbeat(now.getTime()), bots, tickets, gates, workers, automations, pending }
}

export function boardData() {
  try { return ledgerTransaction(snapshot) }
  catch {
    // A JSON parser's error can include a fragment of a private record.
    throw new HbError('cannot read board data, check local ledger files')
  }
}
