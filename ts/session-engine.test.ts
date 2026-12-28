import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mock = `
  import { basename } from 'node:path'
  import { readFileSync, writeFileSync } from 'node:fs'
  const [exe,...args] = process.argv.slice(2)
  const env = process.env, agent = basename(exe)
  const input = readFileSync(0, 'utf8')
  const cwd = process.cwd()
  const inherited = ['HB_WORKER_RUN','HC_TERMINAL_ID','CODEX_SESSION_ID','CODEX_THREAD_ID',
    'CODEX_TOOL_CALL_ID','CLAUDECODE','CLAUDE_CODE_ENTRYPOINT'].some(k => !!env[k])
  const log = { agent, args, input, cwd, inherited, home:env.HB_HOME, runtime:env.HB_RUNTIME,
    bot:env.HB_BOT, chat:env.HB_CHAT, local:env.HB_LOCAL_SESSION }
  writeFileSync('invocation.json', JSON.stringify(log))
  const id = '12345678-1234-4321-a123-123456789abc'
  const output = obj => console.log(JSON.stringify(obj))
  console.error('PRIVATE_DIAGNOSTIC')
  if (env.CASE === 'billing' || env.CASE === 'login') {
    output({type:'result',subtype:'success',is_error:true,result:env.CASE === 'billing'
      ? "Claude Code can't use your Claude subscription, usually because a payment is past due PRIVATE_DIAGNOSTIC"
      : 'Not logged in PRIVATE_DIAGNOSTIC'})
    process.exit(env.CASE === 'billing' ? 1 : 0)
  }
  if (env.CASE === 'limit') {
    console.error('rate limit exceeded PRIVATE_DIAGNOSTIC')
    process.exit(1)
  }
  if (env.CASE === 'invalid') { console.log('PRIVATE_DIAGNOSTIC'); process.exit(0) }
  if (env.CASE === 'interrupt') {
    if (String(process.ppid) !== env.TEST_PARENT) process.exit(73)
    process.once('SIGTERM', () => { writeFileSync('terminated', 'yes'); process.exit(0) })
    setTimeout(() => process.exit(74), 4000)
    process.kill(process.ppid, 'SIGINT')
  } else if (agent === 'codex') {
    output({type:'thread.started',thread_id:id})
    if (env.CASE === 'multiple') output({type:'thread.started',thread_id:id})
    output({type:'turn.started'})
    output({type:'item.completed',item:{type:'agent_message',text:'progress',phase:'commentary'}})
    output({type:'item.completed',item:{type:'command_execution',text:'private tool output'}})
    if (env.CASE !== 'commentary') output({type:'item.completed',item:{type:'agent_message',text:'최종 답변'}})
    if (env.CASE !== 'incomplete') output({type:env.CASE==='error'?'turn.failed':'turn.completed'})
  } else {
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:env.CASE==='error',
      session_id:id,result:'최종 답변'}, null, 2))
  }
  if (env.CASE === 'exit') process.exit(19)
`

// The runner's entire PATH consists of these two fake commands, including in failure tests.
function isolated(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'hb-session-'))
  try {
    for (const exe of ['codex', 'claude']) writeFileSync(join(dir, exe),
      '#!/bin/sh\nexec "$TEST_BUN" "$HB_HOME/fake.js" "$0" "$@"\n', { mode: 0o700 })
    writeFileSync(join(dir, 'fake.js'), mock)
    const out = Bun.spawnSync([process.execPath, '-e', `
      import assert from 'node:assert/strict'
      import { existsSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
      import { join } from 'node:path'
      import { runTurn } from './session-engine'
      process.env.TEST_PARENT = String(process.pid)
      const cwd = process.env.HB_HOME
      const read = () => JSON.parse(readFileSync(join(cwd,'invocation.json'),'utf8'))
      const id = '12345678-1234-4321-a123-123456789abc'
      const other = '09876543-1234-4321-a123-123456789abc'
      const prompt = 'private text\\n둘째 줄 --resume shell & *'
      const base = { agent:'codex', model:'gpt-test', effort:'high', bot:'test-bot', chat:'side', cwd, engineId:null }
      const claude = {...base, agent:'claude', model:'sonnet'}
      const call = spec => runTurn(spec,prompt)
      ${code}
    `], { cwd: import.meta.dir, timeout: 12000, env: { PATH: dir, HOME: dir, HB_HOME: dir, TEST_BUN: process.execPath,
      HB_BOT: 'outer', HB_CHAT: 'home', HB_WORKER_RUN: 'old', HC_TERMINAL_ID: 'old', CODEX_THREAD_ID: 'old',
      CODEX_SESSION_ID: 'old', CODEX_TOOL_CALL_ID: 'old', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'old' } })
    expect(out.exitCode, out.stderr.toString() + out.stdout.toString()).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('Codex and Claude receive the exact prompt on stdin and resume by ID only', () => isolated(`
  for (const spec of [base,claude]) {
    for (const engineId of [null,id]) {
      const chat = engineId ? 'session:'+other : spec.chat
      const workdir = engineId ? join(cwd,'project with spaces') : null
      assert.deepEqual(await call({...spec,chat,workdir,engineId}), {engineId:id,text:'최종 답변'})
      const log = read()
      assert.deepEqual({...log, args:undefined}, {agent:spec.agent,args:undefined,input:prompt,cwd:realpathSync(cwd),
        inherited:false,home:cwd,runtime:'local',bot:'test-bot',chat,local:'1'})
      const args = log.args
      assert.equal(args.some(a => a.includes('private text') || a === '--last'),false)
      assert.equal(args.includes(id), !!engineId)
      assert.equal(args.includes(other),false)
      assert.equal(args.includes('--add-dir'),!!workdir)
      if (workdir) assert.equal(args[args.indexOf('--add-dir')+1],workdir)
      assert.equal(args.includes(spec.model),true)
      if (spec.agent === 'codex') {
        assert.equal(args[0],'exec')
        assert.equal(args.includes('resume'),!!engineId)
        if (workdir) assert.ok(args.indexOf('--add-dir') < args.indexOf('resume'))
        assert.equal(args.includes('--json'),true)
        assert.equal(args.includes('model_reasoning_effort="high"'),true)
        assert.equal(args.at(-1),'-')
        if (engineId) assert.equal(args.at(-2),id)
      } else {
        assert.equal(args.includes('-p'),true)
        assert.equal(args[args.indexOf('--output-format')+1],'json')
        assert.equal(args[args.indexOf('--effort')+1],'high')
        assert.equal(args.includes('--resume'),!!engineId)
        if (engineId) assert.equal(args[args.indexOf('--resume')+1],id)
      }
    }
  }
`), 15000)

test('invalid engine selection or ambiguous session does not launch a process', () => isolated(`
  for (const patch of [{agent:'other'},{model:''},{model:'--last'},{effort:'wrong'},{engineId:''},
                       {engineId:'--last'},{engineId:'codex-last'},{engineId:undefined},
                       {chat:'session:other'},{workdir:'--last'}]) {
    await assert.rejects(call({...base,...patch}))
  }
  assert.equal(existsSync(join(cwd,'invocation.json')),false)
`))

test('wrong sessions, nonzero exits, incomplete replies and malformed output fail closed', () => isolated(`
  for (const spec of [base,claude]) {
    process.env.CASE = 'normal'
    await assert.rejects(call({...spec,engineId:other}), /session ID mismatch/)
    for (const scenario of ['error','invalid','exit']) {
      process.env.CASE = scenario
      await assert.rejects(call(spec), err => !String(err).includes('PRIVATE_DIAGNOSTIC'))
    }
  }
  for (const scenario of ['incomplete','multiple','commentary']) {
    process.env.CASE = scenario
    await assert.rejects(call(base))
  }
  unlinkSync(join(cwd,'codex'))
  await assert.rejects(call(base))
`), 15000)

test('interrupt terminates only the child group and removes signal listeners', () => isolated(`
  const signals = ['SIGINT','SIGTERM','SIGHUP']
  const counts = () => signals.map(s => process.listenerCount(s))
  const before = counts()
  process.env.CASE = 'interrupt'
  await assert.rejects(call(base), /interrupted/)
  assert.deepEqual(counts(),before)
  assert.equal(readFileSync(join(cwd,'terminated'),'utf8'),'yes')
`), 15000)

test('Claude diagnostics use fixed messages without disclosing provider output', () => isolated(`
  for (const [scenario, expected] of [['billing','결제'], ['login','로그인'], ['limit','한도'], ['exit','확인할 수 없습니다']]) {
    process.env.CASE = scenario
    await assert.rejects(call(claude), err => {
      const message = String(err)
      return message.includes(expected) && !message.includes('PRIVATE_DIAGNOSTIC') &&
        !message.includes('최종 답변') && !message.includes('payment is past due') &&
        (scenario !== 'billing' || message.includes('exit 1'))
    })
  }
`), 15000)
