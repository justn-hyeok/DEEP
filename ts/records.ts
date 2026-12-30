import type { Args } from './cli-types'

export type Chat = {
  terminal: string | null
  session_id?: string | null
  tab?: string | null
  space?: string | null
}

export type Bot = {
  name: string
  agent: Args<'cmd_worker_start'>['agent']
  effort: string
  model: string | null
  workdir: string | null
  delivery: NonNullable<Args<'cmd_bot_create'>['delivery']>
  chats: Record<string, Chat>
  from_orca?: string
  sessionOnly?: boolean
  automationBot?: boolean
  displayName?: string
  role?: string
  splitHome?: string
  workerReportSink?: string
}

// A worker may be persisted before its terminal or process has been created.
export type Worker = {
  repo: string
  worktree: string
  branch: string
  base: string
  bot: string
  on: string | null
  ts: string
  terminal: string | null
  controller?: string | null
  space?: string
  tab?: string
  ticket?: string
  runId?: string
  bindingWarning?: string
  runtime?: 'local' | 'herdr'
  executionId?: string
  pid?: number
  started?: string | null
  source?: {machine:string; terminal:string; created:number; pid:number; rootPid:number; thread:string|null}
  split?: string
  accepted?: boolean
}
export type Workers = Record<string, Worker>

type Envelope = {
  id: string
  ts: string
  t?: number
  from: string
  to: string
  body_file: string
}

export type Message = Envelope & {
  workerRun?: string
  readyToExit?: boolean
  chat: string
  type: string
  read: boolean
  dismissed?: string
  dismissed_by?: string
  from_chat?: string
  reply_to?: string
  redirected_from?: string
  explicit_chat?: boolean
  terminal?: string
  sending?: string
  pushed?: boolean
  archived?: boolean
  worker?: boolean
  processing?: 'unverified'
  waiting?: string
  warning?: string
  error?: string
  hint?: string
}

export type Gate = Envelope & {
  title: string
  status: 'open' | 'resolved' | 'cancelled'
  options: string[]
  seen?: boolean | string[]
  task?: string
  recommended?: number
  choice?: string | null
  resolved_by?: string
  resolved_at?: string
  note?: string | null
  reply_delivery?: string
}

export type Terminal = {
  address: string
  state: string
  labels: Record<string,string>
  cwd?: string
  status?: string | { app?: string; state?: string }
  turn: number
  created_ms: number
  foreground?: {argv:string[]; pid:number}
  argv?: string[]
}
export type Space = {
  id: string
  folder: string
  name?: string
  machine?: string | null
  tabs?: {id:string; name?:string; title?:string; terminals?:{terminal:string}[]}[]
}

export type Automation = Pick<Args<'cmd_auto_add'>, 'name'|'chat'|'to'|'cmd'|'timeout'|'on'> &
  Partial<Pick<Args<'cmd_auto_add'>, 'watch_cmd'|'path'|'repo'|'bot'|'exit_code'|'msg_type'|'msg_from'>> & {
    id: string
    schedule: string | null
    event?: Args<'cmd_auto_add'>['on_event']
    every?: number
    created: string
    enabled: boolean
    body: string | null
    last_slot: string | null
  }
export type Automations = Record<string, Automation>

export type Run = {
  id: string
  automation: string
  aid?: string | null
  trigger?: string
  slot?: string | null
  started: string
  ended?: string | null
  result: string
  t?: number
  pid?: number
  pid_start?: string | null
  timeout?: number
  log?: string
  error?: string
  event?: RunEvent
  message?: string
  waiting?: string | null
  brought_up?: boolean
  exit_code?: number
  busy_run?: string
  skipped_slots?: number
  reply?: string
  replied?: string
}
export type RunEvent = {type:string; key:string; summary:string; file:string}
export type Heartbeat = {pid?:number; pid_start?:string|null; tick?:number; last_tick?:string; runtime?:string}
