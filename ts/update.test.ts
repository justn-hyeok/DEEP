import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { version } from '../package.json'

const installer = join(import.meta.dir, '../install.sh')
const file = process.platform === 'darwin' ? 'deep-macos-arm64' : 'deep-linux-x64'
const fake = (v: string) => `#!/bin/sh\ncase "$1" in bot|storage) echo "$@" >> "$HB_HOME/calls";; esac\necho "D.E.E.P. ${v}"\n`

// A local release server. Files are tiny scripts, so the installer's own steps are what runs.
function fixture(tag = 'v9.9.9', damage = false) {
  const dir = mkdtempSync(join(tmpdir(), 'deep-install-')), bin = join(dir, 'bin'), home = join(dir, 'bots')
  const gz = Bun.gzipSync(Buffer.from(fake(tag)))
  const sum = new Bun.CryptoHasher('sha256').update(gz).digest('hex')
  const server = Bun.serve({ port: 0, fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/releases/latest') return Response.redirect('/releases/tag/' + tag, 302)
    if (path === '/releases/tag/' + tag) return new Response('')
    if (path === `/releases/download/${tag}/SHA256SUMS`) return new Response(`${damage ? '0'.repeat(64) : sum}  ${file}.gz\n`)
    if (path === `/releases/download/${tag}/${file}.gz`) return new Response(gz)
    return new Response('', { status: 404 })
  } })
  const env = { HOME: dir, PATH: '/usr/bin:/bin', HB_HOME: home, HB_HC: '/nonexistent/hc',
    DEEP_REPO_URL: `http://localhost:${server.port}`, DEEP_INSTALL_DIR: bin }
  async function run(cmd: string[], extra = {}) {
    const child = Bun.spawn(cmd, { env: { ...env, ...extra }, stdout: 'pipe', stderr: 'pipe' })
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
    return { code: await child.exited, out, err }
  }
  return { bin, home, run, install: (extra = {}) => run(['/bin/sh', installer], extra),
    old(text: string) { mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, 'deep'), text); chmodSync(join(bin, 'deep'), 0o755) },
    [Symbol.dispose]() { server.stop(true); rmSync(dir, { recursive: true, force: true }) } }
}
const supported = ['darwin-arm64', 'linux-x64'].includes(`${process.platform}-${process.arch}`)

test.if(supported)('a first install without Herdr runs on its own', async () => {
  using f = fixture()
  const r = await f.install()
  expect(r.code, r.err).toBe(0)
  expect(readFileSync(join(f.bin, 'deep'), 'utf8')).toBe(fake('v9.9.9'))
  expect(readdirSync(f.bin)).toEqual(['deep'])
  expect(JSON.parse(readFileSync(join(f.home, '_config.json'), 'utf8'))).toEqual({ runtime: 'local' })
  expect(readFileSync(join(f.home, 'calls'), 'utf8')).toBe('storage migrate\nbot defaults\n')
  expect(r.out).toContain('export PATH=')
})

test.if(supported)('an update keeps the last binary and leaves an existing home alone', async () => {
  using f = fixture()
  f.old(fake('old'))
  mkdirSync(f.home)
  expect((await f.install()).code).toBe(0)
  expect(readFileSync(join(f.bin, 'deep.old'), 'utf8')).toBe(fake('old'))
  expect(readdirSync(f.home)).toEqual([])
})

test.if(supported)('a damaged download or another program is never installed over', async () => {
  using bad = fixture('v9.9.9', true)
  bad.old(fake('old'))
  expect((await bad.install()).code).toBe(1)
  expect(readFileSync(join(bad.bin, 'deep'), 'utf8')).toBe(fake('old'))
  expect(readdirSync(bad.bin)).toEqual(['deep'])
  using other = fixture()
  other.old('#!/bin/sh\necho something else\n')
  expect((await other.install()).code).toBe(1)
  expect(readFileSync(join(other.bin, 'deep'), 'utf8')).toContain('something else')
})

test('version, and an update check that changes nothing', async () => {
  using f = fixture()
  const main = join(import.meta.dir, 'main.ts')
  expect((await f.run([process.execPath, main, '--version'])).out.trim()).toBe(version)
  expect(JSON.parse((await f.run([process.execPath, main, '--json', 'update', '--check'])).out).data)
    .toEqual({ version, latest: '9.9.9', updated: false })
  const source = await f.run([process.execPath, main, 'update'])
  expect(source.code).toBe(1)
  expect(source.err).toContain('git pull')
  using same = fixture('v' + version)
  expect((await same.run([process.execPath, main, 'update'])).out).toContain('최신입니다')
  expect(existsSync(f.bin)).toBe(false)
})

const built = process.env.HB_TEST_CLI
test.if(supported && !!built)('the built binary replaces itself', async () => {
  using f = fixture()
  mkdirSync(f.bin)
  await Bun.write(join(f.bin, 'deep'), Bun.file(built!))
  chmodSync(join(f.bin, 'deep'), 0o755)
  const r = await f.run([join(f.bin, 'deep'), 'update'])
  expect(r.code, r.err).toBe(0)
  expect(readFileSync(join(f.bin, 'deep'), 'utf8')).toBe(fake('v9.9.9'))
}, 30000)
