import { Database } from 'bun:sqlite'
import * as fs from 'node:fs'
import { join, relative, dirname, basename } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export const required: Record<string, string[]> = {
  'inbox.jsonl': ['id', 'ts', 'from', 'to', 'chat', 'type', 'body_file', 'read'],
  '_gates.jsonl': ['id', 'from', 'to', 'title', 'body_file', 'options', 'status', 'seen'],
  '_tasks.jsonl': ['id', 'title', 'owner', 'status', 'deps', 'note'],
  '_runs.jsonl': ['id', 'automation', 'started', 'result'],
}
const roots = ['_tasks.jsonl','_gates.jsonl','_runs.jsonl','_automations.json','_workers.json','_seen.json','_splits.json']
const basePath = (k:string) => roots.includes(k) || /^_tasks\/[\w.-]+\/log\.jsonl$/.test(k) && !k.includes('..')
const mailbox = (k:string) => /^(?:_workers\/)?[a-z0-9][a-z0-9-]{0,24}$/.test(k)
const archive = (k:string) => /^_trash\/[a-z0-9][a-z0-9-]*$/.test(k)
const sessionLog = /^_sessions\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/log\.jsonl$/
const body = (k:string) => /^m[a-zA-Z0-9-]+\.md$/.test(basename(k)) &&
  basename(dirname(k))==='messages' && mailbox(dirname(dirname(k)))
const managed = (k:string,mail=true) => basePath(k) || mail && (
  k==='_sessions.json' || sessionLog.test(k) || body(k) || basename(k)==='inbox.jsonl' && mailbox(dirname(k)))
const hash = (s:string|null) => s === null ? '-' : createHash('sha256').update(s).digest('hex')
const stat = (path:string) => fs.lstatSync(path,{throwIfNoEntry:false})
function safeDir(home:string,dir:string) {
  let path=home
  for (const part of dir.split('/')) {
    if (part==='.') continue
    if (part==='..' || !part) throw Error('unsafe ledger directory')
    path=join(path,part)
    const info=stat(path)
    if (!info) return false
    if (!info.isDirectory()) throw Error('unsafe ledger directory: '+dir)
  }
  return true
}
function mirror(home:string,k:string) {
  safeDir(home,dirname(k))
  return join(home,k)
}
function disk(path:string) {
  const info=stat(path)
  if (!info) return null
  if (!info.isFile()) throw Error('unsafe ledger file: '+path)
  const bytes = fs.readFileSync(path)
  const text = bytes.toString()
  if (!Buffer.from(text).equals(bytes)) throw Error('invalid UTF-8: '+path)
  return text
}
function records(k:string,s:string) {
  if (body(k)) return [{raw:s,id:null}]
  const lines = k.endsWith('.jsonl') ? s.match(/[^\n]*\n|[^\n]+$/g) ?? [] : [s]
  return lines.map((raw,i) => {
    let obj
    try { obj = JSON.parse(raw) } catch { throw Error('invalid JSON: '+k+' line '+(i+1)) }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error('invalid record: '+k)
    const name=basename(k)
    if (required[name]?.some(field=>!Object.hasOwn(obj,field))) throw Error('incomplete record: '+k+' line '+(i+1))
    const keyed = k.endsWith('.jsonl') && (!k.includes('/') || name==='inbox.jsonl')
    if (keyed && (typeof obj.id !== 'string' || !obj.id)) throw Error('missing id: '+k)
    return { raw, id:keyed ? obj.id : null }
  })
}
function save(db:Database,k:string,s:string,old:string,dirty:number) {
  const rows = records(k,s)
  // JSONL ledgers have stable IDs. Plain JSON and per-ticket logs use their ordinal.
  const indexes = new Map<string|number,number>()
  rows.forEach(({id},i) => {
    const key = id ?? i
    if (indexes.has(key)) throw Error('duplicate id: '+k+' line '+(i+1))
    indexes.set(key,i)
  })
  type Stored = {seq:number,id:string|null,raw:string}
  const previous = db.query<Stored, [string]>('SELECT seq,id,raw FROM records WHERE path=? ORDER BY seq').all(k)
  const retained = new Map<number,Stored>()
  const slots:number[] = []
  const remove = db.query('DELETE FROM records WHERE path=? AND seq=?')
  previous.forEach((row,i) => {
    const next = indexes.get(row.id ?? i)
    if (next === undefined) remove.run(k,row.seq)
    else {
      retained.set(next,row)
      slots.push(row.seq)
    }
  })
  // Sequence numbers need only preserve order. Expiring old runs leaves the tail untouched.
  const start = (slots.at(-1) ?? -1) + 1
  const sequence = (i:number) => slots[i] ?? start + i - slots.length
  // Park moved rows inside the transaction so swaps cannot collide on (path,seq).
  const park = db.query('UPDATE records SET seq=? WHERE path=? AND seq=?')
  for (const [i,row] of retained) {
    if (row.seq !== sequence(i)) {
      const temporary = -1-row.seq
      park.run(temporary,k,row.seq)
      row.seq = temporary
    }
  }
  const insert = db.query('INSERT INTO records VALUES(?,?,?,?)')
  const update = db.query('UPDATE records SET seq=?,raw=? WHERE path=? AND seq=?')
  rows.forEach(({raw,id},i) => {
    const prior = retained.get(i), seq = sequence(i)
    if (!prior) insert.run(k,seq,id,raw)
    else if (prior.seq !== seq || prior.raw !== raw) update.run(seq,raw,k,prior.seq)
  })
  db.run(`INSERT INTO files VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET
    base=excluded.base,digest=excluded.digest,dirty=excluded.dirty`,[k,old,hash(s),dirty])
}
function verified(k:string,s:string,digest:string) {
  if (hash(s)!==digest) throw Error('ledger checksum mismatch: '+k)
  return s
}
function load(db:Database,k:string) {
  const info = db.query<{ digest: string }, [string]>('SELECT digest FROM files WHERE path=?').get(k)
  if (!info) return null
  const s = db.query('SELECT raw FROM records WHERE path=? ORDER BY seq').values(k).flat().join('')
  return verified(k,s,info.digest)
}
function validateMove(src:string,dst:string) {
  if (!(mailbox(src) && (mailbox(dst) || archive(dst)) || archive(src) && mailbox(dst)))
    throw Error('unsafe mailbox move')
}
function identity(path:string) {
  const info=fs.lstatSync(path,{bigint:true,throwIfNoEntry:false})
  if (!info) return null
  if (!info.isDirectory()) throw Error('unsafe mailbox directory')
  return info.dev+'-'+info.ino
}
// The move and the new database paths are committed together. Replay also handles
// a crash between rename and acknowledgement, without adopting a replacement dir.
function finishMoves(db:Database,home:string) {
  for (const {src,dst,identity:expected} of db.query<{ src: string; dst: string; identity: string }, []>('SELECT * FROM mailbox_moves').all()) {
    validateMove(src,dst)
    const from=mirror(home,src),to=mirror(home,dst)
    const before=identity(from),after=identity(to)
    if (before===expected && !after) fs.renameSync(from,to)
    else if (before || after!==expected) throw Error('mailbox move conflict: '+src)
    db.run('DELETE FROM mailbox_moves WHERE src=?',[src])
  }
}
function schema(db:Database) {
  const version=db.query('PRAGMA user_version').values()[0][0]
  if (version!==1 && version!==2) throw Error('unknown ledger schema')
  return version===2
}
function publish(db:Database,home:string,mail:boolean) {
  if (mail) finishMoves(db,home)
  for (const row of db.query<{ path: string; base: string; digest: string }, []>('SELECT * FROM files WHERE dirty=1').all()) {
    const k = row.path
    if (!managed(k,mail)) throw Error('unexpected ledger path')
    const path = mirror(home,k), current = hash(disk(path))
    if (current!==row.digest) {
      if (current!==row.base || body(k) && current!=='-') throw Error('external change: '+k)
      const tmp = path+'.'+randomUUID()
      fs.mkdirSync(dirname(path),{recursive:true,mode:0o700})
      const data = load(db,k)!
      const fd = fs.openSync(tmp,'wx',0o600)
      try {
        try { fs.writeFileSync(fd,data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
        if (current==='-') fs.linkSync(tmp,path)
        else fs.renameSync(tmp,path)
      } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) }
    }
    db.run('UPDATE files SET dirty=0,base=digest WHERE path=?',[k])
  }
}
// Never follow a body_file supplied by a message, or sweep up orphaned Markdown.
function mailPaths(home:string,folder:string,reference=folder) {
  const k=folder+'/inbox.jsonl', text=disk(mirror(home,k))
  if (text===null) return []
  const keys=[k]
  for (const {raw,id} of records(k,text)) {
    const path=JSON.parse(raw).body_file
    if (!/^m[a-zA-Z0-9-]+$/.test(id) || path!==join(home,reference,'messages',id+'.md'))
      throw Error('invalid message body reference: '+k)
    keys.push(folder+'/messages/'+id+'.md')
  }
  return keys
}
function paths(home:string,mail:boolean) {
  const keys=roots.filter(k=>stat(join(home,k)))
  const names=(dir:string)=>safeDir(home,dir) ? fs.readdirSync(join(home,dir)) : []
  for (const dir of mail ? ['_tasks','_sessions'] : ['_tasks']) {
    for (const name of names(dir)) {
      const k=dir+'/'+name+'/log.jsonl'
      if (managed(k,mail) && stat(mirror(home,k))) keys.push(k)
    }
  }
  if (mail) {
    if (stat(join(home,'_sessions.json'))) keys.push('_sessions.json')
    for (const dir of ['.','_workers']) {
      for (const name of names(dir)) {
        const folder=join(dir,name)
        if (!mailbox(folder)) continue
        const info=stat(join(home,folder))
        // Skip FIFOs, sockets and devices. Reject symlinks through safeDir as before.
        if (info?.isDirectory() || info?.isSymbolicLink()) keys.push(...mailPaths(home,folder))
      }
    }
  }
  return keys
}
function source(home:string,k:string) {
  const s=disk(mirror(home,k))
  if (s===null) throw Error('missing mirror: '+k)
  return s
}
function verify(db:Database,home:string,mail:boolean) {
  if (db.query('PRAGMA integrity_check').values().flat().join()!=='ok') throw Error('SQLite integrity check failed')
  if (db.query('SELECT 1 FROM records r LEFT JOIN files f ON f.path=r.path WHERE f.path IS NULL LIMIT 1').get())
    throw Error('untracked ledger records')
  const keys = new Set(paths(home,mail))
  const counts:Record<string,number> = {}
  for (const {path:k} of db.query<{ path: string }, []>('SELECT path FROM files').all()) {
    if (!managed(k,mail) || !keys.delete(k)) throw Error('missing mirror: '+k)
    const s = load(db,k)!
    if (s!==source(home,k)) throw Error('external change: '+k)
    const name = body(k) ? 'message_bodies' : k.endsWith('/inbox.jsonl') ? 'inbox.jsonl' :
      sessionLog.test(k) ? 'session_logs' : k.includes('/') ? 'task_logs' : k
    counts[name]=(counts[name]??0)+(body(k) ? 1 : k.endsWith('.jsonl') ? records(k,s).length : Object.keys(JSON.parse(s)).length)
  }
  if (keys.size) throw Error('untracked ledger: '+[...keys][0])
  return counts
}
function migrate(db:Database,home:string,upgrade:boolean) {
  return db.transaction(()=>{
    if (upgrade) verify(db,home,false)
    db.exec('CREATE TABLE IF NOT EXISTS mailbox_moves(src TEXT PRIMARY KEY,dst TEXT UNIQUE,identity TEXT NOT NULL); PRAGMA user_version=2')
    for (const k of paths(home,true)) {
      if (upgrade && basePath(k)) continue
      const s=source(home,k)
      save(db,k,s,hash(s),0)
    }
    return verify(db,home,true)
  })()
}
export function makeLedger(home:string,exclusive:<T>(fn:()=>T)=>T) {
  const dir = join(home,'.deep-store'), file = join(dir,'ledger.sqlite')
  const deferred:Array<()=>void> = []
  let active:Database|null = null, depth=0, mail=false
  function open() {
    if (!safeDir(home,'.deep-store') || !stat(file)?.isFile()) throw Error('unsafe ledger database')
    return new Database(file,{readwrite:true,create:false})
  }
  function transaction<T>(fn:()=>T):T {
    if (depth) return fn()
    return exclusive(()=>{
      depth++
      try {
        if (!stat(dir)) return fn()
        const db=open()
        try {
          db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL')
          mail=schema(db)
          publish(db,home,mail)
          active=db
          const result=db.transaction(fn)()
          publish(db,home,mail)
          for (const done of deferred) done()
          return result
        } finally { active=null; mail=false; db.close() }
      } finally { deferred.length=0; depth-- }
    })
  }
  function storage(action:string) {
    return exclusive(()=>{
      let archive:string|undefined
      if (action==='migrate' && !stat(dir)) {
        const stage=dir+'.stage-'+randomUUID()
        fs.mkdirSync(stage,{mode:0o700})
        try {
          const name=join(stage,'ledger.sqlite')
          const db=new Database(name,{create:true,readwrite:true})
          try {
            fs.chmodSync(name,0o600)
            db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE files(path TEXT PRIMARY KEY,base TEXT,digest TEXT,dirty INTEGER); CREATE TABLE records(path TEXT,seq INTEGER,id TEXT,raw TEXT NOT NULL,PRIMARY KEY(path,seq),UNIQUE(path,id)); CREATE INDEX pending ON files(dirty)')
            migrate(db,home,false)
          } finally { db.close() }
          fs.renameSync(stage,dir)
        } catch(e) { fs.rmSync(stage,{recursive:true,force:true}); throw e }
      }
      if (!stat(dir)) {
        if (action==='verify') throw Error('SQLite inactive')
        return {mode:'json'}
      }
      const db=open()
      let counts
      try {
        const enabled=schema(db)
        publish(db,home,enabled)
        counts=action==='migrate' && !enabled ? migrate(db,home,true) : verify(db,home,enabled)
      } finally { db.close() }
      if (action==='rollback') {
        archive=dir+'.archive-'+randomUUID()
        fs.renameSync(dir,archive)
      }
      return {mode:archive?'json':'sqlite',counts,archive}
    })
  }
  function moveMailbox(oldFolder:string,newFolder:string) {
    return transaction(()=>{
      const src=relative(home,oldFolder),dst=relative(home,newFolder)
      validateMove(src,dst)
      const from=mirror(home,src),to=mirror(home,dst)
      const expected=identity(from)
      if (!expected || stat(to) || !safeDir(home,dirname(dst))) throw Error('mailbox move conflict: '+src)
      if (!active || !mail) return fs.renameSync(from,to)
      const db=active
      const tracked=(folder:string)=>new Set(db.query('SELECT path FROM files WHERE instr(path,?)=1')
        .values(folder+'/').flat() as string[])
      const old=tracked(src)
      if (tracked(dst).size) throw Error('mailbox already tracked: '+dst)
      // Archived inboxes still refer to the original live directory.
      for (const k of mailPaths(home,src,archive(src) ? dst : src)) {
        const next=dst+k.slice(src.length),s=source(home,k)
        if (mailbox(src) && (!old.delete(k) || load(db,k)!==s)) throw Error('external change: '+k)
        if (mailbox(dst)) {
          let content=s
          if (mailbox(src) && k.endsWith('/inbox.jsonl')) {
            content=records(k,s).map(({raw,id})=>{
              const msg=JSON.parse(raw)
              msg.body_file=join(to,'messages',id+'.md')
              return JSON.stringify(msg)+'\n'
            }).join('')
          }
          save(db,next,content,hash(s),Number(content!==s))
        }
        if (mailbox(src)) {
          db.run('DELETE FROM records WHERE path=?',[k])
          db.run('DELETE FROM files WHERE path=?',[k])
        }
      }
      if (old.size) throw Error('missing mirror: '+[...old][0])
      db.run('INSERT INTO mailbox_moves VALUES(?,?,?)',[src,dst,expected])
    })
  }
  return {
    transaction,storage,moveMailbox,
    // One indexed statement for the activity feed. Preserve task order for tied timestamps.
    taskLogs: (ids:string[]) => transaction(() => {
      if (!active) return null
      const paths = ids.map(id => '_tasks/'+id+'/log.jsonl')
      if (paths.some(k => !basePath(k))) throw Error('invalid task log path')
      const query = active.query<{path:string;digest:string;raw:string},[string]>(`
        SELECT f.path, f.digest, coalesce((
          SELECT group_concat(raw, '') FROM (
            SELECT raw FROM records WHERE path=f.path ORDER BY seq
          )
        ), '') AS raw
        FROM json_each(?) AS requested JOIN files AS f ON f.path=requested.value`)
      const logs = new Map<string,string>()
      for (const {path,raw,digest} of query.iterate(JSON.stringify(paths))) {
        logs.set(path,verified(path,raw,digest))
      }
      return logs
    }),
    hasMail:()=>transaction(()=>mail),
    afterCommit:(fn:()=>void)=>{ if (active) deferred.push(fn); else fn() },
    managed:(path:string)=>managed(relative(home,path)),
    read:(path:string)=>transaction(()=>{
      const k=relative(home,path)
      if (!managed(k)) throw Error('unexpected ledger path')
      return active && managed(k,mail) ? load(active,k) : disk(mirror(home,k))
    }),
    write:(path:string,s:string)=>transaction(()=>{
      const k=relative(home,path)
      if (!managed(k)) throw Error('unexpected ledger path')
      if (!active || !managed(k,mail)) return false
      const before=hash(disk(mirror(home,k)))
      const row=active.query<{ base: string; digest: string }, [string]>('SELECT base,digest FROM files WHERE path=?').get(k)
      if ((row?.base??'-')!==before) throw Error('external change: '+k)
      if (body(k) && row) throw Error('message body exists: '+k)
      if (row?.digest!==hash(s)) save(active,k,s,before,1)
      return true
    })
  }
}
