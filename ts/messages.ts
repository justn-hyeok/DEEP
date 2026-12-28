import type { Run } from './records'
import type { Message } from './records'
import { errorText } from './errors'
import { appendFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  ledgerTransaction, runtime, type Args, type Row, REPAIRABLE, HbError, bot_names, jsonl_lines,
  load_bot, locked, new_id, now_iso, p, read_json, read_jsonl, repr, say, write_atomic,
} from './core'
import { sendToSession } from './bot-sessions'
import { RUNS, set_run } from './automation-state'
import { caller, check_sender, body_text } from './message-input'
import {
  push_text, inbox_path, all_messages, send_message, mark_read, safePaths, box_owner,
  sender_chat, unread, message_body, show_message, storeMessage, inboxPaths,
} from './delivery'

export {
  caller, check_sender, body_text, one_line,
} from './message-input'

export {
  hook_bot, hook_chat, agy_bind, open_gates, HOOK_CAP, PREVIEW, preview, seen_list, gate_seen,
  hook_digest, hook_failed, hook_status, cmd_hook,
} from './hooks'
export {
  hb_tag, HB_TAG_RE, push_text, inbox_path, all_messages, WAIT_HINTS, deliveryStatus,
  flush_pending, wait_hint, send_message, mark_read, without, box_owner, sender_chat, unread,
  readBody, message_body, show_message, inbox_bots,
} from './delivery'

export function cmd_send(a: Args<'cmd_send'>) {
  if (a.type === 'reply' && !a.reply_to) throw new HbError('--type reply needs --reply-to <id> (or use: deep reply <id>)')
  const sender = check_sender(a.sender || caller())
  if (a.explicit_chat && a.chat.startsWith('terminal:')) {
    if (runtime()==='local') throw new HbError('use --chat session:<uuid> in local mode')
    if (!['handoff', 'question'].includes(a.type) || a.reply_to) throw new HbError('direct sessions take handoff or question only')
    const terminal = a.chat.slice('terminal:'.length), body = body_text(a)
    const id = new_id('m'), box = p(a.to, 'inbox.jsonl'), body_file = p(a.to, 'messages', id + '.md')
    const msg: Message = { id, ts: now_iso(), t: Date.now() / 1000, from: sender, to: a.to, type: a.type,
      chat: a.chat, terminal, body_file, read: true, pushed: true }
    sendToSession(a.to, terminal, push_text(msg, body))
    try {
      safePaths(p(a.to), dirname(body_file), box, box + '.lock')
      storeMessage(box,msg,body)
    } catch (err) {
      msg.warning = 'sent, but recording failed; do not resend: ' + errorText(err)
      console.error('deep: warning: ' + msg.warning)
    }
    say(`${id}: sent to ${a.to}/${terminal} (processing unverified)`)
    return { ...msg, processing: 'unverified' }
  }
  return send_message(sender, a.to, a.type, body_text(a), a.chat, a.reply_to, sender_chat(sender), a.explicit_chat)
}

export function cmd_check(a: Args<'cmd_check'>): Row[] {
  const name = a.bot || caller()
  if (name === 'user') throw new HbError('the user has no inbox; pass --bot <bot>')
  const me = process.env.HB_BOT
  const bot = box_owner(name)
  if (bot && a.chat && !Object.hasOwn(bot.chats, a.chat)) throw new HbError(`bot ${name} has no chat ${repr(a.chat)}`)
  if (bot && me && me !== name) {
    const where = bot.delivery === 'inbox' ? "go to the user's chat" : `are ${name}'s to read`
    throw new HbError(`${name}'s unread messages ${where}; look without marking: deep inbox ${name} --full`)
  }
  if(process.env.HB_LOCAL_SESSION==='1') throw new HbError('use session inbox and session read to handle addressed mail')
  const msgs = unread(name, a.chat).filter(m=>!m.chat?.startsWith('session:'))
  if (runtime()!=='local' && bot?.delivery === 'push' && me !== name && msgs.length && !a.force)
    throw new HbError(`${name} is a push bot: its ${msgs.length} waiting message(s) are typed into its chat on deep bot up ${name}; marking them read here cancels that. Look without marking: deep inbox ${name} --unread --full, or add --force`)
  for (const m of msgs) say(show_message(m))
  if (msgs.length) mark_read(name, new Set(msgs.map(m => m.id)))
  if (!msgs.length) say('no new messages')
  return msgs.map(m => ({ ...m, read: true, body: message_body(m) }))
}

export function cmd_inbox(a: Args<'cmd_inbox'>): Row[] {
  return ledgerTransaction(()=>inboxSnapshot(a))
}
function inboxSnapshot(a:Args<'cmd_inbox'>) {
  const name = a.bot || caller()
  if (name === 'user') throw new HbError('the user has no inbox; deep inbox <bot>')
  box_owner(name)
  const msgs = read_jsonl<Message>(inbox_path(name)).filter(m =>
    (!process.env.HB_LOCAL_SESSION || (name===process.env.HB_BOT && m.chat===process.env.HB_CHAT)) &&
    !(a.unread && m.read)).slice(-a.limit)
  for (const m of msgs) say(show_message(m, Boolean(a.full)))
  return a.full ? msgs.map(m => ({ ...m, body: message_body(m) })) : msgs
}

export function cmd_reply(a: Args<'cmd_reply'>): Row {
  const me = check_sender(a.sender || caller())
  const orig = read_jsonl<Message>(inbox_path(me)).find(m => m.id === a.id)
  if (!orig) throw new HbError(`no message ${a.id} in ${me}'s inbox (pass --from <bot>)`)
  if(orig.chat?.startsWith('session:')) throw new HbError('use deep session reply with the addressed session ID')
  const to = orig.from
  if (to === 'user') {
    if (bot_names().includes(me) && load_bot(me).delivery === 'inbox') throw new HbError('that came from the user; answer in your chat')
    throw new HbError("that came from the user, who has no inbox: write the answer in your own chat (the user reads your terminal), or deep send --to <the user's bot> --body-file <file>")
  }
  if (to.startsWith('automation:')) return reply_to_automation(orig, body_text(a))
  let chat = orig.from_chat || 'home'
  if (!chat.startsWith('session:') && bot_names().includes(to) && !Object.hasOwn(load_bot(to).chats, chat)) chat = 'home'
  return send_message(me, to, 'reply', body_text(a), chat, a.id, sender_chat(me))
}

export function reply_to_automation(orig: Message, body: string): Row {
  const name = orig.from.slice('automation:'.length)
  const run = read_jsonl<Run>(p(RUNS)).find(r => r.message === orig.id)
  const path = p('_runs', `${run ? run.id : orig.id}.reply.md`)
  mkdirSync(dirname(path), { recursive: true })
  write_atomic(path, body)
  if (run) set_run(run.id, { reply: path, replied: now_iso() })
  say(`reply kept with automation ${name}${run ? ` run ${run.id}` : ''}: ${path} (deep automations show ${name})`)
  return { automation: name, run: run?.id ?? null, reply: path, reply_to: orig.id }
}

export function cmd_thread(a: Args<'cmd_thread'>): Row[] {
  const msgs = all_messages()
  if (!msgs[a.id]) throw new HbError(`no message ${a.id}`)
  function chain(m: Message) {
    const ids = new Set([m.id])
    while (m.reply_to != null && msgs[m.reply_to] && !ids.has(m.reply_to)) {
      ids.add(m.reply_to)
      m = msgs[m.reply_to]
    }
    return { root: m.id, depth: ids.size }
  }
  const { root } = chain(msgs[a.id])
  const out = Object.values(msgs).map(m => ({ m, ...chain(m) })).filter(x => x.root === root)
  out.sort((a, b) => a.m.ts !== b.m.ts ? (a.m.ts < b.m.ts ? -1 : 1) : a.depth - b.depth || (a.m.id < b.m.id ? -1 : 1))
  for (const { m } of out) say(show_message(m))
  return out.map(({ m }) => ({ ...m, body: message_body(m) }))
}

export function cmd_repair(_a: Args<'cmd_repair'>): Row[] {
  const paths = [p('_gates.jsonl'), p('_tasks.jsonl'), p('_runs.jsonl'), ...inboxPaths()]
  const out: Row[] = []
  for (const name of REPAIRABLE) {
    const path = p(name)
    const moved = locked(path, () => {
      try {
        read_json<unknown>(path, null)
        return false
      } catch (e) {
        if (!(e instanceof HbError) || !e.message.startsWith(`broken ${path}:`)) throw e
        renameSync(path, path + '.broken')
        return true
      }
    })
    if (!moved) continue
    say(`${path}: broken, moved to ${path}.broken (start again: deep automations add ...)`)
    out.push({ file: path, moved: 'file', to: path + '.broken' })
  }
  for (const path of paths) {
    if (!existsSync(path)) continue
    const moved = locked(path, () => {
      const lines = jsonl_lines(path)
      if (!lines.some(([, rec]) => rec === null)) return 0
      const good: Buffer[] = [], bad: Buffer[] = []
      for (const [raw, rec] of lines) {
        const line = raw.at(-1) === 10 ? raw : Buffer.concat([raw, Buffer.from('\n')])
        ;(rec === null ? bad : good).push(line)
      }
      appendFileSync(path + '.broken', Buffer.concat(bad))
      write_atomic(path, Buffer.concat(good))
      return bad.length
    })
    if (!moved) continue
    say(`${path}: moved ${moved} broken line(s) to ${path}.broken`)
    out.push({ file: path, moved, to: path + '.broken' })
  }
  if (!out.length) say('no broken lines')
  return out
}
