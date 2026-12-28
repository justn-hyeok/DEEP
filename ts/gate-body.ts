import { lstatSync, readFileSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { dirname } from 'node:path'
import { gate_paths, HbError } from './core'
import type { Gate } from './records'

export function regular(path: string) {
  const dir = lstatSync(dirname(path), { throwIfNoEntry: false })
  if (!dir) return false
  const file = dir.isDirectory() && lstatSync(path, { throwIfNoEntry: false })
  if (file === undefined) return false
  if (!file || !file.isFile()) throw new HbError('unsafe file')
  return true
}

export function readGate(g: Gate) {
  const paths = gate_paths(g.id)
  if (paths.body !== g.body_file) throw new HbError('unexpected gate path')
  return {paths, body: regular(paths.body) ? readFileSync(paths.body) : null}
}

export function gateBody(g: Gate): string {
  try {
    const {body} = readGate(g)
    if (body && isUtf8(body)) return body.toString('utf8')
  } catch { /* never include file contents or filesystem errors in a prompt */ }
  return '(deep: gate body unreadable)'
}
