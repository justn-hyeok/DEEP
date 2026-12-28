import type { Automation } from './records'
import { HbError, repr } from './core'

const MINUTE = 60_000
const KST = 9 * 60 * MINUTE
const EVERY_EPOCH = Date.UTC(2026, 0, 1) - KST

function parse_iso(s: string, assumeKst = false): Date {
  const m = /^(\d{4}-\d\d-\d\d)(?:[Tt ]([01]\d|2[0-3])(?::?(\d\d)(?::?(\d\d))?)?([.,]\d+)?(Z|[+-]\d\d(?::?\d\d)?)?)?$/.exec(s)
  if (!m) throw new HbError(`Invalid isoformat string: ${repr(s)}`)
  const [, day, h = '00', min = '00', sec = '00', fraction = '', zone] = m
  const offset = zone?.length === 3 ? `${zone}:00` : zone ?? '+09:00'
  const t = new Date(`${day}T${h}:${min}:${sec}${fraction.replace(',', '.')}${offset}`)
  if (!Number.isFinite(t.getTime()) || new Date(day).toISOString().slice(0, 10) !== day) {
    throw new HbError(`Invalid isoformat string: ${repr(s)}`)
  }
  if (!zone && !assumeKst) throw new HbError("can't compare offset-naive and offset-aware datetimes")
  return t
}

export function now_kst(): Date {
  const s = process.env.HB_NOW
  return s ? parse_iso(s, true) : new Date()
}

export function iso_kst(date: Date): string {
  const local = new Date(date.getTime() + KST).toISOString()
  return local.replace(/\.000Z$/, '+09:00').replace(/Z$/, '000+09:00')
}

const CRON_NAMES = new Map<string, number>([
  ['sun', 0], ['mon', 1], ['tue', 2], ['wed', 3], ['thu', 4], ['fri', 5], ['sat', 6],
  ['jan', 1], ['feb', 2], ['mar', 3], ['apr', 4], ['may', 5], ['jun', 6],
  ['jul', 7], ['aug', 8], ['sep', 9], ['oct', 10], ['nov', 11], ['dec', 12],
])
const CRON_AT = new Map([
  ['@yearly', '0 0 1 1 *'], ['@annually', '0 0 1 1 *'], ['@monthly', '0 0 1 * *'],
  ['@weekly', '0 0 * * 0'], ['@daily', '0 0 * * *'], ['@midnight', '0 0 * * *'], ['@hourly', '0 * * * *'],
])

type Schedule = ['every', number] | [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>, boolean, boolean]

export function cron_field(f: string, lo: number, hi: number): Set<number> {
  const out = new Set<number>()
  const field = f.replace(/[a-z]{3}/g, name => String(CRON_NAMES.get(name) ?? name))
  for (const part of field.split(',')) {
    const m = /^(?:\*|(\+?\d+)(?:-(\+?\d+))?)(?:\/(\+?\d+))?$/.exec(part)
    if (!m) throw new RangeError(part)
    const a = Number(m[1] ?? lo)
    const b = Number(m[2] ?? (m[3] || !m[1] ? hi : a))
    const step = Number(m[3] ?? 1)
    if (a < lo || a > b || b > hi || step < 1) throw new RangeError(part)
    for (let n = a; n <= b; n += step) out.add(n)
  }
  return out
}

export function parse_at(s: string): Date {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s)
  if (!m) throw new HbError('schedule time like 09:00 (00:00-23:59)')
  return new Date(EVERY_EPOCH + (Number(m[1]) * 60 + Number(m[2])) * MINUTE)
}

export function parse_schedule(input: string | null | undefined): [string, Schedule] {
  let s = (input || '').trim().replace(/\s+/g, ' ').toLowerCase()
  s = CRON_AT.get(s) ?? s
  const daily = /^(daily|weekdays) (\S+)$/.exec(s)
  if (daily) {
    const time = new Date(parse_at(daily[2]).getTime() + KST)
    s = `${time.getUTCMinutes()} ${time.getUTCHours()} * * ${daily[1] === 'daily' ? '*' : '1-5'}`
  } else if (s === 'hourly') {
    s = '0 * * * *'
  } else if (s.startsWith('every')) {
    const m = /^every (\d+)([mh])$/.exec(s)
    const n = Number(m?.[1])
    const unit = m?.[2]
    const minutes = n * (unit === 'h' ? 60 : 1)
    if (!n || minutes > 7 * 24 * 60) throw new HbError('every Nm or Nh, from 1m up to 168h (every 15m, every 45m, every 2h)')
    if (unit === 'm' && 60 % n === 0) s = n < 60 ? `*/${n} * * * *` : '0 * * * *'
    else if (unit === 'h' && 24 % n === 0) s = n < 24 ? `0 */${n} * * *` : '0 0 * * *'
    else return [`every ${n}${unit}`, ['every', minutes]]
  }
  const f = s.split(' ')
  try {
    if (f.length !== 5) throw new RangeError(s)
    const dows = new Set([...cron_field(f[4], 0, 7)].map(d => d % 7))
    return [s, [cron_field(f[0], 0, 59), cron_field(f[1], 0, 23), cron_field(f[2], 1, 31),
      cron_field(f[3], 1, 12), dows, f[2].startsWith('*'), f[4].startsWith('*')]]
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
    throw new HbError(`schedule ${repr(s)}: use hourly, daily HH:MM, weekdays HH:MM, every 15m / 2h, ` +
      "@daily, or 5-field cron like '0 9 * * 1-5' or '0 9 * * mon-fri' (Asia/Seoul time)")
  }
}

export function cron_slot(c: Schedule, now: Date, back: boolean): Date | null {
  const t = now.getTime()
  if (c.length === 2) {
    const step = c[1] * MINUTE
    const k = Math.floor((t - EVERY_EPOCH) / step)
    return new Date(EVERY_EPOCH + (back ? k : k + 1) * step)
  }
  const [mins, hours, doms, months, dows, dom_any, dow_any] = c
  const order = (a: number, b: number) => back ? b - a : a - b
  const hh = [...hours].sort(order)
  const mm = [...mins].sort(order)
  // Read Seoul calendar fields via UTC so the host's time zone never enters the search.
  const day = new Date(t + KST)
  day.setUTCHours(0, 0, 0, 0)
  for (let i = 0; i < 1462; i++, day.setUTCDate(day.getUTCDate() + (back ? -1 : 1))) {
    if (!months.has(day.getUTCMonth() + 1)) continue
    const dom = doms.has(day.getUTCDate()), dow = dows.has(day.getUTCDay())
    if (!(dom_any || dow_any ? dom && dow : dom || dow)) continue
    for (const h of hh) {
      for (const m of mm) {
        const slot = day.getTime() - KST + (h * 60 + m) * MINUTE
        if (back ? slot <= t : slot > t) return new Date(slot)
      }
    }
  }
  return null
}

export function due_slot(au: Automation, now: Date): [Date | null, boolean] {
  if (!au.to && !au.cmd) throw new HbError('broken entry: no --to or --cmd')
  if (!au.schedule) throw new HbError('broken entry: no schedule')
  const slot = cron_slot(parse_schedule(au.schedule)[1], now, true)
  if (!slot || (au.last_slot && parse_iso(au.last_slot) >= slot) || (au.created && slot < parse_iso(au.created))) {
    return [null, false]
  }
  return [slot, now.getTime() - slot.getTime() > 60 * MINUTE]
}

export function is_due(au: Automation, now: Date): boolean {
  const [slot, missed] = due_slot(au, now)
  return slot !== null && !missed
}
