// bun tests/bench_sidebar.ts BEFORE AFTER
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.argv.length !== 4) throw Error('expected paths to before and after binaries')
const [before,after] = process.argv.slice(2).map(path=>resolve(path))
const home = mkdtempSync(join(tmpdir(),'deep-bench-'))
const env = {HOME:home, HB_HOME:home, PATH:'/usr/bin:/bin', HB_HC:join(home,'no-hc'), HB_HERDR_APP:join(home,'no-app')}
const queries = {
  bots:['bot','list'], needs:['needs-you'], autos:['automations','list'],
  tasks:['task','list'], recent:['task','recent','--limit','50'],
}
const jsonl = (rows:unknown[]) => rows.map(row=>JSON.stringify(row)+'\n').join('')
function seed() {
  const tasks = Array.from({length:600},(_,i)=>{
    const id = 'k1228100000-'+i.toString(16).padStart(6,'0')
    const folder = join(home,'_tasks',id)
    mkdirSync(folder,{recursive:true})
    const minute = String(i%60).padStart(2,'0')
    writeFileSync(join(folder,'log.jsonl'),jsonl(Array.from({length:9},(_,n)=>({
      ts:'2026-12-28T10:'+minute+':0'+n+'+09:00', kind:'comment', by:'qa', text:id+' '+n,
    }))))
    return {id,title:'Task '+i,owner:null,note:null,deps:[],status:i<30?'todo':'done',links:[],files:[]}
  })
  writeFileSync(join(home,'_tasks.jsonl'),jsonl(tasks))
}
async function query(binary:string,args:string[]) {
  const proc = Bun.spawn([binary,'--json',...args],{env,stdout:'pipe',stderr:'inherit',timeout:30000})
  const [code,raw] = await Promise.all([proc.exited,new Response(proc.stdout).text()])
  assert.equal(code,0)
  const result=JSON.parse(raw)
  assert.ok(result.ok)
  return result.data
}
async function legacy() {
  const rows = await Promise.all(Object.entries(queries).map(async ([key,args])=>[key,await query(before,args)]))
  return {...Object.fromEntries(rows),transfers:await query(before,['split','list'])}
}
async function compare(label:string, first:()=>Promise<unknown>, second:()=>Promise<unknown>) {
  const expected = await first()
  assert.deepEqual(await second(),expected)
  const samples:number[][]=[[],[]]
  for (let i=0;i<12;i++) {
    for (const j of i%2 ? [1,0] : [0,1]) {
      const start=performance.now()
      const data=await (j ? second : first)()
      samples[j].push(performance.now()-start)
      assert.deepEqual(data,expected)
    }
  }
  console.log(label,'median ms before/after',...samples.map(values=>{
    values.sort((a,b)=>a-b)
    return ((values[5]+values[6])/2).toFixed(2)
  }))
}
try {
  seed()
  await query(before,['storage','migrate'])
  await compare('sidebar',legacy,()=>query(after,['ui-batch']))
  await compare('recent',()=>query(before,queries.recent),()=>query(after,queries.recent))
} finally {
  rmSync(home,{recursive:true,force:true})
}
