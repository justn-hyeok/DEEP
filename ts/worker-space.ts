import type { Space } from './records'
import type { Worker } from './records'
import { realpathSync } from 'node:fs'
import { basename, normalize } from 'node:path'
import { BOTS_SPACE, p, read_json } from './core'
import { session } from './codex-session'
import { agent_gone, hc_get, hc_json, herdr_app } from './terminal'

// A shared Codex daemon can inherit the terminal of an unrelated client.
export function workerController(bot: string): string | undefined {
  const { CODEX_THREAD_ID: thread, HC_TERMINAL_ID: direct, HB_BOT: caller, CLAUDECODE } = process.env
  // Claude runs tools inside its own terminal, so a hand-started session needs no bot label.
  const claude = !thread && !caller && CLAUDECODE === '1'
  const candidates = new Set<string>()
  if (direct && /^t[a-z0-9]+$/.test(direct)) candidates.add(direct)
  try {
    if (thread) {
      for (const label of ['revive.session', 'hb.thread']) {
        for (const t of hc_json('ls', '--label', label + '=' + thread).terminals) {
          if (/^t[a-z0-9]+$/.test(t.address)) candidates.add(t.address)
        }
      }
    } else if (caller !== bot && !claude) return
    const matches = [...candidates].filter(address => {
      const info = hc_get(address)
      if (!info || info.address !== address || agent_gone(info)) return false
      const labels = info.labels
      if (labels['hb.worker'] || (labels['hb.bot'] ? labels['hb.bot'] !== bot : info.cwd !== p(bot))) return false
      if (!thread) return labels['hb.bot'] === bot || (claude && basename(info.foreground?.argv?.[0] ?? '') === 'claude')
      const id = labels['revive.session'] ?? session(info)
      return (id ?? labels['hb.thread']) === thread && (!labels['hb.thread'] || labels['hb.thread'] === thread)
    })
    if (matches.length === 1) return matches[0]
  } catch { /* No verified controller: leave selection to the repo. */ }
}

// Other Macs see this terminal as machine/tN. _config.json "machine" is the name they use for this one.
export function controllerLabel(terminal: string): string {
  const machine = read_json(p('_config.json'), {})?.machine
  return typeof machine === 'string' && /^[a-z0-9][\w.-]*$/i.test(machine) ? `${machine}/${terminal}` : terminal
}

export function controlledBy(label: string | undefined, terminal: string): boolean {
  return label === terminal || label === controllerLabel(terminal)
}

export function spaces(): Space[] | null {
  try {
    const list = JSON.parse(herdr_app('ls')?.stdout ?? '{}').spaces
    return Array.isArray(list) && list.every(s => typeof s?.id === 'string' && typeof s.folder === 'string') ? list : null
  } catch {
    return null
  }
}

function folder(path: string, machine: string | null) {
  if (!machine) {
    try { return realpathSync(path) } catch { /* a disconnected checkout */ }
  }
  return normalize(path).replace(/\/$/, '')
}

// Called under the worker-start lock, including the read after space.new.
function workerSpace(repo: string, machine: string | null): string | null {
  const root = folder(repo, machine)
  const matching = () => spaces()?.filter(s => (s.machine ?? null) === machine && folder(s.folder, machine) === root)
  let matches = matching()
  if (matches?.length === 0) {
    const result = herdr_app('do', 'space.new', '--folder', repo, '--name', basename(repo),
      ...(machine ? ['--machine', machine] : []), '--focus', 'false')
    if (!result) return null
    matches = matching()
  }
  if (matches?.length !== 1 || matches[0].name === BOTS_SPACE) return null
  const id = matches[0].id
  const prefix = machine ? machine + '/' : ''
  return id.startsWith(prefix) && /^sp[\w-]+$/.test(id.slice(prefix.length)) ? id : null
}

export function placement(repo: string, machine: string | null) {
  const space = workerSpace(repo, machine)
  if (!space) return { labels: [], ids: {} }
  // The app prefixes remote IDs. hc labels always use the machine-local ID.
  const prefix = machine ? machine + '/' : ''
  const tab = 'tb' + crypto.randomUUID().replaceAll('-', '')
  return {
    labels: ['--label', 'herdr.space=' + space.slice(prefix.length), '--label', 'herdr.tab=' + tab],
    ids: { space, tab: prefix + tab },
  }
}

export function nameWorkerTab(worker: Worker, name: string) {
  if (!worker.tab) return
  const tab = spaces()?.find(s => s.id === worker.space)?.tabs?.find(t => t.id === worker.tab)
  if (!tab || tab.terminals?.length !== 1 || tab.terminals[0].terminal !== worker.terminal) return
  if (tab.name && !/^\d+$/.test(tab.name)) return
  herdr_app('do', 'tab.rename', '--id', worker.tab, '--name', name)
}
