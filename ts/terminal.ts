import type { Bot, Terminal, Chat } from './records'
import { basename, dirname, join, resolve } from 'node:path'
import { realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import {
  runtime, bot_names,
  BOTS_SPACE,
  CLAUDE_JSON,
  CLAUDE_PROJECTS,
  HbError,
  HC,
  HERDR_APP,
  HOME,
  load_bot,
  p,
  read_json,
  READY,
  type Row,
  run,
  sleep,
  UP_WAIT,
} from './core'

const typing = new Set(['send', 'keys', 'interrupt', 'put'])
let missingWarned = false

// Check every possible target, even after options, against both storage and live labels.
export function inbox_target(args: string[], manual?: string) {
  const words = args.filter((s) => !s.startsWith('-'))
  const inbox = new Set<string>()
  for (const name of bot_names()) {
    let bot: Partial<Bot>
    try {
      bot = load_bot(name)
    } catch {
      bot = {}
    }
    if (bot.delivery === 'push' || (bot.delivery === 'off' && name === manual)) continue
    inbox.add(name)
    for (const chat of Object.keys(bot.chats ?? {})) {
      const term = chat === 'home' ? `hb-${name}` : `hb-${name}-${chat}`
      if (words.includes(term) || words.includes(bot.chats?.[chat].terminal ?? '')) return name
    }
  }
  if (!inbox.size) return null
  for (const w of words) {
    if (w.length > 200 || /\s/.test(w)) continue
    const r = hc(['get', w, '--json'], false)
    if (!r.returncode) {
      try {
        const name = JSON.parse(r.stdout)?.labels?.['hb.bot']
        if (inbox.has(name)) return name
      } catch { /* not a terminal */ }
    }
  }
  return null
}
export function hc(args: string[], check = true, dialog = false, manual?: string): ReturnType<typeof run> {
  if (runtime() === 'local') {
    const stderr = 'Herdr terminal unavailable in local runtime'
    if (check) throw new HbError(stderr)
    return {returncode:127,stdout:'',stderr}
  }
  if (typing.has(args[0]) && !dialog) {
    const bot = args.length > 1 ? inbox_target(args.slice(1), args[0] === 'send' ? manual : undefined) : '?'
    if (bot) {
      throw new HbError(`refused: hc ${args[0]} into ${bot}, an inbox bot (its messages wait for its prompt hook)`)
    }
  }
  let r
  try {
    if (args.some((s) => s.includes('\0'))) throw new HbError('embedded null byte')
    r = run([HC, ...args])
  } catch (e) {
    if (!(e instanceof Error)) throw e
    const missing = 'code' in e && e.code === 'ENOENT'
    const msg = missing ? `hc not found (${HC}); install herdr-core or set HB_HC` : `hc ${args[0]}: ${e.message}`
    if (check) throw new HbError(msg)
    if (missing && !missingWarned) {
      console.error(`deep: warning: ${msg}`)
      missingWarned = true
    }
    return { returncode: missing ? 127 : 126, stdout: '', stderr: msg }
  }
  if (check && r.returncode) throw new HbError(`hc ${args[0]} failed (${r.returncode}): ${hc_error(r)}`)
  return r
}
export function hc_error(r: ReturnType<typeof run>) {
  const text = r.stderr.trim() || r.stdout.trim()
  try {
    const e = JSON.parse(text).error
    return e.message ? e.message + (e.hint ? ` (${e.hint})` : '') : text
  } catch {
    return text
  }
}
export function hc_json(...[verb, ...args]: string[]) {
  const text = hc([verb, '--json', ...args]).stdout.trim()
  return text ? JSON.parse(text) : {}
}
export function hc_get(term?: string | null) {
  if (!term) return null
  const r = hc(['get', term, '--json'], false)
  if (r.returncode) return null
  const info = JSON.parse(r.stdout)
  return info.state === 'live' ? info : null
}
export function term_status(info: Pick<Terminal, 'status'> | null, gone = 'down'): string {
  if (!info) return gone
  const st = info.status
  return (typeof st === 'object' ? st?.state : st) || 'live'
}
const shells = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'login'])
export const agent_gone = (info: Terminal | null) =>
  shells.has(basename(info?.foreground?.argv?.[0] || '').replace(/^-+/, ''))
// Before Codex emits its first agent status, hc sees only a live process.
// Check the visible prompt, never a scrollback match against old instructions.
function codexPrompt(info: Terminal | null) {
  if (!info || info.turn > 0) return false
  const lines = screen_tail(info.address, 24).join('\n')
  return (/^\s*Hooks need review\s*$/mi.test(lines) && lines.includes('Continue without trusting')) ||
    (/hooks? need(?:s)? review before they can run/i.test(lines) && /enter review.+esc close/i.test(lines))
}

export function chat_state(info: Terminal | null) {
  if (agent_gone(info)) return 'shell'
  const state = term_status(info)
  const codex = (typeof info?.status === 'object' && info.status?.app === 'codex') || basename(info?.foreground?.argv?.[0] || '') === 'codex' ||
    info?.labels?.['revive.agent'] === 'codex' || info?.argv?.includes('codex')
  if (codex && (state === 'live' || state === 'idle')) {
    if (codexPrompt(info)) return 'blocked'
    if (state === 'live') return 'startup'
  }
  return state
}
export function chat_terms(name: string, chat: string | null, check = false): Terminal[] {
  if (runtime() === 'local') return []
  const r = hc([
    'ls',
    '--all',
    '--json',
    '--label',
    `hb.bot=${name}`,
    ...(chat ? ['--label', `hb.chat=${chat}`] : []),
  ], check)
  try {
    return r.returncode ? [] : JSON.parse(r.stdout).terminals ?? []
  } catch {
    return []
  }
}
export function clear_chat(name: string, chat: string | null) {
  const gone: string[] = []
  for (const term of chat_terms(name, chat, true).map((t) => t.address).sort()) {
    hc(['kill', term], false)
    if (!hc(['rm', term], false).returncode) gone.push(term)
  }
  return gone
}
export function owns(info: Terminal | null, name: string, chat: string, rec?: Chat) {
  if (!info || info.labels?.['hb.bot'] === name && info.labels?.['hb.chat'] === chat) return !!info
  // DEEP-owned sessions use the bot chat record and Herdr tab as identity.
  return !!rec?.tab && info.labels?.['herdr.tab'] === rec.tab && info.state === 'live'
}
export function chat_info(name: string, chat: string, rec: Chat) {
  let info = hc_get(rec.terminal)
  if (owns(info, name, chat, rec)) return info
  info = hc_get(chat_terms(name, chat).find((t) => t.state === 'live')?.address)
  return owns(info, name, chat, rec) ? info : null
}
export function live_agent(name: string, chat: string, rec: Chat) {
  const info = chat_info(name, chat, rec)
  return agent_gone(info) ? null : info
}
export function herdr_app(...args: string[]) {
  if (runtime() === 'local') return null
  try {
    const r = run([HERDR_APP, ...args], { timeout: 15 })
    return r.returncode ? null : r
  } catch {
    return null
  }
}
export function find_bots_space() {
  try {
    return JSON.parse(herdr_app('ls')?.stdout || '{}').spaces?.find((s: Row) =>
      s.name === BOTS_SPACE && !s.machine
    )?.id ?? null
  } catch {
    return null
  }
}
export function bots_space_id(): [string, boolean] {
  let sid = find_bots_space()
  if (sid) return [sid, true]
  if (herdr_app('do', 'space.new', '--name', BOTS_SPACE, '--folder', HOME, '--tab', 'hb', '--focus', 'false')) {
    for (let i = 0; i < 20; i++) {
      sid = find_bots_space()
      if (sid) return [sid, true]
      sleep(.25)
    }
  }
  return ['sp' + crypto.randomUUID().replaceAll('-', ''), false]
}
export function name_in_herdr(sid: string, known: boolean, tab: string, name: string) {
  for (let i = 0; i < 20; i++) {
    if (herdr_app('ls')?.stdout.includes(tab)) {
      if (!known) herdr_app('do', 'space.rename', '--id', sid, '--name', BOTS_SPACE)
      herdr_app('do', 'tab.rename', '--id', tab, '--name', name)
      return true
    }
    sleep(.5)
  }
  return false
}
export const read_claude_json = () => read_json<{projects?: Record<string,{hasTrustDialogAccepted?:boolean}>}>(CLAUDE_JSON, {})
export function write_claude_json(cfg: Row) {
  const tmp = CLAUDE_JSON + '.hb-tmp' + process.pid
  writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 })
  renameSync(tmp, CLAUDE_JSON)
}
export function trust_folder(path: string) {
  const cfg = read_claude_json()
  const proj = (cfg.projects ??= {})[realpathSync(path)] ??= {}
  if (proj.hasTrustDialogAccepted === true) return
  proj.hasTrustDialogAccepted = true
  write_claude_json(cfg)
}
export function untrust_folder(path: string) {
  const cfg = read_claude_json()
  let key
  try {
    key = realpathSync(path)
  } catch {
    key = resolve(path)
  }
  if (cfg.projects?.[key] != null) {
    delete cfg.projects[key]
    write_claude_json(cfg)
  }
}
export const claude_project_dir = (path: string) => join(CLAUDE_PROJECTS, path.replace(/[^A-Za-z0-9]/gu, '-'))
/** With greeting, a turn that has started counts as settled: the bot is already talking. */
export function wait_settled(term: string, greeting = false) {
  const end = performance.now() + UP_WAIT * 1000
  for (;;) {
    const st = chat_state(hc_get(term))
    if (READY.includes(st) || st === 'blocked' || st === 'down' || (greeting && st === 'working') || performance.now() >= end) return st
    sleep(.5)
  }
}
export function block_reason(term: string) {
  const info = hc_get(term), st = info?.status
  if (st?.state === 'blocked') return st.msg || st.kind || 'a prompt'
  return chat_state(info) === 'blocked' ? 'Codex hook review' : null
}
export function screen_tail(term: string, n: number) {
  const r = hc(['read', term], false)
  return r.returncode ? [] : r.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(-n)
}
export function accept_trust(name: string, chat: string, term: string) {
  const home = realpathSync(p(name)), row = 'Yes, I trust this folder'
  if (
    dirname(home) !== realpathSync(HOME) || !statSync(join(home, 'bot.json'), { throwIfNoEntry: false })?.isFile()
  ) return false
  if (!owns(hc_get(term), name, chat) || !block_reason(term)?.includes('trust')) return false
  const screen = screen_tail(term, 40)
  if (!screen.some((l) => l.trim() === home) || !screen.some((l) => l.includes(row))) return false
  hc(['keys', term, 'down'], false, true)
  let end = performance.now() + 3000
  while (!screen_tail(term, 40).some((l) => l.includes(row) && l.includes('❯'))) {
    if (performance.now() >= end) return false
    sleep(.2)
  }
  hc(['keys', term, 'enter'], false, true)
  end = performance.now() + UP_WAIT * 1000
  while (block_reason(term)?.includes('trust')) {
    if (performance.now() >= end) return false
    sleep(.3)
  }
  return true
}
