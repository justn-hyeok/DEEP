import { bot_names, load_bot, locked, p, read_json, write_json } from './core'
import { hc_json } from './terminal'
import type { Bot, Terminal } from './records'

function candidates(bot:Bot): Terminal[] {
  const rows=hc_json('ls').terminals.map((t:Terminal)=>{ try { return hc_json('get',t.address) } catch { return t } })
  return rows.filter((t:Terminal)=>t.state==='live' && t.labels?.where===`Bots / ${bot.name}` &&
    String(typeof t.status==='object' ? t.status?.app : t.status).toLowerCase().includes(bot.agent==='codex'?'codex':bot.agent))
}
export function reconcileBotSessions() {
  for(const name of bot_names()) {
    const path=p(name,'bot.json'); const bot=load_bot(name)
    const chat=bot.chats.home; const rows=candidates(bot)
    const current=chat?.terminal && rows.find(t=>t.address===chat.terminal)
    if(current) continue
    const ordered=rows.sort((a,b)=>Number((typeof b.status==='object' ? b.status?.state : b.status)==='working')-Number((typeof a.status==='object' ? a.status?.state : a.status)==='working') || (b.created_ms??0)-(a.created_ms??0))
    if(!ordered.length || (ordered.length>1 && (typeof ordered[0].status==='object' ? ordered[0].status?.state : ordered[0].status)===(typeof ordered[1].status==='object' ? ordered[1].status?.state : ordered[1].status) && (typeof ordered[0].status==='object' ? ordered[0].status?.state : ordered[0].status)!=='working')) continue
    const chosen=ordered[0]
    locked(path,()=>{ const fresh=read_json<Bot>(path,bot); const c=fresh.chats.home; if(c?.terminal && rows.some(t=>t.address===c.terminal)) return; fresh.chats.home={...c,terminal:chosen.address,tab:chosen.labels?.['herdr.tab']||c?.tab||null}; fresh.chats.home.session_id=chosen.labels?.['revive.session']||c?.session_id||undefined; write_json(path,fresh) })
  }
}
