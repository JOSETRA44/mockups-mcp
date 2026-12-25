/**
 * The agent skill (.claude/skills/unicali-mockups/SKILL.md) is a router plus a numbered
 * contract. Every contract rule cites what makes it checkable, as backticked citations:
 *
 *   `tool:export_video`       an MCP tool the server registers
 *   `cli:doctor`              a `node bin/unicali.mjs` command
 *   `npm:smoke`               a package.json script
 *   `file:server/config.ts`   a file in the repo
 *   `code:path#symbol`        a file that contains that identifier
 *   `test:path#title`         a test file that contains that test title
 *
 * `checkSkill` resolves every citation against the real repo, so a rule that cites a renamed
 * tool, a deleted test or a function that no longer exists fails `npm test` (skillContract.test.ts)
 * and shows up in `unicali doctor`. Plain file reads only: no imports of the server, no side effects.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const SKILL_DIR = join('.claude', 'skills', 'unicali-mockups')
export const CITATION_KINDS = ['tool', 'cli', 'npm', 'file', 'code', 'test'] as const
export type CitationKind = (typeof CITATION_KINDS)[number]

export interface Citation { kind: CitationKind; target: string }
export interface ContractRule { n: number; text: string; citations: Citation[] }

export interface RepoIndex {
  tools: Set<string>
  cli: Set<string>
  npm: Set<string>
  read(path: string): string | null
}

/** The `## Contract` section: numbered rules, each possibly continued on indented lines. */
export function parseContract(markdown: string): { rules: ContractRule[]; errors: string[] } {
  const errors: string[] = []
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((l) => /^##\s+Contract\b/.test(l))
  if (start < 0) return { rules: [], errors: ['SKILL.md has no "## Contract" section'] }
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l))
  const body = lines.slice(start + 1, end < 0 ? undefined : end)
  const rules: ContractRule[] = []
  for (const line of body) {
    const m = /^(\d+)\.\s+(.*)$/.exec(line)
    if (m) rules.push({ n: Number(m[1]), text: m[2], citations: [] })
    else if (rules.length && /^\s+\S/.test(line)) rules[rules.length - 1].text += ` ${line.trim()}`
  }
  if (!rules.length) errors.push('The contract has no numbered rules')
  rules.forEach((r, i) => {
    if (r.n !== i + 1) errors.push(`Contract rule numbering: expected ${i + 1}, found ${r.n}`)
    for (const m of r.text.matchAll(/`([a-z]+):([^`]+)`/g)) {
      if ((CITATION_KINDS as readonly string[]).includes(m[1])) r.citations.push({ kind: m[1] as CitationKind, target: m[2] })
    }
    if (!r.citations.length) errors.push(`Contract rule ${r.n} cites nothing checkable (needs \`tool:\`, \`cli:\`, \`npm:\`, \`file:\`, \`code:\` or \`test:\`)`)
  })
  return { rules, errors }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Returns one message per citation that does not resolve. */
export function verifyCitations(rules: ContractRule[], repo: RepoIndex): string[] {
  const errors: string[] = []
  for (const r of rules) {
    for (const c of r.citations) {
      const bad = (why: string) => errors.push(`Contract rule ${r.n}: \`${c.kind}:${c.target}\` ${why}`)
      if (c.kind === 'tool' && !repo.tools.has(c.target)) bad('is not a registered MCP tool')
      if (c.kind === 'cli' && !repo.cli.has(c.target)) bad('is not a unicali CLI command')
      if (c.kind === 'npm' && !repo.npm.has(c.target)) bad('is not a package.json script')
      if (c.kind === 'file' && repo.read(c.target) === null) bad('does not exist')
      if (c.kind === 'code' || c.kind === 'test') {
        const [path, what] = [c.target.slice(0, c.target.indexOf('#')), c.target.slice(c.target.indexOf('#') + 1)]
        if (!c.target.includes('#') || !path || !what) { bad('must be path#name'); continue }
        const src = repo.read(path)
        if (src === null) { bad(`names a missing file (${path})`); continue }
        if (c.kind === 'code' && !new RegExp(`\\b${escape(what)}\\b`).test(src)) bad(`: ${path} has no "${what}"`)
        if (c.kind === 'test' && !new RegExp(`\\b(it|test)(\\.\\w+)?\\(\\s*['"\`]${escape(what)}`).test(src)) bad(`: ${path} has no test titled "${what}"`)
      }
    }
  }
  return errors
}

/** MCP tools, CLI commands and npm scripts as the code defines them today. */
export function repoIndex(root: string): RepoIndex {
  const read = (p: string) => {
    const full = join(root, p)
    return existsSync(full) ? readFileSync(full, 'utf8') : null
  }
  const tools = new Set<string>()
  const mcp = read('server/mcp.ts') ?? ''
  for (const m of mcp.matchAll(/registerTool\(\s*'([a-z_]+)'/g)) tools.add(m[1])
  // Tools registered in a loop over a literal list (undo/redo).
  for (const m of mcp.matchAll(/for \(const \w+ of \[([^\]]+)\][^)]*\)\s*\{\s*mcp\.registerTool/g)) {
    for (const n of m[1].matchAll(/'([a-z_]+)'/g)) tools.add(n[1])
  }
  // One tool per core command (src/core/commands/*.ts: `name: 'set_shots'` in each defineCommand).
  if (/for \(const cmd of COMMANDS\)/.test(mcp)) {
    const dir = join(root, 'src', 'core', 'commands')
    for (const f of existsSync(dir) ? readdirSync(dir) : []) {
      if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue
      const src = readFileSync(join(dir, f), 'utf8')
      for (const m of src.matchAll(/defineCommand\(\{\s*name:\s*'([a-z_]+)'/g)) tools.add(m[1])
    }
  }
  const cli = new Set<string>()
  const cliSrc = read('server/cli.ts') ?? ''
  for (const m of cliSrc.matchAll(/cmd === '([a-z-]+)'/g)) cli.add(m[1])
  for (const m of cliSrc.matchAll(/^\s{6}case '([a-z-]+)':/gm)) cli.add(m[1])
  const pkg = JSON.parse(read('package.json') ?? '{}') as { scripts?: Record<string, string> }
  return { tools, cli, npm: new Set(Object.keys(pkg.scripts ?? {})), read }
}

export interface SkillReport {
  ok: boolean
  rules: number
  references: string[]
  errors: string[]
}

/** SKILL.md exists, routes to references that exist (and to all of them), and its contract resolves. */
export function checkSkill(root: string): SkillReport {
  const dir = join(root, SKILL_DIR)
  const skillPath = join(dir, 'SKILL.md')
  if (!existsSync(skillPath)) return { ok: false, rules: 0, references: [], errors: [`${SKILL_DIR}/SKILL.md is missing`] }
  const md = readFileSync(skillPath, 'utf8')
  const errors: string[] = []
  if (!/^---\s*\nname:\s*unicali-mockups\s*\n/m.test(md)) errors.push('SKILL.md frontmatter must start with "name: unicali-mockups"')
  const linked = [...new Set([...md.matchAll(/references\/([\w.-]+\.md)/g)].map((m) => m[1]))]
  for (const f of linked) if (!existsSync(join(dir, 'references', f))) errors.push(`SKILL.md routes to references/${f}, which does not exist`)
  const present = existsSync(join(dir, 'references')) ? readdirSync(join(dir, 'references')).filter((f) => f.endsWith('.md')) : []
  for (const f of present) if (!linked.includes(f)) errors.push(`references/${f} exists but SKILL.md never routes to it`)
  const { rules, errors: parseErrors } = parseContract(md)
  errors.push(...parseErrors, ...verifyCitations(rules, repoIndex(root)))
  return { ok: errors.length === 0, rules: rules.length, references: present, errors }
}
