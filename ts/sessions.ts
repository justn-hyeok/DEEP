import type { Message } from './records'
import { createInterface } from 'node:readline/promises'
import { resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { type Args, HbError, JSON_OUT, MAX_BODY, NAME_RE, bot_names, edit_json,
  ledgerTransaction, load_bot, now_iso, p, processLease, read_jsonl, say, update_jsonl } from './core'
import { check_effort, check_model } from './engines'
import { body_text } from './message-input'
import { inbox_path, readBody, send_message } from './delivery'
import { type Session, reportSession, activeSession, address, requireStore, sessionEvent, sessionId, sessionLog, sessionPath, sessions } from './session-store'
import { runTurn } from './session-engine'

const clean = (value:string) => value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'')
const summary = (s:Session) => ({id:s.id,bot:s.bot,agent:s.agent,model:s.model,turns:s.turns,updated:s.updated,
  state:s.closed?'closed':s.pending?'pending':'open'})
function visible(s:Session) {
  return (!process.env.HB_BOT || process.env.HB_BOT===s.bot) &&
    (!process.env.HB_LOCAL_SESSION || address(s.id)===process.env.HB_CHAT)
}
function find(id:string) {
  const s=sessions().find(s=>s.id===id && visible(s))
  if (!s) throw new HbError('unknown local session')
  return s
}
export function cmd_talk(a:Args<'cmd_talk'>) {
  if (JSON_OUT || !process.stdin.isTTY) throw new HbError('talk requires a terminal; use session ask ID --text-file -')
  if (process.env.HB_LOCAL_SESSION) throw new HbError('nested session control is disabled')
  process.env.HB_RUNTIME='local'
  requireStore()
  const target=a.target
  const id=NAME_RE.test(target) ? ledgerTransaction(()=>{
    const matches=sessions().filter(s=>visible(s) && s.bot===target && !s.closed)
    if(matches.length>1) throw new HbError('multiple conversations; choose the exact ID from deep session list')
    return matches[0]?.id??create({bot:target}).id
  }) : sessionId(target)
  return cmd_session({sub:'resume',id})
}

function create(a:{ bot: string; model?: string | null; sub?: 'new' }) {
  if (!NAME_RE.test(a.bot) || !bot_names().includes(a.bot)) throw new HbError('unknown bot')
  if (process.env.HB_BOT && process.env.HB_BOT!==a.bot) throw new HbError('wrong bot')
  const bot=load_bot(a.bot), agent=bot.agent, model=a.model??bot.model, effort=bot.effort??'medium'
  if (agent !== 'claude' && agent !== 'codex') throw new HbError('local sessions support codex and claude')
  if (!model) throw new HbError(`bot ${a.bot} has no model yet: deep bot edit ${a.bot} --model <model>`)
  if (/^-|\s/.test(model)) throw new HbError('specify --model')
  check_model(agent,model)
  check_effort(agent,effort)
  const id=crypto.randomUUID(), ts=now_iso()
  const s:Session={id,bot:a.bot,agent,model,effort,engineId:null,turns:0,created:ts,updated:ts}
  mkdirSync(p('_sessions',id),{recursive:true,mode:0o700})
  edit_json(sessionPath(),{},(all:Record<string,Session>)=>{all[id]=s})
  if(a.sub==='new') say(id)
  return summary(s)
}
function mailbox(s:Session) {
  return read_jsonl<Message>(inbox_path(s.bot)).filter(m=>m.chat===address(s.id) && m.to===s.bot)
}
function listMail(s:Session) {
  const rows=mailbox(s).map(({id,ts,from,type,read})=>({id,ts,from,type,read}))
  for(const m of rows) say(m.read?'·':'●',m.id,m.ts,clean(m.from),m.type)
  if(!rows.length) say('수신함이 비어 있습니다.')
  return rows
}
function message(s:Session,id:string) {
  const m=mailbox(s).find(m=>m.id===id)
  if(!m || m.body_file!==p(s.bot,'messages',m.id+'.md') || !/^m[0-9]+-[a-f0-9]+$/.test(id))
    throw new HbError('unknown message for this session')
  return m
}
function read(s:Session,id:string) {
  const result=ledgerTransaction(()=>{
    const m=message(s,id), body=readBody(m)
    if(!m.read) update_jsonl(inbox_path(s.bot),r=>r.id===id && r.chat===m.chat ? {...r,read:true,read_at:now_iso()} : r)
    return {id,from:m.from,body,read:true}
  })
  say(clean(result.body))
  return result
}
function send(s:Session,target:string,text:string) {
  const to=activeSession(sessionId(target))
  return send_message(s.bot,to.bot,'handoff',text,address(target),null,address(s.id),true)
}
function reply(s:Session,id:string,text:string) {
  return ledgerTransaction(()=>{
    const m=message(s,id)
    if(!m.read) throw new HbError('read the message before replying')
    if(m.from==='user') {
      sessionEvent(s.id,{kind:'reply',reply_to:id,text},()=>{})
      say('사용자에게 보이는 대화 기록에 답변을 저장했습니다.')
      return {reply_to:id,recorded:true}
    }
    if(!m.from_chat?.startsWith('session:')) throw new HbError('no independent return session; use an explicit destination')
    return send_message(s.bot,m.from,'reply',text,m.from_chat,id,address(s.id),true)
  })
}
async function turn(id:string,text:string) {
  if (!text.trim() || text.includes('\0') || Buffer.byteLength(text)>MAX_BODY) throw new HbError('invalid prompt size or content')
  const s=activeSession(id)
  if(s.pending) throw new HbError('unconfirmed turn; inspect history before using session abandon')
  const bot=load_bot(s.bot)
  if(bot.agent!==s.agent) throw new HbError('bot engine changed; start a separate session')
  if(!Bun.which(s.agent)) throw new HbError('session engine not installed')
  const token=crypto.randomUUID()
  sessionEvent(id,{kind:'prompt',turn:token,text},r=>{r.pending=token})
  // The engine can perform external work. Never replay after a crash or lost response.
  const answer=await runTurn({agent:s.agent,model:s.model,effort:s.effort,bot:s.bot,chat:address(id),
    cwd:resolve(p(s.bot)),engineId:s.engineId,workdir:bot.workdir},text)
  sessionEvent(id,{kind:'answer',turn:token,text:answer.text},r=>{
    if(r.pending!==token || sessions().some(other=>other.id!==id && other.agent===s.agent && other.engineId===answer.engineId))
      throw new HbError('ambiguous session binding')
    r.engineId=answer.engineId
    delete r.pending
    r.turns++
  })
  say(clean(answer.text))
  return {id,turn:token,text:answer.text}
}
async function interact(s:Session) {
  if(JSON_OUT || !process.stdin.isTTY) throw new HbError('resume requires a terminal; use session ask ID --text-file -')
  const io=createInterface({input:process.stdin,output:process.stdout})
  try {
    reportSession(s.id,s.pending?'blocked':'idle')
    if(mailbox(s).some(m=>!m.read)) listMail(s)
    say(s.bot,s.id,'· /inbox  /read ID  /send 세션ID 내용  /reply ID 내용  /exit')
    for(;;) {
      const line=await new Promise<string>((resolve,reject)=>{
        const close=()=>resolve('/exit')
        io.once('close',close)
        io.question('› ').then(resolve,reject).finally(()=>io.off('close',close))
      })
      if(line==='/exit') break
      if(!line.trim()) continue
      try {
        const [cmd,arg,...rest]=line.split(' ')
        if(cmd==='/inbox') listMail(s)
        else if(cmd==='/read') read(s,arg)
        else if(cmd==='/send') send(s,arg,body_text({body:rest.join(' ')}))
        else if(cmd==='/reply') reply(s,arg,body_text({body:rest.join(' ')}))
        else if(cmd==='/history') history(s)
        else if(cmd.startsWith('/')) say('/inbox  /read ID  /send 세션ID 내용  /reply ID 내용  /history  /exit')
        else {
          reportSession(s.id,'working')
          await turn(s.id,line)
          reportSession(s.id,'done')
        }
      } catch(e) {
        reportSession(s.id,activeSession(s.id).pending?'blocked':'idle')
        say(clean(e instanceof Error?e.message:String(e)))
      }
    }
  } finally {
    reportSession(s.id,'exit')
    io.close()
    process.stdin.pause()
    process.stdin.unref?.()
  }
}
function history(s:Session) {
  const rows=read_jsonl<{ts:string; kind:string; text?:string}>(sessionLog(s.id))
  for(const e of rows) say(e.ts,e.kind,clean(e.text??''))
  return {session:summary(s),events:rows}
}
export function cmd_session(a:Args<'cmd_session'>) {
  process.env.HB_RUNTIME='local'
  if(a.sub==='list') {
    const out=sessions().filter(visible).map(summary)
    for(const s of out) say(s.id,s.bot,s.model,s.state,s.turns)
    return out
  }
  requireStore()
  if(process.env.HB_LOCAL_SESSION && !['history','inbox','read','send','reply'].includes(a.sub))
    throw new HbError('nested session control is disabled')
  if(a.sub==='new') return ledgerTransaction(()=>create(a))
  const id=sessionId(a.id), s=find(id)
  if(a.sub==='history') return history(s)
  if(a.sub==='inbox') return listMail(s)
  if(a.sub==='read') return read(s,a.message)
  activeSession(id)
  const text=()=>body_text({body_file:'text_file' in a ? a.text_file : null})
  if(a.sub==='send') return send(s,a.target,text())
  if(a.sub==='reply') return reply(s,a.message,text())
  return processLease('.session-'+id+'.lock','session already in use',async()=>{
    const current=activeSession(id)
    switch(a.sub) {
      case 'ask': return turn(id,text())
      case 'resume': return interact(current)
      case 'abandon':
        if(!current.pending) throw new HbError('no unconfirmed turn')
        return summary(sessionEvent(id,{kind:'abandoned',turn:current.pending},r=>{delete r.pending}))
      case 'close':
        if(current.pending) throw new HbError('inspect the unconfirmed turn first')
        return summary(sessionEvent(id,{kind:'closed'},r=>{r.closed=now_iso()}))
      default: throw new HbError('unknown session operation')
    }
  })
}
