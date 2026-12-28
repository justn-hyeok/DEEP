import type { Worker } from './records'
import { spawn } from 'node:child_process'
import { closeSync, openSync, readSync, fstatSync } from 'node:fs'
import { HOME, HbError, p, run } from './core'

export function batchCommand(agent:string, model:string | null, effort:string) {
  if (!model) throw new HbError('local workers require --model')
  if (agent==='codex') return ['codex','exec','-m',model,'-c','model_reasoning_effort="'+effort+'"','--dangerously-bypass-approvals-and-sandbox','-']
  if (agent==='claude') return ['claude','-p','--model',model,'--effort',effort,'--dangerously-skip-permissions']
  throw new HbError('local workers support codex and claude')
}

function identity(pid:number) {
  if (!Number.isSafeInteger(pid) || pid<=1) throw new HbError('invalid local pid')
  const r=run(['/bin/ps','-p',String(pid),'-o','pgid=,stat=,lstart='],{env:{...process.env,LC_ALL:'C'}})
  if (r.returncode===1 && !r.stderr.trim() && !r.stdout.trim()) return null
  const match=r.stdout.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/)
  if (r.returncode || !match || Number(match[1])!==pid) throw new HbError('cannot verify local process group')
  return match[2].startsWith('Z') ? null : match[3]
}
function logPath(name:string,w:Worker) {
  if (!w.executionId || !/^[a-f0-9-]{36}$/.test(w.executionId)) throw new HbError('invalid local execution ID')
  return p('_workers',name,w.executionId+'.log')
}
export function launchLocal(name:string,w:Worker,argv:string[],prompt:string) {
  const exe=Bun.which(argv[0])
  if (!exe) throw new HbError('missing local engine: '+argv[0])
  const fd=openSync(logPath(name,w),'wx',0o600)
  try {
    const env:NodeJS.ProcessEnv={...process.env,HB_HOME:HOME,HB_RUNTIME:'local',HB_BOT:name,HB_WORKER_RUN:w.runId??''}
    for (const key of ['HC_TERMINAL_ID','CODEX_THREAD_ID','CODEX_SESSION_ID','CODEX_TOOL_CALL_ID','CLAUDECODE','CLAUDE_CODE_ENTRYPOINT','HB_CHAT']) delete env[key]
    const child=spawn(exe,argv.slice(1),{cwd:w.worktree,env,detached:true,stdio:['pipe',fd,fd]})
    child.on('error',()=>{})
    if (!child.pid) throw new HbError('local launch failed')
    child.unref()
    child.stdin!.on('error',()=>{})
    try {
      w.pid=child.pid
      w.started=identity(w.pid)
      w.terminal='local:'+w.executionId
      return () => child.stdin!.end(prompt+'\n')
    } catch (err) {
      child.kill('SIGTERM')
      throw err
    }
  } finally { closeSync(fd) }
}
export function localInfo(w:Worker) {
  if (w.terminal!=='local:'+w.executionId) throw new HbError('invalid local binding')
  if (!w.pid) throw new HbError('invalid local pid')
  const stamp=identity(w.pid)
  if (!stamp) return null
  if (!w.started || stamp!==w.started) throw new HbError('local pid identity changed')
  return {address:w.terminal,state:'live',status:'running'}
}
export function stopLocal(w:Worker) {
  if (localInfo(w) && w.pid) process.kill(-w.pid,'SIGTERM')
}
export function localTail(name:string,w:Worker,lines:number) {
  const fd=openSync(logPath(name,w),'r')
  try {
    const size=fstatSync(fd).size, buf=Buffer.alloc(Math.min(size,1024*1024))
    const n=readSync(fd,buf,0,buf.length,size-buf.length)
    return buf.subarray(0,n).toString().trimEnd().split('\n').slice(-lines).join('\n')+'\n'
  } finally { closeSync(fd) }
}
