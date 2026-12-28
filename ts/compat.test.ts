import { expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const source = readdirSync(import.meta.dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => readFileSync(join(import.meta.dir, f), 'utf8')).join('\n')

test('no focus changes', () =>
  expect(source).not.toMatch(/['"](?:tab.select|space.focus|space.select|pane.focus|attach)['"]/))
test('no launchd', () => expect(source).not.toContain('launchctl'))
test('only the guarded wrapper and remote run invoke hc', () => {
  expect(source.match(/\[\s*HC\s*,/g)).toHaveLength(2)
  expect(source).toMatch(/run\(\[HC,\s*\.\.\.args\]\)/)
  expect(source).toContain("[HC, 'run', '--rm'")
  expect(source).not.toMatch(/shell:\s*true/)
})

// Modules resolve their paths once at startup. Give each scenario a fresh process.
function isolated(code: string) {
  const home = mkdtempSync(join(tmpdir(), 'hbt-bun-'))
  try {
    const result = Bun.spawnSync([
      process.execPath,
      '-e',
      `
      import assert from 'node:assert/strict'
      import { mkdirSync } from 'node:fs'
      import { hc,hc_json } from './terminal'
      import { HbError,p,write_json,read_jsonl } from './core'
      import { daemon_tick,start_run,reap_procs } from './automations'
      ${code}
    `,
    ], {
      cwd: import.meta.dir,
      timeout: 5000,
      env: {
        ...process.env,
        HB_HOME: home,
        HB_STUB_DIR: home,
        HB_HC: join(import.meta.dir, '../tests/stub_hc.js'),
        HB_CLAUDE_JSON: join(home, 'claude.json'),
      },
    })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    return result.stdout.toString()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

const inbox = `
  const t = hc_json('run','--name','hb-orch','--label','hb.bot=orch','--','claude').address
  const w = hc_json('run','--name','hb-work','--','claude').address
  mkdirSync(p('orch'))
  const save = terminal => write_json(p('orch','bot.json'),{delivery:'inbox',chats:{home:{terminal}}})
  save(t)
`
test('refuse typing by address, name and stale record', () =>
  void isolated(
    inbox + `
  for (const verb of ['send','keys','interrupt','put']) {
    for (const target of [t,'hb-orch']) assert.throws(()=>hc([verb,target,'x']),HbError)
  }
  save('t999')
  assert.throws(()=>hc(['send',t,'x']),HbError)
  assert.equal(hc(['send',w,'ok'],false).returncode,0)
  assert.equal(read_jsonl(p('sent.jsonl')).length,1)
`,
  ))
test('check every target even after options', () =>
  void isolated(
    inbox + `
  assert.throws(()=>hc(['send','--json',t,'x']),HbError)
  assert.throws(()=>hc(['keys','--on','m1',t,'enter']),HbError)
  assert.throws(()=>hc_json('send',t,'x'),HbError)
  assert.equal(read_jsonl(p('sent.jsonl')).length,0)
`,
  ))
test('invalid argv and spawn errors become hb errors', () =>
  void isolated(`
  assert.equal(hc(['ls','x\\0y'],false).returncode,126)
  Bun.spawnSync = () => { throw new Error('Argument list too long') }
  assert.equal(hc(['ls'],false).returncode,126)
  assert.throws(()=>hc(['ls']),HbError)
`))
test('a broken automation warns once per daemon', () => {
  const text = isolated(`
    write_json(p('_automations.json'),{bad:{name:'bad',schedule:'nonsense',cmd:'true'}})
    daemon_tick({}); daemon_tick({})
  `)
  expect(text.match(/bad failed/g)).toHaveLength(1)
})
test('timeout ends the command and preserves failure in history', () =>
  void isolated(`
  const [rec,proc] = start_run({name:'slow',cmd:'sleep 8',timeout:1},'manual')
  const procs = {[rec.id]:[rec,proc]}
  try {
    reap_procs(procs)
    assert.ok(procs[rec.id])
    rec.t -= 61
    reap_procs(procs)
    await proc.exited
    reap_procs(procs)
    const [row] = read_jsonl(p('_runs.jsonl'))
    assert.equal(row.result,'failed')
    assert.match(row.error,/timed out after 1m/)
  } finally { if (proc.exitCode===null && !proc.signalCode) proc.kill() }
`))
