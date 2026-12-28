import { test, expect } from 'bun:test'
import { dirname, resolve } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'

test('CLI modules have no circular runtime imports', () => {
  const parser = new Bun.Transpiler({ loader: 'ts' })
  const visited = new Set<string>()
  const stack: string[] = []
  function visit(path: string) {
    if (stack.includes(path)) throw new Error([...stack, path].join(' -> '))
    if (visited.has(path)) return
    stack.push(path)
    const { imports } = parser.scan(readFileSync(path, 'utf8'))
    for (const item of imports) {
      if (!item.path.startsWith('.')) continue
      const target = resolve(dirname(path), item.path)
      if (target.endsWith('.ts')) visit(target)
      else if (existsSync(target + '.ts')) visit(target + '.ts')
    }
    stack.pop()
    visited.add(path)
  }
  visit(resolve(import.meta.dir, 'main.ts'))
  expect(visited.has(resolve(import.meta.dir, 'delivery.ts'))).toBe(true)
})

import schema from './cli.json'
import { render } from './generate-cli'

test('handler types match the bundled CLI contract', () => {
  expect(readFileSync(resolve(import.meta.dir,'cli-types.ts'),'utf8')).toBe(render(schema))
})

// Keep storage and process adapters independent of CLI handlers and orchestration.
const dependencies: Record<string,string[]> = {
  ledger: [], errors: [], core: ['ledger'],
  terminal: ['core'], 'local-worker': ['core'], 'session-store': ['core'],
  'gate-body': ['core'], 'bot-home': ['core'], schedule: ['core'],
  'automation-state': ['core'], 'message-input': ['core','errors'],
  'worker-status': ['core','terminal','local-worker'],
  'task-history': ['core','message-input'],
  delivery: ['errors','session-store','core','terminal','worker-status'],
}
for (const [name,allowed] of Object.entries(dependencies)) {
  test(name + ' imports only its runtime dependencies', () => {
    const parser = new Bun.Transpiler({loader:'ts'})
    const source = readFileSync(resolve(import.meta.dir,name+'.ts'),'utf8')
    const paths = parser.scan(source).imports.map(i=>i.path).filter(p=>p.startsWith('.'))
    for (const path of paths) expect(allowed, name+' -> '+path).toContain(path.replace(/^\.\//,'').replace(/\.ts$/,''))
  })
}
