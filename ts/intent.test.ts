import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const setup = `
  import assert from 'node:assert/strict'
  import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
  import { p, read_json, read_jsonl, write_json } from './core'
  import { AUTOS, RUNS, daemon_tick } from './automations'
  const now = new Date('2026-01-01T00:00:00+09:00')
  const tick = () => daemon_tick({}, now).ran
  const rows = () => read_jsonl(p(RUNS))
`

for (const trigger of ['schedule', 'event']) {
  test(trigger + ' records intent before dispatch and never replays uncertain work on restart', () => {
    const home = mkdtempSync(join(tmpdir(), 'hb-intent-'))
    const env = { HOME: home, HB_HOME: home, PATH: process.env.PATH, HB_HC: join(home, 'no-hc'), TRIGGER: trigger }
    const run = (code: string) => {
      const r = Bun.spawnSync([process.execPath, '-e', setup + code], {
        cwd: import.meta.dir, timeout: 10000,
        env,
      })
      expect(r.exitCode, r.stderr.toString()).toBe(0)
    }
    try {
      run(`
        const spec = process.env.TRIGGER === 'schedule' ? { schedule: 'hourly' }
          : { event: 'watch.command', every: 0, watch_cmd: 'exit 0', exit_code: 0 }
        write_json(p(AUTOS), { job: { name: 'job', id: 'a1', cmd: 'echo unexpected > marker', ...spec } })
      `)
      const migration = Bun.spawnSync([process.execPath, 'main.ts', '--json', 'storage', 'migrate'],
        { cwd: import.meta.dir, env, timeout: 10000 })
      expect(migration.exitCode, migration.stdout.toString() + migration.stderr.toString()).toBe(0)
      expect(JSON.parse(migration.stdout.toString()).data.mode).toBe('sqlite')
      run(`
        // Block the command's log directory after the claim, before spawning a child.
        writeFileSync(p('_runs'), 'blocked')
        const [failed] = tick()
        assert.equal(failed.result, 'failed')
        const [intent] = rows()
        assert.equal(intent.result, 'pending')
        assert.equal(intent.trigger, process.env.TRIGGER)
        assert.equal(intent.aid, 'a1')
        if (intent.trigger === 'schedule') {
          assert.equal(intent.slot, '2026-01-01T00:00:00+09:00')
          assert.equal(read_json(p(AUTOS), {}).job.last_slot, intent.slot)
        } else {
          assert.equal(read_json(p('_seen.json'), {}).job.last, 'match')
          assert.equal(JSON.parse(readFileSync(intent.event.file, 'utf8')).key, 'match')
        }
        unlinkSync(p('_runs'))
      `)
      run(`
        assert.deepEqual(tick(), [])
        assert.equal(rows().length, 1)
        assert.equal(rows()[0].result, 'pending')
        assert.equal(existsSync(p('marker')), false)
      `)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 15000)
}

for (const change of ['disable', 'replace', 'remove']) {
  test('watch result discarded after ' + change + ' during observation', () => {
    const home = mkdtempSync(join(tmpdir(), 'deep-observe-'))
    try {
      const r = Bun.spawnSync([process.execPath, '-e', setup + `
        import {event_tick} from './events'
        const job = {name:'job', id:'a1', enabled:true, event:'watch.command', every:0,
          exit_code:0, watch_cmd:'exit 0', cmd:'echo unexpected > marker'}
        write_json(p(AUTOS), {job})
        const stale = {...job}
        const next = ${JSON.stringify(change)}
        write_json(p(AUTOS), next==='remove' ? {} : {job:next==='disable' ?
          {...job, enabled:false} : {...job, id:'a2'}})
        assert.deepEqual(event_tick(stale, now, {}), [])
        assert.deepEqual(rows(), [])
        assert.deepEqual(read_json(p('_seen.json'), {}), {})
      `], {cwd:import.meta.dir, env:{HOME:home, HB_HOME:home, PATH:process.env.PATH}})
      expect(r.exitCode, r.stderr.toString()).toBe(0)
    } finally { rmSync(home, {recursive:true, force:true}) }
  })
}

test('retention removes only owned files and preserves live event input', () => {
  const home = mkdtempSync(join(tmpdir(), 'deep-retention-'))
  try {
    const r = Bun.spawnSync([process.execPath, '-e', setup + `
      import {mkdirSync,utimesSync,symlinkSync} from 'node:fs'
      import {add_run,KEEP_RUNS} from './automation-state'
      import {prune_events} from './events'
      for (const dir of ['_events','_runs']) mkdirSync(p(dir))
      const file = n=>p('_events','e1228090000-00000'+n+'.json')
      const other = p('_events','notes.json'), log=p('_runs','r1228090000-000001.log')
      for (const f of [other,log,file(1),file(2)]) {writeFileSync(f,'{}');utimesSync(f,1,1)}
      symlinkSync(other,file(3))
      const row = {automation:'job', started:'now', result:'ok'}
      const data = [{...row,id:'r1228090000-000001',log}, {...row,id:'r1228090000-000002',log:other,event:{file:other}},
        {...row,id:'live',result:'running',event:{file:file(1)}},
        ...Array.from({length:KEEP_RUNS},(_,i)=>({...row,id:String(i),padding:'x'.repeat(420)}))]
      writeFileSync(p(RUNS),data.map(x=>JSON.stringify(x)).join('\\n')+'\\n')
      add_run({...row,id:'new'})
      prune_events()
      assert(!existsSync(log) && !existsSync(file(2)))
      assert(existsSync(other) && existsSync(file(1)) && existsSync(file(3)))
    `], {cwd:import.meta.dir, env:{HOME:home,HB_HOME:home,PATH:process.env.PATH}})
    expect(r.exitCode, r.stderr.toString()).toBe(0)
  } finally { rmSync(home,{recursive:true,force:true}) }
})
