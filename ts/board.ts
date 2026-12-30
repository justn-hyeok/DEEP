import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { p, say, locked, type Args } from './core'
import { boardData } from './board-data'

type Data = ReturnType<typeof boardData>
const escape = (v:unknown) => Bun.escapeHTML(String(v ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' '))
const labels:Record<string,string> = {
  todo:'할 일', doing:'진행 중', waiting:'대기', blocked:'막힘', done:'완료',
  running:'실행 중', stale:'응답 지연', down:'응답 없음', unknown:'미확인', pending:'확인 필요',
  never:'기록 없음', failed:'실패', lost:'유실', stopped:'중단', delivered:'전달됨', queued:'전달 대기',
  bot:'봇', broken:'설정 오류', ok:'성공', archived:'보관', review:'검토 요청', missed:'시각 경과', skipped:'건너뜀', unverified:'미확인'
}
const label = (s:string)=> Object.hasOwn(labels,s) ? labels[s] : s
const time = (v:string|null) => v && Number.isFinite(Date.parse(v)) ?
  new Date(Date.parse(v)+9*3600000).toISOString().slice(5,16).replace('T',' ') : '—'
const script = `
const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)]
let mode='work', status='', touched=0
function filter(){
 const q=$('input').value.trim().toLowerCase()
 let n=0
 for(const row of all('[data-row]')){
   row.hidden=row.dataset.row!==mode || !!status && row.dataset.state!==status || !row.textContent.toLowerCase().includes(q)
   if(!row.hidden)n++
 }
 for(const b of all('[data-mode]')) b.setAttribute('aria-pressed',String(b.dataset.mode===mode && (b.dataset.state||'')===status))
 $('#count').textContent=n+'건'
 $('#empty').hidden=n!==0
}
for(const b of all('[data-mode]'))b.onclick=()=>{
 mode=b.dataset.mode;status=b.dataset.state||'';filter()
}
$('input').oninput=filter
$('#reset').onclick=()=>{mode='work';status='';$('input').value='';filter()}
$('#refresh').onclick=()=>location.reload()
for(const e of ['input','pointerdown','keydown','scroll'])addEventListener(e,()=>touched=Date.now())
filter()
setInterval(()=>{
 const age=Date.now()-Date.parse($('time').dateTime)
 if(age>90000)$('#fresh').textContent='갱신 지연 · 데몬 확인 필요'
 if(age>30000 && !$('input').value && mode==='work' && !status && !scrollY && !document.hidden &&
    document.activeElement===document.body && Date.now()-touched>30000 && !getSelection()?.toString())location.reload()
},15000)
`
const marker='<!doctype html><!-- deep-board-v1 -->'
export function renderBoard(d:Data) {
  const work=d.tickets.filter(t=>!t.notice && t.status!=='done')
  const stat=(state:string)=>work.filter(t=>t.status===state).length
  const tab=(mode:string,title:string,n:number,state='')=>`<button data-mode="${mode}" data-state="${state}">${title} <b>${n}</b></button>`
  const row=(mode:string,state:string,title:string,sub:string,owner:string,stamp:string|null)=>`<article data-row="${mode}" data-state="${escape(state)}" ${mode==='work'?'':'hidden'}><span class="tag">${escape(label(state))}</span><div><strong>${escape(title)}</strong><small>${escape(sub)}</small></div><span>${escape(owner||'미배정')}</span><small>${time(stamp)}</small></article>`
  const rank=(s:string)=>['blocked','waiting','doing','todo'].indexOf(s)
  const tickets=[...d.tickets].sort((a,b)=>rank(a.status)-rank(b.status)||String(b.updated).localeCompare(String(a.updated)))
  const hash=createHash('sha256').update(script).digest('base64')
  const issues=d.automations.filter(a=>a.enabled && ['failed','lost','missed'].includes(a.result)).length
  return marker+`<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">
<title>D.E.E.P. · 관제</title><style>
*{box-sizing:border-box}body{margin:0;background:#f2f4f7;color:#192534;font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif}main{max-width:1150px;margin:auto;padding:34px 26px}header,nav,.line{display:flex;align-items:center;gap:9px;flex-wrap:wrap}header,.line{justify-content:space-between}h1{font-size:23px;letter-spacing:2px;margin:0}h2{font-size:15px;margin:0 0 6px}small,time{font:12px/1.6 ui-monospace,monospace;color:#566478;display:block}button,input{font:inherit;border:1px solid #d7dee8;border-radius:9px;background:white;padding:8px 12px;color:inherit}button{cursor:pointer}button:hover{border-color:#107868}button:focus-visible,input:focus-visible{outline:3px solid #2587cc}button[aria-pressed=true]{background:#173c42;color:white}b{font-variant-numeric:tabular-nums;margin-left:5px}section{border:1px solid #dce1e7;background:white;border-radius:15px;overflow:hidden}.strip{margin:23px 0 15px;background:#122a34;color:#fff;padding:20px 23px;display:flex;flex-wrap:wrap;gap:16px 32px}.strip small{color:#bdd5dd}.strip strong{font-size:19px}.strip>div:first-child{margin-right:auto}.strip .warn{color:#ffd09d}.strip .ok{color:#8aebce}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:24px}.stats button{text-align:left;padding:15px 19px;font-weight:500}.stats b{display:block;margin:3px 0 0;font-size:29px;line-height:1.3}.stats button:first-child b{color:#ae341e}.stats button[aria-pressed=true] b{color:#fff}nav{margin-bottom:12px}nav button{font-size:14px}.line{padding:14px 17px;border-bottom:1px solid #e5e9ed}.line input{width:min(100%,340px)}.line button{border:0;color:#236b66}.line small{margin-left:auto}article{padding:16px 18px;display:grid;align-items:center;grid-template-columns:90px minmax(0,1fr) 120px 106px;gap:13px;border-bottom:1px solid #e8edf1;overflow-wrap:anywhere}article:hover{background:#fafbfc}article strong{font-size:15px;font-weight:550}article small{margin-top:3px}article>span{font-size:14px}.tag{justify-self:start;border-radius:6px;background:#edf1f7;color:#49576d;font-size:13px;font-weight:600;padding:4px 8px}
[data-state=blocked] .tag,[data-state=failed] .tag,[data-state=lost] .tag{background:#fce5e0;color:#a33321}
[data-state=waiting] .tag,[data-state=pending] .tag{background:#fff1d6;color:#81530b}
[data-state=doing] .tag,[data-state=running] .tag,[data-state=ok] .tag{background:#d9f4eb;color:#09634e}
[hidden]{display:none!important}#empty{text-align:center;padding:44px;color:#5c6b7b}footer{margin:14px 0;color:#5e6c7c;font-size:13px}
@media(max-width:700px){main{padding:18px 12px}.stats{gap:7px;grid-template-columns:1fr 1fr}.stats button{padding:10px 14px}.stats b{font-size:23px}article{grid-template-columns:80px minmax(0,1fr);gap:8px;padding:14px 12px}article>small{text-align:right}.strip{padding:15px;gap:14px}.strip>div:first-child{width:100%}nav{gap:6px}button{padding:7px 10px}}
</style></head><body><main><header><h1>D.E.E.P. <small>작업 관제</small></h1><div><time datetime="${escape(d.at)}">${time(d.at)} KST 기준</time><small id="fresh">기본 화면 자동 갱신</small></div><button id="refresh">↻ 새로고침</button></header>
<section class="strip"><div><small>데몬 신호 · ${escape(d.runtime)} / ${escape(d.storage)}</small><strong class="${d.daemon.state==='running'?'ok':'warn'}">${escape(label(d.daemon.state))} · ${time(d.daemon.lastTick)}</strong></div><div><small>열린 업무</small><strong>${work.length}건</strong></div><div><small>미확인 실행</small><strong>${d.pending}건</strong></div><div><small>최근 실패한 활성 예약</small><strong>${issues}건</strong></div></section>
<div class="stats">${['blocked','waiting','doing','todo'].map(s=>tab('work',label(s),stat(s),s)).join('')}</div>
<nav aria-label="장부 선택">${tab('work','업무',work.length)}${tab('bot','봇',d.bots.length)}${tab('gate','결정 필요',d.gates.length)}${tab('worker','작업자 배정',d.workers.length)}${tab('auto','예약',d.automations.length)}${tab('notice','알림',tickets.filter(t=>t.notice && t.status!=='done').length)}${tab('done','최근 완료',tickets.filter(t=>t.status==='done').length)}</nav>
<section><div class="line"><input aria-label="현재 목록 검색" type="search" placeholder="제목, 담당자, ID 검색"><button id="reset">초기화</button><small id="count" aria-live="polite">${work.length}건</small></div>
${tickets.map(t=>row(t.status==='done'?'done':t.notice?'notice':'work',t.status,t.title,t.id,t.owner,t.updated)).join('')}
${d.bots.map(b=>row('bot',b.broken?'broken':'bot',b.label,[b.agent,b.model].filter(Boolean).join(' · '),`업무 ${b.open} · 작업자 ${b.running}`,null)).join('')}
${d.gates.map(g=>row('gate','waiting',g.title,g.id,g.to,null)).join('')}
${d.workers.map(w=>row('worker',w.state,w.name,w.ticket,w.owner,null)).join('')}
${d.automations.map(a=>row('auto',a.result,a.name,'최근 실행',a.enabled?'활성':'꺼짐',a.at)).join('')}
<div id="empty" hidden>조건에 맞는 항목이 없습니다.</div></section>
<footer>작업자 상태는 장부의 배정 기록 기준입니다. 검색하거나 목록을 선택한 동안은 새로고침을 눌러 갱신하세요.</footer>
</main><script>${script}</script></body></html>`
}

const directory=p('.deep-board'), file=p('.deep-board','index.html')
function publish() {
  return locked(file,()=>{
    if (existsSync(file) && (!lstatSync(file).isFile() || !readFileSync(file,'utf8').startsWith(marker)))
      throw Error('refusing to replace an unrelated dashboard file')
    const data=boardData(), tmp=file+'.'+crypto.randomUUID()
    try {
      writeFileSync(tmp,renderBoard(data),{flag:'wx',mode:0o600})
      renameSync(tmp,file)
    } finally { if(existsSync(tmp)) unlinkSync(tmp) }
    return data
  })
}
export function refreshBoard() {
  if (existsSync(file) && lstatSync(directory).isDirectory()) publish()
}
export function cmd_board(a:Args<'cmd_board'>) {
  if(a.html) {
    mkdirSync(directory,{recursive:true,mode:0o700})
    if (!lstatSync(directory).isDirectory()) throw Error('invalid board directory')
    const d=publish(), url=pathToFileURL(file).href
    say(url)
    return {url,at:d.at}
  }
  const d=boardData()
  say('D.E.E.P.',d.runtime,d.storage,'·',label(d.daemon.state),'·',d.at)
  say('결정 대기',d.gates.length,'· 미확인 실행',d.pending,'· 예약',d.automations.length)
  for(const b of d.bots) say(label(b.broken?'broken':'bot'),b.name,b.agent,'· 업무',b.open,'· 작업자',b.running)
  for(const t of d.tickets.filter(t=>!t.notice && t.status!=='done')) say(label(t.status),t.id,escape(t.owner),escape(t.title))
  return d
}
