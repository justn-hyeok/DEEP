import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'hb-board-'))
  const env = { HOME: home, HB_HOME: home, HB_RUNTIME: 'local', PATH: home }
  function run(...args: string[]) {
    const out = Bun.spawnSync([process.execPath, ...args], { env, cwd: import.meta.dir, timeout: 5000 })
    expect(out.exitCode, out.stderr.toString()).toBe(0)
    return JSON.parse(out.stdout.toString())
  }
  function read() {
    return run('-e', `
      import { boardData } from './board-data'
      Bun.spawn = Bun.spawnSync = () => { throw Error('unexpected subprocess') }
      console.log(JSON.stringify(boardData()))
    `)
  }
  const write = (name: string, data: unknown) => {
    mkdirSync(dirname(join(home, name)), { recursive: true })
    writeFileSync(join(home, name), Array.isArray(data)
    ? data.map(r => JSON.stringify(r) + '\n').join('') : JSON.stringify(data))
  }
  return { home, read, write, migrate: () => run('main.ts', '--json', 'storage', 'migrate'),
    [Symbol.dispose]() { rmSync(home, { recursive: true, force: true }) } }
}

test('empty board and stale heartbeat need no live daemon', () => {
  using f = fixture()
  expect(f.read()).toMatchObject({ storage: 'json', runtime: 'local', bots: [], tickets: [], gates: [], workers: [],
    automations: [], pending: 0, daemon: { state: 'down', lastTick: null } })
  const lastTick = '2000-01-01T00:00:00Z'
  f.write('_daemon.json', { pid: process.pid, last_tick: lastTick, tick: 20 })
  expect(f.read().daemon).toEqual({ state: 'stale', lastTick })
})

test('bots are listed without Herdr, with their open work and without private settings', () => {
  using f = fixture()
  const hidden = 'PRIVATE_MARKER'
  const task = { owner: 'writer', title: 'x', status: 'doing', note: '', deps: [] }
  f.write('writer/bot.json', { name: 'writer', displayName: 'Writer', agent: 'codex', model: 'm1', automationBot: true, workdir: hidden, chats: { home: { terminal: hidden } } })
  mkdirSync(join(f.home, 'odd'))
  writeFileSync(join(f.home, 'odd/bot.json'), '{')
  f.write('_tasks.jsonl', [{ ...task, id: 'a', worker_runs: { w: { runId: 'r', terminal: 't1', state: 'running' } } },
    { ...task, id: 'b', status: 'done' }, { ...task, id: 'c', status: 'todo', done_means: '알림 확인 완료' }])
  f.write('_workers.json', { w: { bot: 'writer', ticket: 'a', runId: 'r', terminal: 't1' } })
  const { bots } = f.read()
  expect(JSON.stringify(bots)).not.toContain(hidden)
  expect(bots.find((b: { name: string }) => b.name === 'writer')).toEqual(
    { name: 'writer', label: 'Writer', agent: 'codex', model: 'm1', open: 1, running: 1, broken: false })
  expect(bots.find((b: { name: string }) => b.name === 'odd')).toMatchObject({ broken: true })
})

test('JSON and SQLite show the same bounded public fields and current bindings', () => {
  using f = fixture()
  const hidden = 'PRIVATE_MARKER'
  const lastTick = new Date().toISOString()
  f.write('_daemon.json', { last_tick: lastTick, pid: 123, tick: 20 })
  const task = { owner: 'unit', title: 'Example', status: 'doing', note: hidden, deps: [] }
  const run = { runId: 'run1', terminal: hidden, state: 'running' }
  mkdirSync(join(f.home, 'news'))
  f.write('news/bot.json', { name: 'news', agent: 'codex', automationBot: true, chats: {} })
  f.write('_tasks.jsonl', [
    ...Array.from({ length: 32 }, (_, i) => ({ ...task, id: 'd' + i, status: 'done', updated: new Date(i * 1000).toISOString() })),
    { ...task, id: 'active', updated: lastTick, worker_runs: { worker: run, stale: run } },
    { ...task, id: 'notice', deps: ['active'], owner: 'news', done_means: '알림 확인 완료' },
  ])
  const binding = { bot: 'unit', ticket: 'active', runId: 'run1', terminal: hidden, repo: hidden }
  f.write('_workers.json', { worker: binding, stale: { ...binding, runId: 'run2' }, idle: { bot: 'unit' } })
  const gate = { from: hidden, to: 'user', title: 'Confirm', body_file: hidden, options: [hidden], seen: [] }
  f.write('_gates.jsonl', [{ ...gate, id: 'g1', status: 'open' }, { ...gate, id: 'g2', status: 'resolved' }])
  f.write('_automations.json', { job: { id: 'new', cmd: hidden, body: hidden }, idle: { enabled: false } })
  const row = { automation: 'job', started: lastTick, aid: 'new', log: hidden, error: hidden }
  f.write('_runs.jsonl', [{ ...row, id: 'r1', result: 'pending' }, { ...row, id: 'r2', result: 'ok' },
    { ...row, id: 'r3', aid: 'old', result: 'pending' }])
  const board = f.read()
  expect(JSON.stringify(board)).not.toContain(hidden)
  expect(board.daemon).toEqual({ state: 'running', lastTick })
  expect(board.tickets).toHaveLength(32)
  expect(board.tickets[1]).toMatchObject({ id: 'notice', notice: true, status: 'blocked' })
  expect(board.tickets[2].id).toBe('d31')
  expect(board.tickets.at(-1).id).toBe('d2')
  expect(board.workers).toEqual([{ name: 'worker', owner: 'unit', ticket: 'active', state: 'running' }])
  expect(board.gates).toEqual([{ id: 'g1', title: 'Confirm', to: 'user' }])
  expect(board.pending).toBe(2)
  expect(board.automations).toEqual([{ name: 'job', enabled: true, result: 'ok', at: lastTick },
    { name: 'idle', enabled: false, result: 'never', at: '' }])
  expect(f.migrate().data.mode).toBe('sqlite')
  expect(f.read()).toEqual({ ...board, storage: 'sqlite', at: expect.any(String) })
}, 15000)
