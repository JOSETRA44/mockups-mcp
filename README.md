# Unicali Mockups: animated 3D app mockup videos you can make with AI agents (MCP)

Unicali Mockups turns app screenshots and screen recordings into short promo videos with a 3D
phone: camera shots that frame each feature, cut to the beat of a song, exported as MP4, WebM or
PNG. You can do it by hand in a browser editor, or ask an AI agent (Claude Code, Codex, Cursor or
any other MCP client) to do it for you through its **MCP server**, its **CLI** or its local
**HTTP API**. You and the agent can work on the same project at the same time.

Made by **José Gabriel Huanaco Muñoz** ([@JOSETRA44](https://github.com/JOSETRA44)).

[![CI](https://github.com/JOSETRA44/mockups-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/JOSETRA44/mockups-mcp/actions/workflows/ci.yml)

What it does:

- **Capture** clean screenshots and recorded interactions ("takes") straight from a running
  Android app (phone or emulator) or a web page. Or drop in your own files.
- **Tell the story as shots**: hero, focus on a feature, angle, orbit.
- **Fit it to music**: tempo, bars and sections are detected, and shot changes land on them.
- **Pick a look**, preview in real time, export MP4 (H.264, with the song where the browser can
  encode AAC; see *Export* below), WebM with transparency, or a PNG sequence.

## Requirements

- **Node.js 22.12 or newer** (CI runs on Node 22 and 24).
- **Google Chrome**, used for rendering frames and exporting video. Without it Unicali falls back
  to Playwright's Chromium (`npx playwright install chromium`); to use another build, set
  `UNICALI_CHROME` to its executable.
- Optional, for Android capture: the Android SDK platform tools (`adb`), found through
  `ANDROID_HOME`, `ANDROID_SDK_ROOT`, the default SDK folder or your `PATH`.

## Install

Unicali is not published on npm. Run it from a clone:

```bash
git clone https://github.com/JOSETRA44/mockups-mcp.git
cd mockups-mcp
npm install
npm run build          # optional: serve the built editor (otherwise it is compiled on the fly)
node bin/unicali.mjs doctor   # checks this machine and prints a Fix for each problem
```

`doctor` (read-only, `--json` for agents) checks Node, the browser used for export and which
encoders it really has (H.264, AAC, Opus, WebGL2), the workspace, the port, whether `dist/` matches
the sources, the agent skill and `adb`. It exits with 1 when something blocks working, 0 when there
are only warnings. See [docs/doctor.md](docs/doctor.md).

`npm run build` records a fingerprint of the sources in `dist/`; the server only serves `dist/`
while it matches, and serves the current sources through Vite otherwise (with a warning), so a
build left over from an older checkout is never used for exports.

## Use it

### In the browser

```bash
npm run serve          # editor + API + live sync → http://127.0.0.1:5299
```

Projects are saved to `~/UnicaliMockups` (change it with `UNICALI_HOME`). For the editor alone,
with projects kept in browser storage, use `npm run dev`.

### From an AI agent (MCP)

- **Claude Code, inside this repo**: the `unicali` MCP server is already registered in
  `.mcp.json` and the `unicali-mockups` skill in `.claude/skills/` teaches the workflow. Just ask,
  for example: *"make a 15-second ad for com.mantra.unsap on my phone showing how the grade
  simulator works, with ~/Downloads/song.mp3"*. The agent explores the app, records takes, cuts
  them to the music and exports.
- **Any other MCP client**: run `node bin/unicali.mjs mcp-config`. It prints the exact snippet
  for Claude Code (`claude mcp add ...`), for JSON-configured clients (Claude Desktop, Cursor,
  Windsurf) and for Codex, with the absolute path filled in. The JSON form looks like this:

  ```json
  { "mcpServers": { "unicali": { "command": "node", "args": ["/path/to/mockups-mcp/bin/unicali.mjs", "mcp"] } } }
  ```

The MCP server speaks over stdio. It connects to a Unicali server already running on port 5299,
or starts one inside the same process. Agents get a `render_frames` tool that returns rendered
frames as an image, so they can check their work before exporting. Full guide:
[docs/agents.md](docs/agents.md).

### From the command line

```bash
node bin/unicali.mjs help                          # every command
node bin/unicali.mjs new --name "Launch" --template app-launch
node bin/unicali.mjs import <projectId> ./screenshot.png
node bin/unicali.mjs frames <projectId> --out sheet.png
node bin/unicali.mjs export <projectId> --format mp4 --out "$PWD/promo.mp4"
```

Each command starts a server if none is running and stops it when it finishes.

| Environment variable | Default | Purpose |
|---|---|---|
| `UNICALI_HOME` | `~/UnicaliMockups` | where projects, assets and renders are stored |
| `UNICALI_PORT` | `5299` | server port |
| `UNICALI_CHROME` | Google Chrome | Chrome/Chromium executable for rendering |

### Security

The server only listens on `127.0.0.1`, because it reads and writes local files and drives
devices. It also refuses requests from web pages served anywhere else (cross-site requests and
DNS rebinding), so a website open in your browser cannot use it.

## Using the editor

1. **Media**: drop a screenshot or screen recording, or **Capture from a device**: pick a phone or
   emulator and an app, tap and scroll on the live screen, then **Snap** clean stills or **Record**
   takes (the status bar switches to a clean 9:41 while capturing). Cards and buttons are detected.
2. **Music**: drop a song on the *Music* lane. Tempo, bars and sections (intro, build, peak) are
   detected and drawn as a beat grid across the timeline.
3. **Shots**: press **Create camera story** (angle → focus on each detected block → hero), or add
   shots one by one. Click a shot card to choose what it frames (drag on the screen miniature),
   its angle, its motion and how the camera arrives. Drag a card's edge to retime it; edges
   snap to bars (hold Alt to place freely).
4. **Fit to music**: shot changes land on bars and section changes, the length ends on a phrase.
   Optional **accents** add small camera pushes on the downbeats of energetic sections.
5. **Look**: one-click moods in *Scene*, including **Match media** (from your screenshot's colours).
6. **Motions** (entrances, floating, spins) and **keyframes** remain available for full control;
   **Key camera here** builds free camera paths, and shots can be baked to keyframes.
7. **Export**: MP4 (H.264 + AAC with the song), WebM (VP9 + Opus, alpha) or PNG sequence; up to 2×, motion blur.
   Sound depends on the browser's encoder, not on Unicali:

   | Browser | MP4 with sound (AAC) | WebM with sound (Opus) |
   |---|---|---|
   | Chrome on Windows / macOS, Edge, Safari | yes | Chrome/Edge yes; Safari: check the dialog |
   | Chrome / Chromium on Linux | **no** (no AAC encoder) | yes |

   Unicali never writes a silent MP4 by accident. If the project has a song (or recording audio)
   and the browser cannot encode AAC, the export dialog warns before you start and offers
   *Switch to WebM* or an explicit *Export MP4 without sound anyway*; `export_video` fails with
   `NO_AUDIO_ENCODER` unless called with `allowSilent: true` (then the result says `silent: true`
   and carries a warning). The table is what we expect from each vendor, only Chrome on Linux is
   covered by our tests; the dialog is the authority for your browser.

Shortcuts: Space play/pause · ←/→ frame step (Shift = 1 s) · Home/End · Ctrl+Z / Ctrl+Shift+Z · Delete removes a clip.

## Documentation

| Doc | What's inside |
|---|---|
| [docs/agents.md](docs/agents.md) | MCP setup, tools, CLI, HTTP API, workspace layout |
| [docs/doctor.md](docs/doctor.md) | `unicali doctor`: what it checks, its limits, reproducible broken setups |
| [docs/architecture.md](docs/architecture.md) | Layers, document model, evaluation, sync, scaling plan |
| [docs/export.md](docs/export.md) | Why offline WebCodecs export, formats, colour, performance |
| [docs/extending.md](docs/extending.md) | Add presets, commands, templates, devices, node types |
| [docs/product/direction.md](docs/product/direction.md) | Product research and the "shots on a musical grid" idea |
| [docs/reference/commands.md](docs/reference/commands.md) | Every command and argument (generated) |
| [docs/reference/presets.md](docs/reference/presets.md) | Presets, templates, devices, channels (generated) |
| [AGENTS.md](AGENTS.md) | Rules for coding agents working on this repo |

## Development

```bash
npm run serve:dev    # server with Vite hot reload
npm run lint         # oxlint
npm run typecheck    # tsc -b: app, server, scripts, pure core, tests
npm test             # Vitest: core, commands and the HTTP server (no browser)
npm run smoke        # the real CLI and MCP server end to end (no browser)
npm run test:e2e     # Playwright in real Chrome: export, MCP, live sync (slower)
npm run docs         # regenerate docs/reference/* from code
```

Every push and pull request runs lint, typecheck, tests, build, the smoke test and a check that
the generated docs are current ([ci.yml](.github/workflows/ci.yml)). The Playwright suite runs on
demand and weekly ([e2e.yml](.github/workflows/e2e.yml)).

## Project layout

```
src/core      pure TS: schema, animation, presets, shots, music analysis/sync, UI-region detection,
              camera math, commands (shared by all clients)
src/engine    three.js renderer (devices, screen shader, lighting)
src/export    offline WebCodecs exporter
src/ui        React editor
src/render    headless render page (driven by the server)
server/       workspace, HTTP + WebSocket, headless renderer, MCP server, CLI, capture
scripts/      reference-doc generator, smoke test
.claude/skills/unicali-mockups   agent skill (workflow + camera direction + recipes)
docs/         documentation (reference/ is generated)
e2e/          Playwright tests
```

## Author

José Gabriel Huanaco Muñoz ([@JOSETRA44](https://github.com/JOSETRA44)).
