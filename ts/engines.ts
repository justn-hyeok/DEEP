import type { Bot, Chat } from './records'
import { existsSync } from 'node:fs'
import { entries } from './directory'
import { join } from 'node:path'
import { CLAUDE_PROJECTS, HbError, p, repr } from './core'
import { requireSession } from './codex-session'

export const AGENTS = ['claude', 'codex', 'agy']
export const DEFAULT_MODEL: Record<string, string | null> = {claude: 'opus', codex: null, agy: null}
export const EFFORTS: Record<string, string[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  agy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
}
export const ONE_CHAT: Record<string, string> = {
  codex: 'codex bots support one registered chat per bot folder',
  agy: "agy bots have one chat: deep learns an agy conversation id from the bot folder's hook, which cannot tell two chats apart",
}
export const NO_INBOX: Record<string, string> = {
  codex: "codex reads a folder's hooks only after the folder is trusted in ~/.codex/config.toml, which deep does not edit; codex bots use push",
}
export const CLAUDE_MODEL_RE = /^(sonnet|opus|haiku|fable|claude-.*)(\[1m\])?$/
export const MODEL_ERROR_RE = /\bmodel\b.*(doesn't include|does not (exist|include)|not (found|supported|available)|unknown|invalid)|(unknown|invalid) model/i

export function effort_ok(agent: string, effort: string | null) {
  return AGENTS.includes(agent) && EFFORTS[agent].includes(effort ?? '')
}
export function effort_choices(agent: string) {
  return EFFORTS[agent]?.join(', ') ?? 'unsupported engine'
}
export function check_effort(agent: string, effort: string | null) {
  if (!effort_ok(agent, effort)) throw new HbError(`--effort for ${agent}: one of ${effort_choices(agent)}`)
}
export function check_model(agent: string, model: string | null) {
  if (agent === 'opencode') throw new HbError('OpenCode is disabled')
  if (!AGENTS.includes(agent)) throw new HbError(`unknown agent ${repr(agent)}`)
  if (model == null && agent !== 'claude') return
  if (typeof model !== 'string' || !model.trim()) throw new HbError('--model is empty; give a model name like sonnet or opus')
  if (agent === 'claude' && !CLAUDE_MODEL_RE.test(model)) throw new HbError(`--model ${model} is not a Claude model; a claude bot takes sonnet, opus, haiku, fable or claude-* (optionally with [1m])`)
  if (agent === 'codex' && CLAUDE_MODEL_RE.test(model)) throw new HbError(`--model ${model} is a Claude model; a codex bot takes a ChatGPT model (leave --model out for codex's default)`)
  if (agent === 'agy' && !/^[\p{L}\p{N}_.-]+$/u.test(model)) throw new HbError(`--model ${model}: an agy bot takes a model id as agy models lists it, like gemini-4-neon-low`)
}

export function agy_argv(model: string | null, effort: string, workdir: string | null, folder: string) {
  return ['agy', '--dangerously-skip-permissions', ...(model ? ['--model', model] : []), '--effort', effort,
    ...(workdir ? ['--add-dir', workdir] : []), '--settings', `{"trustedWorkspaces": [${[folder, ...(workdir ? [workdir] : [])].map(x => JSON.stringify(x)).join(', ')}]}`]
}

function codexArgs(model: string | null, effort: string) {
  return ['--no-daemon', ...(model ? ['-m', model] : []), '-c', `model_reasoning_effort=${effort}`,
    '--dangerously-bypass-approvals-and-sandbox']
}

function claudeArgs(model: string, effort: string) {
  return ['claude', '--dangerously-skip-permissions', '--model', model, '--effort', effort]
}

export function worker_argv(agent: string, model: string | null, effort: string, task: string, folder: string): string[] {
  const selected = model ?? DEFAULT_MODEL[agent]
  check_model(agent, selected)
  check_effort(agent, effort)
  switch (agent) {
    case 'claude': return [...claudeArgs(selected ?? 'opus', effort), task]
    case 'codex': return ['codex', ...codexArgs(selected, effort), task]
    case 'agy': return [...agy_argv(selected, effort, null, folder), '--prompt-interactive', task]
    default: throw new HbError(`unknown agent: ${agent}`)
  }
}

export function agent_argv(bot: Bot, chat: Chat): [string[], string] {
  const {agent, model, effort, workdir} = bot
  check_model(agent, model)
  check_effort(agent, effort)
  const sid = chat.session_id
  const dirs = workdir ? ['--add-dir', workdir] : []
  if (agent === 'claude') {
    if (model == null) throw new HbError('Claude requires a model')
    const argv = [...claudeArgs(model, effort), ...dirs]
    if (sid && entries(CLAUDE_PROJECTS).some(d => existsSync(join(CLAUDE_PROJECTS, d, `${sid}.jsonl`)))) return [[...argv, '--resume', sid], `resume ${sid}`]
    chat.session_id = sid || crypto.randomUUID()
    return [[...argv, '--session-id', chat.session_id], `new session ${chat.session_id}`]
  }
  if (agent === 'agy') {
    const argv = agy_argv(model, effort, workdir, p(bot.name))
    return sid ? [[...argv, '--conversation', sid], `resume ${sid}`] : [argv, 'new (conversation id recorded on the first prompt)']
  }
  const base = [...codexArgs(model, effort), ...dirs]
  if (sid) {
    chat.session_id = requireSession(bot.name, 'home', chat)
    return [['codex', 'resume', chat.session_id, ...base], 'resume by ID']
  }
  chat.session_id = 'codex-pending'
  return [['codex', ...base], 'new']
}
