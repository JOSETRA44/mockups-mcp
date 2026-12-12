import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { browserAccessDenial, isLoopbackHost, isLoopbackOrigin } from './access'
import { APP_ROOT, loadConfig, VERSION, type ServerConfig } from './config'
import { staticPath } from './http'
import { parseRange } from './range'

describe('browser access (CSRF and DNS-rebinding guard)', () => {
  it('accepts loopback Host headers on any port', () => {
    for (const h of ['127.0.0.1:5299', '127.0.0.1', 'localhost:5173', 'LOCALHOST:1', '[::1]:5299']) expect(isLoopbackHost(h), h).toBe(true)
  })

  it('refuses other hosts, including look-alikes used for DNS rebinding', () => {
    for (const h of [undefined, '', 'attacker.example', 'attacker.example:5299', '127.0.0.1.attacker.example', 'localhost.attacker.example:5299', '0.0.0.0:5299', '192.168.1.5:5299']) {
      expect(isLoopbackHost(h), String(h)).toBe(false)
    }
  })

  it('accepts loopback origins and refuses web origins and the opaque "null" origin', () => {
    for (const o of ['http://127.0.0.1:5299', 'http://localhost:5173', 'http://[::1]:5299', 'https://localhost']) expect(isLoopbackOrigin(o), o).toBe(true)
    for (const o of ['https://evil.example', 'http://127.0.0.1.evil.example', 'null', 'file://', 'chrome-extension://abc', '']) expect(isLoopbackOrigin(o), o).toBe(false)
  })

  it('lets non-browser clients (no Origin) through and names the reason when refusing', () => {
    expect(browserAccessDenial({ host: '127.0.0.1:5299' })).toBeNull()
    expect(browserAccessDenial({ host: '127.0.0.1:5299', origin: 'http://127.0.0.1:5299' })).toBeNull()
    expect(browserAccessDenial({ host: '127.0.0.1:5299', origin: 'https://evil.example' })).toMatch(/Origin "https:\/\/evil.example"/)
    expect(browserAccessDenial({ host: 'attacker.example:5299' })).toMatch(/Host "attacker.example:5299"/)
  })
})

describe('static files stay inside dist/', () => {
  const root = join('/srv', 'app', 'dist')

  it('maps URL paths to files under the root', () => {
    expect(staticPath(root, '/')).toBe(join(root, 'index.html'))
    expect(staticPath(root, '/assets/main.js')).toBe(join(root, 'assets', 'main.js'))
    expect(staticPath(root, '/..hidden')).toBe(join(root, '..hidden'))
  })

  it('refuses sibling folders that merely share the prefix, and parents', () => {
    // Regression: a string-prefix check let "/../dist-secret/x" (sent as "..%2F") through.
    expect(staticPath(root, '/../dist-secret/token.txt')).toBeNull()
    expect(staticPath(root, '/../../etc/passwd')).toBeNull()
    expect(staticPath(root, '/..')).toBeNull()
  })
})

describe('HTTP byte ranges', () => {
  it('serves explicit and open-ended ranges', () => {
    expect(parseRange('bytes=0-3', 100)).toEqual({ start: 0, end: 3 })
    expect(parseRange('bytes=10-', 100)).toEqual({ start: 10, end: 99 })
    expect(parseRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 })
  })

  it('serves suffix ranges as the last N bytes', () => {
    // Regression: "bytes=-10" used to be read as "bytes=0-10" (the first 11 bytes).
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 })
  })

  it('reports ranges past the end as unsatisfiable instead of streaming garbage', () => {
    expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable')
    expect(parseRange('bytes=-0', 100)).toBe('unsatisfiable')
  })

  it('ignores absent, malformed, inverted and multi-part ranges (whole file)', () => {
    for (const h of [undefined, '', 'bytes=', 'bytes=-', 'items=0-1', 'bytes=5-2', 'bytes=0-1,4-5']) expect(parseRange(h, 100), String(h)).toBeNull()
  })
})

describe('server config', () => {
  it('always binds to 127.0.0.1 (AGENTS.md rule 6), whatever the overrides say', () => {
    expect(loadConfig().host).toBe('127.0.0.1')
    const sneaky = { host: '0.0.0.0', port: 1234 } as Partial<ServerConfig>
    expect(loadConfig(sneaky)).toMatchObject({ host: '127.0.0.1', port: 1234 })
  })
})

describe('version', () => {
  it('the server reports the package.json version (one source, no drift)', () => {
    // Regression: package.json said 0.0.0 while /api/health and the MCP server said 0.2.0.
    const pkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8'))
    expect(VERSION).toBe(pkg.version)
    expect(VERSION).not.toBe('0.0.0')
  })
})
