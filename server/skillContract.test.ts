import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { COMMANDS } from '../src/core/commands'
import { APP_ROOT } from './config'
import { checkSkill, parseContract, repoIndex, SKILL_DIR, verifyCitations } from './skillContract'

const skill = readFileSync(join(APP_ROOT, SKILL_DIR, 'SKILL.md'), 'utf8')
const tmp = mkdtempSync(join(tmpdir(), 'unicali-skill-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('agent skill contract', () => {
  it('every rule of the real contract cites things that exist', () => {
    const r = checkSkill(APP_ROOT)
    expect(r.errors).toEqual([])
    expect(r.rules).toBeGreaterThanOrEqual(8)
  })

  it('the repo index sees every MCP tool the server registers and every CLI command', () => {
    const { tools, cli, npm } = repoIndex(APP_ROOT)
    // Cross-check the static scan against the real command list so it cannot drift silently.
    for (const c of COMMANDS) expect(tools.has(c.name), c.name).toBe(true)
    for (const t of ['export_video', 'render_frames', 'get_project', 'import_media', 'capture_close', 'undo', 'redo', 'batch']) expect(tools.has(t), t).toBe(true)
    for (const c of ['doctor', 'serve', 'mcp', 'exec', 'batch', 'export', 'capture']) expect(cli.has(c), c).toBe(true)
    expect(npm.has('smoke')).toBe(true)
  })

  it('fails when a rule cites a tool, command, script, file, symbol or test that does not exist', () => {
    const broken = skill
      .replace('`tool:render_frames`', '`tool:render_frame`')
      .replace('`cli:doctor`', '`cli:diagnose`')
      .replace('`npm:smoke`', '`npm:smoke-test`')
      .replace('`code:src/export/audioPlan.ts#planSoundtrack`', '`code:src/export/audioPlan.ts#planSoundTrack`')
      .replace('`test:src/export/audioPlan.test.ts#refuses to write a silent MP4 the caller did not ask for`', '`test:src/export/audioPlan.test.ts#writes a silent MP4`')
      .replace('`code:server/config.ts#loadConfig`', '`file:server/conf.ts`')
    expect(broken).not.toBe(skill)
    const { rules } = parseContract(broken)
    const errors = verifyCitations(rules, repoIndex(APP_ROOT))
    expect(errors).toEqual([
      expect.stringContaining('`code:src/export/audioPlan.ts#planSoundTrack`'),
      expect.stringContaining('`test:src/export/audioPlan.test.ts#writes a silent MP4`'),
      expect.stringContaining('`tool:render_frame` is not a registered MCP tool'),
      expect.stringContaining('`npm:smoke-test` is not a package.json script'),
      expect.stringContaining('`file:server/conf.ts` does not exist'),
      expect.stringContaining('`cli:diagnose` is not a unicali CLI command'),
    ])
  })

  it('fails when a rule cites nothing, or the numbering skips', () => {
    const md = '## Contract\n\n1. Cites `tool:undo`.\n3. Cites nothing.\n\n## Next\n'
    expect(parseContract(md).errors).toEqual([
      'Contract rule numbering: expected 2, found 3',
      expect.stringContaining('Contract rule 3 cites nothing checkable'),
    ])
  })

  it('fails when SKILL.md routes to a missing reference or leaves one unrouted', () => {
    const root = join(tmp, 'repo')
    for (const p of ['package.json', 'server/mcp.ts', 'server/cli.ts', 'src', SKILL_DIR]) cpSync(join(APP_ROOT, p), join(root, p), { recursive: true })
    for (const p of ['src/export/audioPlan.test.ts', 'e2e', 'server/http.test.ts', 'server/doctor.test.ts', 'server/config.ts', 'server/http.ts', 'server/capture']) {
      try { cpSync(join(APP_ROOT, p), join(root, p), { recursive: true }) } catch { /* optional */ }
    }
    expect(checkSkill(root).errors).toEqual([])
    writeFileSync(join(root, SKILL_DIR, 'references', 'orphan.md'), '# not routed\n')
    const md = readFileSync(join(root, SKILL_DIR, 'SKILL.md'), 'utf8')
    writeFileSync(join(root, SKILL_DIR, 'SKILL.md'), md.replace('references/music.md', 'references/musik.md'))
    expect(checkSkill(root).errors).toEqual(expect.arrayContaining([
      'SKILL.md routes to references/musik.md, which does not exist',
      'references/orphan.md exists but SKILL.md never routes to it',
    ]))
  })
})
