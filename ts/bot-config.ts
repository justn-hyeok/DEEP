import type { Bot } from './records'
import { errorText } from './errors'
import {
  type Args, type Row, NAME_RE, RESERVED, HbError, expanduser, bot_id, bot_names, inbox_bot_names, load_bot, locked, p,
  read_bot_label, read_text, repr, runtime, say, update_jsonl, write_atomic, write_json,
} from './core'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { chat_info } from './terminal'
import {
  AGENTS, DEFAULT_MODEL, ONE_CHAT, NO_INBOX, check_model, check_effort, effort_ok, effort_choices,
} from './engines'
import { unread, without } from './delivery'
import { ORCA_WORDS_RE, render_home } from './bot-home'
import { slug } from './slug'

export function term_name(bot_name: string, chat: string) {
  const name = chat === 'home' ? `hb-${bot_name}` : `hb-${bot_name}-${chat}`
  if (name.length > 32) throw new HbError(`terminal name ${repr(name)} is over 32 chars; use a shorter chat name`)
  return name
}

export const ORCA_BOTS = (process.env.HB_ORCA_BOTS ?? '~/.orca/bots').replace(/^~(?=\/|$)/, homedir())
export const EDIT_FLAGS = ['agent', 'model', 'effort', 'workdir', 'delivery', 'soul', 'label', 'role'] as const
// Flags whose bot.json key has another name.
const KEY = {label: 'displayName'} as const
const key = (flag: Exclude<typeof EDIT_FLAGS[number], 'soul'>) => flag === 'label' ? KEY.label : flag
export const NO_BOTS = 'no bots (deep bot create <name>)'

export function check_bot_name(name: string) {
  if (!NAME_RE.test(name) || RESERVED.has(name) || name.startsWith('auto-')) {
    throw new HbError(`bot name: a-z 0-9 -, up to 25 chars, not ${[...RESERVED].sort().join(', ')} or auto-*`)
  }
}

/** One line a person typed, trimmed. Empty clears it. */
function one_line(flag: string, value: string, max: number) {
  const text = value.trim()
  if (/[\u0000-\u001f\u007f]/.test(text) || [...text].length > max) throw new HbError(`${flag}: one line, up to ${max} characters`)
  return text
}

const label_owner = (label: string, name: string) => bot_names().find(n => n !== name && (n === label || read_bot_label(n) === label))

/** A free name like 비서 becomes the shown name; the id is spelled from it. */
function new_id_for(label: string) {
  const base = slug(label), taken = (id: string) => existsSync(p(id)) || RESERVED.has(id)
  let id = base
  for (let n = 2; taken(id); n++) id = `${base}-${n}`
  return id
}

export function guess_workdir(name: string, soul: string) {
  const repos = new Set<string>()
  for (const [match] of soul.matchAll(/(?<![\p{L}\p{N}_.~/])~?\/[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)+/gu)) {
    const path = expanduser(match.replace(/\.+$/, ''))
    if (existsSync(join(path, '.git'))) repos.add(realpathSync(path))
  }
  if (repos.size === 1) return [...repos][0]
  const dev = expanduser(`~/Dev/${name}`)
  return !repos.size && existsSync(join(dev, '.git')) ? dev : null
}

export const isDir = (path: string) => statSync(path, {throwIfNoEntry: false})?.isDirectory()
export const isFile = (path: string) => statSync(path, {throwIfNoEntry: false})?.isFile()
const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})
type Files = Record<string, Buffer>

export function read_orca_bot(name: string): [Pick<Bot, "agent" | "model"> & Partial<Bot>, Files, string[]] {
  const src = join(ORCA_BOTS, name), path = join(src, 'bot.json')
  if (!NAME_RE.test(name) || !isFile(path)) throw new HbError(`no Orca bot ${repr(name)} in ${ORCA_BOTS}`)
  let meta: Pick<Bot, "agent" | "model" | "effort">
  try { meta = JSON.parse(utf8.decode(readFileSync(path))) }
  catch (e) { throw new HbError(`Orca bot ${name}: ${path} is not readable JSON (${e})`) }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new HbError(`Orca bot ${name}: ${path} is not a JSON object`)
  const {agent, effort} = meta
  if (!AGENTS.includes(agent)) throw new HbError(`Orca bot ${name} runs ${typeof agent === 'string' ? repr(agent) : agent ?? 'None'}; deep bots run ${AGENTS.join(', ')} only`)
  const files: Files = {}, links: string[] = [], unreadable: string[] = []
  const top = ['SOUL.md', 'MEMORY.md', 'memory']
  const label = (rel: string) => rel + (isDir(join(src, rel)) ? '/' : '')
  const skipped = readdirSync(src).filter(n => n !== 'bot.json' && !top.includes(n)).map(label).sort()
  function collect(rel: string) {
    const file = join(src, rel), stat = lstatSync(file, {throwIfNoEntry: false})
    if (!stat) return
    if (stat.isSymbolicLink()) { links.push(label(rel)); return }
    if (stat.isDirectory() && (rel === 'memory' || rel.startsWith('memory/'))) {
      for (const child of readdirSync(file).sort()) collect(join(rel, child))
      return
    }
    if (!stat.isFile() || rel === 'memory') return
    try { files[rel] = readFileSync(file) }
    catch (e) {
      const why = errorText(e)
      if (top.includes(rel)) throw new HbError(`Orca bot ${name}: cannot read ${file} (${why})`)
      unreadable.push(`${rel} (${why})`)
      return
    }
    if (top.includes(rel)) {
      try { utf8.decode(files[rel]) }
      catch { throw new HbError(`Orca bot ${name}: ${file} is not UTF-8 text; convert it first`) }
    }
  }
  for (const rel of top) collect(rel)
  const seed = {agent, model: meta.model || DEFAULT_MODEL[agent], ...(effort_ok(agent, effort) ? {effort} : {}),
    from_orca: name, workdir: guess_workdir(name, files['SOUL.md']?.toString() ?? '')}
  return [seed, files, [...skipped, ...links.sort(), ...unreadable]]
}

export function cmd_bot_create(a: Args<'cmd_bot_create'>) {
  const known = bot_id(a.name)
  if (NAME_RE.test(known)) a = {...a, name: known}
  else {
    const label = one_line('bot name', a.name, 40)
    if (!label) throw new HbError('bot name is empty')
    a = {...a, name: new_id_for(label), label: a.label ?? label}
  }
  check_bot_name(a.name)
  const exists = existsSync(p(a.name, 'bot.json'))
  if (a.from_orca == null) return save_bot(a, exists)
  if (exists) throw new HbError(`bot ${a.name} exists; --from-orca only makes a new bot (deep bot edit changes one)`)
  const [seed, files, skipped] = read_orca_bot(a.from_orca)
  if (a.model == null && (a.agent == null || a.agent === seed.agent)) {
    try { check_model(seed.agent, seed.model) }
    catch (e) { throw new HbError(`Orca bot ${a.from_orca}: ${e}; pass --model to pick one`) }
  }
  if (a.soul != null) {
    delete files['SOUL.md']
    skipped.push('SOUL.md (--soul given)')
    skipped.sort()
  }
  const out = save_bot(a, exists, seed, files), imported = Object.keys(files).sort()
  say(`  copied: ${imported.join(', ') || 'nothing'}`)
  say(`  not copied: ${skipped.join(', ') || 'nothing'} (deep writes its own AGENTS.md and CLAUDE.md)`)
  const orca_lines = (read_text(p(a.name, 'SOUL.md')) || '').split(/\r\n?|\n/).filter(line => ORCA_WORDS_RE.test(line))
  if (orca_lines.length) say(`  note: SOUL.md has ${orca_lines.length} line(s) about Orca or secretary/admin; AGENTS.md tells the bot hb's rules replace them. To drop them, edit a copy and run deep bot edit ${a.name} --soul <file>`)
  say(out.workdir ? `  workdir: ${out.workdir}` : `  workdir: none found; set it with deep bot edit ${a.name} --workdir <repo>`)
  return {...out, imported, skipped, orca_lines}
}

const HELPER_ROLE = '무엇이든 먼저 듣고, 직접 하거나 알맞은 봇과 작업자에게 맡긴다'
const SCHEDULER_ROLE = '예약한 일을 돌리고, 사람이 봐야 할 것만 짧게 알린다'
const SCHEDULER_SOUL = `# scheduler

You run scheduled work and watch its results.

- Report only failures, decisions and things that changed. Say nothing about runs that went as expected.
- Never repeat a run by hand unless your owner asks.
- Answer in short, plain Korean.
`

/** The two starter bots. Only this command makes them, so a removed one stays removed. */
export function cmd_bot_defaults(a: Args<'cmd_bot_defaults'>) {
  const agent = a.agent ?? AGENTS.find(engine => Bun.which(engine))
  if (!agent) throw new HbError(`no engine found; install one of ${AGENTS.join(', ')} first, or pass --agent`)
  const flags = {effort: null, workdir: null, soul: null, force: false, label: null, role: null}
  const made: Row[] = []
  const add = (name: string, model: string | null, delivery: Bot['delivery'], seed: Row, files: Files | null = null) => {
    if (existsSync(p(name))) return
    if (label_owner(String(seed.displayName), name)) delete seed.displayName
    made.push(save_bot({sub: 'edit', ...flags, name, model, agent: agent as Bot['agent'], delivery}, false, seed, files))
  }
  if (!inbox_bot_names().length) add('helper', a.model, NO_INBOX[agent] ? 'push' : 'inbox', {displayName: '도우미', role: HELPER_ROLE})
  if (!bot_names().some(is_automation_bot)) {
    // Watching schedules is light work.
    add('scheduler', a.model ?? (agent === 'claude' ? 'sonnet' : null), 'push', {displayName: '예약', role: SCHEDULER_ROLE, automationBot: true}, {'SOUL.md': Buffer.from(SCHEDULER_SOUL)})
  }
  if (!made.length) say('starter bots are already here; nothing changed')
  return made
}

function is_automation_bot(name: string) {
  try { return load_bot(name).automationBot === true }
  catch (e) {
    if (e instanceof HbError) return false
    throw e
  }
}

export function cmd_bot_edit(a: Args<'cmd_bot_edit'>) {
  guard_herdr_chat(load_bot(a.name))
  if (EDIT_FLAGS.every(k => a[k] == null)) throw new HbError(`nothing to change; give one of --${EDIT_FLAGS.join(', --')}`)
  return save_bot(a, true)
}

/** Without Herdr nothing can tell whether a chat started there still runs. */
export function guard_herdr_chat(bot: Bot) {
  if (runtime() === 'local' && Object.values(bot.chats).some(c => c.terminal))
    throw new HbError(`${bot.name} was last started in Herdr; stop it there first (HB_RUNTIME=herdr deep bot down ${bot.name})`)
}

export function guard_inbox_bot(name: string, bot: Bot, force: boolean, what: string) {
  const me = process.env.HB_BOT
  if (bot.delivery === 'inbox' && me && me !== name && !force) throw new HbError(`${name} is the user's (inbox) bot; only the user can ${what} it (or add --force)`)
}

export function timestamp() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

export function check_delivery(bot: Bot) {
  if (bot.delivery === 'inbox' && NO_INBOX[bot.agent]) throw new HbError(`delivery inbox needs a prompt hook in the bot folder: ${NO_INBOX[bot.agent]}`)
  if (ONE_CHAT[bot.agent] && Object.keys(bot.chats).length > 1) throw new HbError(ONE_CHAT[bot.agent])
}

export function save_bot(a: Args<'cmd_bot_create' | 'cmd_bot_edit'>, exists: boolean, seed: Row | null = null, files: Files | null = null): Row {
  const name = a.name, path = p(name, 'bot.json')
  const bot: Bot = exists ? load_bot(name) : {name, agent: 'claude', model: null, effort: 'medium', delivery: 'push',
    workdir: null, chats: {home: {session_id: null, terminal: null}}, ...seed}
  const old = {...bot}
  if (a.agent != null) bot.agent = a.agent
  if (a.model != null) bot.model = a.model
  if (a.effort != null) bot.effort = a.effort
  if (a.delivery != null) bot.delivery = a.delivery
  if (a.model == null && ((!exists && bot.model == null) || old.agent !== bot.agent)) bot.model = DEFAULT_MODEL[bot.agent]
  if (a.role != null) bot.role = one_line('--role', a.role, 300) || undefined
  if (a.label != null) {
    const label = one_line('--label', a.label, 40)
    const same = label && label_owner(label, name)
    if (same) throw new HbError(`${same} already goes by ${label}; pick another name`)
    bot.displayName = label || undefined
  }
  if (a.workdir != null) {
    bot.workdir = a.workdir ? resolve(expanduser(a.workdir)) : null
    if (bot.workdir && !isDir(bot.workdir)) throw new HbError(`--workdir ${bot.workdir} is not a folder`)
  }
  check_model(bot.agent, bot.model)
  if (a.effort == null && !effort_ok(bot.agent, bot.effort)) throw new HbError(`${name}'s saved effort ${bot.effort} does not fit ${bot.agent}; add --effort (one of ${effort_choices(bot.agent)})`)
  check_effort(bot.agent, bot.effort)
  const other = inbox_bot_names().find(n => n !== name)
  if (bot.delivery === 'inbox' && old.delivery !== 'inbox' && other && !a.force) throw new HbError(`${other} is already the inbox bot (the user's chat); deep has one. Switch it to push first, or add --force`)
  if (exists) guard_inbox_bot(name, old, a.force, 'change')
  const running = () => Object.keys(bot.chats).some(c => chat_info(name, c, bot.chats[c]))
  if (exists && old.delivery === 'inbox' && bot.delivery === 'push' && !a.force && running()) throw new HbError(`${name} is the user's (inbox) bot; switch it to push only when it is down and not from another bot (or add --force)`)
  check_delivery(bot)
  let soul: string | null = null, soul_backup: string | null = null
  if (a.soul != null) {
    try { soul = utf8.decode(readFileSync(a.soul)).replace(/\r\n?/g, '\n') }
    catch (e) { throw new HbError(`--soul ${a.soul}: ${e}`) }
    if (!soul.trim()) throw new HbError(`--soul ${a.soul} is empty; a bot needs a soul`)
  }
  mkdirSync(p(name), {recursive: true})
  const soulPath = p(name, 'SOUL.md'), oldSoul = soul != null ? read_text(soulPath) : null
  if (oldSoul != null && oldSoul !== soul) {
    mkdirSync(p('_trash'), {recursive: true})
    soul_backup = p('_trash', `${name}-SOUL-${timestamp()}.md`)
    copyFileSync(soulPath, soul_backup)
  }
  for (const [rel, data] of Object.entries(files ?? {})) {
    mkdirSync(dirname(p(name, rel)), {recursive: true})
    writeFileSync(p(name, rel), data)
  }
  if (soul != null) write_atomic(soulPath, soul)
  // Off means archive: what is left from before must not be typed in when delivery comes back.
  const stale = old.delivery === 'off' && bot.delivery !== 'off' ? new Set(unread(name).filter(m=>!m.chat?.startsWith('session:')).map(m => m.id)) : new Set()
  if (stale.size) update_jsonl(p(name, 'inbox.jsonl'), m => stale.has(m.id) ? {...without(m, 'sending'), read: true, archived: true} : m)
  locked(path, () => write_json(path, bot))
  render_home(bot)
  const changed: (typeof EDIT_FLAGS[number])[] = EDIT_FLAGS.filter(k => k !== 'soul').filter(k => exists && old[key(k)] !== bot[key(k)])
  const restart_needed = changed.some(k => !['delivery', 'label', 'role'].includes(k)) && running()
  if (exists && soul != null && oldSoul !== soul) changed.push('soul')
  const changes = changed.map(k => k === 'soul' ? 'SOUL.md' : `${k} ${old[key(k)] ?? 'None'} -> ${bot[key(k)] ?? 'None'}`)
  say(`bot ${name}${bot.displayName ? ` (${bot.displayName})` : ''}: ${p(name)}` + (changes.length ? `; changed ${changes.join(', ')}` : exists ? '; nothing changed' : '') +
    (restart_needed ? ` (running; deep bot restart ${name} to apply)` : '') + (soul_backup ? `; old SOUL.md kept at ${soul_backup}` : '') +
    (stale.size ? `; archived ${stale.size} old unread message(s), still in deep inbox ${name}` : ''))
  return {...bot, home: p(name), restart_needed, soul_backup, changed, ...(stale.size ? {archived: stale.size} : {})}
}
