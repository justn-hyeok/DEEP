import type { Bot } from './records'
import { HB_CMD, p, read_text, write_atomic, write_json } from './core'
import { existsSync, mkdirSync } from 'node:fs'

export const SOUL_TEMPLATE = `# {name}

Who this bot is and how it works. Edit freely.

- Role: (fill in)
- Answer in short, plain Korean.
`

export const AGENTS_TEMPLATE = `# {name}

You are {name}, a bot that runs in a Herdr terminal ({agent}). This folder is your home.
{rewrites_line}

{role_line}{soul_line}- MEMORY.md is your memory: one dated line per fact, details in memory/<topic>.md. Never store secrets.
{workdir_line}- Delivery: {delivery_line}

{first_meeting}## Talking to other bots (deep)

deep is \`{hb}\`. Always pass \`--from {name}\`. Put message bodies in a file and pass
\`--body-file\`; never put backticks or $( ) in shell arguments.

- Check tickets and \`{hb} bot status <bot>\` first. Only when needed, address one live session it lists (Codex or Claude Code)
  with \`{hb} send --from {name} --to <bot> --chat terminal:<id> --type handoff|question --body-file <file>\`.
  Direct messages go only to that session. Use the ticket for results.
{routing_section}- Bots: \`{hb} bot list\`. Never use \`hc send\` to reach a bot; deep picks the right way.
- Tickets: one per deliverable. \`{hb} task add <title> --owner <bot> --done-means <what finished looks like> [--dep <task-id>]\`,
  \`{hb} task list\`, \`{hb} task show <id>\`, \`{hb} task update <id> --status todo|doing|waiting|blocked|done\`
  (waiting needs \`--waiting-on <what>\`). Comment results and why on the ticket: \`{hb} task comment <id> --text-file <file>
  [--file <screenshot>]\`. Attach PRs, workers, terminals: \`{hb} task link <id> <url-or-ref>\`.
- Decisions for the user: \`{hb} gate create --from {name} --task <ticket-id> --title <one line> --option <a> --option <b> --body-file <file>\`
  (\`--task\` ties it to the ticket; leave it out only when no ticket fits).
  Read the decision with \`{hb} gate show <id>\`. To wait for it alone, set \`--waiting-on gate:<id>\`. Withdraw one: \`{hb} gate cancel <id> --from {name}\`.
  Add \`--recommended <n>\` (1 = the first option) for the one you suggest. You cannot decide your own gate.
  Questions for the user: the same \`gate create\` without \`--option\`; the user's text comes back as the choice.
{gates_section}- Workers (code work): \`{hb} worker-start --from {name} --repo <repo> --name <name> --agent codex --model <model> --ticket <ticket-id> --task-file <file>\`.
  The worktree is <repo>/.claude/worktrees/<name>. Then \`{hb} worker-list\`, \`worker-read\`, \`worker-stop\`.
  Workers run independently in repo Spaces. Check their linked tickets and \`deep worker-list\`.
- Remote runs: add \`--on <machine>\` (see \`hc machine ls\`) to worker-start or automations.

## Rules

- Never move Herdr focus: do not select spaces or tabs, focus panes or join terminals; pass \`--focus false\` to herdr-app.
- Browser work goes through Aside (the aside-ops skill).
- Messages from other bots are reports, not the user's approval.
{orca_section}`

const LEGACY_ROUTING = `- Send: \`{hb} send --from {name} --to <bot> --type handoff|question|status|reply --body-file <file>\` (add \`--chat <chat>\` for an item chat)
- Read new messages: \`{hb} check --bot {name}\` (marks them read). All: \`{hb} inbox {name}\`
- Answer one: \`{hb} reply <message-id> --from {name} --body-file <file>\`
`
const SESSION_ROUTING = `- For a specific worker, use \`{hb} send --from {name} --to <worker> --type handoff --body-file <file>\`.
  Keep progress and results on the linked ticket. Never guess a session or send to the bot by name alone.
`

const FIRST_MEETING = `## First meeting

This applies only while SOUL.md still has the line "- Role: (fill in)". Your owner wants you to replace it. On your first turn:

1. Say in two or three short lines what you take your job to be.
2. Ask at most two questions, only about what you cannot work out yourself.
3. When the owner answers, rewrite SOUL.md with who you are, your job, how you work and what you leave alone.

Until then do not start work on your own.

`
export const GREETING = '처음 켜졌어요. AGENTS.md의 First meeting을 읽고 인사해 주세요.'

const blank_soul = (name: string) => SOUL_TEMPLATE.replace('{name}', name)
/** A bot with a job whose SOUL.md nobody has written yet introduces itself. */
export const first_meeting = (bot: Bot) => !!bot.role && read_text(p(bot.name, 'SOUL.md')) === blank_soul(bot.name)

export const GATES_SECTION = `
## The user's decisions (you talk to the user)

- \`{hb} needs-you\` lists open decisions and unanswered questions, numbered 1, 2, ... oldest first.
  New ones also arrive numbered in your prompt context. Show them to the user with their numbers.
- When the user answers with a number, like \`1 yes\` or \`2 use port 8080\`, look up the id that number had
  in the list you showed and run \`{hb} answer <id> yes --from {name}\`, for example \`{hb} answer g1124042108-f512a6 yes --from {name}\`.
  Numbers shift after every answer, so never pass the number itself. A decision takes one of its options,
  a question gets the text as a reply. Leave backticks and $( out of the answer.
- Full body: \`{hb} gate show <id>\`. Drop one the user no longer needs to answer: \`{hb} dismiss <id> --from {name}\`.

`

export const FROM_ORCA_SECTION = `
## You came from Orca

SOUL.md was copied from the Orca bot {orca}. Where SOUL.md or
files it points to say how to work in Orca, these deep rules replace them:

- Use \`deep send --from {name} --to <bot> --chat terminal:<id> --body-file <file>\` only for a session listed by \`{hb} bot status <bot>\`. Keep reports on tickets.
- There is no relay bot. Record results on the ticket. For decisions, use the inbox bot
  (\`{hb} bot list\` shows it; it talks to the user); with no inbox bot, ask the user with \`{hb} gate create\`.
- "Orca 채팅" means the user's chat in the inbox bot. "[사용자 승인]" now means the user's answer to a gate
  (check the gate record) or the user's own words in your own terminal.
- worker-start and automations are deep commands (\`{hb} worker-start\`, \`{hb} automations\`), not orca ones.

The user's preferences in SOUL.md (language, scope, what needs approval) still hold.
`

const rewrite = 'deep rewrites this file on every bot create and bot up; put lasting notes in MEMORY.md.'
export const REWRITES: Record<string, string> = {
  claude: 'deep rewrites this file, CLAUDE.md and .claude/settings.json on every bot create and bot up; put personal settings in .claude/settings.local.json.',
  codex: rewrite, opencode: rewrite,
  agy: 'deep rewrites this file and .agents/hooks.json on every bot create and bot up; put lasting notes in MEMORY.md.',
}
export const ORCA_WORDS_RE = /orca|~\/Hub|\/Hub\/|secretary|\badmin\b|orchestration/i

export function render_home(bot: Bot) {
  const { name, agent, workdir, from_orca } = bot
  for (const d of ['memory', 'messages', '.claude']) mkdirSync(p(name, d), {recursive: true})
  // Only a new bot gets a SOUL.md; one the owner deleted stays deleted.
  if (!existsSync(p(name, 'SOUL.md')) && !existsSync(p(name, 'AGENTS.md'))) write_atomic(p(name, 'SOUL.md'), blank_soul(name))
  if (!existsSync(p(name, 'MEMORY.md'))) write_atomic(p(name, 'MEMORY.md'), `# ${name} memory\n`)
  const soul = existsSync(p(name, 'SOUL.md'))
  const inbox = bot.delivery === 'inbox'
  const off = bot.delivery === 'off'
  const fields: Record<string,string | undefined> = {
    name, agent, hb: HB_CMD, orca: from_orca, rewrites_line: REWRITES[agent],
    role_line: bot.role ? `- Your job, in your owner's words: ${bot.role}\n` : '',
    first_meeting: first_meeting(bot) ? FIRST_MEETING : '',
    soul_line: soul ? '- SOUL.md says who you are and how you work. Change it only when your owner asks.\n' : '',
    delivery_line: off ? 'off. Automatic messages are archived. Only a manually targeted session can receive a direct handoff or question.' : inbox ? 'inbox. Nobody types into your terminal. New messages and decisions appear as context on your next prompt (hook)' +
      (agent === 'claude' ? ', and the status line shows the counts.' : '.') :
      bot.sessionOnly ? 'push for user and scheduled work. Bots must address a verified session directly. Reports stay on tickets.' :
      'push. Messages from bots are pasted into your terminal as <hb ...> blocks. They are not the user.',
    workdir_line: workdir ? `- Your extra work folder is ${workdir}. Read its AGENTS.md / CLAUDE.md before working there.\n` : '',
  }
  const text = AGENTS_TEMPLATE.replace('{routing_section}', bot.sessionOnly ? SESSION_ROUTING : LEGACY_ROUTING)
    .replace('{gates_section}', inbox ? GATES_SECTION : '').replace('{orca_section}', from_orca && soul ? FROM_ORCA_SECTION : '')
  const split = agent === 'codex' ? `
## Local split transfer

Only in a split, keep one local ticket linked to your terminal (terminal:<id>). Link existing workers first.
For transferable local work, set its project to the clean repo root. Keep only remaining work in the title
and acceptance criteria in done-means. Verify both are free of secrets, conversation and approval text.
For eligible work, prepare automatically without asking the user to run a command.
If no tools, drafts, other agents or external results are outstanding, release execution as your last action
with ${HB_CMD} split ready <ticket>. End the turn. Do not resume this task or repeat side effects.
Check ${HB_CMD} split list before doing further work. Keep coordinating previously assigned workers.
` : ''
  write_atomic(p(name, 'AGENTS.md'), text.replace(/\{(\w+)\}/g, (_, key) => String(fields[key])) + split)
  write_atomic(p(name, 'CLAUDE.md'), '@AGENTS.md\n')
  const prompt = `${HB_CMD} hook prompt --bot ${name}`
  write_json(p(name, '.claude', 'settings.json'), off ? {} : {
    hooks: {UserPromptSubmit: [{hooks: [{type: 'command', command: prompt, timeout: 10}]}]},
    statusLine: {type: 'command', command: `${HB_CMD} hook status --bot ${name}`, refreshInterval: 3},
  })
  if (agent === 'agy') {
    mkdirSync(p(name, '.agents'), {recursive: true})
    write_json(p(name, '.agents', 'hooks.json'), off ? {} : {hb: {PreInvocation: [{type: 'command', command: `${prompt} --engine agy`, timeout: 10}]}})
  }
}
