import type { Chat, Terminal } from './records'
import { renameSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { HbError, p, read_json, run } from './core'
import { hc, owns } from './terminal'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const cache = (name: string, chat: string) => p(name, '.codex-' + chat + '-session.json')

// Read the registered terminal even after exit, before clear_chat removes it.
function registered(name: string, chat: string, rec: Chat): Terminal | null | false {
  if (!rec.terminal) return null
  const result = hc(['get', rec.terminal, '--json'], false)
  if (result.returncode) return null
  const info = JSON.parse(result.stdout)
  if (info.address !== rec.terminal || !owns(info, name, chat) || info.labels['herdr.tab'] !== rec.tab) return false
  return info
}

export function session(info: Terminal): string | null {
  const label = info.labels['revive.session']
  if (info.labels['revive.agent'] === 'codex' && uuid.test(label)) return label
  // A newly resumed Codex may not have published revive.session yet. Match
  // only a unique rollout open in this terminal's foreground Codex process.
  const fg = info.foreground
  if (info.state !== 'live' || !fg || basename(fg?.argv?.[0] || '') !== 'codex' ||
      !Number.isSafeInteger(fg.pid) || fg.pid <= 0 || !Bun.which('lsof')) return null
  try {
    const result = run(['lsof', '-nP', '-p', String(fg.pid), '-Fn'], {timeout: 2})
    if (result.returncode) return null
    const ids = new Set<string>()
    for (const line of result.stdout.split('\n')) {
      const id = line.match(/^n.*\/sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-.*?-([a-f0-9-]{36})(?:_[a-f0-9-]{36})?\.jsonl$/i)?.[1]
      if (id && uuid.test(id)) ids.add(id)
    }
    return ids.size === 1 ? [...ids][0] : null
  } catch {
    return null
  }
}

// Migrate an already running legacy bot without changing its live settings.
export function captureCodex(name: string, chat: string, rec: Chat) {
  const info = registered(name, chat, rec)
  if (!info || !rec.tab || info.state !== 'live' || rec.session_id !== 'codex-last') return false
  const id = session(info)
  if (!id) return false
  const path = cache(name, chat), tmp = path + '.' + crypto.randomUUID()
  const data = {name, chat, tab: rec.tab, terminal: rec.terminal, created: info.created_ms, id}
  writeFileSync(tmp, JSON.stringify(data), {flag: 'wx', mode: 0o600})
  renameSync(tmp, path)
  return true
}

export function codexSession(name: string, chat: string, rec: Chat) {
  if (rec.session_id && uuid.test(rec.session_id)) return rec.session_id
  if (!rec.tab || !rec.terminal) return null
  const info = registered(name, chat, rec)
  if (info === false) return null
  const id = info && session(info)
  if (id) return id
  const saved = read_json<{name:string; chat:string; tab:string; terminal:string; id:string; created:number} | null>(cache(name, chat), null)
  if (saved?.name !== name || saved.chat !== chat || saved.tab !== rec.tab ||
      saved.terminal !== rec.terminal || !uuid.test(saved.id)) return null
  if (info && info.created_ms !== saved.created) return null
  return saved.id
}

export function requireSession(name: string, chat: string, rec: Chat) {
  const sid = codexSession(name, chat, rec)
  if (!sid) throw new HbError(`${name}/${chat}: cannot identify the original Codex conversation. No session started or messages sent. Verify the conversation ID before setting chats.${chat}.session_id in bot.json.`)
  return sid
}
