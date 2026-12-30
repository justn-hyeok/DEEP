import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'hb-sessions-'))
  const stub = join(import.meta.dir, "../tests/stub_hc.js")
  const env = { ...process.env, HOME: dir, HB_HOME: dir, HB_BOT: '', HB_CHAT: '', HB_STUB_DIR: dir,
    HB_HC: stub, HB_STUB_PID: "42", HB_HERDR_APP: '/usr/bin/false' }
  const write = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value))
  function bot(name: string, tab: string) {
    mkdirSync(join(dir, name), { recursive: true })
    write(name + '/bot.json', { name, agent: 'codex', delivery: 'off', chats: { home: { tab, terminal: 't0' } } })
  }
  bot('asker', 'tb1')
  bot('other', 'tb2')
  const term = { name: null, argv: ['codex'], state: 'live', cwd: join(dir, 'asker'), turn: 3, created_ms: 120,
    labels: {'herdr.tab': 'tb1'}, status: {app: 'codex', state: 'idle'} }
  const terms: Record<string, unknown> = {
    t1a: term,
    t2: { ...term, labels: { ...term.labels, 'hb.worker': 'test' } },
    t3: { ...term, status: {app: 'codex', state: 'blocked'} },
    t4: { ...term, labels: { ...term.labels, 'hb.bot': 'other' } },
    t5: { ...term, cwd: join(dir, 'other') },
    t6: { ...term, labels: { 'herdr.tab': 'tb2' } },
    t7: { ...term, status: { app: 'claude-code', state: 'idle' } },
    tc: { ...term, argv: ['/opt/claude.app/Contents/MacOS/claude'], status: { app: 'claude-code', state: 'idle' } },
    td: { ...term, argv: ['claude'], status: { app: 'claude-code', state: 'blocked' } },
    te: { ...term, argv: ['claude'], labels: { ...term.labels, 'hb.worker': 'test' }, status: { app: 'claude-code', state: 'idle' } },
    t8: { ...term, state: 'finished' },
    t9: { ...term, fg: ['zsh'] },
    ta: { ...term, labels: { ...term.labels, 'hb.bot': 'asker', 'hb.chat': 'home' } },
    tb: term,
  }
  write('_workers.json', { test: { terminal: 'tb' } })
  write('state.json', {terms})
  const sent = join(dir, 'sent.jsonl')
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, 'main.ts'), ...args, '--json'], { env })
    return JSON.parse(r.stdout.toString())
  }
  const send = (id: string, type = 'handoff') => run('send', '--from', 'other', '--to', 'asker', '--chat',
    'terminal:' + id, '--type', type, '--body', 'work')
  return { dir, env, run, send, bot, sent, write, terms, [Symbol.dispose]() { rmSync(dir, { recursive: true, force: true }) } }
}

test('list and status show only actual matching sessions when the old home is gone', () => {
  using f = fixture()
  delete f.terms.ta
  f.write('state.json', { terms: f.terms })
  const sessions = [{ terminal: 't1a', status: 'idle' }, { terminal: 't3', status: 'blocked' },
    { terminal: 'tc', status: 'idle' }, { terminal: 'td', status: 'blocked' }]
  expect(f.run('bot', 'list').data[0]).toMatchObject({sessions, chats: {home: {status: 'down'}}})
  expect(f.run('bot', 'status', 'asker').data.sessions).toEqual(sessions)
})

test('a hand-started Claude session in the bot tab takes a handoff', () => {
  using f = fixture()
  expect(f.send('tc').data).toMatchObject({ terminal: 'tc', pushed: true })
})

test('manual Codex handoffs work without waking or queuing for an off bot', () => {
  using f = fixture()
  expect(f.send('t1a').data).toMatchObject({ terminal: 't1a', pushed: true })
  expect(f.send('ta', 'question').data).toMatchObject({ terminal: 'ta', pushed: true })
  const lines = readFileSync(f.sent, 'utf8').trim().split('\n')
  expect(lines.map(s => JSON.parse(s).to)).toEqual(['t1a', 'ta'])
  expect(f.run('inbox', 'asker', '--unread').data).toEqual([])
  expect(f.run('inbox', 'asker', '--full').data[0]).toMatchObject({read: true, pushed: true, chat: 'terminal:t1a', body: 'work'})
})

test('never redirect a blocked, foreign, ambiguous or malformed target', () => {
  using f = fixture()
  for (const id of ['t2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 'tb', 'td', 'te', 't0', 'other/t1a', '--help'])
    expect(f.send(id).ok).toBe(false)
  expect(f.send('t1a', 'status').ok).toBe(false)
  f.bot('other', 'tb1')
  expect(f.send('t1a').ok).toBe(false)
  expect(existsSync(f.sent)).toBe(false)
  expect(f.run('inbox', 'asker').data).toEqual([])
})

test('changed foreground before delivery is refused', () => {
  using f = fixture()
  f.env.HB_STUB_PID = "self"
  expect(f.send('t1a').ok).toBe(false)
  expect(existsSync(f.sent)).toBe(false)
})

test('a sent handoff warns on archive failure and never retries', () => {
  using f = fixture()
  mkdirSync(join(f.dir, 'asker', 'inbox.jsonl'))
  const sent = f.send('t1a')
  expect(sent.data.pushed).toBe(true)
  expect(sent.data.warning).toContain('do not resend')
  expect(readFileSync(f.sent, 'utf8').trim().split('\n')).toHaveLength(1)
})

test('session-only onboarding directs bot reports to tickets and work to a verified session', () => {
  using f = fixture()
  const path = join(f.dir, 'asker', 'bot.json')
  f.write('asker/bot.json', { ...JSON.parse(readFileSync(path, 'utf8')), sessionOnly: true, effort: 'medium' })
  expect(f.run('bot', 'edit', 'asker', '--delivery', 'push').ok).toBe(true)
  const guide = readFileSync(join(f.dir, 'asker', 'AGENTS.md'), 'utf8')
  expect(guide).toContain('--chat terminal:<id>')
  expect(guide).toContain('--to <worker>')
  expect(guide).not.toContain('--to <bot> --type')
  expect(guide).not.toContain('Messages from bots are pasted')
})
