import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'hb-actor-'))
  const app = join(dir, 'herdr-app')
  writeFileSync(app, '#!/bin/sh\nexec "$HB_HC" --as-herdr-app "$@"\n', { mode: 0o700 })
  const env = { ...process.env, HOME: dir, HB_HOME: join(dir, 'bots'), HB_STUB_DIR: dir,
    HB_HC: join(import.meta.dir, '../tests/stub_hc.js'), HB_HERDR_APP: app, HB_UP_WAIT: '1',
    HB_CLAUDE_JSON: join(dir, 'claude.json'), HB_STUB_STATUS: 'idle',
    HB_BOT: '', HB_CHAT: '', CODEX_THREAD_ID: '', CODEX_TOOL_CALL_ID: '', CODEX_SESSION_ID: '',
    CLAUDECODE: '', CLAUDE_CODE_ENTRYPOINT: '', GEMINI_CLI: '' }
  const run = (actor: Record<string,string>, args: string[], code = 0) => {
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, 'main.ts'), ...args, '--json'],
      { env: { ...env, ...actor }, cwd: dir })
    expect(r.exitCode, r.stdout.toString() + r.stderr.toString()).toBe(code)
    const output = JSON.parse(r.stdout.toString())
    return code ? output.error : output.data
  }
  return { dir, run, [Symbol.dispose]() { rmSync(dir, { recursive: true, force: true }) } }
}

test('unbound agents log their origin and cannot answer as a human', () => {
  using f = fixture()
  const ai = { CODEX_THREAD_ID: 'thread' }
  f.run({}, ['bot', 'create', 'asker', '--agent', 'claude', '--delivery', 'off'])
  const t = f.run(ai, ['task', 'add', 'review', '--owner', 'asker'])
  expect(t.created_by).toBe('agent:codex')
  f.run(ai, ['task', 'update', t.id, '--status', 'doing'])
  f.run({ CLAUDECODE: '1' }, ['task', 'comment', t.id, '--text', 'reviewing'])
  f.run({ ...ai, HB_BOT: 'asker' }, ['task', 'comment', t.id, '--text', 'checking'])
  expect(f.run({}, ['task', 'show', t.id]).log.map((e: any) => e.by))
    .toEqual(['agent:codex', 'agent:claude', 'asker'])
  const g = f.run(ai, ['gate', 'create', '--from', 'asker', '--title', 'Proceed?', '--body', 'details'])
  expect(f.run(ai, ['answer', g.id, 'yes'], 1)).toContain('cannot act as user')
  expect(f.run(ai, ['gate', 'resolve', g.id, '--choice', 'yes', '--from', 'user'], 1)).toContain('cannot act as user')
  expect(f.run({}, ['gate', 'show', g.id]).status).toBe('open')
  expect(f.run({}, ['answer', g.id, 'no'])).toMatchObject({ resolved_by: 'user', choice: 'no' })
}, 15000)

test('missing body fails without pushing diagnostic text or losing adjacent messages', () => {
  using f = fixture()
  f.run({}, ['bot', 'create', 'peer', '--agent', 'claude', '--delivery', 'push'])
  const send = (body: string) => f.run({}, ['send', '--to', 'peer', '--body', body])
  const missing = send('missing')
  unlinkSync(missing.body_file)
  const good = send('intact')
  f.run({}, ['bot', 'up', 'peer'])
  const inbox = f.run({}, ['inbox', 'peer'])
  expect(inbox.find((m: any) => m.id === missing.id)).toMatchObject({ pushed: false, error: 'body file unreadable' })
  expect(inbox.find((m: any) => m.id === good.id).pushed).toBe(true)
  const sent = readFileSync(join(f.dir, 'sent.jsonl'), 'utf8')
  expect(sent).not.toContain('unreadable')
  expect(sent).toContain('intact')
  expect(send('follow up')).toMatchObject({ pushed: true, processing: 'unverified' })
}, 15000)
