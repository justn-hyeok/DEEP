import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture(config = false) {
  const home = mkdtempSync(join(tmpdir(), 'hb-local-daemon-'))
  const path = (file: string) => join(home, file)
  const env = { HOME: home, HB_HOME: home, PATH: process.env.PATH, HB_HC: path('hc'),
    HB_NOW: '2026-01-01T00:00:00+09:00', ...(config ? {} : { HB_RUNTIME: 'local' }) }
  writeFileSync(env.HB_HC, '#!/bin/sh\necho called >> "$HB_HOME/hc.calls"\nexit 1\n', { mode: 0o700 })
  if (config) writeFileSync(path('_config.json'), JSON.stringify({ runtime: 'local' }))
  const cmd = (...args: string[]) => [process.execPath, join(import.meta.dir, 'main.ts'), '--json', ...args]
  const call = (ok: boolean, ...args: string[]) => {
    const r = Bun.spawnSync(cmd(...args), { env, cwd: home, timeout: 5000 })
    expect(r.exitCode, r.stdout.toString() + r.stderr.toString()).toBe(ok ? 0 : 1)
    const result = JSON.parse(r.stdout.toString())
    expect(result.ok).toBe(ok)
    return ok ? result.data : result.error
  }
  return { home, path, env, cmd, call, [Symbol.dispose]() {
    const touched = existsSync(path('hc.calls'))
    rmSync(home, { recursive: true, force: true })
    expect(touched).toBe(false)
  } }
}

test('local once runs a shell schedule, rejects remote targets and never asks hc', () => {
  using f = fixture()
  expect(f.call(true, 'daemon', 'status')).toMatchObject({ runtime: 'local', running: false })
  for (const sub of ['start', 'stop']) {
    expect(f.call(false, 'daemon', sub)).toContain('external process manager')
  }
  expect(f.call(false, 'automations', 'add', 'remote', '--schedule', 'hourly', '--cmd', 'true', '--on', 'host'))
    .toContain('requires Herdr')
  f.call(true, 'automations', 'add', 'job', '--schedule', 'hourly', '--cmd', 'echo done > result')
  expect(f.call(true, 'daemon', 'run', '--once').ran[0].result).toBe('ok')
  expect(readFileSync(f.path('result'), 'utf8')).toBe('done\n')
  expect(f.call(true, 'daemon', 'run', '--once').ran).toEqual([])
  expect(f.call(true, 'daemon', 'status').running).toBe(false)
}, 15000)

test('local config supports foreground status, rejects a second owner and tolerates PID reuse', async () => {
  using f = fixture(true)
  const beat = f.path('_daemon.json')
  writeFileSync(beat, JSON.stringify({ runtime: 'local', pid: process.pid, pid_start: 'different process' }))
  expect(f.call(true, 'daemon', 'status').running).toBe(false)
  let ready!: () => void
  const started = new Promise<void>(resolve => { ready = resolve })
  const watcher = watch(f.home, () => {
    if (existsSync(beat) && JSON.parse(readFileSync(beat, 'utf8')).last_tick) ready()
  })
  const child = Bun.spawn(f.cmd('daemon', 'run', '--tick', '10'), { env: f.env, cwd: f.home, stderr: 'pipe' })
  const timeout = setTimeout(ready, 5000)
  try {
    await started
    expect(f.call(true, 'daemon', 'status')).toMatchObject({ running: true, pid: child.pid, stale: false })
    expect(f.call(false, 'daemon', 'run', '--once')).toContain('already running')
  } finally {
    clearTimeout(timeout)
    watcher.close()
    if (child.exitCode === null) child.kill("SIGKILL")
    await child.exited
  }
  expect(f.call(true, 'daemon', 'status').running).toBe(false)
  expect(f.call(true,"daemon","run","--once").ran).toEqual([])
}, 15000)

test('a stale run cannot signal a reused process group', async () => {
  const { kill_run } = await import('./automation-state')
  expect(kill_run({pid:process.pid,pid_start:'different process'})).toBe(false)
  expect(kill_run({pid:process.pid})).toBe(false)
})
