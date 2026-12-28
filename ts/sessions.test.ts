import {expect,test} from 'bun:test'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync,existsSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

function fixture(local=false){
  const home=mkdtempSync(join(tmpdir(),'deep-session-'))
  const cli=process.env.HB_TEST_CLI??join(import.meta.dir,'dist/deep')
  const env={HOME:home,HB_HOME:home,...(local?{HB_RUNTIME:'local'}:{}),PATH:home+':/usr/bin:/bin',HB_HC:join(home,'hc')}
  writeFileSync(env.HB_HC,'#!/bin/sh\ntouch "$HB_HOME/hc-called"; exit 1\n',{mode:0o700})
  for(const name of ['alpha','beta']){
    mkdirSync(join(home,name))
    writeFileSync(join(home,name,'bot.json'),JSON.stringify({name,agent:'codex',model:'gpt-6.2-sol',effort:'medium',sessionOnly:true,delivery:'off',chats:{home:{}}}))
  }
  writeFileSync(join(home,'codex'),`#!/bin/sh
test "$HB_RUNTIME" = local && test "$HB_LOCAL_SESSION" = 1 || exit 2
cat >/dev/null
echo "$*" >> "$HB_HOME/argv"
test ! -f "$HB_HOME/fail" || exit 3
echo '{"type":"thread.started","thread_id":"12345678-1234-4321-a123-123456789abc"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"mock reply"}}'
echo '{"type":"turn.completed"}'
`,{mode:0o700})
  function call(ok:boolean,...args:string[]){
    const r=Bun.spawnSync([cli,'--json',...args],{cwd:home,env,stdin:Buffer.from('fixture prompt'),timeout:8000})
    expect(r.exitCode,r.stdout.toString()+r.stderr.toString()).toBe(ok?0:1)
    const reply=JSON.parse(r.stdout.toString())
    return ok?reply.data:reply.error
  }
  const hb=(...args:string[])=>call(true,...args)
  hb('storage','migrate')
  return {home,hb,s:(...args:string[])=>hb('session',...args),fail:(...args:string[])=>call(false,'session',...args),
    [Symbol.dispose](){const called=existsSync(join(home,'hc-called'));rmSync(home,{recursive:true,force:true});expect(called).toBe(false)}}
}
test('independent sessions bind exact engine ID and block replay of an ambiguous turn',()=>{
  using f=fixture()
  const {id}=f.s('new','alpha')
  expect(f.s('ask',id).text).toBe('mock reply')
  f.s('ask',id)
  const argv=readFileSync(join(f.home,'argv'),'utf8')
  expect(argv).not.toContain('fixture prompt')
  expect(argv).toContain('resume')
  expect(argv).toContain('12345678-1234-4321-a123-123456789abc')
  expect(f.s('history',id).events).toHaveLength(4)
  writeFileSync(join(f.home,'fail'),'')
  f.fail('ask',id)
  expect(f.fail('ask',id)).toContain('unconfirmed')
  expect(f.s('abandon',id).turns).toBe(2)
  expect(f.s('close',id).state).toBe('closed')
  f.fail('ask',id)
  expect(f.s('history',id).events).toHaveLength(7)
  expect(statSync(join(f.home,'_sessions',id,'log.jsonl')).mode&0o777).toBe(0o600)
  f.hb('storage','verify')
},20000)
test('session mail never falls through to a terminal or a sibling conversation',()=>{
  using f=fixture()
  const a=f.s('new','alpha').id,b=f.s('new','beta').id,c=f.s('new','beta').id
  const m=f.s('send',a,b)
  expect(m.pushed).toBe(false)
  expect(f.s('inbox',c)).toHaveLength(0)
  f.fail('read',c,m.id)
  f.fail('reply',b,m.id)
  expect(f.hb('check','--bot','beta')).toHaveLength(0)
  expect(f.s('inbox',b)[0].read).toBe(false)
  expect(f.s('read',b,m.id).body).toBe('fixture prompt')
  const reply=f.s('reply',b,m.id)
  expect(reply.reply_to).toBe(m.id)
  expect(f.s('inbox',a)[0].id).toBe(reply.id)
  expect(f.hb('storage','verify').counts.message_bodies).toBe(2)
  f.s('close',a)
  f.fail('reply',b,m.id)
  f.fail('send',b,a)
  expect(f.hb('storage','rollback').mode).toBe('json')
  f.hb('storage','migrate')
  expect(f.s('inbox',a)[0].id).toBe(reply.id)
},20000)
test('sidebar separates conversations, hides closed rows and never exports the engine binding',()=>{
  using f=fixture(true)
  const x=f.s('new','alpha').id,y=f.s('new','alpha').id
  const rows=()=>f.hb('bot','list').find((b:any)=>b.name==='alpha').conversations
  const m=f.s('send',x,y)
  expect(rows().map((r:any)=>r.unread)).toEqual([0,1])
  f.s('read',y,m.id)
  f.s('close',x)
  f.s('ask',y)
  expect(rows()).toMatchObject([{id:y,turns:1,unread:0,state:'detached',terminal:null}])
  expect(rows()[0]).not.toHaveProperty('engineId')
},20000)
