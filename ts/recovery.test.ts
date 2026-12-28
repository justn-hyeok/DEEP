import { expect, test } from 'bun:test'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'hb-recovery-'))
  const path = (...parts: string[]) => join(home, ...parts)
  function hb(...args: string[]) {
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, 'main.ts'), ...args, '--json'],
      { env: { ...process.env, HOME: home, HB_HOME: home, HB_BOT: '', HB_CHAT: '' } })
    const out = JSON.parse(r.stdout.toString())
    if (!out.ok) throw Error(out.error)
    return out.data
  }
  return { path, hb, [Symbol.dispose]() { rmSync(home, { recursive: true, force: true }) } }
}

test('new gates have independent private copies, restore requires a missing body and exact id', () => {
  using f = fixture()
  mkdirSync(f.path('asker'))
  writeFileSync(f.path('asker', 'bot.json'), JSON.stringify({ name: 'asker', delivery: 'off' }))
  const body = '예시\nsecond line'
  const gate = f.hb('gate', 'create', '--from', 'asker', '--title', 'Test', '--body', body)
  const copy = f.path('_gate_backups', gate.id + '.json')
  const original = readFileSync(gate.body_file)
  const saved = readFileSync(copy)
  expect(statSync(copy).mode & 0o077).toBe(0)
  writeFileSync(gate.body_file, 'edited')
  expect(f.hb('recovery', '--backup').gates[0].status).toBe('conflict')
  expect(readFileSync(copy)).toEqual(saved)
  expect(() => f.hb('recovery', '--restore', gate.id)).toThrow()
  expect(readFileSync(gate.body_file, 'utf8')).toBe('edited')
  unlinkSync(gate.body_file)
  expect(() => f.hb('recovery', '--restore', gate.id.slice(0, -1))).toThrow()
  expect(f.hb('recovery').gates[0].status).toBe('recoverable')
  expect(existsSync(gate.body_file)).toBe(false)
  expect(f.hb('recovery', '--restore', gate.id).gates[0].status).toBe('restored')
  expect(readFileSync(gate.body_file)).toEqual(original)
  unlinkSync(gate.body_file)
  writeFileSync(copy, JSON.stringify({ ...JSON.parse(saved.toString()), body: '' }) + '\n')
  expect(() => f.hb('recovery', '--restore', gate.id)).toThrow()
  expect(existsSync(gate.body_file)).toBe(false)
})

test('audit leaves legacy data untouched, skips unlogged deliveries and refuses symlinks', () => {
  using f = fixture()
  mkdirSync(f.path('_gates'))
  const gates = ['g1', 'g2'].map(id => ({ id, from: 'user', to: 'user', title: 'old', status: 'resolved',
    body_file: f.path('_gates', id + '.md'), options: [], seen: [] }))
  const ledger = gates.map(g => JSON.stringify(g)).join('\n') + '\n'
  writeFileSync(f.path('_gates.jsonl'), ledger)
  writeFileSync(gates[0].body_file, '')
  symlinkSync(gates[0].body_file, gates[1].body_file)
  const run = { automation: 'example', started: 'now', result: 'done' }
  writeFileSync(f.path('_runs.jsonl'), JSON.stringify({ ...run, id: 'r1', log: f.path('_runs', 'r1.log') }) +
    '\n' + JSON.stringify({ ...run, id: 'r2' }) + '\n')
  expect(f.hb('recovery')).toMatchObject({ missing_logs: ['r1'], invalid_logs: [], broken_lines: 0,
    gates: [{ id: 'g1', status: 'unprotected' }, { id: 'g2', status: 'unsafe_or_unreadable' }] })
  expect(existsSync(f.path('_gate_backups'))).toBe(false)
  expect(() => f.hb('recovery', '--backup', '--restore', 'g1')).toThrow()
  expect(f.hb('recovery', '--backup').gates[0].status).toBe('backed_up')
  expect(f.hb('recovery', '--backup').gates[0].status).toBe('protected')
  expect(existsSync(f.path('_gate_backups', 'g2.json'))).toBe(false)
  expect(readFileSync(f.path('_gates.jsonl'), 'utf8')).toBe(ledger)
})

test('gate show and task show read the decision body only from its own regular file', () => {
  using f = fixture()
  mkdirSync(f.path('asker'))
  writeFileSync(f.path('asker', 'bot.json'), JSON.stringify({name:'asker',delivery:'off'}))
  const task = f.hb('task', 'add', 'Test')
  const gate = f.hb('gate', 'create', '--from', 'asker', '--task', task.id,
    '--title', 'Review', '--body', 'decision details')
  const show = () => f.hb('gate', 'show', gate.id).body
  expect(show()).toBe('decision details')
  expect(f.hb('task', 'show', task.id).questions[0].body).toBe('decision details')
  unlinkSync(gate.body_file)
  writeFileSync(f.path('other'), 'unrelated details')
  symlinkSync(f.path('other'), gate.body_file)
  expect(show()).not.toContain('unrelated details')
})
