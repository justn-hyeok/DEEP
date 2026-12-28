import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture(delivery: string, status = 'idle') {
  const dir = mkdtempSync(join(tmpdir(), 'hb-delivery-')), home = join(dir, 'bots')
  const app = join(dir, 'herdr-app')
  writeFileSync(app, '#!/bin/sh\nexec "$HB_HC" --as-herdr-app "$@"\n', { mode: 0o700 })
  const env = { ...process.env, HB_HOME: home, HB_STUB_STATUS: status, HB_STUB_DIR: dir, HB_HC: join(import.meta.dir, '../tests/stub_hc.js'),
    HB_BOT: '', HB_CHAT: '', HB_HERDR_APP: app, HB_CLAUDE_JSON: join(dir, 'claude.json'),
    HB_CLAUDE_PROJECTS: join(dir, 'projects'), HB_UP_WAIT: '1' }
  const call = (expected: number, ...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, 'main.ts', ...args, '--json'], { cwd: import.meta.dir, env })
    expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(expected)
    const out = JSON.parse(result.stdout.toString())
    return out.data ?? out.error
  }
  const cli = (...args: string[]) => call(0, ...args)
  cli('bot', 'create', 'sample', '--delivery', delivery)
  cli('automations', 'add', 'prompt', '--schedule', 'hourly', '--to', 'sample', '--body', 'check')
  return { dir, home, cli, call, env, [Symbol.dispose]() { rmSync(dir, {recursive:true,force:true}) } }
}

test('only command completion is ok, push after boot and live push both have receipts', () => {
  using f = fixture('push')
  expect(f.cli('automations', 'run', 'prompt')).toMatchObject({ result: 'delivered', brought_up: true })
  expect(f.cli('automations', 'run', 'prompt').result).toBe('delivered')
  expect(f.cli('inbox', 'sample').map((m: any) => m.pushed)).toEqual([true, true])
  f.cli('automations', 'add', 'command', '--schedule', 'hourly', '--cmd', 'true')
  expect(f.cli('automations', 'run', 'command').result).toBe('ok')
}, 15000)

test('off archives without waking, and legacy views use receipts without rewriting runs', () => {
  using f = fixture('off')
  const rec = f.cli('automations', 'run', 'prompt')
  expect(rec.result).toBe('archived')
  expect(existsSync(join(f.dir, 'sent.jsonl'))).toBe(false)
  expect(existsSync(join(f.dir, 'state.json'))).toBe(false)
  const path = join(f.home, '_runs.jsonl')
  const legacy = JSON.stringify({ ...rec, result: 'ok' }) + '\n'
  writeFileSync(path, legacy)
  expect(f.cli('automations', 'list')[0].last.result).toBe('archived')
  expect(f.cli('automations', 'show', 'prompt').runs[0].result).toBe('archived')
  expect(f.cli('automations', 'history')[0].result).toBe('archived')
  expect(readFileSync(path, 'utf8')).toBe(legacy)
})

test('queued, read, error and confirmed late delivery stay distinct', () => {
  using f = fixture('inbox')
  expect(f.cli('automations', 'run', 'prompt').result).toBe('queued')
  const [m] = f.cli('inbox', 'sample')
  f.cli('check', '--bot', 'sample')
  const history = () => f.cli('automations', 'history', 'prompt')[0]
  expect(history().result).toBe('unverified')
  const path = join(f.home, 'sample', 'inbox.jsonl')
  writeFileSync(path, JSON.stringify({ ...m, read: true, error: 'too big' }) + '\n')
  expect(history().result).toBe('failed')
  writeFileSync(path, JSON.stringify({ ...m, read: true, pushed: true }) + '\n')
  expect(history().result).toBe('delivered')
  expect(history().waiting).toBeUndefined()
})

test('a blocked boot remains queued until the stub accepts delivery', () => {
  using f = fixture('push', 'blocked')
  expect(f.cli('automations', 'run', 'prompt')).toMatchObject({ result: 'queued', waiting: 'blocked' })
  expect(existsSync(join(f.dir, 'sent.jsonl'))).toBe(false)
  const path = join(f.dir, 'state.json')
  const state = JSON.parse(readFileSync(path, 'utf8'))
  for (const t of Object.values<any>(state.terms)) t.status.state = 'idle'
  writeFileSync(path, JSON.stringify(state))
  f.cli('daemon', 'run', '--once')
  const last = f.cli('automations', 'list')[0].last
  expect(last.result).toBe('delivered')
  expect(last.waiting).toBeUndefined()
}, 15000)

test('failed send returns a failure and retry can deliver once', () => {
  using f = fixture('push')
  const stub = f.env.HB_HC
  f.env.HB_HC = join(f.dir, 'fail-send')
  writeFileSync(f.env.HB_HC, '#!/bin/sh\nif [ "$1" = send ]; then exit 3; fi\nexec "' + stub + '" "$@"\n', { mode: 0o700 })
  expect(f.call(1, 'automations', 'run', 'prompt')).toMatchObject({ result: 'failed', waiting: 'send-failed' })
  expect(f.cli('automations', 'list')[0].last.result).toBe('failed')
  f.env.HB_HC = stub
  f.cli('daemon', 'run', '--once')
  f.cli('daemon', 'run', '--once')
  const last = f.cli('automations', 'show', 'prompt').last
  expect(last.result).toBe('delivered')
  expect(last.error).toBeUndefined()
  expect(readFileSync(join(f.dir, 'sent.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1)
}, 15000)

function sessionOnly(home: string, extra = {}) {
  const path = join(home, 'sample', 'bot.json')
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), sessionOnly: true, ...extra }))
}

test('session-only rejects unnamed work and never replays old bot reports into a new session', () => {
  using f = fixture('push')
  f.cli('bot', 'create', 'peer')
  const message = ['send', '--from', 'peer', '--to', 'sample', '--body', 'report']
  const old = f.cli(...message, '--type', 'status')
  expect(old.pushed).toBe(false)
  sessionOnly(f.home)
  for (const kind of ['question', 'handoff']) {
    expect(f.call(1, ...message, '--type', kind, '--chat', 'home')).toContain('terminal:')
  }
  expect(f.cli(...message, '--type', 'status')).toMatchObject({ read: true, pushed: false, archived: true })
  const original = f.cli('send', '--from', 'sample', '--to', 'peer', '--body', 'task')
  expect(f.cli('reply', original.id, '--from', 'peer', '--body', 'update')).toMatchObject({ archived: true })
  expect(f.cli('automations', 'run', 'prompt').result).toBe('delivered')
  expect(f.cli('send', '--from', 'user', '--to', 'sample', '--body', 'user text').pushed).toBe(true)
  const sent = readFileSync(join(f.dir, 'sent.jsonl'), 'utf8')
  expect(sent).not.toContain('report')
  expect(sent).not.toContain('update')
  expect(sent).toContain('user text')
  expect(f.cli('inbox', 'sample', '--unread').map((m: any) => m.id)).toEqual([old.id])
  sessionOnly(f.home, { delivery: 'off' })
  expect(f.call(1, ...message, '--type', 'handoff')).toContain('terminal:')
  expect(f.cli('automations', 'run', 'prompt').result).toBe('archived')
}, 15000)

test('session-only keeps linked worker reports and direct worker requests', () => {
  using f = fixture('push')
  f.cli('bot', 'up', 'sample')
  const worker = Bun.spawnSync([f.env.HB_HC, 'run', '--bg', '--name', 'helper', '--label', 'hb.worker=helper', '--', 'codex'], { env: f.env })
  expect(worker.exitCode).toBe(0)
  const terminal = JSON.parse(worker.stdout.toString()).address
  writeFileSync(join(f.home, '_workers.json'), JSON.stringify({ helper: { bot: 'sample', terminal } }))
  const {id} = f.cli('task', 'add', 'test', '--owner', 'sample', '--status', 'doing')
  f.cli('task', 'link', id, 'worker:helper')
  f.cli('bot', 'create', 'sink')
  sessionOnly(f.home, { workerReportSink: 'sink' })
  const report = ['send', '--from', 'helper', '--to', 'sample', '--type', 'status', '--body']
  expect(f.cli(...report, 'first')).toMatchObject({ archived: true, to: 'sink' })
  sessionOnly(f.home, { workerReportSink: null })
  expect(f.cli(...report, 'next')).toMatchObject({ archived: true, to: 'sample' })
  const comments = f.cli('task', 'show', id).log.filter((x: any) => x.kind === 'comment')
  expect(comments.map((x: any) => x.text)).toEqual(['first', 'next'])
  expect(f.cli('send', '--from', 'sample', '--to', 'helper', '--body', 'do').pushed).toBe(true)
}, 15000)

test('turning delivery back on archives what waited while off instead of typing it in', () => {
  using f = fixture('push', 'blocked')
  f.cli('bot', 'up', 'sample')
  const old = f.cli('automations', 'run', 'prompt').message
  expect(f.cli('inbox', 'sample', '--unread').map((m: any) => m.id)).toEqual([old])
  f.cli('bot', 'edit', 'sample', '--delivery', 'off')
  const path = join(f.dir, 'state.json')
  const state = JSON.parse(readFileSync(path, 'utf8'))
  for (const t of Object.values<any>(state.terms)) t.status.state = 'idle'
  writeFileSync(path, JSON.stringify(state))
  expect(f.cli('bot', 'edit', 'sample', '--delivery', 'push').archived).toBe(1)
  f.cli('daemon', 'run', '--once')
  expect(existsSync(join(f.dir, 'sent.jsonl'))).toBe(false)
  expect(f.cli('inbox', 'sample')[0]).toMatchObject({ id: old, read: true, archived: true })
  expect(f.cli('send', '--from', 'user', '--to', 'sample', '--body', 'fresh').pushed).toBe(true)
  expect(f.cli('bot', 'edit', 'sample', '--effort', 'low').archived).toBeUndefined()
}, 15000)

test('interrupted push stays inspectable without replay or starving later messages', () => {
  using f = fixture('push','blocked')
  f.cli('automations','run','prompt')
  const path = join(f.home,'sample','inbox.jsonl')
  const row = JSON.parse(readFileSync(path,'utf8'))
  writeFileSync(path,JSON.stringify({...row,sending:row.ts})+'\n')
  const stateFile = join(f.dir,'state.json')
  const state = JSON.parse(readFileSync(stateFile,'utf8'))
  for (const term of Object.values<{status:{state:string}}>(state.terms)) term.status.state='idle'
  writeFileSync(stateFile,JSON.stringify(state))
  f.cli('daemon','run','--once')
  expect(f.cli('automations','history','prompt')[0].result).toBe('unverified')
  f.cli('send','--to','sample','--body','next')
  f.cli('daemon','run','--once')
  const sent = readFileSync(join(f.dir,'sent.jsonl'),'utf8')
  expect(sent.trim().split('\n')).toHaveLength(1)
  expect(sent).toContain('next')
  expect(sent).not.toContain(row.id)
  expect(f.cli('inbox','sample','--unread','--full')).toMatchObject([{id:row.id,body:'check'}])
  f.cli('check','--bot','sample','--force')
  expect(f.cli('inbox','sample','--unread')).toEqual([])
})

test('concurrent flushes deliver each queued message once', async () => {
  using f = fixture('push','blocked')
  f.cli('bot','up','sample')
  for (const body of ['first','second']) f.cli('send','--to','sample','--body',body)
  const path = join(f.dir,'state.json')
  const state = JSON.parse(readFileSync(path,'utf8'))
  for (const t of Object.values<{status:{state:string}}>(state.terms)) t.status.state='idle'
  writeFileSync(path,JSON.stringify(state))
  const codes = await Promise.all(Array.from({length:4},()=>Bun.spawn([process.execPath,'-e',
    "import {flush_pending} from './delivery'; flush_pending('sample','home')"],
    {cwd:import.meta.dir,env:f.env,timeout:8000}).exited))
  expect(codes).toEqual([0,0,0,0])
  const sent = JSON.parse(readFileSync(join(f.dir,'sent.jsonl'),'utf8'))
  for (const body of ['first','second']) expect(sent.text.split(body)).toHaveLength(2)
  expect(f.cli('inbox','sample','--unread')).toEqual([])
})
