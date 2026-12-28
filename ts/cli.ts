import schema from './cli.json'
import { JSON_OUT, repr } from './core'

type Field = {
  name: string
  flag?: string
  required?: boolean
  default?: unknown
  choices?: string[]
  type?: string
  append?: boolean
  count?: number | string
}
export type Command = {
  help: string
  usage: string
  args: Field[]
  children?: Record<string, Command>
  fn?: string
  defaults?: Record<string, unknown>
}

export function parse(argv: string[]) {
  let node: Command = schema
  const path = ['deep'], args: Record<string, unknown> = { json: JSON_OUT }
  function append(name: string, value: string) {
    const list = args[name] ??= []
    if (!Array.isArray(list)) throw new Error('invalid repeatable option: ' + name)
    list.push(value)
  }
  const usage = (message: string): never => {
    const prog = path.join(' ')
    if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: `${prog}: ${message}` }))
    else process.stderr.write(`${node.usage}${prog}: error: ${message}\n`)
    process.exit(2)
  }
  function choice(label: string, value: string, choices: string[]) {
    if (!choices.includes(value)) {
      usage(`argument ${label}: invalid choice: ${repr(value)} (choose from ${choices.map(repr).join(', ')})`)
    }
  }
  const seen = new Set<string>(), extra: string[] = []
  let positional = 0, literal = false
  const isOption = (s: string) => s.length > 1 && s.startsWith('-') && !/^-\d+$/.test(s)
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!literal && token === '--') {
      literal = true
      continue
    }
    if (!literal && token === '--json') continue
    if (!literal && (token === '--help' || token === '-h')) {
      process.stdout.write(node.help)
      process.exit(0)
    }
    if (!literal && isOption(token)) {
      const flag = token.split('=', 1)[0], inline = flag !== token
      const matches = node.args.filter((f) => f.flag?.startsWith(flag))
      let f = matches.find((f) => f.flag === flag)
      if (!f && matches.length > 1) {
        usage(`ambiguous option: ${flag} could match ${matches.map((f) => f.flag).join(', ')}`)
      }
      f ??= matches[0]
      if (!f) {
        extra.push(token)
        continue
      }
      seen.add(f.name)
      if (f.count === 0) {
        if (inline) usage(`argument ${flag}: ignored explicit argument ${repr(token.slice(flag.length + 1))}`)
        args[f.name] = true
        continue
      }
      if (!inline && (i + 1 === argv.length || isOption(argv[i + 1]))) {
        usage(
          `argument ${flag}: expected one argument (a value starting with - needs the = form, like ${flag}=-x${
            flag === '--body' ? '; or use --body-file' : ''
          })`,
        )
      }
      const value = inline ? token.slice(flag.length + 1) : argv[++i]
      if (f.choices) choice(flag, value, f.choices)
      if (f.type) {
        const n = /^[-+]?\d+$/.test(value.trim()) ? Number(value) : NaN
        if (f.type === 'positive_int' && !(n >= 1)) {
          usage(`argument ${flag}: must be a whole number of 1 or more, got ${repr(value)}`)
        }
        if (!Number.isInteger(n)) usage(`argument ${flag}: invalid int value: ${repr(value)}`)
        args[f.name] = n
      } else if (f.append) append(f.name, value)
      else args[f.name] = value
    } else if (node.children) {
      choice(path.length === 1 ? '<command>' : '<subcommand>', token, Object.keys(node.children))
      args[path.length === 1 ? 'cmd' : 'sub'] = token
      node = node.children[token]
      path.push(token)
      Object.assign(args, node.defaults)
      for (const field of node.args) args[field.name] = field.default ?? null
    } else {
      const f = node.args.filter((f) => !f.flag)[positional]
      if (!f) {
        extra.push(token)
        continue
      }
      seen.add(f.name)
      if (f.count === '+') append(f.name, token)
      else {
        args[f.name] = token
        positional++
      }
    }
  }
  const missing = node.args.filter((f) => f.required && !seen.has(f.name)).map((f) => f.flag || f.name)
  if (node.children) missing.push(path.length === 1 ? '<command>' : '<subcommand>')
  if (missing.length) usage(`the following arguments are required: ${missing.join(', ')}`)
  if (extra.length) {
    node = schema
    path.length = 1
    usage(`unrecognized arguments: ${extra.join(' ')}`)
  }
  if (!node.fn) throw new Error('missing command handler')
  if (node.fn === 'cmd_send') args.explicit_chat = seen.has('chat')
  return { fn: node.fn, args }
}
