import { describe, expect, spyOn, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HbError } from './core'
import { GH_LIST, GH_READ, GITHUB, gh, gh_read_only } from './events'

describe('TestGhReadOnly', () => {
  test('every built argv is allowlisted', () => {
    const allowed = new Set(['pr list', 'pr view', 'pr checks', 'run list', 'run view', 'issue list', 'issue view'])
    for (const [argv] of Object.values(GH_LIST)) {
      const full = [...argv, '--repo', 'o/r']
      expect(allowed.has(full.slice(0, 2).join(' '))).toBe(true)
      expect(gh_read_only(full)).toBe(true)
    }
    expect(new Set(Object.keys(GH_LIST))).toEqual(new Set(GITHUB))
    expect(new Set(GH_READ.map(pair => pair.join(' ')))).toEqual(allowed)
    expect(gh_read_only(['api', 'repos/o/r/pulls', '--jq', '.[]'])).toBe(true)
  })

  test('write verbs refused before gh runs', () => {
    const writes = [
      ['pr', 'create'], ['pr', 'comment', '1'], ['pr', 'merge', '1'], ['pr', 'edit', '1', '--add-label', 'x'],
      ['issue', 'comment', '1'], ['issue', 'create'], ['run', 'rerun', '1'], ['label', 'create', 'x'],
      ['repo', 'delete'], ['api', '-X', 'POST', 'repos/o/r/issues'], ['api', '--method=PATCH', 'x'],
      ['api', 'x', '-f', 'a=b'], ['api', 'x', '-Fa=b'], ['api', 'x', '--field', 'a=b'],
      ['api', 'x', '--input', 'f'], ['api', 'x', '-XDELETE'], ['api', 'x', '--raw-field=a=b'],
    ]
    const spawn = spyOn(Bun, 'spawnSync').mockImplementation(() => { throw new Error('unexpected process') })
    try {
      for (const argv of writes) {
        expect(gh_read_only(argv)).toBe(false)
        expect(() => gh(...argv)).toThrow(HbError)
      }
      expect(spawn).not.toHaveBeenCalled()
    } finally {
      spawn.mockRestore()
    }
  })

  test('gh runs only through the guard', () => {
    const src = readdirSync(import.meta.dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map(f => readFileSync(join(import.meta.dir, f), 'utf8')).join('\n')
    expect(src.match(/\[\s*GH\s*,/g)).toHaveLength(1)
    expect(src).not.toMatch(/["']gh["']\s*,/)
    const calls = [...src.matchAll(/(?<![\w.])gh\s*\(([^)]*)\)/g)].map(m => m[1])
    expect(calls).toEqual(['...argv: string[]', "...argv, '--repo', au.repo"])
  })
})
