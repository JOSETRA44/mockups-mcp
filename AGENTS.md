# AGENTS.md — working on the Unicali codebase

Guidance for coding agents (Claude Code, Codex, …) **changing this repository**.
To *use* Unicali to make videos, see the skill in `.claude/skills/unicali-mockups/` and
`docs/agents.md` instead.

## Commands

```bash
npm run dev          # editor only (local/IndexedDB mode), proxies /api to :5299 if a server runs
npm run serve:dev    # editor + API + live sync on :5299 with HMR (use this for agent features)
npm test             # Vitest: core, commands and the HTTP server (fast, run after every core change)
npm run test:e2e     # Playwright in real Chrome: export, MCP, live sync (slower)
npm run typecheck    # tsc -b over app, server, scripts, pure core (no DOM/Node types) and tests
npm run lint         # oxlint
npm run smoke        # bin/unicali.mjs end to end: CLI + MCP over stdio, no browser (after build: also dist/)
node bin/unicali.mjs doctor   # this machine: Node, Chrome + encoders, workspace, port, dist/, skill, adb
npm run docs         # regenerate docs/reference/* and the skill's references from code
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck, test, build, smoke and a stale-docs check on
every push and PR, on Node 22 and 24. The Playwright suite runs in `e2e.yml` (manual + weekly).

## Architecture rules (keep these true)

1. **`src/core` is pure TypeScript.** No DOM, no three.js, no Node APIs, relative imports only.
   It runs in the browser, in Node (server/MCP/CLI) and in tests.
2. **Every write goes through a command** (`src/core/commands`). UI, MCP, CLI and HTTP must not
   grow their own mutation logic. Add a command and every client gets it — the MCP server
   registers one tool per command automatically.
3. **`evaluate(project, t)` is pure and deterministic.** Preview and export both call it. Never
   read wall-clock time or randomness inside core.
4. **The engine knows nothing about time or presets.** It draws a `ResolvedScene`.
   Shots, music sync and accents are all resolved in core before the engine sees anything.
5. **The project JSON is a contract.** Changing its shape means bumping `PROJECT_VERSION` and
   adding a migration in `src/core/schema/project.ts`.
6. **The server binds to 127.0.0.1 only.** It reads and writes local files and drives devices.
   Capture must leave devices as it found them (demo mode restored, recordings stopped, no data cleared).
7. **Analysis results are data.** Music analysis, palettes and UI regions are computed once on
   import and stored in the document, never recomputed implicitly during evaluation.

Rules 1, 3, 5 and 6 are checked in CI: `tsconfig.core.json` types `src/core` without DOM or Node;
`src/core/architecture.test.ts` checks core's imports, that `evaluate` ignores clock and
randomness, and that every saved document in `src/core/schema/fixtures/` still loads;
`server/http.test.ts` checks the loopback binding and the browser access guard. A new package in
core goes into `ALLOWED_PACKAGES` there on purpose; a breaking schema change gets a migration and
a new `project-vN.json` fixture (old fixtures are never edited).

## Adding things

| Want to add | Touch | Then |
|---|---|---|
| A motion preset | `src/core/presets/*.ts` + `registry.ts` | `npm test`, `npm run docs` |
| A command | `src/core/commands/*.ts` + `COMMANDS` in `index.ts` | unit test in `commands.test.ts`, `npm run docs` |
| A template | `TEMPLATES` in `src/core/commands/templates.ts` | covered by the template test |
| A shot kind or move | `src/core/schema/project.ts` (enum) + `SHOT_DEFAULTS` / `shotRig` in `src/core/shots/shots.ts` | `story.test.ts`, i18n `shots.*` |
| A look | `LOOKS` in `src/core/looks.ts` | |
| Music behaviour | `src/core/music/sync.ts` (fit, snapping, accents); analysis in `analyze.ts` | `analyze.test.ts`, `story.test.ts` |
| A device | `src/core/devices/registry.ts` (+ a builder in `src/engine/devices/` for new shapes) | |
| An HTTP route | `server/http.ts`, client method in `server/client.ts` | |
| An MCP tool that is not a command | `server/mcp.ts` (uses the client only) | extend `e2e/mcp.spec.ts` |
| A rule for agents using Unicali | `## Contract` in `.claude/skills/unicali-mockups/SKILL.md`, citing a `tool:`/`cli:`/`npm:`/`file:`/`code:`/`test:` that checks it | `npm test` (`server/skillContract.test.ts` resolves every citation) |
| A doctor check | `server/doctor.ts` (read-only: no installs, no writes, no device contact) with a `Fix:` | `server/doctor.test.ts`, docs/doctor.md |
| A capture source (iOS, desktop…) | implement `CaptureSource`/`CaptureSession` in `server/capture/<kind>/`, register in `hub.ts` | follow `e2e/capture.spec.ts` (web source runs without devices) |

Details and examples: `docs/extending.md`.

## Conventions

- TypeScript strict, no `any` in core. Zod schemas are the source of truth for argument types.
- Command descriptions are written **for agents**: say units, ranges and gotchas.
- Error messages name the bad argument and list valid options.
- Server-side caller mistakes throw `UnicaliError(code, message)` (`server/errors.ts`); the code
  sets the HTTP status. A plain `Error` becomes 500 INTERNAL, so reserve it for real failures.
- Comments explain *why*, not *what*. Match the surrounding density.
- After changing commands/presets, run `npm run docs` so the generated references stay current.
