#!/usr/bin/env bun
// Shared hc and herdr-app simulator. Each fixture owns its state directory.
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const env = process.env
const file = name => join(env.HB_STUB_DIR, name)
const log = (name,row) => appendFileSync(file(name+'.jsonl'),JSON.stringify(row)+'\n')
const output = value => console.log(JSON.stringify(value))
const args = process.argv.slice(2)
const app = args[0] === '--as-herdr-app'
if (app) args.shift()
log('calls',{tool:app?'herdr-app':'hc',argv:args})
const path = file('state.json')
const state = existsSync(path) ? JSON.parse(readFileSync(path,'utf8')) : {next:1,terms:{}}
const save = () => writeFileSync(path,JSON.stringify(state))
const entries = Object.entries(state.terms)
const [cmd,...rest] = args

function herdr() {
  if (env.HB_STUB_HEADLESS) return 1
  const spaces = state.spaces ??= []
  if (cmd === 'ls') {
    if (env.HB_STUB_DELAY && !state.app_seen) {
      state.app_seen = true
      save()
    } else if (env.HB_STUB_ADOPT) {
      for (const space of spaces) for (const [terminal,t] of entries) {
        if (t.labels['herdr.space'] === space.id)
          (space.tabs ??= []).push({id:t.labels['herdr.tab'],name:'2',terminals:[{terminal}]})
      }
    }
    output({spaces,tabs:entries.map(([,t])=>t.labels['herdr.tab'])})
  }
  if (cmd === 'do' && rest[0] === 'space.new') {
    const option = key => rest.includes(key) ? rest[rest.indexOf(key)+1] : null
    spaces.push({id:'sp'+(spaces.length+1),name:option('--name'),folder:option('--folder'),machine:null,focus:option('--focus')})
    save()
  }
}

const idle = {app:'claude-code',kind:null,msg:null,state:'idle'}
function run() {
  const word = env.HB_STUB_STATUS ?? 'idle'
  const status = word === 'none' ? null : word === 'trust'
    ? {...idle,kind:'permission',msg:'trust this folder',state:'blocked'} : {...idle,state:word}
  const t = {name:null,labels:{},flags:[],argv:[],state:'live',status}
  for (let i=0;i<rest.length;i++) {
    const flag = rest[i]
    if (flag === '--') { t.argv=rest.slice(i+1); break }
    if (['--name','--cwd','--on','--label','--parent','--timeout'].includes(flag)) {
      const value = rest[++i]
      if (flag === '--name' || flag === '--cwd') t[flag.slice(2)] = value
      if (flag === '--label') {
        const [key,...parts] = value.split('=')
        t.labels[key] = parts.join('=')
      }
    } else if (!['--json','--no-parent','--no-notify','--outlive-parent','--rm','--keep','--bg'].includes(flag)) {
      console.error("error: unexpected argument '"+flag+"'")
      return 2
    }
    t.flags.push(flag)
  }
  if (word === 'trust') t.dialog={folder:env.HB_STUB_TRUST_DIR || realpathSync(t.cwd || '.'),row:0}
  const name = t.name
  function fail(kind,message,code) {
    output({error:{hint:'see `hc schema`',kind,message}})
    return code
  }
  if (name !== null && (!/^[a-z0-9][a-z0-9_.-]{0,31}$/.test(name) || /^t\d+$/.test(name)))
    return fail('invalid_params','bad name '+JSON.stringify(name)+': use 1-32 of a-z 0-9 - _ .',6)
  if (name !== null && entries.some(([,x])=>x.name===name && x.state==='live'))
    return fail('name_taken','name '+JSON.stringify(name)+' is taken by a live terminal',1)
  const address = 't'+state.next++
  const split = 'hb.split' in t.labels
  if (split) t.created_ms = 2000
  if (split && env.HB_STUB_CRASH==='before') return crash()
  state.terms[address]=t
  save()
  if (split && env.HB_STUB_CRASH==='after') return crash()
  output({address,name,state:'live'})
}

function crash() {
  process.kill(process.ppid,'SIGKILL')
  return 1
}

function hc() {
  const [address,t] = entries.find(([a,x])=>a===rest[0] || x.name===rest[0]) ?? []
  switch(cmd) {
    case 'run': return run()
    case 'get': {
      if (!t) { console.error('{"error":{"kind":"not_found"}}'); return 3 }
      const out = {address,...t}
      if (t.state==='live') {
        const argv = t.argv[0]==='env' ? t.argv.slice(1) : t.argv
        out.foreground = {argv:t.fg ?? argv.filter(x=>!/^\w+=/.test(x))}
        if (t.pid) out.foreground.pid=t.pid
        if (env.HB_STUB_PID) out.foreground.pid=env.HB_STUB_PID==='self'?process.pid:Number(env.HB_STUB_PID)
        if ('hb.split' in t.labels) {
          out.foreground.pid=process.ppid
          if (env.HB_STUB_DELAY && !state.fg_seen) {
            state.fg_seen=true
            save()
            out.foreground=null
          }
        }
      }
      return output(out)
    }
    case 'ls': {
      const labels = rest.filter((_,i)=>rest[i-1]==='--label')
      const terminals = entries.filter(([,x])=>(rest.includes('--all') || x.state==='live') &&
        labels.every(pair=>Object.entries(x.labels).some(([k,v])=>k+'='+v===pair)))
      return output({terminals:terminals.map(([address,{name,state}])=>({address,name,state}))})
    }
    case 'kill': case 'rm':
      if (!t) return 3
      if (cmd==='kill') t.state='finished'
      else delete state.terms[address]
      return save()
    case 'send':
      if (!t) return 3
      return log('sent',{to:address,text:rest[1]})
    case 'keys':
      if (!t) return 3
      log('keys',{to:address,keys:rest.slice(1)})
      for (const key of rest.slice(1)) {
        if (!t.dialog) break
        if (key==='down' || key==='up') t.dialog.row=Number(key==='down')
        if (key==='enter' && !env.HB_STUB_TRUST_STUCK) {
          if (t.dialog.row) t.status=idle
          else t.state='finished'
          t.dialog=null
        }
      }
      return save()
    case 'read': {
      if (t?.dialog) {
        const rows=['No, exit','Yes, I trust this folder'].map((r,i)=>(i===t.dialog.row?' ❯ ':'   ')+r)
        return console.log(' Accessing workspace:\n\n '+t.dialog.folder+'\n\n Quick safety check\n\n'+rows.join('\n')+'\n\n Enter to confirm · Esc to cancel\n\n')
      }
      if ('HB_STUB_INPUT' in env) return console.log('› '+env.HB_STUB_INPUT)
      return console.log('screen of '+rest[0]+'\n'+(env.HB_STUB_SCREEN?env.HB_STUB_SCREEN+'\n':'')+'❯\n\n\n')
    }
    case 'machine':
      if (rest.includes('ls')) return output({machines:(env.HB_STUB_MACHINES??'home').split(',').filter(Boolean).map(name=>({name,state:'connected'}))})
  }
  console.error('stub hc: unknown command '+cmd)
  return 2
}
process.exitCode = (app ? herdr() : hc()) ?? 0
