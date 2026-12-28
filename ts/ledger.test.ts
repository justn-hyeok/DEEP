import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeLedger } from './ledger'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'hb-ledger-'))
  const path = (...parts: string[]) => join(dir, ...parts)
  const env = { HOME: dir, HB_HOME: dir, PATH: process.env.PATH, HB_HC: path('no-hc') }
  const cmd = (...args: string[]) => [process.execPath, join(import.meta.dir, 'main.ts'), '--json', ...args]
  function call(ok: boolean, ...args: string[]) {
    const r = Bun.spawnSync(cmd(...args), { cwd: dir, env, timeout: 10000 })
    const raw = r.stdout.toString()
    expect(r.exitCode, raw + r.stderr.toString()).toBe(ok ? 0 : 1)
    const reply = JSON.parse(raw)
    expect(reply.ok).toBe(ok)
    return ok ? reply.data : reply.error
  }
  const hb = (...args: string[]) => call(true, ...args)
  const storage = (action: string) => hb('storage', action)
  const reject = (...args: string[]) => call(false, ...args)
  return { path, env, hb, storage, reject, cmd, [Symbol.dispose]() { rmSync(dir, { recursive: true, force: true }) } }
}

test('migrate preserves records and rollback exports the latest changes', () => {
  using f = fixture()
  const old = f.hb('task', 'add', 'before migration')
  expect(f.storage('status').mode).toBe('json')
  expect(f.storage('migrate').mode).toBe('sqlite')
  expect(f.storage('status').mode).toBe('sqlite')
  expect(f.hb('task', 'show', old.id).title).toBe(old.title)
  f.hb('task', 'update', old.id, '--status', 'doing')
  const next = f.hb('task', 'add', 'after migration', '--dep', old.id)
  f.storage('verify')
  expect(f.storage('rollback').mode).toBe('json')
  expect(f.storage('status').mode).toBe('json')
  expect(f.hb('task', 'show', old.id).status).toBe('doing')
  expect(f.hb('task', 'show', next.id).deps).toEqual([old.id])
  const rows = readFileSync(f.path('_tasks.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  expect(rows.map(r => r.id)).toEqual([old.id, next.id])
}, 15000)

test('verification and rollback refuse an externally edited ledger without clobbering it', () => {
  using f = fixture()
  const t = f.hb('task', 'add', 'first')
  f.storage('migrate')
  const path = f.path('_tasks.jsonl')
  const external = JSON.stringify({ ...t, title: 'external edit' }) + '\n'
  writeFileSync(path, external)
  f.reject('storage', 'verify')
  f.reject('storage', 'rollback')
  expect(readFileSync(path, 'utf8')).toBe(external)
})

for (const [name, bad] of [['_tasks.jsonl', '{broken\n'], ['_automations.json', 'not json']]) {
  test('invalid ' + name + ' aborts migration and preserves source bytes', () => {
    using f = fixture()
    writeFileSync(f.path(name), bad)
    f.reject('storage', 'migrate')
    expect(readFileSync(f.path(name), 'utf8')).toBe(bad)
    expect(f.storage('status').mode).toBe('json')
  })
}

test('concurrent processes keep every distinct task and a consistent export', async () => {
  using f = fixture()
  f.hb('task', 'add', 'seed')
  f.storage('migrate')
  const titles = Array.from({ length: 6 }, (_, i) => 'worker-' + i)
  const writes = titles.map(title => Bun.spawn(f.cmd('task', 'add', title),
    { env: f.env, cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe', timeout: 10000 }))
  const results = await Promise.all(writes.map(async proc => ({
    code: await proc.exited, out: await new Response(proc.stdout).text(), err: await new Response(proc.stderr).text(),
  })))
  for (const { code, out, err } of results) expect(code, out + err).toBe(0)
  f.storage('verify')
  const expected = ['seed', ...titles].sort()
  const list = () => f.hb('task', 'list', '--all').map((t: { title: string }) => t.title).sort()
  expect(list()).toEqual(expected)
  f.storage('rollback')
  expect(list()).toEqual(expected)
}, 20000)

test('an interrupted transaction rolls back both its claim and its intent', () => {
  using f = fixture()
  writeFileSync(f.path('_automations.json'), JSON.stringify({ job: { name: 'job', id: 'a1',
    cmd: 'true', schedule: 'hourly', last_slot: null } }))
  f.storage('migrate')
  const result = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict'
    import { edit_json, ledgerTransaction, p } from './core'
    import { AUTOS, record_intent } from './automations'
    assert.throws(() => ledgerTransaction(() => {
      edit_json(p(AUTOS), {}, autos => {
        autos.job.last_slot = '2026-01-01T00:00:00+09:00'
        record_intent(autos.job, 'schedule', autos.job.last_slot, null)
      })
      throw Error('injected failure')
    }), /injected failure/)
  `], { env: f.env, cwd: import.meta.dir, timeout: 10000 })
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0)
  f.storage('verify')
  expect(f.hb('automations', 'show', 'job')).toMatchObject({ last_slot: null, runs: [] })
})

test('restart publishes a committed change when export was interrupted', () => {
  using f = fixture()
  f.hb('task', 'add', 'committed')
  f.storage('migrate')
  const file = f.path('_tasks.jsonl')
  const expected = readFileSync(file,'utf8')
  const db = new Database(f.path('.deep-store','ledger.sqlite'))
  try {
    db.run("UPDATE files SET dirty=1,base=? WHERE path='_tasks.jsonl'",[createHash('sha256').update('').digest('hex')])
    writeFileSync(file,'')
  } finally { db.close() }
  f.storage('verify')
  expect(readFileSync(file,'utf8')).toBe(expected)
})

test('changing one run and rotating history leave the other SQLite rows untouched', () => {
  using f = fixture()
  const ledger = makeLedger(f.path(), fn => fn())
  const path = f.path('_runs.jsonl')
  const run = (i:number) => JSON.stringify({id:'r'+i, automation:'sample', started:'now', result:'ok'})+'\n'
  const rows = Array.from({length:5000}, (_,i) => run(i))
  writeFileSync(path, rows.join(''))
  ledger.storage('migrate')
  const db = new Database(f.path('.deep-store','ledger.sqlite'))
  try {
    db.exec(`
      CREATE TABLE changes(kind TEXT, id TEXT);
      CREATE TRIGGER added AFTER INSERT ON records BEGIN INSERT INTO changes VALUES('add',NEW.id); END;
      CREATE TRIGGER edited AFTER UPDATE ON records BEGIN INSERT INTO changes VALUES('edit',NEW.id); END;
      CREATE TRIGGER removed AFTER DELETE ON records BEGIN INSERT INTO changes VALUES('drop',OLD.id); END;
    `)
    rows[3000] = rows[3000].replace('"ok"','"failed"')
    ledger.write(path,rows.join(''))
    rows.shift()
    rows.push(run(5000))
    ledger.write(path,rows.join(''))
    expect(db.query('SELECT kind,id FROM changes ORDER BY rowid').values())
      .toEqual([['edit','r3000'],['drop','r0'],['add','r5000']])
  } finally { db.close() }
  ledger.storage('verify')
  expect(readFileSync(path,'utf8')).toBe(rows.join(''))
})

test('reordering, replacing and rejecting duplicate IDs preserve mirrors and rollback', () => {
  using f = fixture()
  const ledger = makeLedger(f.path(), fn => fn())
  const path = f.path('_runs.jsonl'), log = f.path('_tasks','sample','log.jsonl')
  const runs = (...ids:string[]) => ids.map(id => JSON.stringify({id,automation:'a',started:'now',result:'ok'})+'\n').join('')
  writeFileSync(path,runs('a','b','c','d'))
  ledger.storage('migrate')
  ledger.write(path,runs('b','a','d','c'))
  expect(ledger.read(path)).toBe(runs('b','a','d','c'))
  const expected = runs('new','d','b')
  ledger.write(path,expected)
  const line = '{"kind":"comment"}\n'
  ledger.write(log,line)
  ledger.write(log,line+line)
  expect(() => ledger.transaction(() => {
    ledger.write(log,'')
    ledger.write(path,runs('b','new','d'))
    ledger.write(path,runs('b','b'))
  })).toThrow('duplicate id')
  expect(ledger.read(path)).toBe(expected)
  expect(ledger.read(log)).toBe(line+line)
  ledger.storage('rollback')
  expect(readFileSync(path,'utf8')).toBe(expected)
  expect(readFileSync(log,'utf8')).toBe(line+line)
})

function letter(folder:string,id='m0123456789-abcdef') {
  const box=join(folder,'inbox.jsonl'), body=join(folder,'messages',id+'.md')
  const line=JSON.stringify({id,ts:'now',from:'user',to:'unit',type:'question',chat:'home',body_file:body,read:false})+'\n'
  return {box,body,line,create() {
    mkdirSync(join(folder,'messages'),{recursive:true})
    writeFileSync(box,line)
    writeFileSync(body,'첫째 줄\n\n본문 그대로\r\n')
  }}
}

test('upgrading v1 strictly verifies existing files before importing mail and sessions once', () => {
  using f=fixture()
  const ledger=makeLedger(f.path(),fn=>fn())
  const base=f.path('_seen.json'),session=f.path('_sessions.json')
  const uuid=crypto.randomUUID(),log=f.path('_sessions',uuid,'log.jsonl')
  writeFileSync(base,'{}')
  ledger.storage('migrate')
  const db=new Database(f.path('.deep-store','ledger.sqlite'))
  try {
    db.exec('DROP TABLE mailbox_moves; PRAGMA user_version=1')
    const bot=letter(f.path('unit')),worker=letter(f.path('_workers','agent'))
    bot.create()
    worker.create()
    writeFileSync(session,JSON.stringify({[uuid]:{id:uuid,bot:'unit'}}))
    mkdirSync(f.path('_sessions',uuid),{recursive:true})
    writeFileSync(log,'{"kind":"prompt"}\n')
    expect(ledger.hasMail()).toBe(false)
    expect(ledger.read(bot.box)).toBe(bot.line)
    expect(ledger.write(worker.box,'')).toBe(false)
    expect(ledger.write(log,'')).toBe(false)
    expect(ledger.managed(f.path('_sessions','invalid','log.jsonl'))).toBe(false)
    expect(ledger.managed(f.path('_trash','unit','inbox.jsonl'))).toBe(false)
    writeFileSync(base,'{"manual":true}')
    expect(()=>ledger.storage('migrate')).toThrow('external change')
    expect(readFileSync(base,'utf8')).toBe('{"manual":true}')
    writeFileSync(base,'{}')
    writeFileSync(log,'bad record\n')
    expect(()=>ledger.storage('migrate')).toThrow('invalid JSON')
    expect(ledger.hasMail()).toBe(false)
    expect(db.query('SELECT path FROM files').values()).toEqual([['_seen.json']])
    writeFileSync(log,'{"kind":"prompt"}\n')
    const upgraded=ledger.storage('migrate')
    expect(upgraded.counts).toMatchObject({'inbox.jsonl':2,message_bodies:2,'_sessions.json':1,session_logs:1})
    expect(ledger.hasMail()).toBe(true)
    expect(ledger.storage('migrate').counts).toEqual(upgraded.counts)
    expect(ledger.read(worker.body)).toBe(readFileSync(worker.body,'utf8'))
    writeFileSync(bot.body,'external')
    expect(()=>ledger.storage('migrate')).toThrow('external change')
    expect(()=>ledger.storage('rollback')).toThrow('external change')
    expect(readFileSync(bot.body,'utf8')).toBe('external')
  } finally { db.close() }
})

test('new body, inbox and session logs commit together and recover interrupted exports', () => {
  using f=fixture()
  const ledger=makeLedger(f.path(),fn=>fn()),msg=letter(f.path('unit'))
  const uuid=crypto.randomUUID(),log=f.path('_sessions',uuid,'log.jsonl')
  const session=f.path('_sessions.json'),entry='{"kind":"new"}\n'
  ledger.storage('migrate')
  function insert() {
    ledger.write(session,JSON.stringify({[uuid]:{id:uuid,bot:'unit'}}))
    ledger.write(log,entry)
    ledger.write(msg.body,'# hello\n')
    ledger.write(msg.box,msg.line)
  }
  expect(()=>ledger.transaction(()=>{ insert(); throw Error('abort') })).toThrow('abort')
  for (const path of [session,log,msg.box,msg.body]) expect(existsSync(path)).toBe(false)
  ledger.transaction(insert)
  expect(statSync(f.path('_sessions',uuid)).mode & 0o777).toBe(0o700)
  expect(statSync(f.path('unit','messages')).mode & 0o777).toBe(0o700)
  expect(statSync(msg.body).mode & 0o777).toBe(0o600)
  expect(()=>ledger.write(msg.body,'overwrite')).toThrow('message body exists')
  const db=new Database(f.path('.deep-store','ledger.sqlite'))
  try {
    db.run("UPDATE files SET dirty=1,base='-'")
    for (const path of [session,log,msg.box,msg.body]) unlinkSync(path)
  } finally { db.close() }
  ledger.storage('verify')
  expect(readFileSync(msg.body,'utf8')).toBe('# hello\n')
  expect(readFileSync(log,'utf8')).toBe(entry)
  ledger.write(log,entry+entry)
  ledger.storage('rollback')
  expect(ledger.hasMail()).toBe(false)
  expect(readFileSync(msg.box,'utf8')).toBe(msg.line)
  expect(readFileSync(log,'utf8')).toBe(entry+entry)
})

test('rename, archive, reuse and restore preserve mail without collecting orphaned files', () => {
  using f=fixture()
  const ledger=makeLedger(f.path(),fn=>fn())
  const a=f.path('first'),b=f.path('second'),archive=f.path('_trash','second-20260101-010101')
  const worker=f.path('_workers','worker'),m=letter(a),n=letter(b),w=letter(worker)
  m.create()
  w.create()
  mkdirSync(f.path('_trash'))
  const orphan=letter(a,'m0000000000-000000').body
  writeFileSync(orphan,'untracked')
  expect(ledger.storage('migrate').counts?.message_bodies).toBe(2)
  expect(()=>ledger.write(orphan,'changed')).toThrow('external change')
  expect(()=>ledger.transaction(()=>{ledger.moveMailbox(a,b); throw Error('abort')})).toThrow('abort')
  expect(existsSync(m.body)).toBe(true)
  expect(existsSync(b)).toBe(false)
  ledger.moveMailbox(a,b)
  expect(ledger.read(n.box)).toBe(n.line)
  expect(readFileSync(n.box,'utf8')).toBe(n.line)
  expect(ledger.read(m.body)).toBeNull()
  expect(ledger.read(n.body)).toBe('첫째 줄\n\n본문 그대로\r\n')
  expect(readFileSync(orphan.replace(a,b),'utf8')).toBe('untracked')
  ledger.moveMailbox(b,archive)
  expect(ledger.read(n.box)).toBeNull()
  ledger.moveMailbox(worker,f.path('_trash','worker-worker-20260101-010101'))
  expect(ledger.storage('verify').counts).toEqual({})
  ledger.write(n.box,'')
  expect(()=>ledger.moveMailbox(archive,b)).toThrow('mailbox move conflict')
  ledger.moveMailbox(b,f.path('_trash','second-20260101-020202'))
  ledger.moveMailbox(archive,b)
  expect(ledger.read(n.box)).toBe(n.line)
  expect(ledger.storage('verify').counts?.message_bodies).toBe(1)
  writeFileSync(n.body,'manual change')
  expect(()=>ledger.moveMailbox(b,a)).toThrow('external change')
  expect(readFileSync(n.body,'utf8')).toBe('manual change')
})

test('pending moves resume on either side of rename and reject replacement directories', () => {
  using f=fixture()
  const ledger=makeLedger(f.path(),fn=>fn())
  ledger.storage('migrate')
  const db=new Database(f.path('.deep-store','ledger.sqlite'))
  try {
    for (const phase of ['prepared','renamed','conflict']) {
      const from=f.path(phase),to=f.path(phase+'-target')
      mkdirSync(from)
      const {dev,ino}=statSync(from,{bigint:true})
      db.run('INSERT INTO mailbox_moves VALUES(?,?,?)',[phase,phase+'-target',dev+'-'+ino])
      if (phase==='renamed') renameSync(from,to)
      if (phase==='conflict') {
        renameSync(from,f.path('other'))
        mkdirSync(from)
        expect(()=>ledger.storage('verify')).toThrow('mailbox move conflict')
        expect(existsSync(to)).toBe(false)
        expect(existsSync(f.path('other'))).toBe(true)
      } else {
        ledger.storage('verify')
        expect(existsSync(to)).toBe(true)
        expect(existsSync(from)).toBe(false)
      }
    }
  } finally { db.close() }
})

test('mail import refuses linked directories and duplicate inbox records', () => {
  using f=fixture()
  const ledger=makeLedger(f.path(),fn=>fn()),m=letter(f.path('unit'))
  m.create()
  writeFileSync(m.box,m.line+m.line)
  expect(()=>ledger.storage('migrate')).toThrow('duplicate id')
  writeFileSync(m.box,m.line.replace('/unit/messages/','/other/messages/'))
  expect(()=>ledger.storage('migrate')).toThrow('invalid message body reference')
  writeFileSync(m.box,m.line)
  renameSync(f.path('unit','messages'),f.path('_private'))
  symlinkSync(f.path('_private'),f.path('unit','messages'))
  expect(()=>ledger.storage('migrate')).toThrow('unsafe ledger directory')
  expect(ledger.hasMail()).toBe(false)
  expect(readFileSync(m.body,'utf8')).toBe('첫째 줄\n\n본문 그대로\r\n')
})

test('mail discovery ignores named pipes and sockets but rejects linked mailbox roots', () => {
  using f=fixture()
  const ledger=makeLedger(f.path(),fn=>fn())
  mkdirSync(f.path('_workers'))
  expect(Bun.spawnSync(["mkfifo",f.path("release")]).exitCode).toBe(0)
  const socket = Bun.listen({unix:f.path("_workers","events"), socket:{data(){}}})
  try {
    expect(ledger.storage('migrate').mode).toBe('sqlite')
    expect(ledger.storage('verify').mode).toBe('sqlite')
    expect(statSync(f.path('release')).isFIFO()).toBe(true)
    expect(statSync(f.path('_workers','events')).isSocket()).toBe(true)
  } finally { socket.stop(true) }
  symlinkSync(f.path('_workers'),f.path('linked'))
  expect(()=>ledger.storage('verify')).toThrow('unsafe ledger directory')
})

test('batched activity preserves ties and empty logs and detects tampered records', () => {
  using f = fixture()
  const ids = ['a','b','empty'].map(name => f.hb('task','add',name).id)
  for (const id of ids.slice(0,2)) {
    mkdirSync(f.path('_tasks',id), {recursive:true})
    const lines = ['first','second'].map(text => JSON.stringify({kind:'comment',by:'user',ts:'2026-12-01T00:00:00Z',text}))
    writeFileSync(f.path('_tasks',id,'log.jsonl'),lines.join('\r\n'))
  }
  const recent = () => f.hb('task','recent','--limit','3')
  const before = recent()
  expect(before.map((r:{task:string})=>r.task)).toEqual([ids[0],ids[1],ids[0]])
  f.storage('migrate')
  expect(recent()).toEqual(before)
  const db = new Database(f.path('.deep-store','ledger.sqlite'))
  try { db.run("UPDATE records SET raw='{}' WHERE path=?",['_tasks/'+ids[0]+'/log.jsonl']) }
  finally { db.close() }
  expect(f.reject('task','recent')).toContain('checksum mismatch')
})

test('SIGKILL during a SQLite write releases the lease and preserves the committed state', async () => {
  using f = fixture()
  const task = f.hb('task','add','before')
  f.storage('migrate')
  const child = Bun.spawn([process.execPath,'-e',`
    import { append_jsonl, ledgerTransaction, p } from './core'
    ledgerTransaction(() => {
      append_jsonl(p('_tasks.jsonl'),{...${JSON.stringify(task)},id:'k1228010000-000001',title:'partial',status:'todo'})
      process.kill(process.pid,'SIGKILL')
    })
  `],{cwd:import.meta.dir,env:f.env,timeout:10000})
  await child.exited
  expect(child.signalCode).toBe('SIGKILL')
  f.storage('verify')
  expect(f.hb('task','list')).toMatchObject([{id:task.id}])
  expect(f.hb('task','add','after').title).toBe('after')
  f.storage('verify')
})
