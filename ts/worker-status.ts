import type { Worker } from './records'
import { runtime, HbError } from './core'
import { agent_gone, hc } from './terminal'
import { localInfo } from './local-worker'

// An hc outage is not evidence that the worker exited.
export function worker_info(name: string, w: Worker): {address:string;state:string;status?:string | {state?:string;app?:string}} | null {
  if (!w.terminal) return null
  if (w.runtime === 'local') return localInfo(w)
  if (runtime() === 'local') throw new HbError('Herdr worker unverified in local runtime: '+name)
  const r = hc(['get', w.terminal, '--json'], false)
  let info
  try { info = JSON.parse(r.stdout.trim() || r.stderr) } catch { /* unverified */ }
  if (r.returncode && info?.error?.kind === 'not_found') return null
  if (!r.returncode && info?.address === w.terminal && info.labels?.['hb.worker'] === name) {
    if (info.state === 'finished') return null
    if (info.state === 'live' && !agent_gone(info)) return info
  }
  throw new HbError(`worker ${name}: terminal ${w.terminal} unverified (hc get)`)
}

export function worker_stopped(name: string, w: Worker) {
  return `worker ${name} is stopped (its terminal is gone). Start it again in the same worktree with: ` +
    `deep worker-start --repo ${w.repo} --name ${name} --task-file <file>; ` +
    `or clean up with deep worker-stop ${name} --remove-worktree`
}
