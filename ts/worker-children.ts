import { readlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { run } from './core'

// ps comm may be a bare name on macOS or truncated on Linux. Verify the
// executable behind each PID rather than trusting a process title.
function executable(pid:number, name:string) {
  if (process.platform==='linux') return readlinkSync('/proc/'+pid+'/exe')
  if (process.platform!=='darwin') return null
  const result=run(['/usr/sbin/lsof','-nP','-a','-p',String(pid),'-d','txt','-Fn'],{timeout:2})
  if (result.returncode) return null
  const matches=result.stdout.split('\n').filter(line=>line.startsWith('n/') && basename(line)===name)
  return matches.length===1 ? matches[0].slice(1) : null
}

export function childrenClear(table:string, pid:number, app:string, resolve=executable) {
  const parents=new Map<number,number>()
  for (const row of table.trim().split('\n')) {
    const match=row.trim().match(/^(\d+)\s+(\d+)$/)
    if (!match) return false
    const child=Number(match[1]), parent=Number(match[2])
    if (!Number.isSafeInteger(child) || !Number.isSafeInteger(parent) || parents.has(child)) return false
    parents.set(child,parent)
  }
  if (!parents.has(pid) || pid<=1) return false
  const children=[...parents].filter(([,parent])=>parent===pid)
  if (!children.length) return true
  if (app!=='codex' || children.length!==1) return false
  const helper=children[0][0]
  if ([...parents.values()].includes(helper)) return false
  try {
    const root=resolve(pid,'codex')
    const name='codex-code-mode-host'
    return !!root && isAbsolute(root) && basename(root)==='codex' &&
      resolve(helper,name)===join(dirname(root),name)
  } catch { return false }
}
