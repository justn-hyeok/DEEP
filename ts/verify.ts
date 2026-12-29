import { copyFileSync, constants, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = import.meta.dir
const stage = process.argv.includes('--stage')
const testsOnly = process.argv.includes('--tests-only')
const dir = mkdtempSync(join(tmpdir(),'deep-check-'))
const binary = join(dir,'deep')
function run(...args: string[]) {
  const result = Bun.spawnSync([process.execPath,...args], {
    cwd:root, env:{...process.env, HB_TEST_CLI:binary},
    stdout:'inherit', stderr:'inherit',
  })
  if (result.exitCode !== 0 || result.signalCode) throw Error('Failed: bun '+args.join(' '))
}
try {
  if (!testsOnly || stage) run('run','typecheck')
  run('build','--compile','main.ts','--outfile',binary)
  run('test','--preload','./test-env.ts','--timeout','30000')
  if (!testsOnly || stage) {
    run('test','../mods/xforce-side')
    for (const script of ['xforce-side/check-conversations.cjs','xforce-side/check-resume.cjs','t3-agents/check-tree.mjs','t3-agents/check-discovery.mjs'])
      run('../mods/'+script)
  }
  if (stage) {
    const out = join(root,'dist')
    mkdirSync(out,{recursive:true})
    const target = join(out,'deep-'+process.platform+'-'+process.arch+'-'+crypto.randomUUID())
    copyFileSync(binary,target,constants.COPYFILE_EXCL)
    console.log('Verified candidate',target)
  }
} finally {
  rmSync(dir,{recursive:true,force:true})
}
