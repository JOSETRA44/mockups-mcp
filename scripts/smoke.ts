/**
 * Smoke test of what a user actually runs: the `bin/unicali.mjs` entry point, driven the way
 * a shell user and an MCP client (Claude Code, Codex...) drive it. It checks content, not just
 * that something answers: tools match the core commands, edits land in the project file on
 * disk, undo restores them, bad arguments are rejected, and the server goes away cleanly.
 *
 * No browser is needed (nothing here renders or exports). After `npm run build` it also checks
 * that the server serves the built editor from dist/.
 *
 *   npm run smoke
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { COMMANDS } from '../src/core/commands'
import { distState } from '../server/buildInfo'
import { TEMPLATES } from '../src/core/commands/templates'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = join(ROOT, 'bin', 'unicali.mjs')
const run = promisify(execFile)

/** Tools the MCP server adds on top of one tool per core command. */
const EXTRA_TOOLS = [
  'unicali_status', 'get_catalog', 'list_projects', 'create_project', 'use_project', 'get_project', 'delete_project',
  'import_media', 'batch', 'undo', 'redo', 'sample_motion', 'render_frames', 'export_video',
  'capture_targets', 'capture_open', 'capture_look', 'capture_act', 'capture_still', 'capture_take', 'capture_close', 'review_material',
]

let failures = 0
function check(what: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${!ok && detail !== undefined ? `\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
  if (!ok) failures++
}

async function freePort() {
  const probe = createServer()
  await new Promise<void>((ok) => probe.listen(0, '127.0.0.1', ok))
  const { port } = probe.address() as { port: number }
  await new Promise<void>((ok) => probe.close(() => ok()))
  return port
}

async function answers(url: string) {
  try {
    return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) })).ok
  } catch {
    return false
  }
}

type ToolResult = { content: { type: string; text?: string }[]; isError?: boolean }
const textOf = (r: ToolResult) => r.content.find((c) => c.type === 'text')?.text ?? ''
const jsonOf = (r: ToolResult) => JSON.parse(textOf(r))

async function main() {
  const home = mkdtempSync(join(tmpdir(), 'unicali-smoke-'))
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const env = { ...process.env, UNICALI_HOME: home, UNICALI_PORT: String(port) } as Record<string, string>
  const projectFile = (id: string) => join(home, 'projects', id, 'project.json')

  try {
    // ---- CLI ---------------------------------------------------------------------
    const help = await run(process.execPath, [BIN, 'help'], { env })
    check('cli: `unicali help` lists the mcp command', /\bmcp\b/.test(help.stdout))

    const config = JSON.parse((await run(process.execPath, [BIN, 'mcp-config'], { env })).stdout)
    const entry = config.json?.mcpServers?.unicali?.args?.[0]
    check('cli: `unicali mcp-config` points MCP clients at this bin/unicali.mjs', typeof entry === 'string' && isAbsolute(entry) && resolve(entry) === BIN, config.json)

    const created = JSON.parse((await run(process.execPath, [BIN, 'new', '--name', 'Smoke CLI'], { env, timeout: 60_000 })).stdout)
    const cliDoc = existsSync(projectFile(created.projectId)) ? JSON.parse(readFileSync(projectFile(created.projectId), 'utf8')) : null
    check('cli: `unicali new` writes the project into UNICALI_HOME', cliDoc?.name === 'Smoke CLI', created)
    check('cli: the embedded server stops when the command ends', !(await answers(base)))

    // ---- MCP over stdio -------------------------------------------------------------
    const transport = new StdioClientTransport({ command: process.execPath, args: [BIN, 'mcp'], env, stderr: 'pipe' })
    const stderr: string[] = []
    transport.stderr?.on('data', (c) => stderr.push(String(c)))
    const client = new Client({ name: 'unicali-smoke', version: '1.0.0' })
    const t0 = Date.now()
    await client.connect(transport)
    check(`mcp: initialize handshake (${Date.now() - t0} ms)`, client.getServerVersion()?.name === 'unicali-mockups', client.getServerVersion())

    const { tools } = await client.listTools()
    const names = new Set(tools.map((t) => t.name))
    const expected = [...COMMANDS.map((c) => c.name), ...EXTRA_TOOLS]
    const missing = expected.filter((n) => !names.has(n))
    check(`mcp: ${tools.length} tools, one per core command (${COMMANDS.length}) plus ${EXTRA_TOOLS.length} more`, !missing.length && tools.length === expected.length, { missing, unexpected: [...names].filter((n) => !expected.includes(n)) })
    const undescribed = tools.filter((t) => !t.description?.trim() || t.inputSchema?.type !== 'object').map((t) => t.name)
    check('mcp: every tool has a description and an object input schema', !undescribed.length, undescribed)

    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<ToolResult>

    const made = jsonOf(await call('create_project', { name: 'Smoke MCP', template: TEMPLATES[0].id }))
    const id: string = made.projectId
    check('mcp: create_project writes the project into UNICALI_HOME', existsSync(projectFile(id)) && JSON.parse(readFileSync(projectFile(id), 'utf8')).name === 'Smoke MCP', made)

    const edited = jsonOf(await call('set_background', { kind: 'solid', color: '#123456' }))
    const onDisk = JSON.parse(readFileSync(projectFile(id), 'utf8'))
    check('mcp: a command tool edits the current project and saves it', edited.ok === true && edited.revision === 2 && onDisk.settings.background.color === '#123456', edited)

    const typo = await call('set_background', { colour: '#ff0000' })
    check('mcp: a misspelled argument is reported, not silently dropped', typo.isError === true && /colour/.test(textOf(typo)), textOf(typo))

    await call('undo')
    const undone = JSON.parse(readFileSync(projectFile(id), 'utf8'))
    check('mcp: undo restores the previous background on disk', undone.settings.background.color !== '#123456', undone.settings.background)

    const sampled = jsonOf(await call('sample_motion', { times: [0, 1.5] }))
    check('mcp: sample_motion resolves the scene at the requested times', Array.isArray(sampled.samples) && sampled.samples.length === 2, sampled)

    const catalog = await client.readResource({ uri: 'unicali://catalog' })
    const cat = JSON.parse(String((catalog.contents[0] as { text?: string }).text))
    const schemaNames = Array.isArray(cat.commands) ? cat.commands.map((c: { name: string }) => c.name) : []
    check('mcp: the catalog resource lists every command schema', schemaNames.join() === COMMANDS.map((c) => c.name).join(), schemaNames.length)

    const { prompts } = await client.listPrompts()
    check('mcp: the app-promo prompt is offered', prompts.some((p) => p.name === 'app-promo'))

    // ---- The editor and the API the MCP server started ------------------------------
    const status = jsonOf(await call('unicali_status'))
    check('mcp: unicali_status reports the loopback editor URL', status.url === base, status)
    const page = await fetch(`${base}/`)
    const html = await page.text()
    check('http: the editor page is served', page.ok && /text\/html/.test(page.headers.get('content-type') ?? '') && html.includes('<div id="root">'), page.status)
    const built = distState(ROOT)
    if (built.kind === 'fresh') {
      check('http: it is the built editor from dist/ (not the Vite dev server)', /\/assets\/[\w-]+\.js/.test(html) && !html.includes('/@vite/client'))
    } else if (built.kind === 'stale') {
      // A dist/ from other sources must not be served: the headless renderer would run old export code.
      check(`http: a stale dist/ is not served (${built.reason})`, html.includes('/@vite/client'))
    }
    const csrf = await fetch(`${base}/api/projects`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'text/plain' }, body: '{"name":"x"}' })
    check('http: a request from a foreign web origin is refused (403)', csrf.status === 403, csrf.status)

    await client.close()
    let gone = false
    for (let i = 0; i < 20 && !gone; i++) {
      gone = !(await answers(base))
      if (!gone) await new Promise((r) => setTimeout(r, 250))
    }
    check('mcp: closing the client shuts the server down and frees the port', gone)
    if (failures && stderr.length) console.log(`\nMCP server stderr:\n${stderr.join('')}`)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }

  console.log(failures ? `\n${failures} smoke check(s) failed` : '\nsmoke: all checks passed')
  process.exit(failures ? 1 : 0)
}

main().catch((err) => {
  console.error('smoke: crashed:', err)
  process.exit(1)
})
