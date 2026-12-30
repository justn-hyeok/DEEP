import type { Terminal } from './records'
import { basename } from 'node:path'
import { bot_names, HbError, load_bot, p, read_json, type Row } from './core'
import { chat_state, hc, hc_get, hc_json } from './terminal'

function sessionTab(name: string) {
  if (!bot_names().includes(name)) return
  const bot = load_bot(name), tab = bot.chats?.home?.tab
  if (bot.name !== name || bot.agent !== 'codex' || !['push', 'off'].includes(bot.delivery) || !tab) return
  for (const other of bot_names()) {
    if (other !== name && Object.values<Row>(load_bot(other).chats ?? {}).some(c => c.tab === tab)) return
  }
  return tab
}

// A bot's tab may also hold sessions the user started by hand in the other engine.
const PROGRAM: Record<string, string> = { codex: 'codex', 'claude-code': 'claude' }

function inspect(name: string, tab: string, terminal: string, known?: Terminal | null) {
  if (!/^t[a-z0-9]+$/.test(terminal)) return
  const t = known?.address === terminal ? known : hc_get(terminal), labels = t?.labels
  if (!t || t.address !== terminal || t.cwd !== p(name) || labels?.['herdr.tab'] !== tab ||
      labels['hb.worker'] || (labels['hb.bot'] && labels['hb.bot'] !== name) ||
      (labels['hb.chat'] && labels['hb.chat'] !== 'home') ||
      !Object.hasOwn(PROGRAM, t.status?.app ?? '') ||
      basename(t.foreground?.argv?.[0] || '') !== PROGRAM[t.status!.app!]) return
  if (Object.values<Row>(read_json(p('_workers.json'), {})).some(w => w.terminal === terminal)) return
  return { terminal, app: t.status!.app, status: chat_state(t), started: t.created_ms, pid: t.foreground.pid }
}

// Reuse the terminal list and home lookup only within one read command. Sends always query afresh.
export function sessionReader() {
  let live: Terminal[] | undefined
  return (name: string, home?: Terminal | null, protect?: (id: string) => void): {terminal: string, status: string}[] => {
    try {
      const tab = sessionTab(name)
      if (!tab) return []
      live ??= hc_json('ls').terminals
      const verified = live!.flatMap(t => {
        if (t.cwd && t.cwd !== p(name)) return []
        const match = inspect(name, tab, t.address, home)
        return match ? [match] : []
      })
      if (protect) {
        const registered = load_bot(name).chats.home.terminal
        const candidates = verified.filter(s => s.app === 'codex' && Number.isSafeInteger(s.started) && s.started > 0 &&
          Number.isSafeInteger(s.pid) && s.pid > 1)
        const main = candidates.find(s => s.terminal === registered) ??
          candidates.sort((a,b) => a.started - b.started || a.terminal.localeCompare(b.terminal))[0]
        if (main) protect(main.terminal)
      }
      return verified.map(({terminal,status}) => ({terminal,status}))
    } catch (err) {
      console.error(`deep: cannot verify ${name} sessions: ${err}`)
      return []
    }
  }
}

export function sendToSession(name: string, terminal: string, text: string) {
  const tab = sessionTab(name), first = tab && inspect(name, tab, terminal)
  if (!first || !Number.isSafeInteger(first.started) || !Number.isSafeInteger(first.pid) || first.pid < 1) throw new HbError(`cannot verify ${name} session ${terminal}`)
  const ready = ['idle', 'done', 'working']
  if (!ready.includes(first.status)) throw new HbError(`${name}/${terminal} is ${first.status}`)
  const current = tab === sessionTab(name) && inspect(name, tab, terminal)
  if (!current || first.started !== current.started || first.pid !== current.pid || !ready.includes(current.status))
    throw new HbError(`${name}/${terminal} changed before delivery`)
  hc(['send', terminal, text], true, false, name)
}
