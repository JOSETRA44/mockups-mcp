/**
 * The HTTP server as clients see it: a real server on a free loopback port with a throwaway
 * workspace. No browser is involved (the headless renderer only starts on render/export).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { loadConfig } from './config'
import { startServer, type UnicaliServer } from './http'
import { Workspace } from './workspace'

let server: UnicaliServer
let home: string
let port: number

async function freePort() {
  const probe = createServer()
  await new Promise<void>((ok) => probe.listen(0, '127.0.0.1', ok))
  const { port } = probe.address() as { port: number }
  await new Promise<void>((ok) => probe.close(() => ok()))
  return port
}

/** Raw request so tests can set Host and Origin freely (fetch forbids both). */
function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((ok, fail) => {
    const payload = opts.body === undefined ? undefined : typeof opts.body === 'string' || Buffer.isBuffer(opts.body) ? opts.body : JSON.stringify(opts.body)
    const req = request({ host: '127.0.0.1', port, method, path, headers: { ...(payload && !Buffer.isBuffer(payload) ? { 'content-type': 'application/json' } : {}), ...opts.headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on('error', fail)
    req.end(payload)
  })
}
const json = async (p: ReturnType<typeof call>) => {
  const r = await p
  return { status: r.status, body: JSON.parse(r.body.toString('utf8') || 'null') }
}

/** Opens /api/live and reports either the first message or the HTTP status of the refusal. */
function live(projectId: string, origin?: string) {
  return new Promise<{ opened: boolean; status?: number; first?: { type: string } }>((ok) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/live?project=${projectId}`, origin ? { headers: { origin } } : {})
    ws.on('message', (m) => { ok({ opened: true, first: JSON.parse(String(m)) }); ws.close() })
    ws.on('unexpected-response', (_req, res) => { ok({ opened: false, status: res.statusCode }); ws.terminate() })
    ws.on('error', () => ok({ opened: false }))
  })
}

/** A tiny valid 2×2 RGB PNG, enough for the media probe. */
function png() {
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const b of buf) {
      c ^= b
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    td.copy(out, 4)
    out.writeUInt32BE(crc(td), 8 + data.length)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(2, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255])
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'unicali-http-test-'))
  port = await freePort()
  server = await startServer(loadConfig({ port, home }))
}, 60_000)

afterAll(async () => {
  await server?.close()
  rmSync(home, { recursive: true, force: true })
})

describe('network exposure', () => {
  it('listens on loopback only (AGENTS.md rule 6)', async () => {
    expect(server.url).toBe(`http://127.0.0.1:${port}`)
    // If this machine has a LAN address, the server must not answer on it.
    const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)
    if (!lan) return
    const reached = await new Promise<boolean>((ok) => {
      const req = request({ host: lan.address, port, path: '/api/health', timeout: 2000 }, () => ok(true))
      req.on('error', () => ok(false))
      req.on('timeout', () => { req.destroy(); ok(false) })
      req.end()
    })
    expect(reached).toBe(false)
  })
})

describe('browser access guard', () => {
  it('serves non-browser clients (no Origin) as before', async () => {
    const r = await json(call('GET', '/api/health'))
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, name: 'unicali' })
  })

  it('refuses a cross-site "simple" POST and creates nothing (CSRF)', async () => {
    const before = (await json(call('GET', '/api/projects'))).body.projects.length
    const r = await json(call('POST', '/api/projects', { body: '{"name":"pwned"}', headers: { origin: 'https://evil.example', 'content-type': 'text/plain' } }))
    expect(r.status).toBe(403)
    expect(r.body.error.code).toBe('FORBIDDEN')
    expect((await json(call('GET', '/api/projects'))).body.projects.length).toBe(before)
  })

  it('refuses requests whose Host is not loopback (DNS rebinding)', async () => {
    const r = await json(call('GET', '/api/projects', { headers: { host: `attacker.example:${port}` } }))
    expect(r.status).toBe(403)
  })

  it('still accepts the editor on its own origin and through the Vite dev proxy', async () => {
    for (const origin of [`http://127.0.0.1:${port}`, 'http://localhost:5173']) {
      const r = await json(call('POST', '/api/projects', { body: { name: 'from editor' }, headers: { origin } }))
      expect(r.status, origin).toBe(201)
    }
  })

  it('refuses live-sync WebSockets from foreign origins and accepts loopback ones', async () => {
    const { body } = await json(call('POST', '/api/projects', { body: { name: 'live' } }))
    const id = body.project.id
    expect(await live(id, 'https://evil.example')).toMatchObject({ opened: false, status: 403 })
    expect(await live(id, `http://127.0.0.1:${port}`)).toMatchObject({ opened: true, first: { type: 'snapshot' } })
    expect(await live(id)).toMatchObject({ opened: true, first: { type: 'snapshot' } })
  })
})

describe('caller mistakes are 4xx with a code, not 500 INTERNAL', () => {
  it('undo with no history is a CONFLICT', async () => {
    const { body } = await json(call('POST', '/api/projects', { body: {} }))
    const r = await json(call('POST', `/api/projects/${body.project.id}/undo`, { body: {} }))
    expect(r).toEqual({ status: 409, body: { error: { code: 'CONFLICT', message: 'Nothing to undo.' } } })
  })

  it('an unknown capture session is NOT_FOUND and an unknown source is INVALID_ARGS', async () => {
    expect((await json(call('GET', '/api/capture/sessions/nope/look'))).status).toBe(404)
    const r = await json(call('POST', '/api/capture/sessions', { body: { kind: 'ios' } }))
    expect(r.status).toBe(400)
    expect(r.body.error).toMatchObject({ code: 'INVALID_ARGS' })
    expect(r.body.error.message).toMatch(/android, web/)
  })

  it('a malformed URL escape is INVALID_ARGS', async () => {
    expect((await json(call('GET', '/api/projects/%E0%A4%A'))).status).toBe(400)
  })

  it('a document whose id does not match the URL is INVALID_ARGS', async () => {
    const a = (await json(call('POST', '/api/projects', { body: {} }))).body.project
    const b = (await json(call('POST', '/api/projects', { body: {} }))).body.project
    const r = await json(call('PUT', `/api/projects/${a.id}`, { body: { project: b } }))
    expect(r.status).toBe(400)
    expect(r.body.error.code).toBe('INVALID_ARGS')
  })
})

describe('revisions', () => {
  it('each concurrent change reports its own revision', async () => {
    const { body } = await json(call('POST', '/api/projects', { body: {} }))
    const id = body.project.id
    const outs = await Promise.all(Array.from({ length: 6 }, () => json(call('POST', `/api/projects/${id}/commands`, { body: { command: 'add_device', args: {} } }))))
    // Regression: every response used to carry the final revision (7,7,7,...).
    expect(outs.map((o) => o.body.revision).sort((x, y) => x - y)).toEqual([2, 3, 4, 5, 6, 7])
    const devices = (await json(call('GET', `/api/projects/${id}`))).body.project.nodes.filter((n: { type: string }) => n.type === 'device')
    expect(devices.length).toBe(7)
  })

  it('concurrent commands on a project not loaded yet (e.g. after a restart) all land', async () => {
    // Written by another Workspace on the same home, so the server has never read it.
    const { project } = await new Workspace(home).create('cold')
    const outs = await Promise.all(Array.from({ length: 6 }, () => json(call('POST', `/api/projects/${project.id}/commands`, { body: { command: 'add_device', args: {} } }))))
    // Regression: each request loaded its own copy of project.json and the last save won.
    expect(outs.map((o) => o.body.revision).sort((x, y) => x - y)).toEqual([2, 3, 4, 5, 6, 7])
    const devices = (await json(call('GET', `/api/projects/${project.id}`))).body.project.nodes.filter((n: { type: string }) => n.type === 'device')
    expect(devices.length).toBe(7)
  })
})

describe('asset streaming', () => {
  it('honours suffix ranges and refuses ranges past the end', async () => {
    const { body } = await json(call('POST', '/api/projects', { body: {} }))
    const file = png()
    const up = await json(call('PUT', `/api/projects/${body.project.id}/assets?name=shot.png`, { body: file, headers: { 'content-type': 'application/octet-stream' } }))
    expect(up.status).toBe(200)
    const asset = `/api/assets/${up.body.asset.id}`

    const whole = await call('GET', asset)
    expect(whole.status).toBe(200)
    expect(whole.body.equals(file)).toBe(true)

    const tail = await call('GET', asset, { headers: { range: 'bytes=-10' } })
    expect(tail.status).toBe(206)
    expect(tail.headers['content-range']).toBe(`bytes ${file.length - 10}-${file.length - 1}/${file.length}`)
    expect(tail.body.equals(file.subarray(-10))).toBe(true)

    const past = await call('GET', asset, { headers: { range: `bytes=${file.length + 5}-` } })
    expect(past.status).toBe(416)
    expect(past.headers['content-range']).toBe(`bytes */${file.length}`)
  })
})
