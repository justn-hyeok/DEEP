import {expect,test} from 'bun:test'
import {mkdtempSync,readFileSync,statSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
test('compiled board renders hostile titles as text and keeps data private',()=>{
 const home=mkdtempSync(join(tmpdir(),'deep-view-'))
 try {
   const cmd=(...args:string[])=>Bun.spawnSync([process.env.HB_TEST_CLI??join(import.meta.dir,'dist/deep'),'--json',...args],{
     env:{HOME:home,HB_HOME:home,HB_RUNTIME:'local',PATH:process.env.PATH},cwd:home,timeout:5000
   })
   const call=(...args:string[])=>{
     const r=cmd(...args)
     expect(r.exitCode,r.stdout.toString()+r.stderr.toString()).toBe(0)
     return JSON.parse(r.stdout.toString()).data
   }
   const title='</script><img src=x onerror=alert(1)>'
   call('task','add',title,'--note','PRIVATE_NOTE')
   call('storage','migrate')
   expect(call('board').tickets[0].title).toBe(title)
   const {url}=call('board','--html')
   const file=new URL(url)
   const html=readFileSync(file,'utf8')
   expect(statSync(file).mode&0o777).toBe(0o600)
   expect(html).not.toContain('PRIVATE_NOTE')
   expect(html).not.toContain('<img')
   expect(html).toContain('&lt;img')
   const script=html.split('<script>')[1].split('</script>')[0]
   expect(html).toContain('sha256-'+createHash('sha256').update(script).digest('base64'))
   expect(()=>new Function(script)).not.toThrow()
   call('task','add','new item')
   call('board','--html')
   expect(readFileSync(file,'utf8')).toContain('new item')
   writeFileSync(file,'user file')
   expect(cmd('board','--html').exitCode).toBe(1)
   expect(readFileSync(file,'utf8')).toBe('user file')
   call('storage','verify')
 } finally {rmSync(home,{recursive:true,force:true})}
},15000)
