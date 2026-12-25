/**
 * Provenance of the built editor (dist/). The server serves dist/ instead of the live sources,
 * and dist/ is git-ignored, so it survives a pull: without this check a machine keeps serving
 * whatever it built last, including the headless renderer that every MCP/CLI export runs.
 * (Measured: a dist/ from before the NO_AUDIO_ENCODER fix exported a silent MP4 with a song.)
 *
 * `vite build` records a fingerprint of the sources it bundled; the server only trusts dist/
 * when the fingerprint still matches the working tree.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export const BUILD_INFO_FILE = '.unicali-build.json'

/** Everything that ends up in the bundle. Tests are excluded: they never reach dist/. */
const ROOT_FILES = ['index.html', 'render.html', 'vite.config.ts', 'package-lock.json']
const TREES = ['src', 'public']

function walk(dir: string, out: string[]) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (!/\.test\.tsx?$/.test(name)) out.push(p)
  }
}

/** sha256 over the bundled sources (paths + contents), stable across machines and checkouts. */
export function sourceFingerprint(root: string): string {
  const files: string[] = []
  for (const t of TREES) walk(join(root, t), files)
  for (const f of ROOT_FILES) if (existsSync(join(root, f))) files.push(join(root, f))
  const hash = createHash('sha256')
  for (const f of files.map((p) => relative(root, p).split(sep).join('/')).sort()) {
    hash.update(f).update('\0').update(readFileSync(join(root, f))).update('\0')
  }
  return hash.digest('hex')
}

export type DistState =
  | { kind: 'missing' }
  | { kind: 'fresh'; builtAt: string | null }
  | { kind: 'stale'; reason: string; builtAt: string | null }

export function distState(root: string): DistState {
  const dist = join(root, 'dist')
  if (!existsSync(join(dist, 'index.html')) || !existsSync(join(dist, 'render.html'))) return { kind: 'missing' }
  const infoPath = join(dist, BUILD_INFO_FILE)
  if (!existsSync(infoPath)) return { kind: 'stale', reason: 'dist/ has no build fingerprint (built before it was recorded)', builtAt: null }
  let info: { fingerprint?: string; builtAt?: string }
  try {
    info = JSON.parse(readFileSync(infoPath, 'utf8'))
  } catch {
    return { kind: 'stale', reason: `dist/${BUILD_INFO_FILE} is unreadable`, builtAt: null }
  }
  const builtAt = info.builtAt ?? null
  if (info.fingerprint !== sourceFingerprint(root)) return { kind: 'stale', reason: 'the sources changed since dist/ was built', builtAt }
  return { kind: 'fresh', builtAt }
}
