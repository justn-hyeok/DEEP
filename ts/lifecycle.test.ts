import {childrenClear} from './worker-children'
import {expect,test} from 'bun:test'
import {grace,exitCommand,handoff} from './lifecycle'
import type {Message} from './records'

test('continuous grace is bound to one identity and turn',()=>{
  const first=grace(undefined,'run',100)!
  expect(grace(first,'run',300099)?.requested).toBeUndefined()
  expect(grace(first,null,200)).toBeUndefined()
  expect(grace(first,'other',300100)?.since).toBe(300100)
  const sent=grace(first,'run',300100)
  expect(sent?.requested).toBe(300100)
  expect(grace(sent,'run',600100)).toBe(sent)
})
test('a final acknowledged handoff must be the latest from this worker',()=>{
  const msg={from:'worker',to:'bot',workerRun:'id',read:true,type:'status',readyToExit:true,id:'m'} as Message
  const check=(change:Partial<Message>)=>handoff([msg,{...msg,...change}],'worker','bot','id')
  expect(check({})).toBe('m')
  for(const change of [{read:false},{archived:true},{workerRun:'old'},{readyToExit:false},{type:'question'},{error:'failed'}])
    expect(check(change)).toBeNull()
})
test('only exact local idle engine bindings can receive slash commands',()=>{
  const t={address:'t1',state:'live',pid:10,turn:1,created_ms:1,labels:{'hb.worker':'worker','deep.run':'id'},
    status:{app:'codex',state:'idle'},foreground:{pid:12,argv:['codex']}}
  const check=(change:Partial<typeof t>)=>exitCommand({...t,...change},'worker','id','t1')
  expect(check({})).toBe('/quit')
  expect(check({status:{app:'claude-code',state:'idle'},foreground:{pid:12,argv:['/bin/claude']}})).toBe('/exit')
  for(const state of ['blocked','working','error','unknown']) expect(check({status:{...t.status,state}})).toBeNull()
  expect(check({labels:{...t.labels,'deep.run':'old'}})).toBeNull()
  expect(check({foreground:{pid:12,argv:['zsh']}})).toBeNull()
  expect(check({address:'home/t1'})).toBeNull()
})

import {mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('isolated daemon sends one guarded command after review, read and grace',()=>{
  const home=mkdtempSync(join(tmpdir(),'deep-exit-'))
  const path=(s:string)=>join(home,s)
  const put=(s:string,obj:unknown)=>writeFileSync(path(s),JSON.stringify(obj)+'\n')
  try {
    mkdirSync(path('bot'))
    mkdirSync(path('_tasks/k1'),{recursive:true})
    put('_tasks.jsonl',{id:'k1',title:'check',status:'done',owner:'bot',deps:[],note:null})
    put('_tasks/k1/log.jsonl',{by:'worker',runId:'r1',workerState:'review'})
    put('_workers.json',{worker:{bot:'bot',ticket:'k1',terminal:'t1',runId:'r1'}})
    put('bot/inbox.jsonl',{id:'m1',ts:'now',chat:'home',body_file:'unused',from:'worker',to:'bot',workerRun:'r1',read:true,type:'status',readyToExit:true})
    put('terminal',{address:'t1',state:'live',turn:1,created_ms:1,labels:{'hb.worker':'worker','deep.run':'r1'},
      status:{app:'codex',state:'idle'},foreground:{pid:234,argv:['codex']}})
    writeFileSync(path('hc'),'#!/bin/sh\ncase "$1" in\nget) cat terminal;;\nls) echo \'{"terminals":[{"address":"t1","state":"live"}]}\';;\nsend) echo "$@" >> sent;;\n*) exit 1;;\nesac\n',{mode:0o700})
    writeFileSync(path('ps'),'#!/bin/sh\necho "234 1"\n',{mode:0o700})
    const tick=()=>{
      const cmd='import {retireWorkers} from '+JSON.stringify(join(import.meta.dir,'lifecycle.ts'))+'; retireWorkers()'
      const r=Bun.spawnSync([process.execPath,'-e',cmd],{cwd:home,env:{HOME:home,HB_HOME:home,HB_HC:path('hc'),PATH:home+':/usr/bin:/bin'}})
      expect(r.exitCode,r.stderr.toString()).toBe(0)
    }
    tick()
    expect(existsSync(path('sent'))).toBe(false)
    const book='_worker-retirement.json'
    const state=JSON.parse(readFileSync(path(book),'utf8'))
    state.r1.since-=301000
    put(book,state)
    tick()
    tick()
    expect(readFileSync(path('sent'),'utf8')).toBe('send t1 /quit --if idle\n')
  } finally {rmSync(home,{recursive:true,force:true})}
})

test('only a verified leaf helper from this Codex installation is exempt',()=>{
  const tree='234 1\n 456 234\n'
  const sibling=(_:number,name:string)=>'/opt/bin/'+name
  expect(childrenClear(tree,234,'codex',sibling)).toBe(true)
  expect(childrenClear(tree,234,'claude',sibling)).toBe(false)
  expect(childrenClear(tree+'789 456',234,'codex',sibling)).toBe(false)
  expect(childrenClear(tree+'789 234',234,'codex',sibling)).toBe(false)
  expect(childrenClear(tree,234,'codex',(pid,name)=>(pid===234?'/a/':'/b/')+name)).toBe(false)
  expect(childrenClear(tree,234,'codex',(pid,name)=>pid===234?sibling(pid,name):'/opt/bin/ssh')).toBe(false)
  expect(childrenClear(tree,234,'codex',()=>null)).toBe(false)
  expect(childrenClear(tree,234,'codex',()=>{throw Error('exited')})).toBe(false)
  for(const bad of ['','456 234','234 1\n234 1','234 1\nmalformed'])
    expect(childrenClear(bad,234,'codex',sibling)).toBe(false)
})
