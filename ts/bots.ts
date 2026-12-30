import type { Task } from './tasks'
import type { Bot, Chat, Terminal, Gate, Automations, Message } from './records'
import {
  hasMail, moveMailbox, type Args, type Row, HOME, HB_PATH, NAME_RE, READY, HbError, BrokenBot,
  PartialFailure, bot_names, edit_json, load_bot, locked, now_iso, p, read_json, read_jsonl,
  read_text, repr, say, sleep, update_jsonl, write_atomic, write_json,
} from './core'
import { guardSessions, sessionView, sessions as independentSessions, address as sessionAddress } from './session-store'
import { existsSync, mkdirSync, realpathSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import {
  accept_trust, block_reason, bots_space_id, chat_info, chat_state, chat_terms, claude_project_dir,
  clear_chat, hc_json, live_agent, name_in_herdr, screen_tail, trust_folder, untrust_folder,
  wait_settled,
} from './terminal'
import { sessionReader } from './bot-sessions'
import { ONE_CHAT, MODEL_ERROR_RE, agent_argv, check_model, check_effort } from './engines'
import { codexSession, requireSession } from './codex-session'
import { open_gates } from './hooks'
import { flush_pending, unread, wait_hint } from './delivery'
import { task_changes, task_log } from './task-history'
import { entries } from './directory'
import { GREETING, first_meeting, render_home } from './bot-home'
import {
  term_name, NO_BOTS, check_bot_name, isDir, isFile, guard_herdr_chat, guard_inbox_bot, timestamp, check_delivery,
} from './bot-config'

export * from './engines'
export { screen_tail } from './terminal'
export {
  SOUL_TEMPLATE, AGENTS_TEMPLATE, GATES_SECTION, FROM_ORCA_SECTION, REWRITES, ORCA_WORDS_RE,
  render_home,
} from './bot-home'
export {
  term_name, ORCA_BOTS, EDIT_FLAGS, NO_BOTS, check_bot_name, guess_workdir, read_orca_bot,
  cmd_bot_create, cmd_bot_defaults, cmd_bot_edit, guard_inbox_bot, save_bot,
} from './bot-config'

function summary(bot: Bot) {
  return `${bot.name}\t${bot.agent} ${bot.model || 'default'} @${bot.effort}\t${bot.delivery}\t`
}

function sessionSummary(live: {terminal: string, status: string}[]) {
  return 'sessions ' + live.map(s => s.terminal + ':' + s.status).join(' ')
}

export function cmd_bot_list(_a: Args<'cmd_bot_list'>) {
  const names = bot_names(), out: Row[] = [], sessions = sessionReader()
  const enabled=hasMail(), independent=enabled?independentSessions().filter(s=>!s.closed):[]
  if (!names.length) say(NO_BOTS)
  for (const name of names) {
    const unreadByChat=new Map<string,number>()
    let bot: Bot, count: number
    try {
      bot = load_bot(name)
      count = read_jsonl<Message>(p(name, 'inbox.jsonl')).filter(m => {
        if (!Object.hasOwn(m, 'read')) throw new HbError("'read'")
        if(!m.read) unreadByChat.set(m.chat,(unreadByChat.get(m.chat)??0)+1)
        return !m.read
      }).length
    } catch (e) {
      if (!(e instanceof HbError)) throw e
      out.push({name, home: p(name), error: e.message})
      say(`${name}\tbroken: ${e}`)
      continue
    }
    const chats: Record<string, Chat & {status:string}> = {}
    let home: Terminal | null = null
    for (const c of Object.keys(bot.chats)) {
      const rec = bot.chats[c], info = chat_info(name, c, rec)
      if (c === 'home') home = info
      chats[c] = {...rec, terminal: info?.address ?? null, status: chat_state(info)}
    }
    const protect = bot.sessionOnly === true ? (id: string) => { bot.splitHome = id } : undefined
    const live = bot.agent === 'codex' ? sessions(name, home, protect) : undefined
    const conversations=independent.filter(s=>s.bot===name).map(s=>({...sessionView(s),
      unread:unreadByChat.get(sessionAddress(s.id))??0}))
    out.push({...bot, home: p(name), unread: count, chats, sessions: live,
      ...(enabled ? {conversations, canTalk:['codex','claude'].includes(bot.agent) && !!bot.model} : {})})
    if (live?.length) {
      say(summary(bot) + sessionSummary(live))
      continue
    }
    say(summary(bot) + `unread ${count}\t` + Object.entries(chats).map(([c, r]) => r.status === 'down' ? `${c}=down` : `${c}=${r.terminal}:${r.status}`).join(' '))
  }
  return out
}

export function cmd_bot_show(a: Args<'cmd_bot_show'>) {
  const bot = load_bot(a.name), soul = read_text(p(a.name, 'SOUL.md')), memory = read_text(p(a.name, 'MEMORY.md'))
  say(summary(bot) + `workdir ${bot.workdir || '-'}\tchats ${Object.keys(bot.chats).join(' ')}\n${p(a.name)}\n\n${soul || ''}`)
  return {...bot, home: p(a.name), soul, memory}
}

export function cmd_bot_up(a: Args<'cmd_bot_up'>) {
  if (a.name) return bot_up(a.name, a.chat)
  if (a.chat) throw new HbError('--chat needs a bot name')
  const out: Row[] = []
  for (const name of bot_names()) {
    try { out.push(...bot_up(name, null)) }
    catch (e) {
      if (!(e instanceof HbError)) throw e
      console.error(`deep: ${name}: ${e}`)
      out.push({bot: name, error: e.message})
    }
  }
  if (!out.length) say(NO_BOTS)
  const failed = out.filter(u => 'error' in u).map(u => u.bot)
  if (failed.length) throw new PartialFailure(`${failed.length} bot(s) did not start: ${failed.join(', ')}`, out)
  return out
}

export function bot_up(name: string, only_chat: string | null): Row[] {
  const bot = load_bot(name)
  if (only_chat && !Object.hasOwn(bot.chats, only_chat)) throw new HbError(`no chat ${repr(only_chat)} (deep chat new ${name} ${only_chat})`)
  const chats = only_chat ? [only_chat] : Object.keys(bot.chats)
  return chats.map(chat => locked(p(name, `up-${chat}`), () => chat_up(name, chat)))
}

export function chat_up(name: string, chat: string): Row {
  const bot = load_bot(name), rec = bot.chats[chat]
  check_model(bot.agent, bot.model)
  check_effort(bot.agent, bot.effort)
  const info = live_agent(name, chat, rec)
  const label = `${name}/${chat}`, path = p(name, 'bot.json')
  if (info) {
    const terminal = info.address
    if (rec.terminal !== terminal) edit_json(path, bot, (b:Bot) => { b.chats[chat].terminal = terminal })
    const trusted = bot.agent === 'claude' && accept_trust(name, chat, terminal)
    const status = chat_state(info)
    const [flushed, waiting] = flush_pending(name, chat), why = block_reason(terminal)
    say(`${label}: already up as ${terminal}` + (trusted ? ', answered the folder-trust prompt' : '') +
      (why ? `, BLOCKED on ${why} (look: hc read ${terminal})` : '') +
      (flushed ? `, delivered ${flushed} waiting message(s)` : '') +
      (waiting ? `; messages still waiting: ${wait_hint(waiting, name, chat)}` : ''))
    return {bot: name, chat, terminal, status, already: true, session_id: rec.session_id ?? null, flushed, waiting, blocked: !!why, trust_accepted: trusted}
  }
  check_delivery(bot)
  const [argv, launch] = agent_argv(bot, rec)
  const replaced = clear_chat(name, chat)
  render_home(bot)
  const greeting = chat === 'home' && launch.startsWith('new') && first_meeting(bot)
  if (greeting) argv.push(...(bot.agent === 'agy' ? ['--prompt-interactive'] : []), GREETING)
  if (bot.agent === 'claude') trust_folder(p(name))
  const [space, known] = bots_space_id()
  const tab = rec.tab || 'tb' + crypto.randomUUID().replaceAll('-', '')
  const {address: terminal} = hc_json('run', '--bg', '--keep', '--no-parent', '--outlive-parent',
    '--name', term_name(name, chat), '--cwd', p(name), '--label', `herdr.space=${space}`, '--label', `herdr.tab=${tab}`,
    '--label', `hb.bot=${name}`, '--label', `hb.chat=${chat}`, '--', 'env', `HB_HOME=${HOME}`, `HB_BOT=${name}`, `HB_CHAT=${chat}`, ...argv)
  let session_id = rec.session_id ?? null
  edit_json(path, bot, (b:Bot) => Object.assign(b.chats[chat], {terminal, tab, session_id}))
  const shown = name_in_herdr(space, known, tab, chat === 'home' ? name : label)
  let status = wait_settled(terminal, greeting), trusted = false
  if (status === 'blocked' && bot.agent === 'claude' && accept_trust(name, chat, terminal)) {
    trusted = true
    status = wait_settled(terminal, greeting)
  }
  if (bot.agent === 'codex' && session_id === 'codex-pending') {
    const id = codexSession(name, chat, {terminal, tab})
    if (id) {
      session_id = id
      edit_json(path, bot, (b:Bot) => {
        if (b.chats[chat]?.terminal === terminal) b.chats[chat].session_id = id
      })
    }
  }
  let warning: string | null = null
  if (status === 'startup') warning = `${label} is still starting. Messages will wait until the agent is ready.`
  else if (status === 'blocked') warning = `${label} is BLOCKED at start on ${block_reason(terminal) || 'a prompt'}; it takes no messages until answered. Look with: hc read ${terminal}`
  else if (status === 'down') warning = `${label} exited right after start. Look with: hc read ${terminal}`
  else {
    const bad = screen_tail(terminal, 40).find(line => MODEL_ERROR_RE.test(line))
    if (bad) warning = `${label} rejected its model (${bad.trim()}). Fix: deep bot create ${name} --model <model>`
  }
  const [flushed, waiting] = READY.includes(status) && !warning ? flush_pending(name, chat) : [0, null]
  say(`${label}: up as ${terminal} (${launch}), ${status}` + (trusted ? ' after answering the folder-trust prompt' : '') +
    (shown ? '' : ' (not shown in Herdr window)') + (flushed ? `, delivered ${flushed} waiting message(s)` : ''))
  if (warning) console.error(`deep: warning: ${warning}`)
  return {bot: name, chat, terminal, already: false, session_id, resumed: launch.startsWith('resume'), launch,
    replaced, tab, shown, status, flushed, waiting, warning, blocked: status === 'blocked', trust_accepted: trusted}
}

export function check_stoppable(a: Omit<Args<'cmd_bot_down'>, 'sub'>, bot: Bot, chats: string[]) {
  const me = process.env.HB_BOT
  if (!a.force && bot.delivery === 'inbox' && me && me !== a.name) throw new HbError(`${a.name} is the user's chat; only the user stops it (or add --force)`)
  const deadline = performance.now() + (a.wait || 0) * 1000
  for (;;) {
    const busy = chats.filter(c => chat_state(chat_info(a.name, c, bot.chats[c])) === 'working')
    if (!busy.length) return
    if (performance.now() >= deadline) {
      if (a.force) return
      throw new HbError(`${a.name}/${busy.join(',')} is working; wait for the turn to end (--wait <seconds>) or add --force`)
    }
    sleep(1)
  }
}

export function cmd_bot_down(a: Omit<Args<'cmd_bot_down'>, 'sub'>) {
  const bot = load_bot(a.name), chats = a.chat ? [a.chat] : Object.keys(bot.chats)
  if (a.chat && !Object.hasOwn(bot.chats, a.chat)) throw new HbError(`no chat ${repr(a.chat)}`)
  check_stoppable(a, bot, chats)
  const out = chats.map(chat => {
    const rec = bot.chats[chat]
    if (bot.agent === 'codex' && rec.session_id) {
      const id = codexSession(a.name, chat, rec)
      if (id) rec.session_id = id
    }
    const session_id = rec.session_id ?? null, removed = clear_chat(a.name, chat)
    say(`${a.name}/${chat}: ` + (removed.length ? `down (${removed.join(' ')})` : 'was not running') + `, session ${session_id ?? 'None'} kept`)
    bot.chats[chat].terminal = null
    return {bot: a.name, chat, terminal: removed[0] ?? null, session_id, removed}
  })
  const path = p(a.name, 'bot.json')
  locked(path, () => write_json(path, bot))
  return out
}

export function cmd_bot_restart(a: Args<'cmd_bot_restart'>) {
  const bot = load_bot(a.name)
  check_model(bot.agent, bot.model)
  check_effort(bot.agent, bot.effort)
  if (process.env.HB_BOT === a.name) {
    // A separate terminal survives stopping the caller's own chat.
    const env = Object.entries(process.env).filter(([k]) => k.startsWith('HB_') && k !== 'HB_BOT' && k !== 'HB_CHAT').map(([k, v]) => `${k}=${v}`)
    const {address: runner} = hc_json('run', '--bg', '--rm', '--no-notify', '--no-parent', '--name', `hb-rs-${a.name}`,
      '--cwd', HOME, '--', 'env', `HB_HOME=${HOME}`, ...env, HB_PATH, 'bot', 'restart', a.name, '--wait', '600', '--force', ...(a.chat ? ['--chat', a.chat] : []))
    say(`${a.name}: restarts when this turn ends (runner ${runner})`)
    return {scheduled: true, runner}
  }
  if (bot.agent === 'codex' && bot.chats.home?.session_id) requireSession(a.name, 'home', bot.chats.home)
  return {down: cmd_bot_down(a), up: bot_up(a.name, a.chat)}
}

export function cmd_bot_status(a: Args<'cmd_bot_status'>) {
  const sessions = sessionReader()
  if (a.name) return bot_status({...a, name:a.name}, sessions)
  if (a.chat) throw new HbError('--chat needs a bot name')
  const names = bot_names()
  if (!names.length) say(NO_BOTS)
  return names.map(name => {
    try { return bot_status({name, chat: null, lines: a.lines}, sessions) }
    catch (e) {
      if (!(e instanceof HbError)) throw e
      console.error(`deep: ${name}: ${e}`)
      return {name, error: e.message}
    }
  })
}

export function bot_status(a: Omit<Args<'cmd_bot_status'>, 'name' | 'sub'> & {name:string}, sessions = sessionReader()) {
  let home: Terminal | null = null
  const bot = load_bot(a.name), chats: Record<string, Chat & {status:string; unread:number; argv:string[] | null; screen:string[]}> = {}
  for (const chat of Object.keys(bot.chats)) {
    if (a.chat && a.chat !== chat) continue
    const rec = bot.chats[chat], info = chat_info(a.name, chat, rec)
    if (chat === 'home') home = info
    chats[chat] = {terminal: info?.address ?? null, status: chat_state(info), session_id: rec.session_id ?? null,
      argv: info?.foreground?.argv?.length ? info.foreground.argv : info?.argv ?? null,
      unread: unread(a.name, chat).length, screen: info ? screen_tail(info.address, a.lines) : []}
  }
  if (a.chat && !Object.hasOwn(chats, a.chat)) throw new HbError(`no chat ${repr(a.chat)}`)
  const gates = open_gates(a.name).length
  const live = bot.agent === 'codex' ? sessions(a.name, home) : undefined
  if (live?.length) say(`${a.name}: ${sessionSummary(live)}, decisions ${gates}`)
  for (const [chat, c] of Object.entries(chats)) {
    if (live?.length && c.status === 'down') continue
    say(`${a.name}/${chat}: ${c.status}${c.terminal ? ' as ' + c.terminal : ''}, session ${c.session_id || '-'}, unread ${c.unread}, decisions ${gates}`)
    if (c.argv?.length) say('  ' + c.argv.join(' '))
    for (const line of c.screen) say('  | ' + line)
  }
  return {name: a.name, agent: bot.agent, model: bot.model, effort: bot.effort, delivery: bot.delivery, home: p(a.name), gates, chats, sessions: live}
}

function live_terms(name: string) {
  return chat_terms(name, null, true).filter(t => t.state === 'live').map(t => t.address)
}

export function cmd_bot_remove(a: Args<'cmd_bot_remove'>) {
  guardSessions(a.name)
  const name = a.name
  let broken = false
  try { guard_herdr_chat(load_bot(name)) }
  catch (e) {
    if (!(e instanceof BrokenBot)) throw e
    broken = true
  }
  const autosPath = p('_automations.json'), autos: Automations = read_json(autosPath, {})
  const targeting = Object.keys(autos).filter(n => autos[n].to === name).sort()
  const watching = Object.keys(autos).filter(n => autos[n].event === 'bot.message' && autos[n].bot === name).sort()
  const live = live_terms(name)
  if (live.length && !a.force) throw new HbError(`${name} is up (${live.join(', ')}); deep bot down ${name} first, or add --force`)
  if (!broken) guard_inbox_bot(name, load_bot(name), a.force, 'remove')
  const stopped = broken ? [{bot: name, chat: null, removed: clear_chat(name, null)}] : cmd_bot_down({...a, chat: null, force: true, wait: 0})
  const backup = p('_trash', `${name}-${timestamp()}`)
  mkdirSync(p('_trash'), {recursive: true})
  const home = realpathSync(p(name)), transcripts = claude_project_dir(home)
  moveMailbox(p(name), backup)
  if (isDir(transcripts)) renameSync(transcripts, join(backup, 'claude-transcripts'))
  untrust_folder(home)
  const cancelled: Gate[] = [], unassigned: string[] = []
  if (existsSync(p('_gates.jsonl'))) update_jsonl<Gate>(p('_gates.jsonl'), g => {
    if (g.status !== 'open' || (g.to !== name && g.from !== name)) return g
    cancelled.push(g)
    return {...g, status: 'cancelled', resolved_at: now_iso()}
  })
  for (const g of cancelled) {
    if (g.task) task_log(g.task, {kind: 'gate', gate: g.id, title: g.title, status: 'cancelled', note: `bot ${name} removed`})
  }
  if (existsSync(p('_tasks.jsonl'))) update_jsonl<Task>(p('_tasks.jsonl'), t => {
    if (t.owner !== name || t.status === 'done') return t
    unassigned.push(t.id)
    return {...t, owner: null, updated: now_iso()}
  })
  for (const id of unassigned) task_changes(id, {owner: name}, {owner: null})
  if (unassigned.length) write_json(join(backup, 'removed-tasks.json'), unassigned)
  const disabled_automations = [...new Set([...targeting, ...watching])].sort()
  if (disabled_automations.length) edit_json(autosPath, {}, (current:Automations) => {
    for (const n of disabled_automations) if (Object.hasOwn(current, n)) current[n].enabled = false
  })
  say(`removed bot ${name} (backup ${backup}; delete it to forget the bot)` +
    (unassigned.length ? `; ${unassigned.length} open task(s) now unowned` : '') +
    (targeting.length ? `; automations sending to it now off: ${targeting.join(', ')}` : '') +
    (watching.length ? `; automations watching it now off: ${watching.join(', ')}` : ''))
  return {name, removed: true, backup, stopped, cancelled_gates: cancelled.map(g => g.id), unassigned_tasks: unassigned, disabled_automations}
}

export function cmd_bot_restore(a: Args<'cmd_bot_restore'>) {
  const suffix = /-\d{8}-\d{6}$/, exact = suffix.test(a.name)
  const name = exact ? a.name.slice(0, -16) : a.name
  const folder = exact ? a.name : entries(p('_trash')).filter(f => suffix.test(f) && f.slice(0, -16) === name).sort().at(-1) ?? name
  const src = p('_trash', folder)
  if (!NAME_RE.test(name) || !isFile(join(src, 'bot.json'))) throw new HbError(`no removed bot ${repr(a.name)} in ${p('_trash')}`)
  if (existsSync(p(name))) throw new HbError(`${p(name)} exists; rename or remove that bot first`)
  moveMailbox(src, p(name))
  const home = realpathSync(p(name)), kept = join(home, 'claude-transcripts'), dst = claude_project_dir(home)
  if (isDir(kept) && !existsSync(dst)) {
    mkdirSync(dirname(dst), {recursive: true})
    renameSync(kept, dst)
  }
  const bot = load_bot(name), path = p(name, 'removed-tasks.json'), took = new Set<string>(read_json<string[]>(path, []))
  const back: string[] = [], lost: string[] = []
  if (took.size && existsSync(p('_tasks.jsonl'))) update_jsonl<Task>(p('_tasks.jsonl'), t => {
    if (!took.has(t.id)) return t
    if (t.owner != null || t.status === 'done') { lost.push(t.id); return t }
    back.push(t.id)
    return {...t, owner: name, updated: now_iso()}
  })
  for (const id of back) task_changes(id, {owner: null}, {owner: name})
  if (existsSync(path)) unlinkSync(path)
  const autos: Automations = read_json(p('_automations.json'), {})
  const off = Object.keys(autos).filter(n => autos[n].enabled === false && [autos[n].to, autos[n].bot].includes(name)).sort()
  say(`restored bot ${name} from ${src}; sessions resume on deep bot up ${name}` +
    (back.length ? `; tasks given back: ${back.join(', ')}` : '') +
    (lost.length ? `; tasks taken or finished meanwhile stay as they are: ${lost.join(', ')}` : '') +
    (off.length ? `; automations turned off at remove stay off: ${off.join(', ')} (deep automations enable <name>)` : ''))
  return {...bot, home: p(name), restored_from: src, disabled_automations: off, restored_tasks: back, kept_tasks: lost}
}

export function cmd_chat_new(a: Args<'cmd_chat_new'>) {
  let bot = load_bot(a.bot)
  const created = !Object.hasOwn(bot.chats, a.chat)
  if (ONE_CHAT[bot.agent] && created) throw new HbError(ONE_CHAT[bot.agent])
  if (!NAME_RE.test(a.chat)) throw new HbError('chat name: a-z 0-9 -')
  term_name(a.bot, a.chat)
  if (created) {
    edit_json(p(a.bot, 'bot.json'), bot, (b:Bot) => {
      if (!Object.hasOwn(b.chats, a.chat)) b.chats[a.chat] = {session_id: null, terminal: null}
    })
    bot = load_bot(a.bot)
  }
  say(`chat ${a.bot}/${a.chat} ${created ? 'made' : 'already exists; nothing changed'} (start it with deep bot up ${a.bot} --chat ${a.chat})`)
  return {bot: a.bot, chat: a.chat, created, ...bot.chats[a.chat]}
}

export function cmd_chat_list(a: Args<'cmd_chat_list'>) {
  const chats = load_bot(a.bot).chats
  return Object.entries(chats).map(([chat, rec]) => {
    say(`${chat}\tsession ${rec.session_id ?? 'None'}\tterminal ${rec.terminal || '-'}`)
    return {chat, ...rec}
  })
}

export function cmd_chat_remove(a: Args<'cmd_chat_remove'>) {
  const bot = load_bot(a.bot)
  if (a.chat === 'home') throw new HbError('the home chat stays; deep bot remove removes the bot')
  if (!Object.hasOwn(bot.chats, a.chat)) throw new HbError(`no chat ${repr(a.chat)} (deep chat list ${a.bot})`)
  if (chat_info(a.bot, a.chat, bot.chats[a.chat]) && !a.force) throw new HbError(`${a.bot}/${a.chat} is up; deep bot down ${a.bot} --chat ${a.chat} first, or add --force`)
  const removed = clear_chat(a.bot, a.chat)
  const session_id = edit_json(p(a.bot, 'bot.json'), bot, (b:Bot) => {
    const rec = b.chats[a.chat]
    delete b.chats[a.chat]
    return rec.session_id ?? null
  })
  const off: string[] = [], path = p('_automations.json')
  if (existsSync(path)) edit_json(path, {}, (autos:Automations) => {
    for (const [n, au] of Object.entries(autos)) {
      if (au.to === a.bot && au.chat === a.chat && au.enabled !== false) {
        au.enabled = false
        off.push(n)
      }
    }
  })
  off.sort()
  say(`removed chat ${a.bot}/${a.chat} (session ${session_id ?? 'None'})` + (off.length ? `; automations sending to it now off: ${off.join(', ')}` : ''))
  return {bot: a.bot, chat: a.chat, session_id, removed, disabled_automations: off}
}

export function cmd_bot_rename(a: Args<'cmd_bot_rename'>) {
  guardSessions(a.old)
  const old = a.old, name = a.new, bot = load_bot(old)
  guard_inbox_bot(old, bot, a.force, 'rename')
  check_bot_name(name)
  if (existsSync(p(name))) throw new HbError(`${p(name)} exists`)
  for (const chat of Object.keys(bot.chats)) term_name(name, chat)
  const live = live_terms(old)
  if (live.length) throw new HbError(`${old} is up (${live.join(', ')}); deep bot down ${old} first`)
  clear_chat(old, null)
  const oldHome = realpathSync(p(old))
  moveMailbox(p(old), p(name))
  bot.name = name
  const folderSession = bot.agent === 'codex'
  for (const chat of Object.keys(bot.chats)) {
    const rec = bot.chats[chat]
    rec.terminal = rec.tab = null
    if (folderSession) rec.session_id = null
  }
  const path = p(name, 'bot.json')
  locked(path, () => write_json(path, bot))
  const src = claude_project_dir(oldHome), dst = claude_project_dir(realpathSync(p(name)))
  if (isDir(src) && !existsSync(dst)) renameSync(src, dst)
  untrust_folder(oldHome)
  for (const [file, suffix] of [['SOUL.md', '\n'], ['MEMORY.md', ' memory\n']]) {
    const text = read_text(p(name, file)), head = `# ${old}${suffix}`
    if (text?.startsWith(head)) write_atomic(p(name, file), `# ${name}${suffix}` + text.slice(head.length))
  }
  render_home(bot)
  function replace(rec: Row, ...keys: string[]) {
    for (const k of keys) if (rec[k] === old) rec[k] = name
    return rec
  }
  const prefix = p(old) + sep
  const boxes = bot_names().map(n => p(n, 'inbox.jsonl')).concat(entries(p('_workers')).map(n => p('_workers', n, 'inbox.jsonl')))
  for (const box of boxes) if (existsSync(box)) update_jsonl(box, m => {
    if (typeof m.body_file === 'string' && m.body_file.startsWith(prefix)) m.body_file = p(name) + sep + m.body_file.slice(prefix.length)
    return replace(m, 'to', 'from')
  })
  if (existsSync(p('_gates.jsonl'))) update_jsonl(p('_gates.jsonl'), g => replace(g, 'to', 'from'))
  if (existsSync(p('_tasks.jsonl'))) update_jsonl(p('_tasks.jsonl'), t => replace(t, 'owner'))
  for (const [file, ...keys] of [['_automations.json', 'to', 'bot', 'msg_from'], ['_workers.json', 'bot']]) {
    if (existsSync(p(file))) edit_json(p(file), {}, (data:Record<string, Row>) => {
      for (const rec of Object.values(data)) replace(rec, ...keys)
    })
  }
  say(`renamed bot ${old} -> ${name} (${p(name)}); sessions kept` + (folderSession ? `; ${bot.agent} starts a new chat` : ''))
  return {...bot, home: p(name), renamed_from: old}
}
