import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { requestArgs, sameSource, targetView } from '../mods/xforce-side/split.js'
import { panelCache } from '../mods/syuen-control/control.js'

const hb = process.env.HB_TEST_CLI ?? join(import.meta.dir,'dist/deep')
const thread = 'aaaaaaaa-bbbb-cccc-dddd-000000000001', ticket = 'k1216150200-000001'
const read = (path: string) => readFileSync(path,'utf8')
const save = (path: string, value: unknown) => writeFileSync(path,JSON.stringify(value) + '\n')
const sentinel = 'private-fixture-never-forward'

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'hb-split-'))), home = dir + '/bots', repo = dir + '/repo'
  const registry = home + '/_workers.json', ledger = home + '/_splits.json', tasks = home + '/_tasks.jsonl'
  const source = {name:'helper',pid:1234567,created_ms:1000,turn:3,argv:['codex'],state:'live',status:{app:'codex',state:'working'},
    cwd:home + '/planner', labels:{'herdr.tab':'tb1','revive.agent':'codex','revive.session':thread}}
  const state = {next:2,terms:{t1:source} as Record<string,any>,spaces:[{id:'sp1',name:'repo',folder:repo}]}
  const task = {id:ticket,title:'local change',note:sentinel,owner:'planner',status:'doing',deps:[],project:repo,
    links:['terminal:t1'],done_means:'local tests pass'}
  const env = {HOME:dir,PATH:dir + ':/usr/bin:/bin:' + join(process.execPath,'..'),HB_HOME:home,HB_STUB_DIR:dir,HB_STUB_ADOPT:'1',HB_STUB_INPUT:'',
    HB_HC:join(import.meta.dir,'../tests/stub_hc.js'),HB_HERDR_APP:dir + '/herdr-app',LC_ALL:'en_US.UTF-8'}
  const write = () => save(dir + '/state.json',state)
  const sync = () => Object.assign(state,JSON.parse(read(dir + '/state.json')))
  const command = (args:string[],extra={},cwd=dir) => Bun.spawnSync([hb,'split',...args,'--json'],{env:{...env,...extra},cwd})
  function call(args:string[],extra={},cwd=dir) {
    const result = command(args,extra,cwd)
    expect(result.exitCode,result.stdout.toString() + result.stderr.toString()).toBe(0)
    return JSON.parse(result.stdout.toString()).data
  }
  mkdirSync(home + '/planner',{recursive:true})
  save(home + '/planner/bot.json',{name:'planner',agent:'codex',delivery:'off',chats:{home:{terminal:'t0',tab:'tb1'}}})
  save(tasks,task)
  write()
  writeFileSync(env.HB_HERDR_APP,'#!/bin/sh\nexec "$HB_HC" --as-herdr-app "$@"\n',{mode:0o700})
  writeFileSync(dir + '/codex',`#!/bin/sh
set -e
test -z "$TRANSFER_AUTH"
grep -q '"owner": "'"$HB_BOT"'"' "$HB_HOME/_splits.json"
echo "$*" >> "$HB_HOME/executions"
`,{mode:0o700})
  const git = (...args:string[]) => {
    const r = Bun.spawnSync(['git',...args],{env,cwd:dir})
    expect(r.exitCode,r.stderr.toString()).toBe(0)
  }
  git('init','-q',repo)
  writeFileSync(repo + '/tracked','original')
  git('-C',repo,'add','tracked')
  git('-C',repo,'-c','user.name=t','-c','user.email=t@t','commit','-qm','init')
  const args = () => {
    const request = requestArgs({address:"t1",...state.terms.t1})
    if (!request) throw new Error("fixture did not produce a split request")
    return request.slice(1)
  }
  const runs = () => read(dir + '/calls.jsonl').trim().split('\n').map(line => JSON.parse(line).argv)
  return {
    dir,home,repo,registry,ledger,task,tasks,state,env,args,sync,write,runs,call,command,
    ready() { return call(['ready',ticket],{HB_BOT:'planner',HC_TERMINAL_ID:'t1',CODEX_THREAD_ID:thread}) },
    idle() { source.status.state = 'idle'; source.turn++; write() },
    request(extra={},flags:string[]=[]) { return call([...args(),...flags],extra) },
    list() { return call(['list']) },
    worker(row:any) {
      const w = row.targets[0]
      const who = {HB_BOT:w.name,HC_TERMINAL_ID:w.terminal,TRANSFER_AUTH:sentinel}
      const cwd = JSON.parse(read(registry))[w.name].worktree
      return {accept: (extra={}) => command(['accept',row.id],{...who,...extra},cwd), brief:()=>call(['brief',row.id],who,cwd)}
    },
    [Symbol.dispose]() { rmSync(dir,{recursive:true,force:true}) }
  }
}

test('20 concurrent requests create one gated terminal, one execution and a durable completed route', async () => {
  using f = fixture()
  f.ready(); f.idle()
  const args = [hb,'split',...f.args(),'--json']
  const requests = Array.from({length:20},() => Bun.spawn(args,{env:f.env,stdout:'pipe',stderr:'pipe'}))
  const rows = await Promise.all(requests.map(async child => {
    const text = await new Response(child.stdout).text()
    expect(await child.exited,text).toBe(0)
    return JSON.parse(text).data
  }))
  expect(new Set(rows.map(r => r.id)).size).toBe(1)
  const row = rows[0]
  expect(row.phase).toBe('launching')
  expect(f.runs().filter(a => a[0] === 'run')).toHaveLength(1)
  expect(existsSync(f.home + '/executions')).toBe(false)
  const w = f.worker(row)
  const result = w.accept()
  expect(result.exitCode,result.stdout.toString()+result.stderr.toString()).toBe(0)
  expect(w.accept().exitCode).toBe(1)
  expect(w.brief()).toMatchObject({ticket,remaining:'local change'})
  expect(f.request().phase).toBe('claimed')
  const executed = read(f.home + '/executions')
  expect(executed.trim().split('\n')).toHaveLength(1)
  expect(executed).toContain('--sandbox workspace-write')
  expect(executed + read(f.ledger) + read(f.dir + '/calls.jsonl') + JSON.stringify(w.brief())).not.toContain(sentinel)
  expect(f.runs().flat().join(' ')).not.toMatch(/dangerously|focus|park|close|kill|interrupt|send|keys|attach/)
  const updated = JSON.parse(read(f.tasks))
  expect(updated.links).toContain('worker:' + row.targets[0].name)
  save(f.tasks,{...updated,status:'done'})
  save(f.registry,{})
  const [done] = f.list()
  expect(done.source).toMatchObject({terminal:'t1',thread,created:1000})
  expect(targetView(done,done.targets[0],[],[]).label).toBe('완료')
  expect(read(f.repo + '/tracked')).toBe('original')
},30000)

for (const when of ['before','after']) test('SIGKILL ' + when + ' hc launch never reissues',() => {
  using f = fixture()
  f.ready(); f.idle()
  const killed = f.command(f.args(),{HB_STUB_CRASH:when})
  expect(killed.signalCode).toBe('SIGKILL')
  const [row] = f.list()
  if (when === 'after') {
    expect(row.targets[0].terminal).toBe('t2')
    expect(f.worker(row).accept().exitCode).toBe(0)
    expect(f.worker(row).accept().exitCode).toBe(1)
  } else expect(row.phase).toBe('check')
  f.request()
  expect(f.runs().filter(a => a[0] === 'run')).toHaveLength(1)
  expect(existsSync(f.home + '/executions')).toBe(when === 'after')
},15000)

test('working waits, only same release can continue, ambiguous destinations require an explicit space',() => {
  using f = fixture()
  f.ready()
  const wait = f.request()
  expect(wait.phase).toBe('waiting')
  f.state.spaces.push({...f.state.spaces[0],id:'sp2'})
  f.idle()
  const pick = f.request({},['--resume',wait.id])
  expect(pick.options).toEqual(['sp1','sp2'])
  expect(f.runs().some(a => a[0] === 'run')).toBe(false)
  const row = f.request({},['--resume',wait.id,'--space','sp2'])
  expect(row.targets[0].space).toBe('sp2')
  expect(f.worker(row).accept().exitCode).toBe(0)
},15000)

for (const issue of ['typing','dirty','new file','offline','turn','blocked','headless','changed ticket','conversation','changed input']) test('preserve source on ' + issue, () => {
  using f = fixture()
  f.ready(); f.idle()
  if (issue === 'dirty') writeFileSync(f.repo + '/tracked','modified')
  if (issue === 'new file') writeFileSync(f.repo + '/local',sentinel)
  if (issue === 'turn') { f.state.terms.t1.turn++; f.write() }
  const row = f.request(issue === 'typing' ? {HB_STUB_INPUT:sentinel} :
    issue === 'offline' ? {HB_STUB_HEADLESS:'1'} : issue === 'blocked' ? {HB_STUB_STATUS:'blocked'} : {})
  if (['dirty','new file','turn','offline','typing'].includes(issue)) {
    expect(['cancelled','check']).toContain(row.phase)
    expect(f.runs().some(a => a[0] === 'run')).toBe(false)
  } else {
    if (issue === 'conversation') {
      f.sync(); f.state.terms.t1.labels['revive.session'] = thread.slice(0,-1) + '2'; f.write()
      expect(sameSource({address:'t1',...f.state.terms.t1},row.source)).toBe(false)
    }
    if (issue === 'changed ticket') save(f.tasks,{...f.task,title:'changed'})
    expect(f.worker(row).accept(issue === 'changed input' ? {HB_STUB_INPUT:sentinel} :
      issue === 'headless' ? {HB_STUB_ADOPT:''} : {}).exitCode).toBe(1)
    expect(f.list()[0].phase).toBe('check')
  }
  f.sync()
  expect(f.state.terms.t1.state).toBe('live')
  expect(read(f.repo + '/tracked')).toBe(issue === 'dirty' ? 'modified' : 'original')
  if (issue === 'new file') expect(read(f.repo + '/local')).toBe(sentinel)
  expect(existsSync(f.home + '/executions')).toBe(false)
  expect(read(f.ledger)).not.toContain(sentinel)
  expect(f.runs().flat().join(' ')).not.toMatch(/focus|park|close|kill|interrupt|send|keys|attach/)
},15000)

test('existing assignments remain coordinated as a group, no work starts',() => {
  using f = fixture()
  f.state.terms.t1.labels = {'herdr.tab':'tb1'}
  const workers: Record<string,any> = {}
  for (const [i,name] of ['web','core'].entries()) {
    const terminal = 'tw' + i, space = 'sp' + i
    workers[name] = {terminal,controller:'t1',bot:'planner',space}
    f.state.terms[terminal] = {...f.state.terms.t1,name,labels:{'hb.worker':name,'herdr.space':space}}
  }
  save(f.registry,workers)
  writeFileSync(f.tasks,['web','core'].map((name,i) => JSON.stringify({...f.task,id:ticket.slice(0,-1)+i,
    links:['worker:'+name]})).join('\n')+'\n')
  f.write()
  const r = f.request()
  expect(r.phase).toBe('linked')
  expect(r.source.thread).toBeNull()
  expect(r.source.pid).toBe(1234567)
  expect(sameSource({address:'t1',...f.state.terms.t1},r.source)).toBe(true)
  expect(sameSource({address:'t1',...f.state.terms.t1,pid:42},r.source)).toBe(false)
  expect(r.targets.map((t:any) => t.name)).toEqual(['web','core'])
  expect(r.tickets).toHaveLength(2)
  expect(f.runs().some(a => a[0] === 'run')).toBe(false)
})

test('controller cache rejects reused conversations and stale manual routes',() => {
  const cache = panelCache()
  const ss = [{id:'bots',folder:'/bots',tabs:[{id:'tab'}]},{id:'space',folder:'/repo',tabs:[]}]
  const terms = [{address:'t1',state:'live',created_ms:1,labels:{'hb.bot':'planner','revive.session':thread}},
    {address:'t2',state:'live',labels:{'hb.worker':'w','hb.split':'s','hb.controller':'t1'}}]
  const ws = {w:{terminal:'t2',bot:'planner',space:'space',controller:'t1',split:'s',source:{created:1,thread}}}
  const run = () => cache(ss,terms,ws,'/bots',[{tab:'tab',terminal:'t1'}],()=>'t9')
  expect(run()[0].terminal).toBe('t1')
  terms[0].labels['revive.session'] = 'other'
  expect(run()).toEqual([])
})

test('reused terminal, unauthorized sender, secret-like scope and worker without a release cannot launch',() => {
  using f = fixture()
  expect(f.command(['ready',ticket],{HB_BOT:'helper',HC_TERMINAL_ID:'t1',CODEX_THREAD_ID:thread}).exitCode).toBe(1)
  save(f.tasks,{...f.task,title:'password ' + sentinel})
  expect(f.command(['ready',ticket],{HB_BOT:'planner',HC_TERMINAL_ID:'t1',CODEX_THREAD_ID:thread}).exitCode).toBe(1)
  f.idle()
  const stale = f.args()
  f.state.terms.t1.created_ms++
  f.write()
  expect(f.command(stale).exitCode).toBe(1)
  expect(f.command(f.args(),{HB_BOT:'worker'}).exitCode).toBe(1)
  expect(f.request().phase).toBe('check')
  expect(f.runs().some(a => a[0] === 'run')).toBe(false)
  expect(read(f.ledger)).not.toContain(sentinel)
})

test('post-exec death cannot replay an assigned ticket',() => {
  using f = fixture()
  f.ready(); f.idle()
  const row = f.request(), worker = f.worker(row)
  writeFileSync(f.dir + '/codex',read(f.dir + '/codex') + 'kill -9 $$\n')
  expect(worker.accept().signalCode).toBe('SIGKILL')
  expect(worker.accept().exitCode).toBe(1)
  expect(f.request().owner).toBe(row.targets[0].name)
  expect(read(f.home + '/executions').trim().split('\n')).toHaveLength(1)
  expect(f.runs().filter(a => a[0] === 'run')).toHaveLength(1)
},15000)

test('sidebar click starts once, ticket opens inline and navigation is click-only',async () => {
  const {mock} = await import('bun:test')
  using f = fixture()
  f.ready(); f.idle()
  const clicks = new Map(), labels:string[] = [], jumps:any[] = [], work:Promise<void>[] = []
  const cx = {notify(){},stop_propagation(){},spawn(fn:Function){ work.push(fn(cx)) }}
  const element = () => {
    let id = ''
    const el:any = new Proxy({}, {get:(_,method) => (...a:any[]) => {
      if (method === 'id') id = a[0]
      if (method === 'on_click') clicks.set(id,() => a[0]({},cx))
      if (method === 'child' && typeof a[0] === 'string') labels.push(a[0])
      if (method === 'when' && a[0]) a[1](el)
      return el
    }})
    return el
  }
  const terms = () => Object.entries(f.state.terms).map(([address,t]) => ({...t,address,status:t.status.state}))
  mock.module('gpui-kit',()=>({View:class {},div:element}))
  mock.module('gpui-base',()=>({v_flex:element,h_flex:element,InputState:{},Input:{},Avatar:{},AvatarImage:{},AvatarFallback:{},Popup:{}}))
  mock.module('herdr',()=>({openOverlay(){},closeOverlay(){},terminals:terms,spaces:()=>f.state.spaces,agents:()=>terms(),layout:()=>({}),
    props:null,exec:null,hc:null,focused:null,appHome:null,readTextFile:null,watchFolder:null,theme:null,checking:null,
    setAgentOrder:null,window:null,shared:()=>({}),setShared:null,settings:null,home:null,
    run:(name:string,args:any)=>jumps.push([name,args])}))
  try {
    const Side = (await import('../mods/xforce-side/main.js')).default
    const ui:any = new Side()
    Object.assign(ui,{bots:[{name:'planner',agent:'codex'}],cfg:{hb_bin:hb},splitting:new Set(),transfers:[],
      hb:async (args:string[])=>args[0] === 'task' ? f.task : f.call(args.slice(1))})
    const sub = (splitHome='t0') => ui.subRow({},{name:'planner',agent:'codex',sessionOnly:true,splitHome,chats:{home:{terminal:null}}},{id:'t1',state:'idle',name:'helper'})
    sub('t1')
    expect(clicks.has('split-t1')).toBe(false)
    sub()
    for(let i=0;i<20;i++) clicks.get('split-t1')()
    sub()
    expect(labels).toContain('분리 준비 중')
    expect(work).toHaveLength(1)
    await Promise.all(work)
    const [r] = ui.transfers
    expect(f.worker(r).accept().exitCode).toBe(0)
    f.sync()
    ui.transfers = f.list()
    ui.bots.push({name:'other',agent:'codex'})
    expect(ui.transferRows({},ui.bots[1])).toEqual([])
    ui.transferRows({},ui.bots[0])
    expect(labels).toContain('열기')
    expect(labels).toContain('원본')
    clicks.get('ticket-' + r.id + ticket)()
    await Promise.all(work)
    ui.transferRows({},ui.bots[0])
    expect(labels.join(' ')).toContain(f.task.title)
    expect(jumps).toEqual([])
    clicks.get('open-' + r.id + r.targets[0].name)()
    clicks.get('origin-' + r.id)()
    expect(jumps.map(j=>j[1].terminal)).toEqual(['t2','t1'])
    f.state.terms.t1.created_ms++
    clicks.get('origin-' + r.id)()
    expect(jumps).toHaveLength(2)
  } finally { mock.restore() }
},15000)

test('restart cancels a pending release when the conversation in the same terminal changes',() => {
  using f = fixture()
  f.ready()
  expect(f.request().phase).toBe('waiting')
  expect(f.list()[0].phase).toBe('waiting')
  f.state.terms.t1.labels['revive.session'] = thread.slice(0,-1) + '2'
  f.idle()
  expect(f.list()[0].phase).toBe('cancelled')
  expect(f.request().phase).toBe('check')
  expect(f.runs().some(a => a[0] === 'run' || a[0] === 'send')).toBe(false)
})

const placeholder = 'Ask Codex to do anything\n\n  GPT-6.3-Astra · 작업 중인 폴더\n  한국어 상태 표시\n  ← for agents · ? for shortcuts  ⚠ 상태'
for (const resume of [false,true]) test('no labels, verified parent and delayed registration, resume=' + resume,() => {
  using f = fixture()
  const t = f.state.terms.t1
  t.labels = {'herdr.tab':'tb1'}
  t.pid = process.pid
  if (resume) t.argv = ['codex','resume',thread]
  f.write()
  const wait = f.request()
  expect(wait.phase).toBe('waiting')
  f.ready(); f.idle()
  const row = f.list()[0]
  expect(row.source.thread).toBe(thread)
  const target = f.request({HB_STUB_INPUT:placeholder},['--resume',row.id])
  expect(target.phase).toBe('launching')
  expect(f.worker(target).accept({HB_STUB_INPUT:placeholder,HB_STUB_DELAY:'1'}).exitCode).toBe(0)
  expect(f.runs().filter(a => a[0] === 'run')).toHaveLength(1)
},15000)

test('resume alone, stale parent, home and draft cannot authorize a split',() => {
  using f = fixture()
  const t = f.state.terms.t1
  t.labels = {'herdr.tab':'tb1'}
  t.argv = ['codex','resume',thread]
  f.write()
  expect(f.command(['ready',ticket],{HB_BOT:'planner',HC_TERMINAL_ID:'t1',CODEX_THREAD_ID:thread}).exitCode).toBe(1)
  t.pid = process.pid
  f.write()
  f.ready(); f.idle()
  const draft = placeholder.replace('anything','anything and more')
  expect(f.request({HB_STUB_INPUT:draft}).phase).toBe('cancelled')
  t.pid++
  f.write()
  expect(f.request({HB_STUB_INPUT:placeholder}).phase).toBe('check')
  save(f.home + '/planner/bot.json',{chats:{home:{terminal:'t1',tab:'tb1'}}})
  expect(f.command(f.args()).exitCode).toBe(1)
  expect(f.runs().some(a=>a[0] === 'run')).toBe(false)
},10000)

test('button requests readiness once from verified empty source, then resumes without a user command',() => {
  using f = fixture()
  const t = f.state.terms.t1
  t.status.state = 'idle'
  f.write()
  expect(f.request({HB_STUB_INPUT:sentinel}).phase).toBe('cancelled')
  expect(existsSync(f.dir + '/sent.jsonl')).toBe(false)
  expect(f.request({HB_STUB_INPUT:placeholder}).phase).toBe('asking')
  expect(f.request().phase).toBe('asking')
  const sent = JSON.parse(read(f.dir + '/sent.jsonl'))
  expect(sent.to).toBe('t1')
  expect(sent.text).not.toContain(sentinel)
  expect(f.runs().some(a=>a[0] === 'run')).toBe(false)
  t.status.state = 'working'
  f.write()
  f.ready(); f.idle()
  const [row] = f.list()
  expect(row.phase).toBe('waiting')
  expect(f.request({},['--resume',row.id]).phase).toBe('launching')
},15000)

test('session-only split protects registered home or oldest verified same-tab Codex without changing registration',() => {
  using f = fixture()
  const path = f.home + '/planner/bot.json', config = JSON.parse(read(path))
  config.sessionOnly = true
  save(path,config)
  const before = read(path), terms = f.state.terms
  const copy = (created_ms:number,labels={}) => ({...terms.t1,created_ms,labels:{'herdr.tab':'tb1',...labels}})
  terms.t0 = {...copy(500),state:'finished'}
  terms.t9 = copy(10,{'herdr.tab':'other'})
  terms.t8 = copy(20,{'hb.worker':'other'})
  terms.t7 = {...copy(30),argv:['zsh']}
  terms.t6 = copy(2000)
  const list = () => {
    f.write()
    const result = Bun.spawnSync([hb,'bot','list','--json'],{env:f.env,cwd:f.dir})
    return JSON.parse(result.stdout.toString()).data[0]
  }
  expect(list().splitHome).toBe('t1')
  expect(f.command(f.args()).exitCode).toBe(1)
  expect(f.command(['ready',ticket],{HB_BOT:'planner',HC_TERMINAL_ID:'t1',CODEX_THREAD_ID:thread}).exitCode).toBe(1)
  terms.t5 = copy(900)
  expect(list().splitHome).toBe('t5')
  expect(f.request().phase).toBe('waiting')
  terms.t0 = copy(3000,{'hb.bot':'planner','hb.chat':'home'})
  expect(list().splitHome).toBe('t0')
  expect(read(path)).toBe(before)
  expect(f.runs().some(a=>['send','run','kill'].includes(a[0]))).toBe(false)
},20000)
