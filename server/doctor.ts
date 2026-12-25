/**
 * `unicali doctor`: checks what decides whether Unicali works on this machine and says how to
 * fix each problem. Read-only by design: it installs nothing, writes no project or file, starts
 * no Unicali server, never runs `adb devices` (that would start the adb daemon and talk to
 * phones). The one process it may start is a headless browser on an in-memory page, the same
 * browser exports use, to ask which encoders it really has (skip with --no-browser).
 *
 * Status: ok · warn (works, with a limitation to know about) · fail (blocks rendering, exporting
 * or running at all) · skip (not checked). Exit code 1 when anything fails, 0 otherwise.
 */
import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, statSync, statfsSync } from 'node:fs'
import { connect as tcpConnect } from 'node:net'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { distState } from './buildInfo'
import type { ChromeLocation } from './chrome'
import { findTool } from './capture/android/adb'
import { checkSkill, SKILL_DIR } from './skillContract'

export type Status = 'ok' | 'warn' | 'fail' | 'skip'

export interface Check {
  id: string
  title: string
  status: Status
  detail: string
  /** One actionable line: the exact command or setting that fixes it. Present when status is warn/fail. */
  fix?: string
  data?: Record<string, unknown>
}

export interface DoctorReport {
  ok: boolean
  version: string
  node: string
  platform: string
  root: string
  checks: Check[]
  summary: Record<Status, number>
}

/** What a headless page reports about itself (see `probeBrowser`). */
export interface BrowserProbe {
  version: string
  webgl2: boolean
  h264: boolean
  aac: boolean
  opus: boolean
}

export interface DoctorContext {
  root: string
  env: NodeJS.ProcessEnv
  nodeVersion: string
  platform: NodeJS.Platform
  /** Launch the export browser and ask it about encoders; null = --no-browser. */
  probe: (() => Promise<BrowserProbe>) | null
  /** Override in tests; defaults to a real 1.5 s GET of /api/health. */
  health?: (url: string) => Promise<HealthAnswer>
  /** Override in tests; defaults to `<adb> version` (no device contact). */
  adbVersion?: (path: string) => Promise<string>
  /** Below this much free space in the workspace's disk, warn (default 1 GiB). */
  minFreeBytes?: number
}

export type HealthAnswer =
  | { kind: 'unicali'; version: string; home: string }
  | { kind: 'other' } // something listens but is not Unicali
  | { kind: 'none' }

const MIN_FREE_BYTES = 1024 ** 3

// ---- Individual checks ---------------------------------------------------------------

function parseVersion(v: string): [number, number, number] {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : [0, 0, 0]
}
const atLeast = (have: number[], need: number[]) => {
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i] > need[i]
  return true
}

export function checkNode(nodeVersion: string, engines: string | undefined): Check {
  const want = engines ?? '>=22.12'
  const need = parseVersion(want)
  const ok = atLeast(parseVersion(nodeVersion), need)
  return {
    id: 'node', title: 'Node.js', status: ok ? 'ok' : 'fail',
    detail: `${nodeVersion} (package.json engines: ${want})`,
    ...(ok ? {} : { fix: `Install Node ${need[0]}.${need[1]} or newer (e.g. \`nvm install ${need[0] < 24 ? 24 : need[0]} && nvm use ${need[0] < 24 ? 24 : need[0]}\`), then rerun \`node bin/unicali.mjs doctor\`.` }),
    data: { version: nodeVersion, required: want },
  }
}

export function checkDependencies(root: string): Check {
  const needed = ['tsx', 'playwright-core', '@modelcontextprotocol/sdk', 'vite']
  const missing = needed.filter((p) => !existsSync(join(root, 'node_modules', ...p.split('/'), 'package.json')))
  const blocking = missing.filter((p) => p !== 'vite')
  if (!missing.length) return { id: 'deps', title: 'Dependencies', status: 'ok', detail: 'node_modules has tsx, playwright-core, MCP SDK and vite' }
  return {
    id: 'deps', title: 'Dependencies', status: blocking.length ? 'fail' : 'warn',
    detail: `missing from node_modules: ${missing.join(', ')}${blocking.length ? '' : ' (only needed to serve without a fresh dist/)'}`,
    fix: 'Run `npm ci` in the repository root.',
    data: { missing },
  }
}

export function workspaceHome(env: NodeJS.ProcessEnv) {
  return resolve(env.UNICALI_HOME ?? join(homedir(), 'UnicaliMockups'))
}

/** UNICALI_HOME must be a writable directory, or creatable inside a writable one. Nothing is written. */
export function checkWorkspace(env: NodeJS.ProcessEnv, minFreeBytes = MIN_FREE_BYTES): Check {
  const home = workspaceHome(env)
  const fix = (why: string) => `${why}: \`export UNICALI_HOME=$HOME/UnicaliMockups\` (or any directory you can write), or fix the permissions of ${home}.`
  let existing = home
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing)
  let st
  try {
    st = statSync(existing)
  } catch (err) {
    return { id: 'home', title: 'Workspace (UNICALI_HOME)', status: 'fail', detail: `${home}: ${(err as Error).message}`, fix: fix('Point it at a usable directory'), data: { home } }
  }
  if (!st.isDirectory()) {
    return { id: 'home', title: 'Workspace (UNICALI_HOME)', status: 'fail', detail: `${existing} is a file, so ${home} cannot be a directory`, fix: fix('Use a directory path'), data: { home } }
  }
  try {
    accessSync(existing, constants.W_OK | constants.X_OK)
  } catch {
    return { id: 'home', title: 'Workspace (UNICALI_HOME)', status: 'fail', detail: `${existing} is not writable by this user`, fix: fix('Use a writable directory'), data: { home } }
  }
  const created = existing !== home
  let free: number | null = null
  try {
    const s = statfsSync(existing)
    free = s.bavail * s.bsize
  } catch { /* statfs unsupported: skip the space hint */ }
  const detail = `${home}${created ? ` (will be created inside ${existing})` : ''}${free !== null ? ` · ${(free / 1024 ** 3).toFixed(1)} GB free` : ''}`
  if (free !== null && free < minFreeBytes) {
    return { id: 'home', title: 'Workspace (UNICALI_HOME)', status: 'warn', detail: `${detail}: exports and takes need room`, fix: `Free disk space or \`export UNICALI_HOME=/a/disk/with/space\`.`, data: { home, free } }
  }
  return { id: 'home', title: 'Workspace (UNICALI_HOME)', status: 'ok', detail, data: { home, free, willCreate: created } }
}

export function checkChrome(loc: ChromeLocation): Check {
  const base = { id: 'chrome', title: 'Browser for render/export' }
  if (loc.source === 'UNICALI_CHROME' && loc.problem) {
    return { ...base, status: 'fail', detail: `UNICALI_CHROME=${loc.path}: ${loc.problem.replace(`${loc.path} `, '')}`, fix: 'Point it at a Chrome/Chromium binary (`export UNICALI_CHROME=/path/to/chrome`) or `unset UNICALI_CHROME` to use the installed Chrome.', data: { ...loc } }
  }
  if (!loc.path || loc.problem) {
    return { ...base, status: 'fail', detail: loc.problem ?? 'no browser found', fix: 'Install Google Chrome (https://www.google.com/chrome/), or `npx playwright install chromium`, or `export UNICALI_CHROME=/path/to/chrome`.', data: { ...loc } }
  }
  const how = loc.source === 'UNICALI_CHROME' ? 'from UNICALI_CHROME' : loc.source === 'chrome' ? 'Google Chrome' : "Playwright's bundled Chromium (no Google Chrome installed)"
  return { ...base, status: 'ok', detail: `${loc.path} (${how})`, data: { ...loc } }
}

/** Encoders as the export browser itself reports them: what decides MP4/WebM with sound. */
export function checkBrowser(probe: BrowserProbe | Error | null, chrome: Check): Check[] {
  if (chrome.status === 'fail') return [{ id: 'browser', title: 'Headless render', status: 'skip', detail: 'no usable browser (see above)' }]
  if (probe === null) return [{ id: 'browser', title: 'Headless render', status: 'skip', detail: '--no-browser: encoders not checked' }]
  if (probe instanceof Error) {
    return [{
      id: 'browser', title: 'Headless render', status: 'fail', detail: probe.message.split('\n')[0],
      fix: 'Install Google Chrome, or `npx playwright install --with-deps chromium` (adds the system libraries), or set UNICALI_CHROME to a browser that starts.',
    }]
  }
  const out: Check[] = []
  out.push(probe.webgl2
    ? { id: 'browser', title: 'Headless render', status: 'ok', detail: `${probe.version}: starts headless, WebGL2 available`, data: { ...probe } }
    : { id: 'browser', title: 'Headless render', status: 'fail', detail: `${probe.version}: no WebGL2, frames cannot be rendered`, fix: 'Use Google Chrome or a Chromium with SwiftShader (`npx playwright install chromium`), via UNICALI_CHROME if needed.', data: { ...probe } })
  out.push(probe.h264
    ? { id: 'h264', title: 'MP4 video (H.264)', status: 'ok', detail: 'H.264 encoder available' }
    : { id: 'h264', title: 'MP4 video (H.264)', status: 'warn', detail: 'no H.264 encoder: MP4 exports fall back to HEVC/VP9/AV1 inside MP4, which many platforms reject', fix: 'Install Google Chrome (it ships H.264) or export `format: "webm"`.' })
  out.push(probe.aac
    ? { id: 'aac', title: 'MP4 sound (AAC)', status: 'ok', detail: 'AAC encoder available: MP4 exports carry the song' }
    : { id: 'aac', title: 'MP4 sound (AAC)', status: 'warn', detail: 'no AAC encoder: an MP4 export of a project with a song fails with NO_AUDIO_ENCODER (by design, never a silent MP4)', fix: 'Export `format: "webm"` for sound, or run on Chrome for Windows/macOS. Pass allowSilent only if the user asked for an MP4 without sound.' })
  out.push(probe.opus
    ? { id: 'opus', title: 'WebM sound (Opus)', status: 'ok', detail: 'Opus encoder available: WebM exports carry the song' }
    : { id: 'opus', title: 'WebM sound (Opus)', status: 'warn', detail: 'no Opus encoder: a WebM export with a song fails with NO_AUDIO_ENCODER', fix: 'Use Google Chrome or Edge (set UNICALI_CHROME if it is not the default).' })
  return out
}

export function checkServer(env: NodeJS.ProcessEnv, answer: HealthAnswer | null, version: string): Check {
  const raw = env.UNICALI_PORT ?? '5299'
  const port = Number(raw)
  const base = { id: 'server', title: 'Server port' }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ...base, status: 'fail', detail: `UNICALI_PORT=${raw} is not a port number`, fix: '`export UNICALI_PORT=5299` (or any free port 1024–65535).' }
  }
  const url = `http://127.0.0.1:${port}`
  if (!answer || answer.kind === 'none') {
    return { ...base, status: 'ok', detail: `${url} is free: CLI and MCP start a server there when needed`, data: { url, running: false } }
  }
  if (answer.kind === 'other') {
    return { ...base, status: 'fail', detail: `${url} is taken by something that is not Unicali: the CLI and MCP server cannot start there`, fix: `Stop the process on port ${port}, or \`export UNICALI_PORT=5300\` (same value for the CLI, the MCP server and the editor).`, data: { url } }
  }
  const myHome = workspaceHome(env)
  const notes: string[] = []
  if (resolve(answer.home) !== myHome) notes.push(`it uses the workspace ${answer.home}, not ${myHome}: CLI/MCP commands from this shell will read and write there`)
  if (answer.version !== version) notes.push(`it runs version ${answer.version}, this checkout is ${version}`)
  if (notes.length) {
    return { ...base, status: 'warn', detail: `a Unicali server is running at ${url}; ${notes.join('; ')}`, fix: `Restart it from this checkout with the same UNICALI_HOME (stop it, then \`npm run serve\`), or \`export UNICALI_PORT=5300\` to run a separate one.`, data: { url, running: true, ...answer } }
  }
  return { ...base, status: 'ok', detail: `a Unicali ${answer.version} server is running at ${url} (workspace ${answer.home}); CLI/MCP reuse it`, data: { url, running: true, ...answer } }
}

export function checkBuild(root: string, hasVite: boolean): Check {
  const s = distState(root)
  const base = { id: 'build', title: 'Editor build (dist/)' }
  if (s.kind === 'fresh') return { ...base, status: 'ok', detail: `dist/ matches the sources${s.builtAt ? ` (built ${s.builtAt})` : ''}: served directly` }
  const how = hasVite ? 'the server serves the current sources through Vite instead (slower first load, same code)' : 'and Vite is not installed, so nothing current can be served'
  return {
    ...base, status: hasVite ? 'warn' : 'fail',
    detail: s.kind === 'missing' ? `no dist/: ${how}` : `dist/ is stale (${s.reason}): ${how}`,
    fix: hasVite ? 'Run `npm run build` (optional; `npm run serve:dev` always serves the sources).' : 'Run `npm ci && npm run build`.',
  }
}

export function checkSkillFiles(root: string): Check {
  const r = checkSkill(root)
  const mcpJson = join(root, '.mcp.json')
  let mcpOk = false
  try {
    const conf = JSON.parse(readFileSync(mcpJson, 'utf8'))
    mcpOk = JSON.stringify(conf.mcpServers?.unicali?.args ?? []).includes('bin/unicali.mjs')
  } catch { /* reported below */ }
  const errors = [...r.errors, ...(mcpOk ? [] : ['.mcp.json does not register the "unicali" MCP server (node bin/unicali.mjs mcp)'])]
  if (!errors.length) {
    return { id: 'skill', title: 'Agent skill', status: 'ok', detail: `${SKILL_DIR}/SKILL.md: ${r.rules} contract rules resolve, ${r.references.length} references routed; .mcp.json registers unicali`, data: { rules: r.rules, references: r.references } }
  }
  return {
    id: 'skill', title: 'Agent skill', status: 'warn',
    detail: errors.slice(0, 3).join('; ') + (errors.length > 3 ? ` (+${errors.length - 3} more)` : ''),
    fix: '`git checkout -- .claude .mcp.json` to restore them, or fix the citation and run `npm test -- server/skillContract.test.ts`.',
    data: { errors },
  }
}

/** Android capture is optional: missing adb is a warning, never a failure. */
export function checkAdb(env: NodeJS.ProcessEnv, version: string | Error | null, path: string | null): Check {
  const base = { id: 'adb', title: 'Android capture (optional)' }
  if (!path) {
    return { ...base, status: 'warn', detail: 'adb not found (ANDROID_HOME, ~/Android/Sdk or PATH): capture from phones/emulators is unavailable; web capture and imports work', fix: 'Install Android platform-tools and `export ANDROID_HOME=$HOME/Android/Sdk`, or capture web apps with capture_open {"kind":"web"}.' }
  }
  if (version instanceof Error || version === null) {
    return { ...base, status: 'warn', detail: `${path} does not run: ${version instanceof Error ? version.message.split('\n')[0] : 'no answer'}`, fix: 'Reinstall Android platform-tools, or fix ANDROID_HOME.' }
  }
  return { ...base, status: 'ok', detail: `${path} (${version.split('\n')[0].trim()}); devices are not queried by doctor`, data: { path, env: env.ANDROID_HOME ?? null } }
}

// ---- Real-world probes ----------------------------------------------------------------

export async function probeHealth(url: string): Promise<HealthAnswer> {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) })
    const body = await res.json().catch(() => null) as { name?: string; version?: string; home?: string } | null
    if (res.ok && body?.name === 'unicali') return { kind: 'unicali', version: String(body.version), home: String(body.home) }
    return { kind: 'other' }
  } catch {
    // Nothing that speaks HTTP; is anything listening at all?
    const { hostname, port } = new URL(url)
    return new Promise((done) => {
      const s = tcpConnect({ host: hostname, port: Number(port), timeout: 1000 })
      s.once('connect', () => { s.destroy(); done({ kind: 'other' }) })
      s.once('timeout', () => { s.destroy(); done({ kind: 'none' }) })
      s.once('error', () => done({ kind: 'none' }))
    })
  }
}

/**
 * Starts the export browser exactly as the renderer does and asks a page on a loopback origin
 * (secure context, required for WebCodecs) served from memory, so no port is opened. Codec
 * strings and the 48 kHz stereo config match what the exporter requests.
 */
/**
 * Runs inside the page. A string, not a function: tsx/esbuild would inject helpers (`__name`)
 * into a serialized TypeScript function that do not exist in the page.
 */
const PAGE_PROBE = `(async () => {
  const audio = async (codec) => {
    if (typeof AudioEncoder === 'undefined') return false
    try { return !!(await AudioEncoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 })).supported } catch { return false }
  }
  let webgl2 = false
  try { webgl2 = !!new OffscreenCanvas(4, 4).getContext('webgl2') } catch {}
  let h264 = false
  if (typeof VideoEncoder !== 'undefined') {
    try { h264 = !!(await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: 1080, height: 1920, bitrate: 8000000 })).supported } catch {}
  }
  return { webgl2, h264, aac: await audio('mp4a.40.2'), opus: await audio('opus') }
})()`

/**
 * Starts the export browser exactly as the renderer does and asks a page on a loopback origin
 * (secure context, required for WebCodecs) served from memory, so no port is opened. Codec
 * strings and the 48 kHz stereo config match what the exporter requests.
 */
export async function probeBrowser(): Promise<BrowserProbe> {
  const { launchChrome } = await import('./chrome')
  let browser
  try {
    browser = await launchChrome()
  } catch (err) {
    throw new Error(`the browser did not start: ${(err as Error).message}`)
  }
  try {
    const page = await browser.newPage()
    await page.route('http://127.0.0.1/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>unicali doctor</title>' }))
    await page.goto('http://127.0.0.1/doctor')
    const caps = await page.evaluate(PAGE_PROBE) as Omit<BrowserProbe, 'version'>
    return { version: browser.version(), ...caps }
  } catch (err) {
    throw new Error(`the browser started but the capability probe failed: ${(err as Error).message}`)
  } finally {
    await browser.close().catch(() => {})
  }
}

function onPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const exe = platform === 'win32' ? `${name}.exe` : name
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const p = join(dir, exe)
    if (existsSync(p)) return p
  }
  return null
}

const execFileP = promisify(execFile)

// ---- Orchestration ------------------------------------------------------------------------

export async function runDoctor(ctx: DoctorContext): Promise<DoctorReport> {
  const pkg = JSON.parse(readFileSync(join(ctx.root, 'package.json'), 'utf8')) as { version: string; engines?: { node?: string } }
  const checks: Check[] = []
  checks.push(checkNode(ctx.nodeVersion, pkg.engines?.node))
  const deps = checkDependencies(ctx.root)
  checks.push(deps)
  checks.push(checkWorkspace(ctx.env, ctx.minFreeBytes))

  // Imported lazily: chrome.ts needs playwright-core, whose absence is itself a finding.
  let loc: ChromeLocation
  try {
    loc = (await import('./chrome')).locateChrome(ctx.env, ctx.platform)
  } catch (err) {
    loc = { source: null, path: null, problem: `playwright-core cannot be loaded (${(err as Error).message.split('\n')[0]})` }
  }
  const chrome = checkChrome(loc)
  checks.push(chrome)
  let probe: BrowserProbe | Error | null = null
  if (ctx.probe && chrome.status !== 'fail' && deps.status !== 'fail') {
    probe = await Promise.race([
      ctx.probe().catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))),
      new Promise<Error>((r) => setTimeout(() => r(new Error('timed out after 60 s')), 60_000).unref()),
    ])
  }
  checks.push(...checkBrowser(probe, chrome))

  const port = Number(ctx.env.UNICALI_PORT ?? 5299)
  const answer = Number.isInteger(port) && port > 0 && port < 65536 ? await (ctx.health ?? probeHealth)(`http://127.0.0.1:${port}`) : null
  checks.push(checkServer(ctx.env, answer, pkg.version))
  checks.push(checkBuild(ctx.root, existsSync(join(ctx.root, 'node_modules', 'vite', 'package.json'))))
  checks.push(checkSkillFiles(ctx.root))

  const found = findTool('platform-tools', 'adb', ctx.env)
  const adbPath = isAbsolute(found) ? (existsSync(found) ? found : null) : onPath('adb', ctx.env, ctx.platform)
  let adbVersion: string | Error | null = null
  if (adbPath) {
    const run = ctx.adbVersion ?? (async (p: string) => (await execFileP(p, ['version'], { timeout: 5000 })).stdout)
    adbVersion = await run(adbPath).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
  }
  checks.push(checkAdb(ctx.env, adbVersion, adbPath))

  const summary: Record<Status, number> = { ok: 0, warn: 0, fail: 0, skip: 0 }
  for (const c of checks) summary[c.status]++
  return { ok: summary.fail === 0, version: pkg.version, node: ctx.nodeVersion, platform: `${ctx.platform} ${process.arch}`, root: ctx.root, checks, summary }
}

const LABEL: Record<Status, string> = { ok: 'ok  ', warn: 'WARN', fail: 'FAIL', skip: 'skip' }

export function formatReport(r: DoctorReport): string {
  const width = Math.max(...r.checks.map((c) => c.title.length))
  const lines = [`Unicali doctor · ${r.version} · node ${r.node} · ${r.platform}`, `repo ${r.root}`, '']
  for (const c of r.checks) {
    lines.push(`${LABEL[c.status]}  ${c.title.padEnd(width)}  ${c.detail}`)
    if (c.fix) lines.push(`${' '.repeat(6 + width + 2)}Fix: ${c.fix}`)
  }
  const { ok, warn, fail, skip } = r.summary
  lines.push('', `${ok} ok · ${warn} warning${warn === 1 ? '' : 's'} · ${fail} failure${fail === 1 ? '' : 's'}${skip ? ` · ${skip} skipped` : ''} → ${fail ? 'NOT READY: fix the failures above' : warn ? 'ready (read the warnings)' : 'ready'}`)
  return lines.join('\n')
}
