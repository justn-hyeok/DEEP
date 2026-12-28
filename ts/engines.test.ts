import { expect, test } from 'bun:test'
import { AGENTS, DEFAULT_MODEL, agent_argv, check_effort, check_model, EFFORTS, worker_argv } from './engines'

test('Codex bot and worker share flags, preserving the exact resume ID and prompt', () => {
  const bot = { workdir:null, delivery:"push" as const, chats:{}, name: 'sample', agent: "codex" as const, model: 'gpt-6.3-astra', effort: 'xhigh' }
  const args = ['--no-daemon', '-m', bot.model, '-c', 'model_reasoning_effort=xhigh',
    '--dangerously-bypass-approvals-and-sandbox']
  const chat = { terminal:null, session_id: null as string | null }
  expect(agent_argv(bot, chat)).toEqual([['codex', ...args], 'new'])
  expect(chat.session_id).toBe('codex-pending')
  const id = '12345678-1234-1234-1234-123456789abc'
  expect(agent_argv(bot, {terminal:null,session_id:id})).toEqual([['codex', 'resume', id, ...args], 'resume by ID'])
  const task = 'first line\nsecond line'
  expect(worker_argv('codex', bot.model, bot.effort, task, '/work')).toEqual(['codex', ...args, task])
})

test('Claude defaults and agy trust scope remain engine-specific', () => {
  expect(DEFAULT_MODEL.claude).toBe('opus')
  expect(worker_argv('claude', null, 'medium', 'task', '/work')).toEqual([
    'claude', '--dangerously-skip-permissions', '--model', 'opus', '--effort', 'medium', 'task'])
  const agy = worker_argv('agy', 'gemini-4-neon-low', 'low', 'task', '/work dir')
  expect(JSON.parse(agy[agy.indexOf('--settings') + 1])).toEqual({ trustedWorkspaces: ['/work dir'] })
  expect(agy.slice(-2)).toEqual(['--prompt-interactive', 'task'])
})

test('invalid model and effort are rejected before making any launch arguments', () => {
  expect(() => check_model('codex', 'opus')).toThrow('Claude model')
  expect(() => check_effort('claude', 'minimal')).toThrow('--effort')
  expect(() => worker_argv('agy', 'bad/model', 'high', 'task', '/work')).toThrow('--model')
  expect(() => agent_argv({ name:"bad", workdir:null, delivery:"push", chats:{}, agent: "codex" as const, model: 'gpt-6.2-sol', effort: 'invalid' }, {terminal:null})).toThrow('--effort')
})

test('OpenCode is disabled for stored bots, new workers and legacy imports', () => {
  expect(AGENTS).not.toContain('opencode')
  expect(() => check_model('opencode', null)).toThrow('disabled')
  expect(() => agent_argv(JSON.parse('{"agent":"opencode","effort":"medium"}'), {terminal:null})).toThrow('disabled')
  expect(() => worker_argv('opencode', null, 'medium', 'task', '/work')).toThrow('disabled')
  expect(Object.keys(DEFAULT_MODEL).sort()).toEqual([...AGENTS].sort())
  expect(Object.keys(EFFORTS).sort()).toEqual([...AGENTS].sort())
})

test('only the three supported engines are accepted by the parser and launchers', async () => {
  const {default:schema} = await import('./cli.json')
  expect(AGENTS).toEqual(['claude','codex','agy'])
  for (const cmd of [schema.children.bot.children.create,schema.children.bot.children.edit,schema.children['worker-start']]) {
    expect(cmd.args.find(arg=>arg.name==='agent')?.choices).toEqual(AGENTS)
  }
  expect(()=>worker_argv('devin',null,'medium','task','/tmp')).toThrow('unknown agent')
})
