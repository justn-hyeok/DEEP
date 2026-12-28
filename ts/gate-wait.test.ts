import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'hb-gate-'))
  const app = join(dir, 'herdr-app')
  writeFileSync(app, '#!/bin/sh\nexec "$HB_HC" --as-herdr-app "$@"\n', { mode: 0o700 })
  const env = { ...process.env, HOME: dir, HB_CLAUDE_JSON: join(dir, 'claude.json'), HB_HOME: join(dir, 'bots'),
    HB_UP_WAIT: '1', HB_BOT: '', HB_CHAT: '', HB_STUB_DIR: dir,
    HB_HC: join(import.meta.dir, '../tests/stub_hc.js'), HB_HERDR_APP: app }
  const cmd = (...args: string[]) => [process.execPath, join(import.meta.dir, 'main.ts'), ...args, '--json']
  function hb(...args: string[]) {
    const r = Bun.spawnSync(cmd(...args), { env })
    const out = JSON.parse(r.stdout.toString())
    if (!out.ok) throw Error(out.error)
    return out.data
  }
  try {
    hb('bot', 'create', 'asker', '--agent', 'claude', '--delivery', 'off')
    const task = hb('task', 'add', 'Review', '--owner', 'asker').id
    const ask = () => hb('gate', 'create', '--task', task, '--title', 'Proceed?', '--from', 'asker').id
    const gate = ask()
    const wait = (reason: string) => hb('task', 'update', task, '--status', 'waiting', '--waiting-on', reason)
    wait(gate)
    return { hb, task, ask, gate, wait, spawn: (...args: string[]) => Bun.spawn(cmd(...args), { env }), show: () => hb('task', 'show', task),
      [Symbol.dispose]() { rmSync(dir, { recursive: true, force: true }) } }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

test('a decision clears its wait without claiming delivery or starting work', () => {
  using f = fixture()
  const answer = f.hb('answer', f.gate, 'no')
  const t = f.show()
  expect(t).toMatchObject({status: 'todo', waiting_on: null, needs_you: false})
  expect(t.log).toContainEqual(expect.objectContaining({kind: 'gate', gate: f.gate, choice: 'no'}))
  expect(answer.reply_delivery).toBe('archived')
  expect(f.hb('gate', 'show', f.gate).reply_delivery).toBe('archived')
  expect(() => f.wait(f.gate)).toThrow('resolved')
  expect(() => f.hb('answer', f.gate, 'yes')).toThrow('already resolved')
})

test('another open decision keeps the wait until the final answer', () => {
  using f = fixture()
  const other = f.ask()
  f.hb('gate', 'resolve', f.gate, '--choice', 'yes')
  expect(f.show()).toMatchObject({status: 'waiting', gates: [other]})
  f.hb('answer', other, 'no')
  expect(f.show()).toMatchObject({status: 'todo', waiting_on: null})
})

test('a cancelled decision never releases the wait', () => {
  using f = fixture()
  f.hb('gate', 'cancel', f.gate, '--from', 'asker')
  expect(f.show()).toMatchObject({status: 'waiting', waiting_on: f.gate})
})

test('preserve unrelated waits, combined reasons, and newer terminal states', () => {
  for (const next of ['CI', 'combined', 'done', 'blocked']) {
    using f = fixture()
    const before = next === 'CI' || next === 'combined' ? f.wait(next === 'CI' ? next : 'CI + ' + f.gate)
      : f.hb('task', 'update', f.task, '--status', next)
    f.hb('answer', f.gate, 'yes')
    expect(f.show()).toMatchObject({status: before.status, waiting_on: before.waiting_on})
  }
})

test('a concurrent change to another wait always wins', async () => {
  using f = fixture()
  const answer = f.spawn('answer', f.gate, 'no')
  const update = f.spawn('task', 'update', f.task, '--status', 'waiting', '--waiting-on', 'CI')
  expect(await Promise.all([answer.exited, update.exited])).toEqual([0, 0])
  expect(f.show()).toMatchObject({status: 'waiting', waiting_on: 'CI'})
})

test('stubbed delivery distinguishes a queued reply from one sent to a terminal', () => {
  using f = fixture()
  f.hb('bot', 'edit', 'asker', '--delivery', 'push')
  expect(f.hb('answer', f.gate, 'yes').reply_delivery).toBe('queued')
  f.hb('bot', 'up', 'asker')
  const other = f.ask()
  f.wait('gate:' + other)
  expect(f.hb('answer', other, 'no').reply_delivery).toBe('delivered')
  expect(f.show().status).toBe('todo')
})
