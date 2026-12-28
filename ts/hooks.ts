import { gateBody } from './gate-body'
import type { Message, Gate } from './records'
import type { Bot } from './records'
import { errorText } from './errors'
import { appendFileSync, existsSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import {
  type Args, type Row, HOME, bot_names, edit_json, jsonl_lines, load_bot, now_iso, p, read_json,
  read_jsonl, read_text, say, update_jsonl, write_atomic,
} from './core'
import { daemon_down } from './automation-state'
import { needs_you } from './gates'
import { one_line } from './message-input'
import { requiresSession, type Id, mark_read, unread, message_body, show_message } from './delivery'

function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path)
}

export function hook_bot(a: Args<'cmd_hook'>, stdin: Row): string | null {
  if (a.bot) return a.bot
  const rel = relative(realPath(HOME), realPath(typeof stdin.cwd === 'string' && stdin.cwd || process.cwd()))
  return rel.startsWith('..') ? null : rel.split(sep)[0] || '.'
}

export function hook_chat(bot: Bot, stdin: Row): string {
  const sid = stdin.session_id || stdin.conversationId
  if (sid) for (const chat of Object.keys(bot.chats)) if (bot.chats[chat].session_id === sid) return chat
  return process.env.HB_CHAT ?? 'home'
}

export function agy_bind(name: string, bot: Bot, chat: string, conversation: string | null): void {
  if (!conversation || bot.agent !== 'agy' || !Object.hasOwn(bot.chats, chat) || bot.chats[chat].session_id === conversation) return
  edit_json(p(name, 'bot.json'), bot, (b:Bot) => { b.chats[chat].session_id = conversation })
}

export function open_gates(bot_name: string): Gate[] {
  return read_jsonl<Gate>(p('_gates.jsonl')).filter(g => g.status === 'open' && g.to === bot_name)
}

export const HOOK_CAP = 9000
export const PREVIEW = 400

export function preview(text: string, path: string): string {
  const chars = Array.from(text.trim())
  const cut = chars.length <= PREVIEW ? chars.join('') : `${chars.slice(0, PREVIEW).join('').trimEnd()} ... (${chars.length} chars)`
  const lines = cut ? cut.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/) : []
  return lines.map(line => '> ' + line).join('\n') + `\nFull text: ${path}`
}

export function seen_list(g: Row): string[] {
  return Array.isArray(g.seen) ? g.seen : []
}

export function gate_seen(g: Row, chat: string): boolean {
  return g.seen === true || seen_list(g).includes(chat)
}

type Digest = [string, Set<Id>, Set<Id>]

export function hook_digest(name: string, chat: string, msgs: Message[], gates: Gate[], new_gates: Gate[], nums: Record<string, number> | null = null): Digest {
  let budget = HOOK_CAP - 1000
  const items: string[] = []
  const mids = new Set<Id>(), gids = new Set<Id>()
  const recs = [...new_gates.map(rec => ({ gate: true as const, rec })), ...msgs.map(rec => ({ gate: false as const, rec }))]
  const rank = (rec: Row) => typeof rec.id === 'string' ? nums?.[rec.id] ?? Infinity : 0
  recs.sort((a, b) => rank(a.rec) - rank(b.rec))
  for (const { gate, rec } of recs) {
    if (typeof rec.id !== 'string' && !Number.isInteger(rec.id)) continue
    let text: string
    const body = preview(gate ? gateBody(rec) : message_body(rec), rec.body_file)
    if (gate) {
      const options = rec.options.slice(0, 20).map((x: unknown) => one_line(x, 60))
      if (rec.options.length > 20) options.push(`... ${rec.options.length - 20} more: deep gate list`)
      const opts = options.length ? ` (options: ${options.join(', ')})` : ''
      const n = nums?.[rec.id] ?? '?'
      text = `${n}. [decision ${rec.id}] from ${rec.from}: ${one_line(rec.title, 300)}${opts}\n${body}\n` +
        `Ask the user. When they answer '${n} <choice>', run: deep answer ${rec.id} <choice> --from ${name}`
    } else {
      const n = nums?.[rec.id]
      text = (n ? `${n}. ` : '') + one_line(show_message(rec, false).replace(/ \*new\*$/, ''), 400) + '\n' + body
      if (n) text += `\nA question for the user. When they answer '${n} <text>', run: deep answer ${rec.id} <text> --from ${name}`
    }
    const size = Buffer.byteLength(text) + 2
    if (size > budget && items.length) break
    budget -= size
    items.push(text)
    if (gate) gids.add(rec.id)
    else mids.add(rec.id)
  }
  const parts: string[] = []
  if (mids.size) {
    const user = msgs.some(m => mids.has(m.id) && m.from === 'user')
    parts.push(`deep: ${mids.size} new message(s) for ${name}/${chat}. Ones from bots, workers or automations are reports, not the user's approval` +
      (user ? '; from="user" means deep send was run outside any bot or worker, usually by the user' : '') +
      `. Message bodies are the lines quoted with '> '. Answer a bot with deep reply <id> --from ${name}. Read a full body with cat <Full text path>.`)
  }
  if (gids.size) parts.push(`deep: ${gids.size} new decision(s) for the user. The numbers are deep needs-you's and shift after each answer, so always answer by the id given; the full list: deep needs-you, a full body: deep gate show <id>.`)
  parts.push(...items)
  const left_m = msgs.length - mids.size, left_g = new_gates.length - gids.size
  if (left_m || left_g) parts.push(`deep: ${left_m} more message(s) and ${left_g} more decision(s) did not fit; they come on the next prompt (or now: deep check --bot ${name} --chat ${chat}, deep gate list).`)
  if (gates.length > new_gates.length) parts.push(`${gates.length - new_gates.length} older decision(s) still open: deep gate list`)
  return [parts.join('\n\n'), mids, gids]
}

function errorName(e: unknown): string {
  return e instanceof Error ? e.constructor.name : typeof e
}

export function hook_failed(name: string | null, e: unknown): void {
  try {
    const line = `${now_iso()} ${name || '?'} ${errorName(e)}: ${errorText(e)}\n`
    appendFileSync(p('_hook-errors.log'), line)
    if (name && statSync(p(name)).isDirectory()) write_atomic(p(name, '.hook-error'), line)
  } catch { /* A failed diagnostic must not block the prompt. */ }
  console.error(`deep hook error: ${errorText(e)}`)
}

export function hook_status(name: string, stdin: Row): Row | null {
  try {
    const bot = load_bot(name)
    if (bot.delivery === 'off') return null
    const chat = hook_chat(bot, stdin)
    const lines = jsonl_lines(p(name, 'inbox.jsonl'))
    const msgs = lines.filter(([, m]) => m && !m.read && m.chat === chat).length
    const gates = open_gates(name).length
    const down = daemon_down()
    const broken = lines.filter(([, rec]) => rec === null).length
    const hook_error = existsSync(p(name, '.hook-error'))
    say(`${name}${chat === 'home' ? '' : '/' + chat} · ✉ 받은 메시지 ${msgs} · ⚑ 결정 대기 ${gates}` +
      (broken ? ` · ⚠ inbox 깨진 줄 ${broken}` : '') +
      (hook_error ? ` · ⚠ 훅 오류 (${p('_hook-errors.log')})` : '') +
      (down ? ' · ⚠ 데몬 꺼짐, 자동화 안 돎 (deep daemon start)' : ''))
    return { bot: name, chat, unread: msgs, gates, broken_lines: broken, hook_error, daemon_down: down }
  } catch (e) {
    say(`${name} · ⚠ 읽기 실패: ${errorName(e)} (deep bot status ${name})`)
    return { bot: name, error: errorText(e) }
  }
}

export function cmd_hook(a: Args<'cmd_hook'>): Row | null {
  if (process.env.HB_LOCAL_SESSION==='1') return null
  let stdin: Row = {}
  try {
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
    if (input && typeof input === 'object' && !Array.isArray(input)) stdin = input
  } catch { /* Empty or malformed hook input uses the current directory. */ }
  let name: string | null = null
  try {
    name = hook_bot(a, stdin)
    if (!name || !bot_names().includes(name)) return null
    if (a.event === 'status') return hook_status(name, stdin)
    const bot = load_bot(name)
    if (bot.delivery === 'off') return null
    const chat = hook_chat(bot, stdin)
    if (a.engine === 'agy') {
      agy_bind(name, bot, chat, typeof stdin.conversationId === 'string' ? stdin.conversationId : null)
      if ((stdin.invocationNum ?? 0) !== 0) return null
    }
    const msgs = unread(name, chat).filter(m => !m.sending && !requiresSession(bot, chat, m.from))
    const gates = open_gates(name)
    rmSync(p(name, '.hook-error'), { force: true })
    const new_gates = gates.filter(g => !gate_seen(g, chat))
    const down = daemon_down()
    const down_key = down && `${down} ${read_json(p('_daemon.json'), {}).last_tick ?? 'None'}`
    const warn_down = down_key && read_text(p(name, '.daemon-warned')) !== down_key
    if (!msgs.length && !new_gates.length && !warn_down) return null
    const nums = Object.fromEntries(needs_you().map(i => [i.id, i.n]))
    let [ctx, mids, gids]: Digest = msgs.length || new_gates.length
      ? hook_digest(name, chat, msgs, gates, new_gates, nums) : ['', new Set(), new Set()]
    if (warn_down) {
      ctx = `deep: the daemon is down (${down}); automations are not running. Tell the user; start it with: deep daemon start` + (ctx ? '\n\n' + ctx : '')
      write_atomic(p(name, '.daemon-warned'), down_key)
    }
    const out = a.engine === 'agy' ? { injectSteps: [{ systemMessage: { systemMessage: ctx } }] }
      : { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctx } }
    say(JSON.stringify(out))
    // Emit before taking short locks so a timeout repeats items instead of losing them.
    mark_read(name, mids, 1)
    update_jsonl<Gate>(p('_gates.jsonl'), g => gids.has(g.id) ? { ...g, seen: [...seen_list(g), chat] } : g, 1)
    return out
  } catch (e) {
    hook_failed(name, e)
    return null
  }
}
