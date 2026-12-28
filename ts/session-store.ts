import { rmSync } from 'node:fs'
import { HbError, write_json, p, read_json, hasMail, edit_json, now_iso, append_jsonl, ledgerTransaction } from './core'

export type Session = {
  id: string
  bot: string
  agent: 'codex' | 'claude'
  model: string
  effort: string
  engineId: string | null
  turns: number
  created: string
  updated: string
  pending?: string
  closed?: string
}
type SessionEvent =
  | {kind:'prompt' | 'answer'; turn:string; text:string}
  | {kind:'reply'; reply_to:string; text:string}
  | {kind:'abandoned'; turn:string}
  | {kind:'closed'}
type View = {pid:number; terminal:string|null; state:'idle'|'working'|'done'|'blocked'}
type Sessions = Record<string, Session>

export const sessionPath = () => p('_sessions.json')
export const address = (id:string) => 'session:'+id
export function sessionId(value:string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)) throw new HbError('expected full local session UUID')
  return value
}
export const sessionLog = (id:string) => p('_sessions',sessionId(id),'log.jsonl')
export function sessions(): Session[] {
  return Object.values(read_json<Sessions>(sessionPath(),{}))
}
export function requireStore() {
  if (!hasMail()) throw new HbError('local sessions need SQLite inboxes: deep storage migrate')
}
export function activeSession(id:string,bot?:string):Session {
  requireStore()
  const s = read_json<Sessions>(sessionPath(),{})[sessionId(id)]
  if (!s || s.id!==id || (bot!==undefined && s.bot!==bot)) throw new HbError('unknown session for this bot')
  if (s.closed) throw new HbError('session is closed')
  return s
}
export function guardSessions(bot:string) {
  if (sessions().some(s=>s.bot===bot && !s.closed))
    throw new HbError('close the independent sessions for this bot first: deep session list')
}
export function sessionEvent(id:string,event:SessionEvent,change:(s:Session)=>void) {
  return ledgerTransaction(()=>{
    requireStore()
    return edit_json(sessionPath(),{},(all:Sessions)=>{
      const s=all[sessionId(id)]
      if (!s || s.closed) throw new HbError('no open session')
      change(s)
      s.updated=now_iso()
      append_jsonl(sessionLog(id),{...event,ts:s.updated})
      return s
    })
  })
}

// Terminal bindings are transient. Never restore one from a ledger backup.
const binding = (id:string) => p('_sessions',sessionId(id),'view.json')
export function sessionView(s:Session) {
  let view:View|null=null
  try {
    const v=read_json<View | null>(binding(s.id),null)
    if(v && Number.isSafeInteger(v.pid) && v.pid>0) {
      process.kill(v.pid,0)
      view=v
    }
  } catch { /* exited or detached */ }
  return {id:s.id,model:s.model,turns:s.turns,updated:s.updated,terminal:view?.terminal??null,
    state:s.pending && view?.state!=='working'?'blocked':view?.state??'detached'}
}
export function reportSession(id:string,state:View['state']|'exit') {
  const terminal=process.env.HC_TERMINAL_ID
  if(state==='exit') {
    rmSync(binding(id),{force:true})
    return
  }
  write_json(binding(id),{pid:process.pid,terminal:terminal||null,state})
  if(terminal && process.stdout.isTTY) process.stdout.write('\x1b]7501;state='+state+':app=deep\x1b\\')
}
