import { expect, test } from 'bun:test'
import { watch, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const binary = process.env.HB_TEST_CLI ?? join(import.meta.dir, 'dist/deep')

function fixture(extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hbt-cli-'))
  const stub = join(root, 'tests/stub_hc.js')
  const app = join(dir, 'herdr-app')
  writeFileSync(app, `#!/bin/sh\nexec "$HB_HC" --as-herdr-app "$@"\n`, { mode: 0o700 })
  const env = {
    PATH: process.env.PATH,
    ...process.env,
    HB_HOME: join(dir, 'bots'),
    HB_STUB_DIR: dir,
    HB_HC: stub,
    HB_HERDR_APP: app,
    HB_CLAUDE_JSON: join(dir, 'claude.json'),
    HB_CLAUDE_PROJECTS: join(dir, 'projects'),
    HB_UP_WAIT: '1',
    HB_NOW: '2026-11-24T09:00:00+09:00',
    HB_BOT: '',
    HB_CHAT: '',
    ...extra,
  }
  function run(...cmd: string[]) {
    const r = Bun.spawnSync(cmd, { env, cwd: root })
    expect(r.exitCode, r.stdout.toString() + r.stderr.toString()).toBe(0)
    return r.stdout.toString()
  }
  const ts = (...args: string[]) => JSON.parse(run(binary, ...args, '--json')).data
  return {
    dir,
    env,
    fail(...args: string[]) {
      const result = Bun.spawnSync([binary,...args,'--json'], {env, cwd: root})
      expect(result.exitCode).toBe(1)
      return JSON.parse(result.stdout.toString()).error
    },
    ts,
    run,
    [Symbol.dispose]() {
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('independent CLI processes persist bot, inbox, ticket, gate and schedule', () => {
  using f = fixture()
  f.ts('bot', 'create', 'a', '--delivery', 'inbox')
  f.ts('bot', 'create', 'b')
  const task = f.ts('task', 'add', '테스트')
  f.ts('task', 'update', task.id, '--status', 'doing')
  f.ts('send', '--to', 'a', '--body', 'hello')
  f.ts('send', '--to', 'a', '--body', '안녕')
  f.ts('gate', 'create', '--title', 'choose', '--from', 'b', '--body', 'question')
  f.ts('automations', 'add', 'job', '--schedule', 'hourly', '--cmd', 'true')
  expect(f.ts("bot","list")).toHaveLength(2)
  expect(f.ts("bot","show","b").name).toBe("b")
  expect(f.ts("inbox","a","--full").map((m: {body:string})=>m.body)).toEqual(["hello","안녕"])
  expect(f.ts("task","show",task.id)).toMatchObject({status:"doing",title:"테스트"})
  expect(f.ts("gate","list")).toHaveLength(1)
  expect(f.ts("automations","list")).toHaveLength(1)
  expect(f.ts("needs-you")).toHaveLength(1)
}, 15000)


test('a bot is made with the name a person types, and answers to it', () => {
  using f = fixture()
  const bot = f.ts('bot', 'create', '비서', '--role', '아침 일정 정리')
  expect(bot).toMatchObject({ name: 'biseo', displayName: '비서', role: '아침 일정 정리' })
  expect(f.ts('bot', 'create', '비서', '--effort', 'low')).toMatchObject({ name: 'biseo', effort: 'low', role: '아침 일정 정리' })
  expect(f.ts('bot', 'create', '비 서').name).toBe('bi-seo')
  expect(f.ts('bot', 'create', '日本').name).toBe('bot')
  expect(f.ts('bot', 'create', '漢字').name).toBe('bot-2')
  expect(f.fail('bot', 'edit', 'bot', '--label', '비서')).toContain('biseo')
  expect(f.fail('bot', 'edit', 'biseo', '--role', 'a\nb')).toContain('one line')
  f.ts('send', '--to', '비서', '--body', 'hi')
  expect(f.ts('inbox', 'biseo', '--full')[0].body).toBe('hi')
  f.ts('bot', 'edit', 'bot', '--label', 'mail')
  expect(f.ts('bot', 'show', 'mail').name).toBe('bot')
  expect(f.ts('bot', 'create', 'mail', '--effort', 'low').name).toBe('bot')
  f.ts('automations', 'add', 'watch', '--on-event', 'bot.message', '--bot', '비서', '--from', 'mail', '--cmd', 'true')
  expect(f.ts('automations', 'show', 'watch')).toMatchObject({ bot: 'biseo', msg_from: 'bot' })
  f.ts('bot', 'create', '도우미')
  expect(f.ts('bot', 'defaults', '--agent', 'claude')[0]).not.toHaveProperty('displayName')
  expect(f.ts('bot', 'show', '도우미').name).toBe('doumi')
  expect(f.ts('bot', 'edit', '비서', '--label', '', '--role', '')).not.toHaveProperty('displayName')
  expect(f.ts('bot', 'show', 'biseo')).not.toHaveProperty('role')
}, 15000)

for (const agent of ['claude', 'codex', 'agy']) {
  test(`a new ${agent} bot with a job introduces itself until its SOUL.md is written`, () => {
    using f = fixture()
    const launched = (name: string) => {
      const { terms } = JSON.parse(readFileSync(join(f.dir, 'state.json'), 'utf8'))
      return Object.values<{ argv: string[] }>(terms).findLast(t => t.argv.includes('HB_BOT=' + name))!.argv
    }
    const agents = (name: string) => readFileSync(join(f.dir, 'bots', name, 'AGENTS.md'), 'utf8')
    f.ts('bot', 'create', 'plain', '--agent', agent)
    f.ts('bot', 'up', 'plain')
    expect(launched('plain').join(' ')).not.toContain('First meeting')
    f.ts('bot', 'create', 'new', '--agent', agent, '--role', '메일 {name} 정리')
    f.ts('bot', 'up', 'new')
    expect(launched('new').at(-1)).toContain('First meeting')
    expect(launched('new').at(-2) === '--prompt-interactive').toBe(agent === 'agy')
    expect(agents('new')).toContain('메일 {name} 정리')
    expect(agents('new')).toContain('## First meeting')
    f.ts('bot', 'remove', 'new', '--force')
    f.ts('bot', 'create', 'new', '--agent', agent, '--role', '메일')
    writeFileSync(join(f.dir, 'bots/new/SOUL.md'), '# new\n\nmine\n')
    f.ts('bot', 'up', 'new')
    expect(launched('new').join(' ')).not.toContain('First meeting')
    expect(agents('new')).not.toContain('## First meeting')
  }, 20000)
}

for (const extra of [{}, { HB_RUNTIME: 'local', HB_HC: '/nonexistent/hc' }] as Record<string, string>[]) {
  test(`starter bots stay removed until asked for again${'HB_RUNTIME' in extra ? ', without Herdr too' : ''}`, () => {
    using f = fixture(extra)
    const names = () => f.ts('bot', 'list').map((b: { name: string }) => b.name)
    expect(f.ts('bot', 'defaults', '--agent', 'claude')).toMatchObject([
      { name: 'helper', delivery: 'inbox', displayName: '도우미' }, { name: 'scheduler', automationBot: true, model: 'sonnet' }])
    expect(f.ts('bot', 'defaults', '--agent', 'claude')).toEqual([])
    f.ts('bot', 'remove', '도우미')
    f.ts('bot', 'remove', '예약')
    f.ts('bot', 'create', 'mine', '--delivery', 'inbox')
    f.ts('bot', 'edit', 'mine', '--effort', 'low')
    expect(names()).toEqual(['mine'])
    f.ts('bot', 'defaults', '--agent', 'claude')
    expect(names()).toEqual(['mine', 'scheduler'])
  }, 20000)
}


function workerFixture() {
  const f = fixture()
  const repo = join(f.dir, 'repo')
  mkdirSync(repo)
  f.run('git', 'init', '-q', '-b', 'main', repo)
  f.run('git', '-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init', '--allow-empty')
  for (const name of ['owner', 'sink', 'other']) {
    f.ts('bot', 'create', name, '--agent', 'codex')
    f.ts('bot', 'up', name)
  }
  const config = join(f.dir, 'bots', 'owner', 'bot.json')
  const setSink = (workerReportSink?: string) => {
    const bot = JSON.parse(readFileSync(config, 'utf8'))
    writeFileSync(config, JSON.stringify({ ...bot, workerReportSink }))
  }
  setSink('sink')
  f.ts('worker-start', '--from', 'owner', '--name', 'helper', '--repo', repo, '--agent', 'codex', '--task', 'check routing')
  const state = JSON.parse(readFileSync(join(f.dir, 'state.json'), 'utf8'))
  const worker = Object.values<{ argv: string[] }>(state.terms).find(t => t.argv.includes('HB_BOT=helper'))
  expect(worker?.argv).toContain('HB_BOT=helper')
  expect(worker?.argv).not.toContain('HB_BOT=owner')
  const report = (body: string, ...options: string[]) =>
    f.ts('send', '--from', 'helper', '--to', 'owner', '--type', 'status', '--body', body, ...options)
  const linked = (owner: string) => {
    const { id } = f.ts('task', 'add', 'review', '--owner', owner, '--status', 'doing')
    f.ts('task', 'link', id, 'worker:helper')
    return id
  }
  const comments = (id: string) => f.ts('task', 'show', id).log.filter((r: any) => r.kind === 'comment')
  return Object.assign(f, { report, linked, comments, setSink })
}

test('quiet worker reports enter a read inbox and exactly one linked task without typing', () => {
  using f = workerFixture()
  const own = f.linked('owner'), foreign = f.linked('other')
  const sent = join(f.dir, 'sent.jsonl')
  const before = existsSync(sent) ? readFileSync(sent, 'utf8') : ''
  const body = own + ' regression passed'
  const m = f.report(body)
  expect(m).toMatchObject({ from: 'helper', to: 'sink', read: true, pushed: false, redirected_from: 'owner' })
  expect(f.ts('inbox', 'sink', '--full')[0].body).toBe(body)
  expect(f.ts('inbox', 'sink', '--unread')).toEqual([])
  expect(f.ts('inbox', 'owner')).toEqual([])
  expect(f.comments(own)[0]).toMatchObject({ by: 'helper', text: body })
  expect(f.comments(foreign)).toEqual([])
  f.report('[작업완료] ' + body + '\n')
  expect(f.comments(own)).toHaveLength(1)
  for (const text of ['구현 막힘 없음', '막힘 없습니다.', '남은 것·막힌 것: 없음.', '막힘: 없음.']) {
    expect(f.report(text).to).toBe('sink')
  }
  expect(existsSync(sent) ? readFileSync(sent, 'utf8') : '').toBe(before)
  f.ts('bot', 'edit', 'owner', '--effort', 'high')
  expect(f.report('next').to).toBe('sink')
}, 30000)

test('quiet worker routing preserves intervention, explicit and unrelated messages', () => {
  using f = workerFixture()
  for (const body of ['서버 연결 막힘', '막힘 없음. 승인 요청', '막힘 없습니다. 진행할까요? 내일 재확인 예정', '[중단] stop', 'k1214170451-3cbd55 [결정필요]', '[BLOCKED] review', '승인 요청', '막혔습니다', '다시 시작해 주세요', '도와줄래?']) {
    expect(f.report(body)).toMatchObject({ to: 'owner', pushed: true })
  }
  const explicit = f.report('addressed', '--chat', 'home')
  expect(explicit.to).toBe('owner')
  expect(f.report('reply', '--reply-to', explicit.id).to).toBe('owner')
  for (const type of ['question', 'handoff']) {
    expect(f.ts('send', '--from', 'helper', '--to', 'owner', '--type', type, '--body', 'help').to).toBe('owner')
  }
  for (const sender of ['user', 'other']) {
    expect(f.ts('send', '--from', sender, '--to', 'owner', '--type', 'status', '--body', 'info').to).toBe('owner')
  }
  expect(f.ts('send', '--from', 'helper', '--to', 'other', '--type', 'status', '--body', 'info').to).toBe('other')
  f.setSink()
  expect(f.report('ordinary').to).toBe('owner')
  f.setSink('../owner')
  expect(f.report('intact')).toMatchObject({ to: 'owner', pushed: true })
  expect(f.ts('inbox', 'owner', '--full').at(-1).body).toBe('intact')
  expect(f.ts('inbox', 'sink')).toEqual([])
}, 30000)


test('quiet worker policy archives two free-form replies to a ticketless home handoff', () => {
  using f = workerFixture()
  const original = f.ts('send', '--from', 'owner', '--to', 'other', '--type', 'handoff', '--body', 'Compare the startup cost')
  const before = readFileSync(join(f.dir, 'sent.jsonl'), 'utf8')
  const reports = ['자리 유지 중. 이미 시작 비용 대조를 추가하고 있었고 기존 540회 원본 결과 유지.', '동일 임시 HOME에서 결과 문서 마무리 중.']
  const reply = (text: string) => f.ts('reply', original.id, '--from', 'other', '--body', text)
  const replies = reports.map(reply)
  for (const message of replies) {
    expect(message).toMatchObject({ to: 'sink', from: 'other', reply_to: original.id, read: true, pushed: false })
  }
  expect(f.ts('inbox', 'sink', '--full').map((m: any) => m.body)).toEqual(reports)
  expect(f.ts('inbox', 'owner')).toEqual([])
  expect(readFileSync(join(f.dir, 'sent.jsonl'), 'utf8')).toBe(before)
  for (const text of ['이제 어떻게 할까요?', '접근 권한 승인 요청', '[중단] 실행 실패']) {
    expect(reply(text)).toMatchObject({ to: 'owner', pushed: true })
  }
}, 30000)

test('quiet worker policy archives only unambiguous bot progress replies to matching handoffs', () => {
  using f = workerFixture()
  const task = f.linked('other')
  const send = (type: string, body: string) => f.ts('send', '--from', 'owner', '--to', 'other', '--type', type, '--body', body)
  const reply = (id: string, body: string) => f.ts('reply', id, '--from', 'other', '--body', body)
  const handoff = send('handoff', 'please handle ' + task)
  const body = '티켓 ' + task + '에 진행 기록할게.'
  const result = reply(handoff.id, body)
  expect(result).toMatchObject({ from: 'other', to: 'sink', type: 'reply', reply_to: handoff.id, read: true, pushed: false })
  expect(f.comments(task)).toEqual([])
  expect(f.ts('inbox', 'sink', '--full')[0].body).toBe(body)
  const viaSend = (text: string, ...flags: string[]) =>
    f.ts('send', '--from', 'other', '--to', 'owner', '--type', 'reply', '--reply-to', handoff.id, '--body', text, ...flags)
  expect(viaSend('[완료 보고] ' + task).to).toBe('sink')
  expect(viaSend(body, '--chat', 'home').to).toBe('owner')
  const directed = f.ts('send', '--from', 'owner', '--to', 'other', '--chat', 'home', '--type', 'handoff', '--body', 'explicit')
  expect(reply(directed.id, 'all done').to).toBe('owner')
  expect(reply(handoff.id, body + ' 승인 요청').to).toBe('owner')
  expect(reply(handoff.id, body + ' 확인해 줘.').to).toBe('owner')
  expect(reply(handoff.id, '[진행] k1111111111-abcdef').to).toBe('owner')
  expect(reply(handoff.id, '진행 기록할게').to).toBe('sink')
  expect(reply(handoff.id, task + ' 내용 변경').to).toBe('sink')
  expect(reply(send('question', task).id, body).to).toBe('owner')
  expect(reply(send('handoff', 'no ticket').id, body).to).toBe('sink')
  expect(f.ts('send', '--from', 'sink', '--to', 'owner', '--type', 'reply', '--reply-to', handoff.id, '--body', body).to).toBe('owner')
}, 30000)

test('quiet worker archive and ticket failures preserve the report', () => {
  using f = workerFixture()
  const id = f.linked('owner')
  const root = join(f.dir, 'bots')
  const log = join(root, '_tasks', id, 'log.jsonl')
  mkdirSync(join(root, '_tasks', id), { recursive: true })
  mkdirSync(log)
  const report = f.report(id + ' pass')
  expect(report.warning).toContain('task comment failed')
  expect(f.ts('inbox', 'sink', '--full').at(-1).body).toBe(id + ' pass')
  expect(f.ts('inbox', 'owner')).toEqual([])
  f.setSink('other')
  symlinkSync(f.dir, join(root, 'other', 'inbox.jsonl.lock'))
  const fallback = f.report('archive unavailable')
  expect(fallback.warning).toContain('falling back')
  expect(f.ts('inbox', 'owner', '--full').at(-1).body).toBe('archive unavailable')
}, 30000)

test('delivery off archives without typing, hooking, waking or replaying', () => {
  using f = workerFixture()
  f.ts('bot', 'create', 'sleeping', '--delivery', 'off')
  f.ts('bot', 'edit', 'owner', '--delivery', 'off')
  const owner = join(f.dir, 'bots', 'owner')
  expect(readFileSync(join(owner, 'AGENTS.md'), 'utf8')).toContain('Delivery: off.')
  expect(readFileSync(join(owner, '.claude', 'settings.json'), 'utf8')).not.toContain('hook prompt')
  const task = f.linked('owner')
  const original = f.ts('send', '--from', 'owner', '--to', 'other', '--type', 'handoff', '--body', 'review')
  const sent = join(f.dir, 'sent.jsonl')
  const before = readFileSync(sent, 'utf8')
  const terms = () => Object.keys(JSON.parse(readFileSync(join(f.dir, 'state.json'), 'utf8')).terms)
  const existing = terms()
  f.ts('automations', 'add', 'night', '--schedule', 'hourly', '--to', 'sleeping', '--body', 'check')
  f.ts('automations', 'run', 'night')
  expect(f.ts('inbox', 'sleeping')[0]).toMatchObject({ read: true, pushed: false, archived: true })
  f.ts('automations', 'add', 'watch', '--on-event', 'bot.message', '--bot', 'owner', '--to', 'other', '--body', 'notify')
  const archive = { read: true, pushed: false, archived: true }
  const send = (from: string, type: string, body: string) =>
    f.ts('send', '--from', from, '--to', 'owner', '--chat', 'home', '--type', type, '--body', body)
  expect(send('sink', 'handoff', '[최종 diff] 누락')).toMatchObject(archive)
  expect(send('helper', 'question', '[BLOCKED] help')).toMatchObject(archive)
  const body = task + ' 막힌 것 — 이식과 전환에 없음. 구버전 원복 시 새 초안은 다시 승인 필요.'
  expect(f.report(body, '--chat', 'home')).toMatchObject({ ...archive, to: 'sink' })
  expect(f.comments(task)[0].text).toBe(body)
  expect(f.ts('reply', original.id, '--from', 'other', '--body', 'done')).toMatchObject({ ...archive, to: 'sink' })
  expect(f.ts('inbox', 'owner', '--full').map((m: any) => m.body)).toEqual(['[최종 diff] 누락', '[BLOCKED] help'])
  expect(f.ts('inbox', 'sink', '--full').map((m: any) => m.body)).toEqual([body, 'done'])
  expect(f.run(binary, 'hook', 'prompt', '--bot', 'owner')).toBe('')
  expect(f.ts('daemon', 'run', '--once').flushed).toEqual([])
  expect(f.ts('inbox', 'owner', '--unread')).toEqual([])
  expect(f.ts('inbox', 'sink', '--unread')).toEqual([])
  expect(readFileSync(sent, 'utf8')).toBe(before)
  expect(terms()).toEqual(existing)
}, 30000)

const hooks = 'Hooks need review\n3 hooks are new or changed.\n1. Review hooks\n2. Trust all and continue\n3. Continue without trusting (hooks won’t run)'
for (const [screen, expected] of [['', 'startup'], [hooks, 'blocked']]) {
  test('Codex holds messages during ' + expected, () => {
    using f = fixture({ HB_STUB_STATUS: 'none', HB_STUB_SCREEN: screen, HB_UP_WAIT: '0' })
    f.ts('bot', 'create', 'testbot', '--agent', 'codex', '--delivery', 'push')
    const [{terminal, status, blocked}] = f.ts('bot', 'up', 'testbot')
    expect(status).toBe(expected)
    expect(blocked).toBe(expected === 'blocked')
    expect(f.ts('bot', 'list')[0].chats.home.status).toBe(expected)
    expect(f.ts('send', '--from', 'user', '--to', 'testbot', '--body', 'queued').pushed).toBe(false)
    expect(existsSync(join(f.dir,'sent.jsonl'))).toBe(false)
    expect(existsSync(join(f.dir,'keys.jsonl'))).toBe(false)
    const path = join(f.dir,'state.json')
    const data = JSON.parse(readFileSync(path,'utf8'))
    Object.assign(data.terms[terminal], {status: {app: 'codex', state: 'idle'}, turn: 1})
    writeFileSync(path,JSON.stringify(data))
    expect(f.ts('bot', 'up', 'testbot')[0].flushed).toBe(1)
    expect(f.ts('bot', 'up', 'testbot')[0].flushed).toBe(0)
  }, 15000)
}

test('Codex restarts the owned conversation, ignoring a later chat in the same directory', () => {
  using f = fixture()
  f.ts('bot', 'create', 'testbot', '--agent', 'codex')
  const [{terminal}] = f.ts('bot', 'up', 'testbot')
  const path = join(f.dir,'state.json')
  const data = JSON.parse(readFileSync(path,'utf8'))
  const own = data.terms[terminal]
  const id = crypto.randomUUID()
  Object.assign(own.labels, {'revive.agent':'codex','revive.session':id})
  data.terms.other = {...own, name:'other',labels:{'revive.session':crypto.randomUUID()}}
  writeFileSync(path,JSON.stringify(data))
  f.ts('bot','down','testbot')
  const [next] = f.ts('bot','up','testbot')
  const argv = JSON.parse(readFileSync(path,'utf8')).terms[next.terminal].argv
  expect(argv.slice(argv.indexOf('codex'),argv.indexOf('codex')+3)).toEqual(['codex','resume',id])
  expect(next.resumed).toBe(true)
}, 15000)

test('Codex refuses an unverified legacy session before closing or sending', () => {
  using f = fixture()
  f.ts('bot', 'create', 'testbot', '--agent', 'codex')
  const [{terminal, tab}] = f.ts('bot', 'up', 'testbot')
  const config = join(f.dir, 'bots', 'testbot', 'bot.json')
  const bot = JSON.parse(readFileSync(config, 'utf8'))
  bot.chats.home.session_id = 'codex-last'
  writeFileSync(config, JSON.stringify(bot))
  const state = join(f.dir, 'state.json')
  const raw = readFileSync(state, 'utf8')
  expect(f.fail('bot','restart','testbot')).toContain('cannot identify')
  expect(readFileSync(state, 'utf8')).toBe(raw)
  const data = JSON.parse(raw)
  data.terms[terminal].state = 'finished'
  writeFileSync(state, JSON.stringify(data))
  expect(f.ts('send', '--from', 'user', '--to', 'testbot', '--body', 'queued').pushed).toBe(false)
  const cache = join(f.dir, 'bots', 'testbot', '.codex-home-session.json')
  const id = crypto.randomUUID()
  writeFileSync(cache,JSON.stringify({id, name:'testbot', chat:'home', tab:'wrong', terminal}))
  expect(f.fail('bot','up','testbot')).toContain('cannot identify')
  expect(existsSync(join(f.dir,'sent.jsonl'))).toBe(false)
  writeFileSync(cache,JSON.stringify({id, name:'testbot', chat:'home', tab, terminal}))
  expect(f.ts('bot','up','testbot')[0].session_id).toBe(id)
}, 15000)

test('a Codex hooks panel at turn zero overrides the generic idle report', () => {
  using f = fixture({HB_STUB_SCREEN: '⚠ 3 hooks need review before they can run.\nt trust all · enter review · esc close'})
  f.ts('bot', 'create', 'testbot', '--agent', 'codex')
  expect(f.ts('bot', 'up', 'testbot')[0].status).toBe('blocked')
  expect(f.ts('send', '--to', 'testbot', '--body', 'wait').waiting).toBe('blocked')
  expect(existsSync(join(f.dir,'sent.jsonl'))).toBe(false)
}, 10000)

function workerProject(extra: Record<string,string> = {}) {
  const f = fixture({ HB_STUB_ADOPT: '1', CODEX_THREAD_ID: '', HC_TERMINAL_ID: '', ...extra })
  const repo = join(f.dir,'busy repo')
  mkdirSync(repo)
  f.run('git','init','-q','-b','main',repo)
  f.run('git','-C',repo,'-c','user.name=t','-c','user.email=t@t','commit','-qm','init','--allow-empty')
  f.ts('bot','create','owner','--agent','codex')
  const state = join(f.dir,'state.json')
  const start = (name: string, task = 'check') => f.ts('worker-start','--from','owner','--repo',repo,'--name',name,'--agent','codex','--task',task)
  return {...f, repo, start, state, read: () => JSON.parse(readFileSync(state,'utf8')),
    calls: () => readFileSync(join(f.dir,'calls.jsonl'),'utf8').trim().split('\n').map(line => JSON.parse(line))}
}

function ticketProject() {
  const f = workerProject({ HB_WORKER_RUN: '' })
  const add = (status = 'todo', owner = 'owner'): string =>
    f.ts('task', 'add', 'check worker lifecycle', '--owner', owner, '--status', status).id
  const show = (id: string) => f.ts('task', 'show', id)
  const launch = (name: string, id: string) => [
    'worker-start', '--from', 'owner', '--repo', f.repo, '--name', name, '--agent', 'codex',
    '--model', 'gpt-6.2-sol', '--ticket', id, '--task', 'check the fixture',
  ]
  const start = (name: string, id: string) => f.ts(...launch(name, id))
  function report(id: string, name: string, runId: string, state: 'review' | 'blocked', reason: string, accepted = true) {
    const result = Bun.spawnSync([binary, 'task', 'comment', id, '--worker-state', state, '--text', reason, '--json'], {
      env: { ...f.env, HB_BOT: name, HB_WORKER_RUN: runId }, cwd: root,
    })
    const output = result.stdout.toString()
    expect(result.exitCode, output + result.stderr.toString()).toBe(accepted ? 0 : 1)
    expect(JSON.parse(output).ok).toBe(accepted)
  }
  return { ...f, add, show, launch, start, report }
}

test('ticket start links the worker and terminal, and only the last stop puts the ticket on hold', () => {
  using f = ticketProject()
  const id = f.add()
  const a = f.start('alpha', id)
  expect(f.show(id).status).toBe('doing')
  expect(f.show(id).links.sort()).toEqual([`terminal:${a.terminal}`, 'worker:alpha'])
  const b = f.start('beta', id)
  expect(f.show(id).links.sort()).toEqual([`terminal:${a.terminal}`, `terminal:${b.terminal}`, 'worker:alpha', 'worker:beta'].sort())
  f.ts('worker-stop', 'alpha')
  expect(f.show(id).status).toBe('doing')
  f.ts('worker-stop', 'beta')
  const task = f.show(id)
  expect(task.status).toBe('waiting')
  expect(task.waiting_on).toBeTruthy()
}, 15000)

test('a manual completion survives worker stop and reconciliation', () => {
  using f = ticketProject()
  const id = f.add('doing')
  f.start('alpha', id)
  f.ts('task', 'update', id, '--status', 'done')
  f.ts('worker-stop', 'alpha')
  expect(f.show(id).status).toBe('done')
  f.ts('worker-list', '--reconcile')
  expect(f.show(id).status).toBe('done')
}, 15000)

test('ticket start rejects another owner, a closed task and a partial ID before creating workers', () => {
  using f = ticketProject()
  const other = f.add('todo', 'user'), closed = f.add('done'), open = f.add()
  for (const [name, id] of [['foreign', other], ['closed', closed], ['partial', open.slice(0, -1)]]) {
    f.fail(...f.launch(name, id))
    expect(existsSync(join(f.repo, '.claude', 'worktrees', name))).toBe(false)
  }
  expect(f.ts('worker-list')).toEqual([])
  for (const id of [other, closed, open]) expect(f.show(id).links).toEqual([])
  expect(f.show(other).status).toBe('todo')
  expect(f.show(closed).status).toBe('done')
  expect(f.show(open).status).toBe('todo')
}, 15000)

test('worker-list is read-only until reconciliation and never treats an unverified terminal as gone', () => {
  using f = ticketProject()
  const id = f.add(), uncertain = f.add()
  const a = f.start('alpha', id), b = f.start('beta', uncertain)
  f.ts('worker-list', '--reconcile')
  expect(f.show(id).status).toBe('doing')
  const state = f.read()
  delete state.terms[a.terminal]
  state.terms[b.terminal].labels['hb.worker'] = 'different'
  writeFileSync(f.state, JSON.stringify(state))
  const before = f.show(id), untouched = f.show(uncertain)
  const rows = f.ts('worker-list')
  expect(rows.find((row: any) => row.name === 'alpha').state).toBe('gone')
  expect(rows.find((row: any) => row.name === 'beta').state).toBe('unverified')
  expect(f.show(id)).toEqual(before)
  expect(f.show(uncertain)).toEqual(untouched)
  f.ts('worker-list', '--reconcile')
  const after = f.show(id)
  expect(after.status).toBe('waiting')
  expect(after.waiting_on).toBeTruthy()
  expect(f.show(uncertain)).toEqual(untouched)
  f.ts('worker-list', '--reconcile')
  expect(f.show(id)).toEqual(after)
}, 15000)

for (const state of ['review', 'blocked'] as const) {
  test(`worker ${state} needs the assigned ticket, worker name and current run ID`, () => {
    using f = ticketProject()
    const id = f.add(), other = f.add('doing')
    const { runId, terminal } = f.start('alpha', id)
    expect(runId).toBeTruthy()
    expect(f.read().terms[terminal].argv).toContain(`HB_WORKER_RUN=${runId}`)
    const before = f.show(id), untouched = f.show(other)
    f.report(id, 'owner', runId, state, 'wrong worker', false)
    f.report(id, 'alpha', '', state, 'missing run', false)
    f.report(id, 'alpha', crypto.randomUUID(), state, 'stale run', false)
    f.report(other, 'alpha', runId, state, 'wrong ticket', false)
    expect(f.show(id)).toEqual(before)
    expect(f.show(other)).toEqual(untouched)
    f.report(id, 'alpha', runId, state, 'test reason')
    const task = f.show(id)
    expect(task.workerHistory).toMatchObject([{worker:"alpha",runId,attempt:1,state}])
    if (state === "blocked") expect(task.workerHistory[0].reason).toBe("test reason")
    expect(task.log.filter((e: {workerState?:string})=>e.workerState)).toMatchObject([
      {runId,workerState:"running"}, {runId,workerState:state},
    ])
    expect(task.log.at(-1).runId).toBe(runId)
    expect(task.status).toBe(state === 'review' ? 'waiting' : 'blocked')
    f.report(id, 'alpha', runId, state, 'duplicate', false)
    expect(f.show(id)).toEqual(task)
    expect(task.log.some((entry: any) => entry.kind === 'comment' && entry.by === 'alpha' &&
      entry.text.includes('test reason'))).toBe(true)
  }, 15000)

  test(`worker ${state} keeps the ticket active while another worker is running`, () => {
    using f = ticketProject()
    const id = f.add()
    const a = f.start('alpha', id), b = f.start('beta', id)
    expect(a.runId).not.toBe(b.runId)
    f.report(id, 'alpha', b.runId, state, 'wrong run', false)
    f.report(id, 'alpha', a.runId, state, 'alpha finished')
    expect(f.show(id).status).toBe('doing')
    f.report(id, 'beta', b.runId, state, 'beta finished')
    expect(f.show(id).status).toBe(state === 'review' ? 'waiting' : 'blocked')
  }, 15000)
}

test('Spaces records the launching conversation even if the daemon inherited a stale terminal', () => {
  const thread = crypto.randomUUID()
  using f = workerProject({CODEX_THREAD_ID:thread, HC_TERMINAL_ID:'t8'})
  const bot = {state:'live', name:null, argv:['codex'], labels:{'hb.bot':'owner','revive.session':thread}}
  const stale = {...bot, labels:{'hb.bot':'owner','revive.session':crypto.randomUUID()}}
  writeFileSync(f.state, JSON.stringify({next:1,terms:{t8:stale,t9:bot}}))
  const a = f.start('alpha')
  expect(a.controller).toBe('t9')
  expect(f.read().terms[a.terminal].labels['hb.controller']).toBe('t9')
  expect(JSON.parse(readFileSync(join(f.dir,'bots','_workers.json'),'utf8')).alpha.controller).toBe('t9')
  const state = f.read()
  state.terms.t7 = {...bot,labels:{'hb.bot':'owner','hb.thread':thread}}
  writeFileSync(f.state,JSON.stringify(state))
  const b = f.start('beta')
  expect(b.controller).toBeUndefined()
  expect(f.read().terms[b.terminal].labels['hb.controller']).toBeUndefined()
}, 15000)

test('Spaces records a direct bot terminal but refuses a different bot', () => {
  using f = workerProject({HB_BOT:'owner',HC_TERMINAL_ID:'t9'})
  const bot = {state:'live', name:null, argv:['claude'], labels:{'hb.bot':'owner'}}
  writeFileSync(f.state, JSON.stringify({next:1,terms:{t9:bot}}))
  expect(f.start('alpha').controller).toBe('t9')
  const state = f.read()
  state.terms.t9.labels['hb.bot'] = 'other'
  writeFileSync(f.state,JSON.stringify(state))
  expect(f.start('beta').controller).toBeUndefined()
}, 15000)

test('a hand-started Claude session owns its workers under the name other Macs use', () => {
  using f = workerProject({HB_BOT:'',CLAUDECODE:'1',HC_TERMINAL_ID:'t9'})
  writeFileSync(join(f.dir,'bots','_config.json'), JSON.stringify({max_workers_per_bot:4,machine:'office'}))
  const mine = {state:'live', name:null, argv:['/x/claude'], foreground:{argv:['/x/claude'],pid:1}, cwd:join(f.dir,'bots','owner'), labels:{}}
  writeFileSync(f.state, JSON.stringify({next:1,terms:{t9:mine}}))
  const a = f.start('alpha')
  expect(a.controller).toBe('t9')
  expect(f.read().terms[a.terminal].labels['hb.controller']).toBe('office/t9')
  const state = f.read()
  state.terms.t9.cwd = f.dir
  writeFileSync(f.state,JSON.stringify(state))
  const b = f.start('beta')
  expect(b.controller).toBeUndefined()
  expect(b.warning).toContain(`hc label ${b.terminal} hb.controller=office/tN`)
}, 15000)

test('Spaces creates one checkout and two independent worker tabs, preserving reporting', () => {
  using f = workerProject()
  const a = f.start('alpha', 'local hb ticket k1215095309-abcdef'), b = f.start('beta')
  const state = f.read()
  expect(state.spaces).toHaveLength(1)
  const space = state.spaces[0]
  expect(space.folder).toBe(f.run('git','-C',f.repo,'rev-parse','--show-toplevel').trim())
  expect(space.focus).toBe('false')
  expect(a.tab).not.toBe(b.tab)
  expect(state.terms[a.terminal].argv.at(-1)).toContain("task comment <ticket-id> --text '[진행] 검증 3/5'")
  expect(state.terms[b.terminal].argv.at(-1)).not.toContain('task comment')
  for (const worker of [a,b]) {
    const terminal = state.terms[worker.terminal]
    expect(terminal.flags).toContain('--no-parent')
    expect(terminal.flags).toContain('--outlive-parent')
    expect(terminal.labels).toMatchObject({'hb.worker':worker.name,'herdr.space':space.id,'herdr.tab':worker.tab})
    expect(terminal.argv.at(-1)).toContain('send --from ' + worker.name + ' --to owner')
    expect(terminal.cwd).toBe(worker.worktree)
  }
  const renames = f.calls().filter(c=>c.argv[1] === 'tab.rename').map(c=>c.argv.at(-1))
  expect(renames).toEqual(['alpha','beta'])
}, 15000)

test('Spaces reuses only the matching machine and repo, never an open tab', () => {
  using f = workerProject()
  const other = {id:'home/spremote',name:'busy repo',folder:f.repo,machine:'home'}
  const existing = {id:'spother',name:'renamed',folder:f.repo,machine:null,tabs:[{id:'tbuser',name:'user'}]}
  writeFileSync(f.state,JSON.stringify({next:1,terms:{},spaces:[other,existing]}))
  const worker = f.start('alpha')
  expect(worker.space).toBe('spother')
  expect(worker.tab).toMatch(/^tb[a-f0-9]{32}$/)
  expect(f.read().spaces).toHaveLength(2)
  expect(f.calls().some(c=>c.argv.includes('tbuser'))).toBe(false)
}, 15000)

test('Spaces skips ambiguous matches without attaching to the calling bot', () => {
  using f = workerProject()
  const spaces = ['a','b'].map(id=>({id:'sp'+id,folder:f.repo,machine:null}))
  writeFileSync(f.state,JSON.stringify({next:1,terms:{},spaces}))
  const worker = f.start('alpha')
  const terminal = f.read().terms[worker.terminal]
  expect(terminal.labels).toEqual({'hb.worker':'alpha'})
  expect(terminal.flags).toContain('--no-parent')
  expect(worker.warning).toContain('Space')
  expect(f.read().spaces).toEqual(spaces)
}, 15000)

test('Spaces handles a headless launch without creating UI state', () => {
  using f = workerProject({HB_STUB_HEADLESS:'1'})
  const worker = f.start('headless')
  expect(worker.terminal).toBeTruthy()
  expect(worker.space).toBeUndefined()
  expect(worker.tab).toBeUndefined()
  expect(f.calls().some(c => c.tool === 'herdr-app' && c.argv[0] === 'do')).toBe(false)
}, 10000)

test('Spaces stores app IDs but sends machine-local IDs to the remote core', () => {
  using f = workerProject()
  const spaces = [
    {id:'splocal',machine:null,folder:'/same/repo'},
    {id:'home/spremote',machine:'home',folder:'/same/repo'},
  ]
  writeFileSync(f.state,JSON.stringify({next:1,terms:{},spaces}))
  const output = f.run(process.execPath, '-e', `
    import { placement } from './ts/worker-space'
    console.log(JSON.stringify(placement('/same/repo','home')))
  `)
  const {ids,labels} = JSON.parse(output)
  expect(ids.space).toBe('home/spremote')
  expect(ids.tab).toMatch(/^home\/tb[a-f0-9]{32}$/)
  expect(labels).toEqual(['--label','herdr.space=spremote','--label','herdr.tab=' + ids.tab.slice(5)])
}, 10000)

test('session-only workers ask only their verified controller or leave the ticket update', () => {
  using f = workerProject({ HB_BOT: 'owner', HC_TERMINAL_ID: 't9' })
  const path = join(f.dir, 'bots', 'owner', 'bot.json')
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), sessionOnly: true }))
  const owner = { state: 'live', name: null, argv: ['codex'], labels: { 'hb.bot': 'owner' } }
  writeFileSync(f.state, JSON.stringify({ next: 1, terms: { t9: owner } }))
  const instruction = (name: string) => {
    const {terminal} = f.start(name)
    return f.read().terms[terminal].argv.at(-1)
  }
  expect(instruction('alpha')).toContain('--to owner --chat terminal:t9 --type question')
  const state = f.read()
  state.terms.t9.labels['hb.bot'] = 'other'
  writeFileSync(f.state, JSON.stringify(state))
  const unknown = instruction('beta')
  expect(unknown).toContain('leave only the ticket update')
  expect(unknown).not.toContain('--type question')
  expect(unknown).toContain('--to owner --type status')
}, 15000)

test('daemon tick only reconciles a confirmed exit on a current ticket', () => {
  using f = ticketProject()
  const id = f.add(), other = f.add()
  const a = f.start('alpha', id), b = f.start('beta', other)
  const state = f.read()
  delete state.terms[a.terminal]
  state.terms[b.terminal].labels['hb.worker'] = 'mismatch'
  writeFileSync(f.state, JSON.stringify(state))
  f.ts('daemon','run','--once')
  expect(f.show(id).status).toBe('waiting')
  expect(f.show(other).status).toBe('doing')
}, 15000)

test('notice filter uses both the exact criterion and the owner, without hiding ordinary work', () => {
  using f = fixture()
  f.ts('bot','create','news','--agent','codex')
  f.ts('bot','create','other','--agent','codex')
  const profile = join(f.dir,'bots','news','bot.json')
  writeFileSync(profile, JSON.stringify({...JSON.parse(readFileSync(profile,'utf8')),automationBot:true}))
  const notice = f.ts('task','add','Notice','--owner','news','--done-means','알림 확인 완료')
  f.ts('task','add','Real work','--owner','news')
  f.ts('task','add','Other owner','--owner','other','--done-means','알림 확인 완료')
  expect(f.ts('task','list','--kind','notice').map((x:any)=>x.id)).toEqual([notice.id])
  expect(f.ts('task','list','--kind','work')).toHaveLength(2)
  expect(f.ts('task','list')).toHaveLength(3)
})

test('login attention is read-only and does not expose the worker screen', () => {
  using f = workerProject({HB_STUB_SCREEN: 'Sign in with Device Code\nprivate-preview\nPress enter to continue'})
  f.start('alpha')
  const before = f.ts('worker-list')
  const result = f.ts('worker-list','--attention')
  expect(result[0].attention).toBe('login-screen')
  expect(JSON.stringify(result)).not.toContain('private-preview')
  expect(f.ts('worker-list')[0].terminal).toBe(before[0].terminal)
}, 15000)

test('local worker uses a separate process, keeps output and never invokes Herdr', async () => {
  using f = workerProject({HB_RUNTIME:'local'})
  const mock = join(f.dir,'codex')
  writeFileSync(mock, '#!/bin/sh\ngrep -q "^hello$" || exit 3\nprintf "local result %s\\n" "$HB_BOT"\ntouch "$HB_HOME/finished" \n',{mode:0o700})
  f.env.PATH = f.dir+':'+process.env.PATH
  expect(f.ts('runtime').runtime).toBe('local')
  expect(f.fail('bot','up','owner')).toContain('Herdr')
  const config = join(f.env.HB_HOME,'owner/bot.json'), saved = readFileSync(config,'utf8')
  writeFileSync(config, saved.replace('"terminal": null','"terminal": "t1"'))
  expect(f.fail('bot','remove','owner','--force')).toContain('Herdr')
  expect(f.fail('bot','edit','owner','--effort','low')).toContain('Herdr')
  writeFileSync(config, saved)
  f.ts('storage','migrate')
  const launch = ['worker-start','--from','owner','--repo',f.repo,'--name','example','--agent','codex','--model','gpt-6.2-sol','--task','hello']
  expect(f.fail(...launch,'--on','other')).toContain('Herdr')
  const done = join(f.env.HB_HOME,'finished')
  let notify!:()=>void
  const completed = new Promise<void>(resolve=>{notify=resolve})
  const watcher = watch(f.env.HB_HOME,()=>{if(existsSync(done)) notify()})
  const timeout = setTimeout(notify,5000)
  try {
    const w = f.ts(...launch)
    expect(w.terminal).toBe('local:'+w.executionId)
    if (!existsSync(done)) await completed
    expect(existsSync(done)).toBe(true)
  } finally {clearTimeout(timeout);watcher.close()}
  expect(f.ts('worker-read','example').text).toContain('local result example')
  expect(f.ts('worker-stop','example').stopped).toBe(true)
  expect(f.ts('storage','verify').mode).toBe('sqlite')
  expect(existsSync(join(f.dir,'calls.jsonl'))).toBe(false)
},15000)

test('deep short commands expand only at the command position',()=>{
  for (const [alias,group] of Object.entries({status:'daemon',agents:'bot',tasks:'task',notices:'task',workers:'worker-list',audit:'recovery'})) {
    const r=Bun.spawnSync([binary,'--json',alias,'--help'])
    expect(r.exitCode).toBe(0)
    expect(r.stdout.toString()).toContain('usage: deep '+group)
  }
  expect(Bun.spawnSync([binary]).stdout.toString()).toContain('deep notices')
})

test('sidebar batch agrees with individual commands on JSON and SQLite', () => {
  using f = fixture()
  f.ts('bot','create','qa','--delivery','off')
  const t=f.ts('task','add','Review')
  f.ts('task','comment',t.id,'--text','started')
  for (const mode of ['json','sqlite']) {
    if (mode==='sqlite') f.ts('storage','migrate')
    expect(f.ts('ui-batch')).toEqual({
      bots:f.ts('bot','list'), needs:f.ts('needs-you'), autos:f.ts('automations','list'),
      tasks:f.ts('task','list'), recent:f.ts('task','recent','--limit','50'), transfers:f.ts('split','list')
    })
  }
})

for (const storage of ['files','sqlite']) {
  test(storage + ': dependencies block until completion and cycles never persist', () => {
    using f = fixture()
    if (storage === 'sqlite') f.ts('storage','migrate')
    const a = f.ts('task','add','first').id
    const b = f.ts('task','add','second','--dep',a).id
    for (const status of ['todo','doing']) {
      if (status === 'doing') f.ts('task','update',a,'--status',status)
      expect(f.ts('task','list','--status','blocked')).toMatchObject([{id:b,blocked_by:[a]}])
    }
    f.ts('task','update',a,'--status','done')
    expect(f.ts('task','list')).toMatchObject([{id:b,status:'todo',blocked_by:[]}])
    for (const dep of [a,b]) expect(f.fail('task','update',a,'--dep',dep)).toContain('cycle')
    expect(f.ts('task','show',a).deps).toEqual([])
  })
}
