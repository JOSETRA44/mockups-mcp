/**
 * The architecture rules in AGENTS.md that can be checked mechanically. Rule 1's "no DOM,
 * no Node APIs" half is enforced by the compiler (tsconfig.core.json has no DOM lib and no
 * ambient types); this file covers what the compiler cannot see. Rule 6 (loopback only) is
 * checked in server/http.test.ts.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { evaluate } from './animation/evaluate'
import { runCommand } from './commands'
import { addAssetToProject } from './commands/assets'
import { createProject } from './factory'
import { parseProject, PROJECT_VERSION, type MusicAnalysis, type Project } from './schema/project'

const CORE = dirname(fileURLToPath(import.meta.url))

/**
 * Packages core may import. Each one must run unchanged in the browser and in Node and
 * pull in neither the DOM nor three.js; adding one here is a design decision, not a fix.
 */
const ALLOWED_PACKAGES = new Set(['zod', 'immer'])

function coreSources(dir = CORE): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name)
    if (d.isDirectory()) return coreSources(p)
    return d.name.endsWith('.ts') && !d.name.endsWith('.test.ts') ? [p] : []
  })
}

/** Every module specifier a file imports or re-exports, including dynamic import(). */
function specifiers(file: string) {
  return ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles.map((f) => f.fileName)
}

describe('AGENTS.md rule 1: src/core is pure and self-contained', () => {
  const files = coreSources()

  it('finds the core sources', () => {
    expect(files.length).toBeGreaterThan(20)
  })

  it('imports other code only through relative paths that stay inside src/core', () => {
    const escapes = files.flatMap((f) =>
      specifiers(f)
        .filter((s) => s.startsWith('.'))
        .filter((s) => relative(CORE, resolve(dirname(f), s)).startsWith('..'))
        .map((s) => `${relative(CORE, f)} → ${s}`),
    )
    expect(escapes).toEqual([])
  })

  it('imports no packages beyond the allowed pure ones (no node:, no three, no "@/" alias)', () => {
    const foreign = files.flatMap((f) =>
      specifiers(f)
        .filter((s) => !s.startsWith('.'))
        .filter((s) => !ALLOWED_PACKAGES.has(s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]))
        .map((s) => `${relative(CORE, f)} → ${s}`),
    )
    expect(foreign).toEqual([])
  })
})

describe('AGENTS.md rule 3: evaluate(project, t) is pure and deterministic', () => {
  afterEach(() => vi.restoreAllMocks())

  /** A project that exercises motions, shots, music sync and accents. */
  function richProject(): Project {
    const analysis: MusicAnalysis = {
      analyzer: 'test', duration: 20, bpm: 120,
      beats: Array.from({ length: 40 }, (_, i) => i * 0.5),
      bars: Array.from({ length: 10 }, (_, i) => i * 2),
      sections: [{ start: 0, end: 8, energy: 0.3, label: 'intro' }, { start: 8, end: 20, energy: 1, label: 'peak' }],
    }
    let p = runCommand(createProject('determinism'), 'apply_template', { template: 'app-launch' }).project
    p = addAssetToProject(p, { id: 'song', kind: 'audio', name: 'song.mp3', mime: 'audio/mpeg', width: 0, height: 0, duration: 20 }, { analysis })
    p = runCommand(p, 'set_shots', {
      shots: [
        { kind: 'angle', duration: 3 },
        { kind: 'focus', duration: 3, region: { x: 0.5, y: 0.25, size: 0.3, w: 0.9 } },
        { kind: 'hero', duration: 3 },
      ],
    }).project
    p = runCommand(p, 'fit_to_music', {}).project
    return runCommand(p, 'set_music', { accents: 'strong' }).project
  }

  /** Samples the scene while the clock and the random source return `seed`-dependent values. */
  function sampleUnder(project: Project, seed: number) {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000 + seed * 86_400_000)
    vi.spyOn(performance, 'now').mockReturnValue(seed * 12_345)
    vi.spyOn(Math, 'random').mockReturnValue(seed / 10)
    const frames = [0, 0.4, 1.7, 3.2, 5.5, 8.01, project.settings.duration - 0.01].map((t) => evaluate(project, t))
    vi.restoreAllMocks()
    return frames
  }

  it('returns identical scenes whatever the wall clock and Math.random say', () => {
    const project = richProject()
    expect(project.shots.length).toBe(3)
    expect(sampleUnder(project, 1)).toEqual(sampleUnder(project, 9))
  })

  it('does not mutate the project it evaluates', () => {
    const project = richProject()
    const before = structuredClone(project)
    sampleUnder(project, 3)
    expect(project).toEqual(before)
  })
})

describe('AGENTS.md rule 5: the project JSON is a contract', () => {
  /**
   * Documents saved by each project version, kept forever: users have these on disk. When a
   * shape change breaks one, bump PROJECT_VERSION, add a migration in schema/project.ts and add
   * a fixture for the new version; never edit an old fixture to make it pass.
   */
  const dir = join(CORE, 'schema', 'fixtures')
  const fixtures = readdirSync(dir).filter((f) => /^project-v\d+\.json$/.test(f))
  const versionOf = (f: string) => Number(/v(\d+)/.exec(f)![1])

  it('has a saved document for the current version', () => {
    expect(fixtures).toContain(`project-v${PROJECT_VERSION}.json`)
  })

  it.each(fixtures)('%s still loads (migrated to the current version)', (f) => {
    const raw = JSON.parse(readFileSync(join(dir, f), 'utf8'))
    expect(raw.version).toBe(versionOf(f))
    const p = parseProject(raw)
    expect(p.version).toBe(PROJECT_VERSION)
    expect(evaluate(p, 1)).toBeTruthy()
  })

  it('a current-version document round-trips without losing anything', () => {
    const raw = JSON.parse(readFileSync(join(dir, `project-v${PROJECT_VERSION}.json`), 'utf8'))
    expect(parseProject(structuredClone(raw))).toEqual(raw)
  })
})
