import { existsSync, readdirSync } from 'node:fs'

export function entries(path: string) {
  return existsSync(path) ? readdirSync(path).filter(n => !n.startsWith('.')) : []
}
