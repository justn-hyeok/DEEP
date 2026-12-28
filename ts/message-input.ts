import { errorText } from './errors'
import { isUtf8 } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { MAX_BODY, HbError, bot_names, p, read_json, repr } from './core'

export function caller(): string {
  // These hints prevent accidental attribution. An unmarked shell is not proof of approval.
  const env = process.env
  if (env.HB_BOT) return env.HB_BOT
  if (env.CODEX_THREAD_ID || env.CODEX_SESSION_ID || env.CODEX_TOOL_CALL_ID) return 'agent:codex'
  if (env.CLAUDECODE === '1' || env.CLAUDE_CODE_ENTRYPOINT) return 'agent:claude'
  if (env.GEMINI_CLI) return 'agent:gemini'
  return 'user'
}

export function check_sender(name: string): string {
  if (name === 'user' && process.env.HB_BOT)
    throw new HbError(`--from user: you are ${process.env.HB_BOT}; only the user sends as user`)
  if (name.startsWith('agent:') || (name === 'user' && caller() !== 'user'))
    throw new HbError('an agent cannot act as user. Use --from <bot> for bot actions')
  if (name !== 'user' && !bot_names().includes(name) && !Object.hasOwn(read_json(p('_workers.json'), {}), name))
    throw new HbError(`--from ${repr(name)} is not a bot, a worker or user`)
  return name
}

export function body_text(a: { body?: string | null; body_file?: string | null }, flags: readonly string[] = ['--body-file', '--body'], what = 'message body'): string {
  const { body_file: bf, body } = a
  const [ff, fb] = flags
  if (bf && body != null) throw new HbError(`give ${ff} or ${fb}, not both`)
  let text: string
  if (bf) {
    let raw: Buffer
    try {
      raw = readFileSync(bf === '-' ? 0 : bf)
    } catch (e) {
      const why = e instanceof Error && 'code' in e && e.code === 'ENOENT' ? 'No such file or directory' : errorText(e)
      throw new HbError(`${ff} ${bf}: ${why}`)
    }
    if (!isUtf8(raw)) throw new HbError(`${ff} ${bf}: not UTF-8 text; for binary data send the file's path instead`)
    text = raw.toString('utf8')
  } else if (body != null) {
    if (body.includes('`') || body.includes('$('))
      throw new HbError(`${fb} has a backtick or $( : write the text to a file and pass ${ff} <file>`)
    text = body
  } else throw new HbError(`give ${ff} (preferred, - reads stdin) or ${fb}`)
  if (!text.trim()) throw new HbError(`${what} is empty`)
  if (text.includes('\0')) throw new HbError("message body has a NUL byte; for binary data send the file's path instead")
  const size = Buffer.byteLength(text)
  if (size > MAX_BODY) throw new HbError(`message body is ${size} bytes, over ${MAX_BODY}; save it to a file and send that file's path`)
  return text
}

export function one_line(v: unknown, n: number): string {
  const text = String(v).trim().replace(/\s+/g, ' ')
  const chars = Array.from(text)
  return chars.length <= n ? text : chars.slice(0, n).join('') + '...'
}
