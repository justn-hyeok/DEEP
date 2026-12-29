import type { Message, Bot, Workers } from './records'
import { errorText } from './errors'
import { activeSession } from './session-store'
import { isUtf8 } from 'node:buffer'
import { existsSync, lstatSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  bytes, ledgerTransaction, runtime, type Row, HC, NAME_RE, MAX_BATCH, MAX_BODY, TYPES,
  HbError, LockBusy, append_jsonl, bot_names, inbox_bot_names, load_bot, locked, new_id,
  now_iso, p, read_json, read_jsonl, read_text, repr, say, update_jsonl, write_atomic,
} from './core'
import { chat_info, chat_state, hc, hc_error } from './terminal'
import { worker_info, worker_stopped } from './worker-status'

export function hb_tag(attrs: Row, body: string): string {
  const head = Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')
  return `<hb ${head}>\n${body}${body.endsWith('\n') ? '' : '\n'}</hb>`
}

export const HB_TAG_RE = /<(\/?hb)(?![\p{L}\p{N}_])/giu

export function push_text(msg: Message, body: string): string {
  const attrs: Row = { id: msg.id, from: msg.from, type: msg.type }
  if (msg.reply_to) attrs.reply_to = msg.reply_to
  return hb_tag(attrs, body.replace(HB_TAG_RE, '&lt;$1'))
}

export function inbox_path(name: string): string {
  if (!bot_names().includes(name) && Object.hasOwn(read_json(p('_workers.json'), {}), name))
    return p('_workers', name, 'inbox.jsonl')
  return p(name, 'inbox.jsonl')
}

export function inboxPaths(): string[] {
  const paths = bot_names().map(n => p(n, 'inbox.jsonl'))
  const workers = p('_workers')
  if (existsSync(workers)) {
    for (const file of new Bun.Glob('*/inbox.jsonl').scanSync({ cwd: workers })) paths.push(join(workers, file))
  }
  return paths
}

export function all_messages(): Record<string, Message> {
  return ledgerTransaction(messageSnapshot)
}
function messageSnapshot(): Record<string, Message> {
  const msgs: Record<string, Message> = Object.create(null)
  for (const path of inboxPaths()) for (const m of read_jsonl<Message>(path)) msgs[m.id] = m
  return msgs
}

export const WAIT_HINTS = {
  startup: '{bot}/{chat} is starting; delivery waits for the agent to be ready',
  down: '{bot}/{chat} is not running; it gets it on: deep bot up {bot}',
  blocked: '{bot}/{chat} is stuck on a prompt (look: deep bot status {bot}); once answered, deep bot up {bot} or the daemon delivers it',
  shell: "{bot}/{chat}'s agent exited and left a shell; deep bot up {bot} restarts it and delivers",
  'hc-missing': 'hc is not found (install herdr-core or set HB_HC), then: deep bot up {bot}',
  busy: 'another deep is delivering to {bot}/{chat}; the daemon (deep daemon start) sends this on its next tick',
  'send-failed': 'hc send failed; deep bot up {bot} or the daemon tries again',
}

type Waiting = keyof typeof WAIT_HINTS
type Flush = [number, Waiting | null]

export function deliveryStatus(m?: Row) {
  if (m?.error || m?.waiting === 'send-failed') return 'failed'
  if (m?.archived) return 'archived'
  if (m?.pushed === true) return 'delivered'
  if (m?.sending) return "unverified"
  return m?.read === false ? 'queued' : 'unverified'
}

export function requiresSession(bot: Bot | null, chat: string, sender: string) {
  return bot?.sessionOnly === true && chat === 'home' && sender !== 'user' && !String(sender).startsWith('automation:')
}

export function flush_pending(bot_name: string, chat: string): Flush {
  const bot = load_bot(bot_name)
  if (bot.delivery !== 'push' || !Object.hasOwn(bot.chats, chat)) return [0, null]
  const box = p(bot_name, 'inbox.jsonl')
  try {
    return locked(p(bot_name, `flush-${chat}`), (): Flush => {
      const info = chat_info(bot_name, chat, bot.chats[chat])
      const state = chat_state(info)
      const pending = unread(bot_name, chat).filter(m => !requiresSession(bot, chat, m.from))
      if (state === 'down' || state === 'blocked' || state === 'startup' || state === 'shell')
        return [0, pending.length ? (Bun.which(HC) ? state : 'hc-missing') : null]

      const batches: [string, string][][] = [[]]
      let size = 0
      const bad = new Map<string, string>()

      for (const m of pending) {
        // A crash after hc accepted the paste can leave only the durable claim.
        // Preserve it for manual review, without blocking the rest of this chat.
        if (m.sending) continue
        let body: string
        try { body = readBody(m) }
        catch {
          bad.set(m.id, 'body file unreadable')
          continue
        }
        const text = push_text(m, body)
        const bytes = Buffer.byteLength(text)
        if (!body.trim() || text.includes('\0') || bytes > MAX_BODY + 1000) {
          bad.set(m.id, 'cannot be typed (empty, NUL byte or too big)')
          continue
        }
        if (size + bytes > MAX_BATCH) {
          batches.push([])
          size = 0
        }
        batches[batches.length - 1].push([m.id, text])
        size += bytes
      }
      if (bad.size) {
        update_jsonl<Message>(box, m => bad.has(m.id) && !m.read
          ? { ...without(m, 'sending'), read: true, pushed: false, error: bad.get(m.id) } : m)
        console.error(`deep: warning: ${bot_name}: skipped undeliverable message(s) ${[...bad.keys()].join(', ')}`)
      }
      let n = 0
      for (const batch of batches) {
        if (!batch.length) continue
        // Claim under the inbox lock: a hook or check may have read these since the snapshot.
        const ids = new Set(batch.map(([id]) => id))
        const claimed = new Set<string>()
        const stamp = now_iso()
        update_jsonl<Message>(box, m => {
          if (!ids.has(m.id) || m.read || m.sending) return m
          claimed.add(m.id)
          return { ...m, sending: stamp }
        })
        if (!claimed.size) continue
        const texts = batch.filter(([id]) => claimed.has(id)).map(([, text]) => text)
        const r = hc(['send', info.address, texts.join('\n\n')], false)
        if (r.returncode !== 0) {
          update_jsonl<Message>(box, m => claimed.has(m.id) ? without(m, 'sending') : m)
          console.error(`deep: warning: ${bot_name}/${chat}: hc send failed: ${hc_error(r)}`)
          return [n, 'send-failed']
        }
        // A manual inbox read is not evidence that hc accepted the message.
        update_jsonl<Message>(box, m => claimed.has(m.id) ? { ...without(m, 'sending'), read: true, pushed: true } : m)
        n += texts.length
      }
      return [n, null]
    }, 60)
  } catch (e) {
    if (e instanceof LockBusy) return [0, 'busy']
    throw e
  }
}

export function wait_hint(waiting: Waiting, bot: string, chat: string): string {
  return WAIT_HINTS[waiting].replaceAll('{bot}', bot).replaceAll('{chat}', chat)
}

export function storeMessage(box:string,msg:Message,body:string) {
  ledgerTransaction(()=>{
    if (msg.chat?.startsWith('session:')) activeSession(msg.chat.slice(8),msg.to)
    if (msg.from_chat?.startsWith('session:')) activeSession(msg.from_chat.slice(8),msg.from)
    const path=msg.body_file
    safePaths(dirname(box),box,dirname(path),path)
    if (existsSync(path) || read_text(path)!==null) throw new HbError('message body already exists')
    mkdirSync(dirname(path), { recursive:true,mode:0o700 })
    write_atomic(path,body)
    append_jsonl(box,msg)
  })
}

export function send_message(sender: string, to: string, mtype: string, body: string, chat = 'home', reply_to: string | null = null, from_chat: string | null = null, explicitChat = false): Message {
  if (!TYPES.includes(mtype)) throw new HbError(`type must be one of [${TYPES.map(t => repr(t)).join(', ')}]`)
  const original = reply_to ? all_messages()[reply_to] : undefined
  if (reply_to && !original) throw new HbError(`--reply-to ${reply_to}: no such message (deep inbox <bot>)`)
  const workers: Workers = read_json(p('_workers.json'), {})
  const is_bot = bot_names().includes(to)
  if (!is_bot && !Object.hasOwn(workers, to)) throw new HbError(`no bot or worker ${repr(to)}`)
  const bot = is_bot ? load_bot(to) : null
  const local = chat.startsWith('session:')
  if (local) {
    if (!bot || (!explicitChat && !original)) throw new HbError('address a session explicitly')
    activeSession(chat.slice(8),to)
    if (original && (original.from_chat!==chat || original.to!==sender || original.from!==to))
      throw new HbError('reply does not match the original session')
  }
  const direct = requiresSession(bot, chat, sender)
  if (direct && (mtype === 'handoff' || mtype === 'question'))
    throw new HbError(`${to}: select a live session with --chat terminal:<id> (hc ls) or send to a worker`)
  const off = !local && (bot?.delivery === 'off' || direct)
  if (!local && bot && !Object.hasOwn(bot.chats, chat)) throw new HbError(`bot ${to} has no chat ${repr(chat)}`)
  let warning: string | undefined
  const status = mtype === 'status' && !original
  const implicitHome = !explicitChat && (!from_chat || from_chat === 'home')
  if (bot && chat === 'home' && ((status && (off || implicitHome)) ||
      (mtype === 'reply' && original && implicitHome))) {
    try {
      const report = quietReport(sender, to, body, original, workers, from_chat, off)
      if (report) return report
    } catch (e) {
      warning = 'worker report archive failed; falling back to owner: ' + errorText(e)
      console.error('deep: warning: ' + warning)
    }
  }
  const mid = new_id('m')
  const box = inbox_path(to)
  const body_file = join(dirname(box), 'messages', `${mid}.md`)
  const msg: Message = { id: mid, ts: now_iso(), t: Date.now() / 1000, from: sender, to, chat: is_bot ? chat : 'home', type: mtype, body_file, read: false }
  const origin = workers[sender]
  if (origin?.runId && origin.runId === process.env.HB_WORKER_RUN && process.env.HB_BOT === sender && origin.bot === to) {
    msg.workerRun = origin.runId
    if (mtype === 'status' && body.trimEnd().endsWith('\n[DEEP:COMPLETE]')) msg.readyToExit = true
  }
  if (off) Object.assign(msg, { read: true, pushed: false, archived: true })
  if (explicitChat && mtype === 'handoff') msg.explicit_chat = true
  if (warning) msg.warning = warning
  if (reply_to) msg.reply_to = reply_to
  if (from_chat) msg.from_chat = from_chat
  if (!is_bot) {
    if (workers[to].split && !workers[to].accepted) throw new HbError('worker handoff pending')
    if (!worker_info(to, workers[to])) throw new HbError(worker_stopped(to, workers[to]))
    if (workers[to].runtime === 'local') {
      Object.assign(msg, { pushed:false, waiting:'inbox' })
      storeMessage(box,msg,body)
      say(mid + ': queued in local worker inbox')
      return msg
    }
    // Persist intent first. A lost receipt is ambiguous and must not trigger a blind retry.
    Object.assign(msg, { sending: now_iso(), pushed: false, terminal: workers[to].terminal,
      processing: 'unverified' })
  }
  storeMessage(box,msg,body)
  if (!is_bot) {
    try {
      const terminal = workers[to].terminal
      if (!terminal) throw new HbError('worker has no terminal')
      hc(['send', terminal, push_text(msg, body)])
    } catch (err) {
      update_jsonl<Message>(box, m => m.id === mid ? { ...without(m, 'sending'), error: 'worker delivery failed' } : m)
      throw new HbError(`${mid}: check the worker before retrying: ${errorText(err)}`)
    }
    const receipt = { ...without(msg, 'sending'), read: true, pushed: true }
    try { update_jsonl<Message>(box, m => m.id === mid ? receipt : m) }
    catch { throw new HbError(`${mid}: terminal accepted the message but the receipt was not saved. Do not resend.`) }
    say(`${mid}: sent to worker ${to}`)
    return { ...receipt, worker: true }
  }
  if (off) {
    if (direct && workers[sender]?.bot === to && (!process.env.HB_BOT || process.env.HB_BOT === sender))
      recordReport(msg, to, sender, body)
    say(`${mid}: archived in ${to}/${chat} (${direct ? 'session only' : 'delivery off'}, no notification)`)
    return msg
  }
  if (local || runtime() === 'local') {
    say(mid + ': queued in local inbox')
    return {...msg,pushed:false,waiting:'inbox'}
  }
  const [, waiting] = flush_pending(to, chat)
  const receipt = read_jsonl<Message>(box).find(m => m.id === mid)
  msg.read = receipt?.read === true
  msg.pushed = receipt?.pushed === true
  if (receipt?.error) msg.error = receipt.error
  if (msg.pushed) {
    msg.processing = 'unverified'
    say(`${mid}: pushed to ${to}/${chat} (processing unverified)`)
  }
  else if (msg.error) say(`${mid}: failed: ${msg.error}`)
  else if (msg.read) say(`${mid}: read in ${to}/${chat} inbox, no push receipt`)
  else if (load_bot(to).delivery !== 'push') say(`${mid}: in ${to}/${chat} inbox`)
  else {
    msg.waiting = waiting || 'busy'
    msg.hint = wait_hint(waiting || 'busy', to, chat)
    say(`${mid}: waiting in ${to}/${chat} inbox: ${msg.hint}`)
  }
  return msg
}

export type Id = string | number

export function mark_read(bot_name: string, ids: ReadonlySet<Id>, timeout: number | null = null): void {
  update_jsonl<Message>(inbox_path(bot_name), m => ids.has(m.id) ? { ...without(m, 'sending'), read: true } : m, timeout ?? undefined)
}

export function without<T extends Row, K extends keyof T>(m: T, key: K): Omit<T, K> {
  const copy = { ...m }
  delete copy[key]
  return copy
}

export function box_owner(name: string): Bot | null {
  if (bot_names().includes(name)) return load_bot(name)
  if (Object.hasOwn(read_json(p('_workers.json'), {}), name)) return null
  throw new HbError(`no bot or worker ${repr(name)} (deep bot list, deep worker-list)`)
}

export function sender_chat(sender: string): string | null {
  return sender === process.env.HB_BOT ? process.env.HB_CHAT ?? null : null
}

// Explicit requests for help must reach the owner even from workers started before this policy.
const intervention = [
  /\[\s*(?:중단|차단|질문|결정\s*필요|승인\s*필요|복구\s*필요|blocked|help|decision|question|stuck|error)\s*\]/i,
  /(?:승인|결정|복구|재개|조치|도움|개입|권한|확인)\s*(?:을\s*|이\s*|가\s*)?(?:요청|필요|부탁|대기)/,
  /막혔|멈췄|중단 요청|복구 요청|중단됐|중단됨|중단했습니다|진행\s*불가/,
  /(?:막힘|막힌\s*것)(?![ \t]*[:：]?[ \t]*없(?:음|습니다|어|다)(?:$|[\s.,!]))/,
  /(?:알려|확인해|다시\s*시작해|풀어|재개해)\s*(?:주세요|줘|주십시오)/,
  /\b(?:blocked|stuck|needs? (?:help|approval|a decision))\b|[?？](?:\s|$)/i,
]

export function safePaths(...paths: string[]) {
  for (const path of paths) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new HbError('worker report path is a symlink')
  }
}

function logReport(owner: string, sender: string, body: string) {
  const mentioned = new Set(body.match(/\bk\d{10}-[a-f0-9]{6}\b/g))
  const linked = read_jsonl<{id:string; status:string; owner?:string|null; links?:string[]}>(p('_tasks.jsonl')).filter(t =>
    t.owner === owner && Array.isArray(t.links) && t.links.includes('worker:' + sender) &&
    (mentioned.size ? mentioned.has(t.id) : t.status !== 'done'))
  if (linked.length !== 1) return
  const id = linked[0].id
  if (typeof id !== 'string' || !/^k\d{10}-[a-f0-9]{6}$/.test(id)) throw new HbError('invalid linked task id')
  const log = p('_tasks', id, 'log.jsonl')
  safePaths(p('_tasks'), dirname(log), log, log + '.lock')
  const normalize = (s: string) => s.trim().replace(/^\[(?:작업\s*완료|완료\s*보고|진행\s*보고)\]\s*/, '').replaceAll('\r\n', '\n')
  const text = normalize(body)
  append_jsonl(log, { ts: now_iso(), by: sender, kind: 'comment', text: body, files: [] },
    row => row.kind === 'comment' && typeof row.text === 'string' && normalize(row.text) === text)
}

function recordReport(msg: Message, owner: string, sender: string, body: string) {
  try { logReport(owner, sender, body) }
  catch (e) {
    msg.warning = 'task comment failed; report preserved in ' + msg.to + ' inbox: ' + errorText(e)
    console.error('deep: warning: ' + msg.warning)
  }
}

function handoffProgress(original: Message, sender: string, owner: string, body: string) {
  if (original.type !== 'handoff' || original.from !== owner || original.to !== sender ||
      original.chat !== 'home' || (original.from_chat && original.from_chat !== 'home')) return false
  if (original.explicit_chat || !/^m\d{10}-[a-f0-9]{6}$/.test(original.id)) return false
  const replies = body.match(/\bk\d{10}-[a-f0-9]{6}\b/g)
  if (!replies) return true
  if (original.body_file !== p(sender, 'messages', original.id + '.md')) return false
  safePaths(p(sender), p(sender, 'messages'), original.body_file)
  const tickets = readBody(original).match(/\bk\d{10}-[a-f0-9]{6}\b/g)
  return !tickets || replies.every(id => tickets.includes(id))
}

function quietReport(sender: string, owner: string, body: string, original: Message | undefined, workers: Workers, fromChat: string | null, off: boolean): Message | undefined {
  if (!NAME_RE.test(sender) || !NAME_RE.test(owner) || sender === 'user') return
  if ((!off || original) && intervention.some(pattern => pattern.test(body))) return
  if (process.env.HB_BOT && process.env.HB_BOT !== sender) return
  const bots = bot_names()
  if (original) {
    if (!bots.includes(sender) || !handoffProgress(original, sender, owner, body)) return
  } else if (bots.includes(sender) || !Object.hasOwn(workers, sender) || workers[sender]?.bot !== owner) return
  const bot = load_bot(owner)
  const sink = bot.workerReportSink
  if (sink == null || !bot.chats?.home) return
  if (typeof sink !== 'string' || !NAME_RE.test(sink) || sink === owner || sink === sender || !bots.includes(sink))
    throw new HbError('invalid workerReportSink')
  const box = p(sink, 'inbox.jsonl')
  safePaths(p(sink), p(sink, 'bot.json'), p(sink, 'messages'), box, box + '.lock')
  const target = load_bot(sink)
  if (target.name !== sink || !target.chats?.home) throw new HbError('workerReportSink has no matching home')
  const id = new_id('m')
  const body_file = p(sink, 'messages', id + '.md')
  const msg: Message = { id, ts: now_iso(), t: Date.now() / 1000, from: sender, to: sink, redirected_from: owner,
    chat: 'home', type: original ? 'reply' : 'status', body_file, read: true, pushed: false }
  if (off) msg.archived = true
  if (original) msg.reply_to = original.id
  if (fromChat) msg.from_chat = fromChat
  storeMessage(box,msg,body)
  if (!original) recordReport(msg, owner, sender, body)
  say(id + ': archived in ' + sink + '/home without notification')
  return msg
}

export function unread(bot_name: string, chat: string | null = null): Message[] {
  return read_jsonl<Message>(inbox_path(bot_name)).filter(m => !m.read && (chat === null || m.chat === chat))
}

export function readBody(m: Message): string {
  if (typeof m.body_file !== 'string') throw new TypeError('expected a file path')
  if (typeof m.to!=='string' || !NAME_RE.test(m.to) || !/^m[a-zA-Z0-9-]+$/.test(m.id) ||
      ![p(m.to,'messages',m.id+'.md'),p('_workers',m.to,'messages',m.id+'.md')].includes(m.body_file))
    throw new HbError('unexpected message body path')
  const data = bytes(m.body_file)
  if (!data) throw new HbError('missing message body')
  if (!isUtf8(data)) throw new HbError('not UTF-8 text')
  return data.toString('utf8')
}

// Diagnostic text belongs in history views only. Never push it to a terminal.
export function message_body(m: Message): string {
  try {
    return readBody(m)
  } catch (e) {
    const file = m.body_file == null ? 'None' : repr(String(m.body_file))
    return `(deep: body file unreadable: ${file}: ${errorText(e)})`
  }
}

export function show_message(m: Message, full = true): string {
  let head = `[${m.id}] ${m.ts} ${m.from} -> ${m.to}/${m.chat} ${m.type}`
  if (m.reply_to) head += ` (reply to ${m.reply_to})`
  if (m.sending) head += " [delivery unverified, check before resending]"
  if (!full) return head + (m.read ? '' : ' *new*')
  return `${head}\n${message_body(m).trimEnd()}\n`
}

export function inbox_bots(): string[] {
  return inbox_bot_names()
}
