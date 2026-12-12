import type { IncomingHttpHeaders } from 'node:http'

/**
 * Binding to 127.0.0.1 keeps other machines out, but not web pages: any site open in the
 * user's browser (or a page being captured by the web source) can send requests to
 * http://127.0.0.1:5299. Two browser behaviours make that dangerous for an API that reads
 * and writes local files:
 *
 *  - Cross-site requests. A "simple" POST (text/plain body, no preflight) or a WebSocket
 *    reaches the server even though the page cannot read the reply. Browsers always send
 *    an `Origin` header on those, so a non-loopback Origin is refused.
 *  - DNS rebinding. attacker.example re-resolves to 127.0.0.1, after which the page is
 *    "same-origin" and can read replies too. The `Host` header still says attacker.example,
 *    so only loopback host names are accepted.
 *
 * Non-browser clients (the CLI, the MCP server, curl) send no Origin and a loopback Host,
 * so they are unaffected. Any port is accepted so the Vite dev proxy (`npm run dev` on
 * another port, forwarding /api here) keeps working.
 */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** Hostname part of a Host header value ("127.0.0.1:5299" → "127.0.0.1", "[::1]:80" → "[::1]"). */
function hostname(host: string) {
  const m = /^(\[[^\]]*\]|[^:]*)(?::\d+)?$/.exec(host.trim().toLowerCase())
  return m ? m[1] : null
}

export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false
  const name = hostname(host)
  return name !== null && LOOPBACK_HOSTNAMES.has(name)
}

export function isLoopbackOrigin(origin: string): boolean {
  let u: URL
  try {
    u = new URL(origin)
  } catch {
    return false // includes the opaque origin "null" (sandboxed iframes, file://)
  }
  return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK_HOSTNAMES.has(u.hostname)
}

/** Why a request must be refused, or null when it may proceed. */
export function browserAccessDenial(headers: IncomingHttpHeaders): string | null {
  if (!isLoopbackHost(headers.host)) {
    return `Host "${headers.host ?? ''}" is not allowed: Unicali only answers on 127.0.0.1 / localhost.`
  }
  const origin = headers.origin
  if (origin !== undefined && !isLoopbackOrigin(origin)) {
    return `Origin "${origin}" is not allowed: only pages served from 127.0.0.1 / localhost may call the Unicali API.`
  }
  return null
}
