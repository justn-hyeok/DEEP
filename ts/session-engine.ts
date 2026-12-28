import { spawn } from 'node:child_process'
import { HbError, HOME, NAME_RE } from './core'
import { check_effort, check_model } from './engines'

type Spec = {
  agent: string, model: string, effort: string, bot: string, chat: string, cwd: string, engineId: string | null,
  workdir?: string | null
}
type Answer = { engineId: string, text: string }
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function identity(id: unknown, expected: string | null) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new HbError('missing or invalid engine session ID')
  if (expected !== null && id !== expected) throw new HbError('engine session ID mismatch')
  return id
}

function args({ agent, model, effort, engineId, workdir }: Spec) {
  if (agent !== 'codex' && agent !== 'claude') throw new HbError('local sessions support codex and claude')
  if (typeof model !== 'string' || !model || /^-|[\s\0]/.test(model)) throw new HbError('explicit --model required')
  check_model(agent, model)
  check_effort(agent, effort)
  if (engineId !== null) identity(engineId, null)
  if (workdir && (workdir.startsWith('-') || workdir.includes('\0'))) throw new HbError('invalid workdir')
  const dirs = workdir ? ['--add-dir', workdir] : []
  if (agent === 'claude') {
    return ['-p', '--output-format', 'json', '--model', model, '--effort', effort,
      ...(engineId ? ['--resume', engineId] : []), ...dirs]
  }
  // --add-dir belongs to exec, not its resume subcommand.
  return ['exec', ...dirs, ...(engineId ? ['resume'] : []), '--json', '-m', model,
    '-c', `model_reasoning_effort="${effort}"`, '--skip-git-repo-check', ...(engineId ? [engineId] : []), '-']
}

type EngineEvent = {
  type: string
  thread_id?: unknown
  item?: { type?: unknown; phase?: unknown; text?: unknown }
  session_id?: unknown
  subtype?: unknown
  is_error?: unknown
  result?: unknown
}
function json(raw: string): EngineEvent {
  // Parser diagnostics may contain the prompt, tool output or credentials.
  try {
    const row = JSON.parse(raw)
    if (row && typeof row === 'object' && typeof row.type === 'string') return row
  } catch { /* no raw engine output in diagnostics */ }
  throw new HbError('invalid JSON from session engine')
}

// Diagnostics may contain prompt excerpts, account details or secrets. Only
// return fixed messages, never the matching text or the provider's raw output.
function claudeError(raw: string, stderr: string, code: number | null) {
  let diagnostic = ''
  try {
    const row = JSON.parse(raw)
    diagnostic = [row?.result, row?.error?.message, row?.error, row?.error?.type, row?.subtype]
      .filter(v => typeof v === 'string').join(' ')
  } catch { diagnostic = raw.slice(0, 8192) }
  const reason = (s:string) => {
    if (/payment (?:is )?past due|can't use your Claude subscription|credit balance is too low|billing_error|insufficient credits/i.test(s))
      return '구독 또는 결제 상태를 확인하세요.'
    if (/not logged in|please run \/login|invalid api key|authentication_error|unauthorized|oauth token expired/i.test(s))
      return '로그인 상태를 확인하세요.'
    if (/rate.limit|usage limit|quota exceeded|too many requests/i.test(s))
      return '요청 또는 사용량 한도에 도달했습니다.'
    if (/overloaded_error|service unavailable/i.test(s)) return '서비스가 일시적으로 응답할 수 없습니다.'
    if (/ECONNRESET|ETIMEDOUT|ENOTFOUND|connection error/i.test(s)) return '네트워크 연결을 확인하세요.'
    return null
  }
  const detail = reason(diagnostic) ?? reason(stderr) ?? '실패 원인을 확인할 수 없습니다.'
  const status = code === null ? 'signal' : code === 0 ? 'error response' : 'exit ' + code
  return new HbError('Claude Code 실행 실패 (' + status + ') · ' + detail)
}

function response(spec: Spec) {
  let engineId = '', pending = '', complete = false
  let text: unknown
  function codexLine(line: string) {
    if (!line.trim()) return
    const event = json(line)
    if (complete) throw new HbError('unexpected output after turn completion')
    if (event.type === 'thread.started') {
      if (engineId) throw new HbError('multiple engine session IDs in one turn')
      engineId = identity(event.thread_id, spec.engineId)
    } else if (event.type === 'error' || ['turn.failed', 'turn.cancelled', 'turn.aborted'].includes(event.type)) {
      throw new HbError('codex turn failed')
    } else if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
      if (!engineId) throw new HbError('missing engine session ID')
      if (event.item.phase !== 'commentary') text = event.item.text
    } else if (event.type === 'turn.completed') {
      complete = true
    }
  }
  return {
    push(chunk: string) {
      pending += chunk
      if (spec.agent === 'codex') {
        const lines = pending.split('\n')
        pending = lines.pop()!
        for (const line of lines) codexLine(line)
      }
      if (pending.length > 16 * 1024 * 1024) throw new HbError('session response record too large')
    },
    finish(code: number | null, stderr: string): Answer {
      if (code !== 0) {
        if (spec.agent === 'claude') throw claudeError(pending, stderr, code)
        throw new HbError('codex session failed (' + (code === null ? 'signal' : 'exit ' + code) + ')')
      }
      if (spec.agent === 'claude') {
        const result = json(pending)
        if (result.type !== 'result' || result.subtype !== 'success' || result.is_error)
          throw claudeError(pending, stderr, code)
        engineId = identity(result.session_id, spec.engineId)
        text = result.result
        complete = true
      } else codexLine(pending)
      if (!complete || !engineId || typeof text !== 'string' || !text.trim())
        throw new HbError('session ended without a complete reply')
      return { engineId, text }
    },
  }
}

export async function runTurn(spec: Spec, prompt: string): Promise<Answer> {
  const validChat = typeof spec.chat === 'string' && (NAME_RE.test(spec.chat) ||
    (spec.chat.startsWith('session:') && uuid.test(spec.chat.slice(8))))
  if (typeof spec.bot !== 'string' || !NAME_RE.test(spec.bot) || !validChat || !spec.cwd || !prompt.trim())
    throw new HbError('local sessions require bot, chat, working directory and prompt')
  const argv = args(spec)
  const exe = Bun.which(spec.agent)
  if (!exe) throw new HbError(`missing local engine: ${spec.agent}`)
  const env: NodeJS.ProcessEnv = { ...process.env, HB_HOME: HOME, HB_RUNTIME: 'local',
    HB_BOT: spec.bot, HB_CHAT: spec.chat, HB_LOCAL_SESSION: '1', PWD: spec.cwd }
  for (const k of ['HB_WORKER_RUN', 'HC_TERMINAL_ID', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID',
    'CODEX_TOOL_CALL_ID', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'GEMINI_CLI']) delete env[k]

  const output = response(spec)
  const child = spawn(exe, argv, { cwd: spec.cwd, env, detached: true, stdio: ['pipe', 'pipe', spec.agent === 'claude' ? 'pipe' : 'ignore'] })
  const { stdin, stdout } = child
  if (!stdin || !stdout) throw new HbError('missing session pipes')
  let stderr = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk:string) => { stderr = (stderr + chunk).slice(-8192) })
  child.stderr?.on('error', () => { stderr = '' })
  let failure: HbError | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = (signal: NodeJS.Signals) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    try { process.kill(-child.pid, signal) } catch { child.kill(signal) }
  }
  const abort = (error: HbError) => {
    if (failure) return
    failure = error
    stop('SIGTERM')
    timer = setTimeout(() => stop('SIGKILL'), 2000)
  }
  const interrupt = () => abort(new HbError('local session interrupted'))
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const sig of signals) process.on(sig, interrupt)
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', () => reject(new HbError(`cannot launch ${spec.agent} session`)))
      child.once('close', resolve)
      stdout.setEncoding('utf8')
      stdout.on('data', (chunk: string) => {
        if (failure) return
        try { output.push(chunk) }
        catch (e) { abort(e instanceof HbError ? e : new HbError('invalid session response')) }
      })
      stdout.on('error', () => abort(new HbError('cannot read engine response')))
      stdin.on('error', () => abort(new HbError('cannot write engine prompt')))
      stdin.end(prompt)
    })
    if (failure) throw failure
    return output.finish(code, stderr)
  } finally {
    if (timer) clearTimeout(timer)
    for (const sig of signals) process.off(sig, interrupt)
  }
}
