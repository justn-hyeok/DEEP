import { basename, dirname } from 'node:path'
import { version } from '../package.json'
import installer from '../install.sh' with { type: 'text' }
import { type Args, HbError, HB_PATH, JSON_OUT, say } from './core'

export { version }
const repo = process.env.DEEP_REPO_URL ?? 'https://github.com/justn-hyeok/DEEP'

async function latest() {
  try {
    const r = await fetch(repo + '/releases/latest', { method: 'HEAD', signal: AbortSignal.timeout(10_000) })
    const tag = /\/v(\d+\.\d+\.\d+)$/.exec(r.url)?.[1]
    if (r.ok && tag) return tag
  } catch { /* reported below */ }
  throw new HbError('최신 버전을 확인하지 못했습니다. 네트워크를 확인하세요')
}

export async function cmd_update(a: Args<'cmd_update'>) {
  const next = await latest(), newer = Bun.semver.order(next, version) > 0
  if (!newer) say(`deep ${version}: 최신입니다`)
  else if (a.check) say(`deep ${version} → ${next} (deep update로 설치)`)
  if (!newer || a.check) return { version, latest: next, updated: false }
  // Running from source, HB_PATH is bun itself.
  if (basename(HB_PATH) !== 'deep') throw new HbError('설치된 deep에서만 업데이트할 수 있습니다. 소스에서는 git pull을 쓰세요')
  // The installer ships inside this binary: only release files come from the network, and they are checked.
  const child = Bun.spawn(['/bin/sh', '-s'], { stdin: new Blob([installer]), stdout: JSON_OUT ? 'ignore' : 'inherit', stderr: 'inherit',
    env: { ...process.env, DEEP_INSTALL_DIR: dirname(HB_PATH), DEEP_VERSION: 'v' + next } })
  if (await child.exited) throw new HbError('업데이트하지 못했습니다. 지금 버전을 그대로 씁니다')
  return { version, latest: next, updated: true }
}
