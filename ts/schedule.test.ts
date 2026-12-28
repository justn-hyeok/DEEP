import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HbError, type Row } from './core'
import { cron_slot, is_due, parse_schedule } from './schedule'

function due(schedule: string, time: string, au: Row = {}) {
  return is_due({ id:'a',name:'job',created:'2020-01-01T00:00:00+09:00',enabled:true,body:null,last_slot:null,chat:'home',to:null,on:null,timeout:30,schedule, cmd:'true', ...au }, new Date(time))
}

test('weekday cron in Seoul', () => {
  const c = '0 9 * * 1-5'
  expect(due(c, '2026-11-24T09:00+09:00')).toBe(true)
  expect(due(c, '2026-11-28T09:00+09:00')).toBe(false)
  expect(due(c, '2026-11-24T00:00Z')).toBe(true)
  expect(due(c, '2026-11-24T09:00Z')).toBe(false)
})

test('slot runs once and grace', () => {
  const t = '2026-11-24T09:30+09:00'
  expect(due('daily 09:00', t)).toBe(true)
  expect(due('daily 09:00', t, { last_slot: '2026-11-24T09:00:00+09:00' })).toBe(false)
  expect(due('daily 09:00', '2026-11-24T10:30+09:00')).toBe(false)
  expect(due('daily 09:00', t, { created: '2026-11-24T09:10:00+09:00' })).toBe(false)
})

test('presets', () => {
  const presets = ['hourly', 'weekdays 18:30', 'every 1m', 'every 60m', 'every 6h', 'every 24h']
  expect(presets.map(x => parse_schedule(x)[0])).toEqual([
    '0 * * * *', '30 18 * * 1-5', '*/1 * * * *', '0 * * * *', '0 */6 * * *', '0 0 * * *',
  ])
})

test('every any interval, names and @ forms', () => {
  const c = parse_schedule('every 45m')[1]
  expect(c).toEqual(['every', 45])
  expect(parse_schedule('every 90m')[1]).toEqual(['every', 90])
  expect(parse_schedule('every 5h')[1]).toEqual(['every', 300])
  const t = new Date('2026-11-24T09:00+09:00')
  const a = cron_slot(c, t, true), b = cron_slot(c, t, false)
  if (!a || !b) throw new Error('missing interval slot')
  expect(b.getTime() - a.getTime()).toBe(45 * 60_000)
  expect(a <= t && t < b).toBe(true)
  expect(parse_schedule('0 9 * * MON-FRI')[1][4]).toEqual(parse_schedule('0 9 * * 1-5')[1][4])
  expect(parse_schedule('0 0 1 jan *')[1][3]).toEqual(new Set([1]))
  expect(parse_schedule('@daily')[0]).toBe('0 0 * * *')
  expect(parse_schedule('Daily 09:00')[0]).toBe('0 9 * * *')
  for (const bad of ['every 0m', 'every 169h', '0 9 * * monday']) {
    expect(() => parse_schedule(bad)).toThrow(HbError)
  }
})

test('day fields OR and Sunday seven', () => {
  const c = parse_schedule('0 0 1 * 0')[1]
  const next = cron_slot(c, new Date('2026-11-24T00:00+09:00'), false)
  expect(next).toEqual(new Date('2026-11-29T00:00+09:00'))
  expect(parse_schedule('0 0 * * 7')[1][4]).toEqual(new Set([0]))
})

test('loop continues after failure', () => {
  const home = mkdtempSync(join(tmpdir(), 'hbt-schedule-'))
  try {
    // A malformed test clock fails every tick before any automation can run.
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { daemon_loop } from './automations'
      let ticks = 0
      const log = console.log
      console.log = (...args) => {
        log(...args)
        if (args.join(' ').includes('daemon error:') && ++ticks === 2) process.exit(0)
      }
      await daemon_loop(1)
    `], {
      cwd: import.meta.dir, timeout: 4000,
      env: { ...process.env, HB_HOME: home, HB_HC: join(import.meta.dir, '../tests/stub_hc.js'), HB_NOW: 'bad state' },
    })
    expect(child.exitCode, child.stderr.toString()).toBe(0)
    expect(child.stdout.toString().match(/daemon error:.*bad state/g)).toHaveLength(2)
    expect(JSON.parse(readFileSync(join(home, '_daemon.json'), 'utf8'))).toHaveProperty('last_tick')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
