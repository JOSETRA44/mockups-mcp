/**
 * `unicali doctor` on reproducible broken environments: each case alters only the inputs the
 * doctor reads (env vars, a temp workspace, a temp repo root, a local port) and checks that the
 * right check fails or warns, with a Fix line, and with the right exit code. The browser probe
 * is injected; the real one is exercised by running `node bin/unicali.mjs doctor` (docs/doctor.md).
 */
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer as createTcpServer, type Server as TcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { BUILD_INFO_FILE, distState, sourceFingerprint } from './buildInfo'
import { APP_ROOT } from './config'
import {
  checkBuild, checkNode, checkServer, checkWorkspace, formatReport, probeHealth, runDoctor,
  type BrowserProbe, type DoctorContext,
} from './doctor'

const run = promisify(execFile)
const tmp = mkdtempSync(join(tmpdir(), 'unicali-doctor-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const ALL: BrowserProbe = { version: '140.0.0.0', webgl2: true, h264: true, aac: true, opus: true }

/** A machine where everything is fine: Chrome stands in as the Node binary (it exists and is executable). */
function ctx(over: Partial<DoctorContext> & { env?: NodeJS.ProcessEnv } = {}): DoctorContext {
  return {
    root: APP_ROOT,
    nodeVersion: '24.1.0',
    platform: process.platform,
    probe: async () => ALL,
    health: async () => ({ kind: 'none' }),
    adbVersion: async () => 'Android Debug Bridge version 1.0.41',
    minFreeBytes: 0, // the host's disk is not under test here (see the low-space case)
    ...over,
    env: { PATH: '', UNICALI_HOME: join(tmp, 'home-ok'), UNICALI_CHROME: process.execPath, UNICALI_PORT: '5399', ...over.env },
  }
}
const byId = async (c: DoctorContext) => {
  const r = await runDoctor(c)
  return { r, get: (id: string) => r.checks.find((x) => x.id === id)! }
}

describe('doctor: healthy machine', () => {
  it('passes with exit code 0, and every warning carries a Fix', async () => {
    const { r, get } = await byId(ctx())
    expect(r.ok).toBe(true)
    expect(r.summary.fail).toBe(0)
    for (const id of ['node', 'deps', 'home', 'chrome', 'browser', 'h264', 'aac', 'opus', 'server', 'skill']) expect(get(id).status, id).toBe('ok')
    expect(get('adb').status).toBe('warn') // PATH is empty: optional, never a failure
    for (const c of r.checks) if (c.status === 'warn' || c.status === 'fail') expect(c.fix, c.id).toBeTruthy()
    expect(formatReport(r)).toMatch(/→ ready/)
  })

  it('has no side effects: a workspace that does not exist yet is not created', async () => {
    const home = join(tmp, 'not-created', 'deeper')
    const { get } = await byId(ctx({ env: { UNICALI_HOME: home } }))
    expect(get('home').status).toBe('ok')
    expect(get('home').detail).toMatch(/will be created/)
    expect(existsSync(join(tmp, 'not-created'))).toBe(false)
  })
})

describe('doctor: broken environments', () => {
  it('a broken UNICALI_CHROME fails with a fix and exit code 1', async () => {
    // The real CLI, so the exit code is the one an agent sees.
    const env = { ...process.env, UNICALI_CHROME: join(tmp, 'no-such-chrome'), UNICALI_HOME: join(tmp, 'home-cli'), UNICALI_PORT: '5398' }
    const err = await run(process.execPath, [join(APP_ROOT, 'bin', 'unicali.mjs'), 'doctor', '--json', '--no-browser'], { env, cwd: APP_ROOT }).then(() => null, (e) => e)
    expect(err?.code).toBe(1)
    const report = JSON.parse(err.stdout)
    const chrome = report.checks.find((c: { id: string }) => c.id === 'chrome')
    expect(chrome.status).toBe('fail')
    expect(chrome.detail).toContain('does not exist')
    expect(chrome.fix).toMatch(/UNICALI_CHROME/)
    expect(report.checks.find((c: { id: string }) => c.id === 'browser').status).toBe('skip')
  }, 60_000)

  it('UNICALI_CHROME pointing at a non-executable file fails', async () => {
    const notExe = join(tmp, 'chrome.txt')
    writeFileSync(notExe, 'not a browser')
    chmodSync(notExe, 0o644)
    const { r, get } = await byId(ctx({ env: { UNICALI_CHROME: notExe } }))
    expect(r.ok).toBe(false)
    expect(get('chrome').detail).toMatch(process.platform === 'win32' ? /chrome\.txt/ : /not executable/)
  })

  it('an old Node fails with an install fix; the engines floor itself passes', () => {
    const old = checkNode('20.18.0', '>=22.12')
    expect(old.status).toBe('fail')
    expect(old.fix).toMatch(/nvm install/)
    expect(checkNode('22.11.9', '>=22.12').status).toBe('fail')
    expect(checkNode('22.12.0', '>=22.12').status).toBe('ok')
  })

  it('an old Node makes the whole report not ready', async () => {
    const { r } = await byId(ctx({ nodeVersion: '18.20.4' }))
    expect(r.ok).toBe(false)
    expect(formatReport(r)).toMatch(/FAIL {2}Node\.js[\s\S]*Fix: Install Node 22\.12/)
  })

  it('UNICALI_HOME under a regular file fails', () => {
    const file = join(tmp, 'a-file')
    writeFileSync(file, '')
    const c = checkWorkspace({ UNICALI_HOME: join(file, 'workspace') })
    expect(c.status).toBe('fail')
    expect(c.detail).toMatch(/is a file/)
    expect(c.fix).toMatch(/export UNICALI_HOME=/)
  })

  it('little free space in the workspace disk is a warning with a fix', () => {
    const c = checkWorkspace({ UNICALI_HOME: join(tmp, 'home-full') }, Number.POSITIVE_INFINITY)
    expect(c.status).toBe('warn')
    expect(c.detail).toMatch(/need room/)
    expect(c.fix).toMatch(/UNICALI_HOME=/)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('an unwritable UNICALI_HOME fails (not as root: root writes anywhere)', () => {
    const ro = join(tmp, 'read-only')
    mkdirSync(ro)
    chmodSync(ro, 0o500)
    try {
      const c = checkWorkspace({ UNICALI_HOME: join(ro, 'workspace') })
      expect(c.status).toBe('fail')
      expect(c.detail).toMatch(/not writable/)
    } finally {
      chmodSync(ro, 0o700)
    }
  })

  it('a browser that does not start fails; render is the blocking check', async () => {
    const { r, get } = await byId(ctx({ probe: async () => { throw new Error('the browser did not start: missing libnss3.so') } }))
    expect(r.ok).toBe(false)
    expect(get('browser').status).toBe('fail')
    expect(get('browser').fix).toMatch(/playwright install --with-deps chromium/)
  })

  it('no AAC encoder is a warning that names NO_AUDIO_ENCODER, not a failure', async () => {
    const { r, get } = await byId(ctx({ probe: async () => ({ ...ALL, aac: false }) }))
    expect(r.ok).toBe(true)
    expect(get('aac').status).toBe('warn')
    expect(get('aac').detail).toMatch(/NO_AUDIO_ENCODER/)
    expect(get('aac').fix).toMatch(/webm/)
  })

  it('no WebGL2 fails: frames cannot be rendered', async () => {
    const { r, get } = await byId(ctx({ probe: async () => ({ ...ALL, webgl2: false }) }))
    expect(r.ok).toBe(false)
    expect(get('browser').status).toBe('fail')
  })

  it('a broken adb is only a warning', async () => {
    const sdk = join(tmp, 'sdk')
    mkdirSync(join(sdk, 'platform-tools'), { recursive: true })
    writeFileSync(join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'), '')
    const { r, get } = await byId(ctx({ env: { ANDROID_HOME: sdk }, adbVersion: async () => { throw new Error('exec format error') } }))
    expect(get('adb').status).toBe('warn')
    expect(r.ok).toBe(true)
  })
})

describe('doctor: the server port', () => {
  const servers: (TcpServer | HttpServer)[] = []
  afterAll(() => servers.forEach((s) => s.close()))
  const listen = async (s: TcpServer | HttpServer) => {
    servers.push(s)
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
    return (s.address() as { port: number }).port
  }

  it('a port taken by something that is not Unicali fails with a UNICALI_PORT fix', async () => {
    const port = await listen(createTcpServer((sock) => { sock.on('error', () => {}); sock.end('SSH-2.0-not-http\r\n') }))
    const answer = await probeHealth(`http://127.0.0.1:${port}`)
    expect(answer.kind).toBe('other')
    const c = checkServer({ UNICALI_PORT: String(port) }, answer, '0.2.0')
    expect(c.status).toBe('fail')
    expect(c.fix).toMatch(/UNICALI_PORT=5300/)
  })

  it('an HTTP server that is not Unicali is also "other"', async () => {
    const port = await listen(createHttpServer((_, res) => res.writeHead(404).end('{}')))
    expect((await probeHealth(`http://127.0.0.1:${port}`)).kind).toBe('other')
  })

  it('a free port is fine; a running Unicali with another workspace is a warning', async () => {
    const port = await listen(createTcpServer())
    servers.pop()!.close()
    await new Promise((r) => setTimeout(r, 50))
    expect((await probeHealth(`http://127.0.0.1:${port}`)).kind).toBe('none')
    const other = checkServer({ UNICALI_PORT: '5299', UNICALI_HOME: join(tmp, 'mine') }, { kind: 'unicali', version: '0.2.0', home: join(tmp, 'theirs') }, '0.2.0')
    expect(other.status).toBe('warn')
    expect(other.detail).toMatch(/will read and write there/)
    expect(checkServer({ UNICALI_PORT: 'http' }, null, '0.2.0').status).toBe('fail')
  })
})

describe('build fingerprint (dist/ served only when it matches the sources)', () => {
  const root = join(tmp, 'repo')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'dist'), { recursive: true })
  writeFileSync(join(root, 'src', 'main.ts'), 'export const a = 1\n')
  writeFileSync(join(root, 'src', 'main.test.ts'), 'test\n')
  writeFileSync(join(root, 'index.html'), '<div id="root"></div>')

  it('no dist/ is "missing"; a dist/ without fingerprint is stale (the measured pre-fix case)', () => {
    expect(distState(join(tmp, 'nowhere')).kind).toBe('missing')
    writeFileSync(join(root, 'dist', 'index.html'), '')
    writeFileSync(join(root, 'dist', 'render.html'), '')
    expect(distState(root)).toMatchObject({ kind: 'stale', reason: expect.stringMatching(/no build fingerprint/) })
    expect(checkBuild(root, true).status).toBe('warn')
    expect(checkBuild(root, false).status).toBe('fail')
  })

  it('a matching fingerprint is fresh; editing a source makes it stale; editing a test does not', () => {
    writeFileSync(join(root, 'dist', BUILD_INFO_FILE), JSON.stringify({ fingerprint: sourceFingerprint(root), builtAt: 'now' }))
    expect(distState(root).kind).toBe('fresh')
    expect(checkBuild(root, true).status).toBe('ok')
    writeFileSync(join(root, 'src', 'main.test.ts'), 'changed test\n')
    expect(distState(root).kind).toBe('fresh')
    writeFileSync(join(root, 'src', 'main.ts'), 'export const a = 2\n')
    expect(distState(root)).toMatchObject({ kind: 'stale', reason: expect.stringMatching(/sources changed/) })
  })
})
