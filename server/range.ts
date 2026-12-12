/**
 * Parses a single HTTP byte range (RFC 9110 §14.1.2) against a file of `size` bytes.
 *  - null: no usable range (absent, malformed or multi-range) → serve the whole file (200)
 *  - 'unsatisfiable': the range starts past the end → 416 (Content-Range then carries only the size)
 *  - { start, end }: inclusive byte offsets to serve with 206
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return null
  if (!m[1]) {
    // Suffix range: the last N bytes ("bytes=-500").
    const n = Number(m[2])
    if (n === 0) return 'unsatisfiable'
    return size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(m[1])
  const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  if (m[2] && Number(m[2]) < start) return null // invalid range: ignore it, as the RFC says
  if (start >= size) return 'unsatisfiable'
  return { start, end }
}
