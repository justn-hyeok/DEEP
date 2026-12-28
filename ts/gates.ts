import { gateBody } from './gate-body'
import type { Message, Gate } from './records'
import { body_text, caller, check_sender, one_line } from './message-input'
import {
  type Args, type Row, HbError, MAX_TITLE, append_jsonl, bot_names, find_id, load_bot, locked,
  ledgerTransaction, new_id, now_iso, p, plain, read_json, read_jsonl, say, update_jsonl,
  write_gate_body,
} from './core'
import {
  all_messages, deliveryStatus, inbox_bots, inbox_path, mark_read,
  message_body, send_message,
} from './delivery'
import { task_log, task_changes, task_ids } from './task-history'

export function cmd_gate_create(a: Args<'cmd_gate_create'>) {
  const title = plain(a.title.trim(), '--title')
  const sender = check_sender(a.sender || caller())
  const length = [...title].length
  if (!length) throw new HbError('--title is empty')
  if (length > MAX_TITLE) throw new HbError(`--title is ${length} chars; keep it under ${MAX_TITLE} (details go in --body-file)`)
  const options: string[] = (a.option ?? []).map((o: string) => plain(o.trim(), '--option'))
  if (options.some(o => [...o].length > MAX_TITLE)) throw new HbError(`an --option is longer than ${MAX_TITLE} chars`)
  if (options.includes('')) throw new HbError('--option is empty')
  const duplicates = new Set(options.filter((o, i) => options.indexOf(o) !== i))
  if (duplicates.size) throw new HbError('--option given twice: ' + [...duplicates].sort().join(', '))
  const ask = inbox_bots()
  if (a.to && !ask.includes(a.to)) {
    load_bot(a.to)
    throw new HbError(`--to ${a.to}: a push bot does not hold decisions; --to takes the bot that talks to the user (inbox: ${ask.join(', ') || 'none'}), or leave it out for the user`)
  }
  const to = a.to || ask[0] || 'user'
  const rec = a.recommended
  if (rec != null && (rec < 1 || rec > options.length)) {
    throw new HbError(options.length ? `--recommended ${rec}: give the number of one of the ${options.length} --option(s), from 1` : '--recommended needs --option')
  }
  const tid = a.task && find_id(task_ids(), a.task, `--task: no task ${a.task} (deep task list --all)`)
  const body = a.body_file || a.body != null ? body_text(a) : ''
  const id = new_id('g')
  const body_file = write_gate_body(id, body)
  const g: Gate = { id, ts: now_iso(), t: Date.now() / 1000, from: sender, to, title, body_file, options,
    status: 'open', seen: [], ...(tid ? { task: tid } : {}), ...(rec ? { recommended: rec } : {}) }
  ledgerTransaction(() => {
    append_jsonl(p('_gates.jsonl'), g)
    if (tid) task_log(tid, { kind: 'gate', gate: id, title, status: 'open' }, sender)
  })
  say(`${id}: open, for ${to}`)
  return g
}

export function marked_options(g: {options:string[]; recommended?:number|null}): string[] {
  return g.options.map((o: string, i: number) => o + (g.recommended === i + 1 ? ' (recommended)' : ''))
}

export function gate_line(g: Gate) {
  const extra = g.status === 'resolved' ? ` -> ${g.choice ?? 'None'}` : ''
  const opts = g.options.length ? ` options: ${marked_options(g).join(', ')}` : ''
  return `[${g.id}] ${g.status}${extra} ${g.from} -> ${g.to}: ${g.title}${opts}`
}

export function cmd_gate_list(a: Args<'cmd_gate_list'>) {
  const gates = read_jsonl<Gate>(p('_gates.jsonl')).filter(g => a.all || g.status === 'open')
  for (const g of gates) say(gate_line(g))
  if (!gates.length) say(a.all ? 'no decisions' : 'no open decisions')
  return gates
}

export function gate_id(ident: string, missing: string) {
  return find_id(read_jsonl<Gate>(p('_gates.jsonl')).map(g => g.id), ident, missing)
}

export function cmd_gate_show(a: Args<'cmd_gate_show'>) {
  const missing = `no gate ${a.id} (deep gate list --all)`
  const gid = gate_id(a.id, missing)
  const g = read_jsonl<Gate>(p('_gates.jsonl')).find(g => g.id === gid)
  if (!g) throw new HbError(missing)
  const body = gateBody(g)
  say(gate_line(g))
  if (g.resolved_at) say(`${g.status} ${g.resolved_at} by ${g.resolved_by ?? 'None'}` + (g.note ? `: ${g.note}` : ''))
  if (body.trim()) say(body.trimEnd())
  return { ...g, body }
}

// Only a single explicit reference is a gate wait. A note may describe unrelated work too.
export function waiting_gate(t: Row, gates: Gate[]) {
  return gates.find(g => g.task === t.id && [g.id, 'gate:' + g.id, '사용자 결정 ' + g.id].includes(typeof t.waiting_on === 'string' ? t.waiting_on : ''))
}

function release_gate_wait(tid: string, resolver: string) {
  locked(p('_gates.jsonl'), () => {
    const gates = read_jsonl<Gate>(p('_gates.jsonl')).filter(g => g.task === tid)
    if (gates.some(g => g.status === 'open')) return
    const hit: [Row, Row][] = []
    update_jsonl(p('_tasks.jsonl'), t => {
      if (t.id !== tid || t.status !== 'waiting' || waiting_gate(t, gates)?.status !== 'resolved') return t
      const next = { ...t, status: 'todo', waiting_on: null, updated: now_iso() }
      hit.push([t, next])
      return next
    })
    if (hit[0]) task_changes(tid, ...hit[0], resolver)
  })
}

function recordDecision(ident: string, choice: string | null, note: string | null, resolver: string, status: 'resolved' | 'cancelled'): Gate {
  const gid = gate_id(ident, `no open gate ${ident}`)
  if (choice != null) plain(choice, 'the choice')
  if (note) plain(note, '--note', false)
  const found: { gate?: Gate, status?: string } = {}
  update_jsonl<Gate>(p('_gates.jsonl'), g => {
    if (g.id !== gid) return g
    if (g.status !== 'open') {
      found.status = g.status
      return g
    }
    if (resolver !== 'user' && resolver !== g.to && !(status === 'cancelled' && resolver === g.from)) {
      if (resolver === g.from) throw new HbError(`${resolver} asked this; the user decides it (withdraw it: deep gate cancel ${gid})`)
      throw new HbError(`${resolver} cannot ${status === 'resolved' ? 'decide' : 'cancel'} gate ${gid}: only the user`
        + (g.to !== 'user' ? `, ${g.to}` : '') + (status === 'cancelled' ? ` or the asker ${g.from}` : ''))
    }
    if (status === 'resolved' && g.options.length && (choice === null || !g.options.includes(choice))) {
      throw new HbError(`--choice must be one of: ${g.options.join(', ')}`)
    }
    found.gate = { ...g, status, choice, note: note ?? null, resolved_by: resolver, resolved_at: now_iso() }
    return found.gate
  })
  const g = found.gate
  if (!g) throw new HbError(`gate ${gid} is already ${found.status}`)
  if (g.task) task_log(g.task, { kind: 'gate', gate: gid, title: g.title, status, choice, note: note ?? null }, resolver)
  if (g.task && status === 'resolved') release_gate_wait(g.task, resolver)
  return g
}

export function close_gate(ident: string, choice: string | null, note: string | null, resolver: string, status: 'resolved' | 'cancelled' = 'resolved'): Row {
  const g = ledgerTransaction(() => recordDecision(ident, choice, note, resolver, status))
  const gid = g.id
  // Notify only after commit. A failed delivery cannot roll back the decision.
  say(choice != null ? `${gid}: resolved -> ${choice}` : `${gid}: cancelled`)
  if (g.from !== resolver && g.from !== 'user' && (bot_names().includes(g.from) || Object.hasOwn(read_json(p('_workers.json'), {}), g.from))) {
    const what = choice != null ? `resolved by ${resolver}: ${choice}` : `cancelled by ${resolver}, no decision`
    const text = `Gate ${gid} (${g.title}) ${what}\n` + (note ? `Note: ${note}\n` : '')
    const notice: Row = {}
    try {
      const reply = send_message(resolver, g.from, 'reply', text)
      notice.reply = reply.id
      notice.reply_delivery = deliveryStatus(reply)
      if (reply.pushed) notice.reply_processing = 'unverified'
    } catch (e) {
      if (!(e instanceof HbError)) throw e
      notice.reply_error = e.message
      console.error(`deep: warning: ${gid} ${status}, but the reply to ${g.from} failed: ${e.message}`)
    }
    update_jsonl<Gate>(p('_gates.jsonl'), r => r.id === gid ? { ...r, ...notice } : r)
    Object.assign(g, notice)
  }
  return g
}

export function cmd_gate_resolve(a: Args<'cmd_gate_resolve'>) {
  return close_gate(a.id, a.choice, a.note, check_sender(a.sender || caller()))
}

export function cmd_gate_cancel(a: Args<'cmd_gate_cancel'>) {
  return close_gate(a.id, null, a.note, check_sender(a.sender || caller()), 'cancelled')
}

export function age_text(sec: number) {
  if (sec >= 86400) return `${Math.floor(sec / 86400)}d`
  if (sec >= 3600) return `${Math.floor(sec / 3600)}h`
  if (sec >= 60) return `${Math.floor(sec / 60)}m`
  return `${sec}s`
}

export function written_at(rec: Gate | Message): number {
  if (typeof rec.t === 'number') return rec.t
  return typeof rec.ts === 'string' ? Date.parse(rec.ts) / 1000 || 0 : 0
}

export function needs_you() {
  const ask = new Set(inbox_bots())
  const senders = new Set([...bot_names(), ...Object.keys(read_json(p('_workers.json'), {}))])
  const messages: Message[] = Object.values(all_messages())
  const replied = new Set(messages.map(m => m.reply_to))
  const records: (['gate', Gate] | ['question', Message])[] = []
  for (const g of read_jsonl<Gate>(p('_gates.jsonl'))) if (g.status === 'open') records.push(['gate', g])
  for (const m of messages) {
    if (!m.chat?.startsWith('session:') && m.type === 'question' && ask.has(m.to) && senders.has(m.from) && !replied.has(m.id) && !m.dismissed) {
      records.push(['question', m])
    }
  }
  records.sort((a, b) => written_at(a[1]) - written_at(b[1]))
  const now = Date.now() / 1000
  return records.map(([kind, r], i) => {
    const w = written_at(r)
    const sec = w ? Math.max(0, Math.floor(now - w)) : null
    const gate = kind === 'gate'
    return { n: i + 1, kind, id: r.id, ts: r.ts, from: r.from, to: r.to,
      title: gate ? r.title : one_line(message_body(r), 120), options: gate ? r.options : [],
      task: gate ? r.task ?? null : null, recommended: gate ? r.recommended ?? null : null,
      age_seconds: sec, age: sec == null ? null : age_text(sec) }
  })
}

export function cmd_needs_you(_a: Args<'cmd_needs_you'>) {
  const items = needs_you()
  for (const i of items) {
    const opts = i.options.length ? ` [${marked_options(i).join(' | ')}]` : ''
    say(`${i.n}. (${i.kind}, ${i.age ?? 'None'}) ${i.from}: ${one_line(i.title, 200)}${opts}  ${i.id}`)
  }
  say(items.length ? 'answer: deep answer <id> <choice or text>; drop one: deep dismiss <id> (numbers shift after each answer)' : 'nothing needs you')
  return items
}

export function needs_you_item(ident: string, me: string) {
  const items = needs_you()
  const item = items.find(i => ident === String(i.n) || ident === i.id)
  if (item) {
    if (item.kind === 'question' && me !== 'user' && me !== item.to) {
      throw new HbError(`${me} cannot settle question ${item.id}: only the user or ${item.to}`)
    }
    return item
  }
  if (!/^\d+$/.test(ident)) {
    const gate = read_jsonl<Gate>(p('_gates.jsonl')).find(g => g.id === ident)
    if (gate) throw new HbError(`gate ${ident} is already ${gate.status} (deep gate show ${ident})`)
    const m = all_messages()[ident]
    if (m?.type === 'question') throw new HbError(`question ${ident} is already ${m.dismissed ? 'dismissed' : 'answered'}`)
  }
  throw new HbError(`no item ${ident} in deep needs-you (${items.length} open)`)
}

export function cmd_answer(a: Args<'cmd_answer'>) {
  const me = check_sender(a.sender || caller())
  const item = needs_you_item(a.item, me)
  const text = plain(a.answer.join(' ').trim(), 'the answer', false)
  if (!text) throw new HbError('the answer is empty')
  if (item.kind === 'gate') return { kind: 'gate', ...close_gate(item.id, text, a.note, me) }
  const msg = send_message(me === 'user' ? item.to : me, item.from, 'reply', text + '\n', 'home', item.id)
  mark_read(item.to, new Set([item.id]))
  return { kind: 'question', ...msg }
}

export function cmd_dismiss(a: Args<'cmd_dismiss'>) {
  const me = check_sender(a.sender || caller())
  const item = needs_you_item(a.item, me)
  if (item.kind === 'gate') {
    if (me !== 'user' && me !== item.to) {
      throw new HbError(`${me} cannot dismiss gate ${item.id}: only the user` + (item.to !== 'user' ? ` or ${item.to}` : ''))
    }
    return { kind: 'gate', ...close_gate(item.id, null, a.note, me, 'cancelled') }
  }
  if (a.note) plain(a.note, '--note', false)
  update_jsonl(inbox_path(item.to), m => m.id === item.id ? { ...m, read: true, dismissed: now_iso(), dismissed_by: me } : m)
  say(`${item.id}: dismissed`)
  const out: Row = { kind: 'question', id: item.id, dismissed: true }
  const text = `Question ${item.id} was dismissed by ${me}: no answer is coming.\n` + (a.note ? `Note: ${a.note}\n` : '')
  try {
    out.reply = send_message(me === 'user' ? item.to : me, item.from, 'reply', text, 'home', item.id).id
  } catch (e) {
    if (!(e instanceof HbError)) throw e
    out.reply_error = e.message
    console.error(`deep: warning: ${item.id} dismissed, but the notice to ${item.from} failed: ${e.message}`)
  }
  return out
}
