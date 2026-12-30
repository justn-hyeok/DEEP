import { cmd_ui_batch } from './sidebar'
import type { Commands } from './cli-types'
import { cmd_talk, cmd_session } from './sessions'
import { cmd_board } from './board'
import { parse } from './cli'
import { bot_id, runtime, say, cmd_storage, HOME, JSON_OUT, PartialFailure } from './core'
import * as bots from './bots'
import * as messages from './messages'
import * as tasks from './tasks'
import * as split from './split'
import * as workers from './workers'
import * as recovery from './recovery'
import * as automations from './automations'
import { cmd_update, version } from './update'

function cmd_runtime() {
  const backend = runtime()
  const terminal = backend === 'herdr'
  const data = {runtime:backend, sessions:['codex','claude'], terminal, remote:terminal, workers:terminal ? bots.AGENTS : ['codex','claude'], daemon:terminal?'herdr':'foreground'}
  say(JSON.stringify(data,null,2))
  return data
}

const handlers = { cmd_ui_batch, cmd_talk, cmd_session, cmd_board, cmd_storage, cmd_runtime, cmd_update, ...bots, ...messages, ...tasks, ...workers, ...split, ...automations, ...recovery }
const commands: Record<string, unknown> = handlers satisfies {
  [K in keyof Commands]: (args: Commands[K]) => unknown
}
const aliases = new Map<string,string[]>([
  ['status',['daemon','status']], ['agents',['bot','list']],
  ['tasks',['task','list','--kind','work']], ['notices',['task','list','--kind','notice']],
  ['workers',['worker-list','--attention']], ['audit',['recovery']],
])
const argv=process.argv.slice(2)
const at=argv.findIndex(arg=>arg!=='--json')
if (['--version','-V'].includes(argv[at])) {
  console.log(JSON_OUT ? JSON.stringify({ok:true,data:{version}}) : version)
  process.exit(0)
}
if (!argv.length || ['--help','-h'].includes(argv[at])) {
  console.log('D.E.E.P. · Herdr 에이전트 관제\n')
  for (const [name,cmd] of aliases) console.log('  deep '+name.padEnd(10)+cmd.join(' '))
  console.log()
  if (!argv.length) argv.push('--help')
}
const expanded=aliases.get(argv[at])
if (expanded) argv.splice(at,1,...expanded)
const { fn, args } = parse(argv)
// A bot goes by its shown name too: deep bot up 비서
const people = ['to','sender','owner','bot','target','old','msg_from', ...(fn.startsWith('cmd_bot_') && fn !== 'cmd_bot_create' ? ['name'] : [])]
try {
  for (const key of people) if (typeof args[key] === 'string') args[key] = bot_id(args[key])
  if (/^cmd_(bot_(up|down|restart|rename)|chat_remove|split_(ready|request|accept))$/.test(fn) && runtime()==='local')
    throw new Error('this operation needs verified Herdr sessions')
  const handler = commands[fn]
  if (typeof handler !== 'function') throw new Error(`missing handler: ${fn}`)
  const data = await handler(args)
  if (JSON_OUT) console.log(JSON.stringify({ ok: true, data: data ?? null }))
} catch (e) {
  const error = e instanceof TypeError
    ? `a state file in ${HOME} has a broken record (${e})`
    : e instanceof Error
    ? e.message
    : String(e)
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: false, error, data: e instanceof PartialFailure ? e.data : undefined }))
  } else console.error(`deep: ${error}`)
  process.exitCode = 1
}

// Bun can retain a TTY watcher after readline.close(). All turn writes, engine
// teardown and the session lock have finished before reaching this boundary.
if ((fn==='cmd_talk' || (fn==='cmd_session' && args.sub==='resume')) && process.stdin.isTTY) {
  process.exit(process.exitCode ?? 0)
}
