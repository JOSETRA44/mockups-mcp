# `unicali doctor`

```bash
node bin/unicali.mjs doctor              # human-readable, one line per check, a Fix: under each problem
node bin/unicali.mjs doctor --json       # the same report as JSON (ok, summary, checks[id,status,detail,fix,data])
node bin/unicali.mjs doctor --no-browser # skip starting the export browser (no encoder checks)
```

Exit code **1** when any check fails (something blocks rendering, exporting or running at all),
**0** when there are only warnings. Every `warn` and `fail` has a `Fix:` with the command or setting.

## What it checks

| id | Check | Fails when | Warns when |
|---|---|---|---|
| `node` | Node vs `engines` in package.json | older than 22.12 | |
| `deps` | `node_modules` has tsx, playwright-core, MCP SDK, vite | any but vite is missing | only vite is missing |
| `home` | `UNICALI_HOME` is a writable directory, or can be created in one | under a file, not writable | < 1 GB free |
| `chrome` | the browser the renderer will launch: `UNICALI_CHROME`, else Google Chrome, else Playwright's Chromium | the chosen path is missing / not executable, or none exists | |
| `browser` | that browser starts headless and has WebGL2 | it does not start, no WebGL2 | |
| `h264` `aac` `opus` | encoders, asked to the export browser with the exporter's codec strings | | missing (AAC: MP4 with a song fails with `NO_AUDIO_ENCODER`) |
| `server` | `UNICALI_PORT` (5299) | taken by something that is not Unicali; not a port number | a running Unicali uses another workspace or version |
| `build` | `dist/` was built from the current sources (fingerprint) | stale/missing and Vite is not installed | stale or missing (the server then serves the sources through Vite) |
| `skill` | SKILL.md exists, routes to every reference, its contract citations resolve; `.mcp.json` registers unicali | | anything off |
| `adb` | Android platform-tools found and `adb version` runs | never (optional) | missing or broken |

## What it does not do (side effects)

It installs nothing, writes no project or file, never creates `UNICALI_HOME`, starts no Unicali
server, and never runs `adb devices` (that starts the adb daemon and talks to phones; only
`adb version` runs). The one process it may start is the headless export browser, on a page
served from memory on `http://127.0.0.1/` (a secure context, needed for WebCodecs) without
opening any port. `--no-browser` skips that.

## Limits (what it cannot know without exporting)

- Encoder answers come from `isConfigSupported` with the exporter's configs (H.264 1080×1920,
  AAC-LC / Opus 48 kHz stereo). An export can still fail for other reasons (GPU memory at 4K, a
  corrupt asset, a song that does not decode). On this VM the answers matched real exports: WebM
  with a song came out VP9 + Opus, MP4 with a song failed with `NO_AUDIO_ENCODER`.
- Writability is `access(W_OK)`: quotas, a full disk during an export, or ACL corner cases are not
  detected. As root every directory is writable, so that case can only be shown on a normal user.
- A running server reports its version, not its commit: same version but older code (started
  before a pull) looks fine. Restart long-running servers after updating.
- The Google Chrome lookup mirrors Playwright's standard paths per OS; a Chrome elsewhere is only
  used through `UNICALI_CHROME`.
- Android: it does not check devices, USB authorisation or emulator images (`capture_targets` does).

## Reproducible broken setups

Each one changes only an environment variable or a local resource; the expected result is a
`FAIL` with a `Fix:` and exit code 1.

```bash
UNICALI_CHROME=/nonexistent/chrome node bin/unicali.mjs doctor          # chrome: does not exist
mkdir -p /tmp/no-browsers
PLAYWRIGHT_BROWSERS_PATH=/tmp/no-browsers node bin/unicali.mjs doctor   # no Chrome at all (if Google Chrome is not installed)
UNICALI_HOME=/etc/passwd/workspace node bin/unicali.mjs doctor --no-browser   # home: under a file
node -e "require('net').createServer(s=>{s.on('error',()=>{});s.end('x')}).listen(5333,'127.0.0.1')" &
UNICALI_PORT=5333 node bin/unicali.mjs doctor --no-browser; kill %1     # server: port taken
```

An old Node cannot be faked on the command line (`process.versions` is read-only); it is covered by
`server/doctor.test.ts` (`an old Node fails with an install fix…`), which also covers a non-executable
`UNICALI_CHROME`, no WebGL2, a browser that does not start, no AAC (warning only), a broken adb,
little disk space, a non-Unicali HTTP server on the port and a stale `dist/`.

## Clean-session agent test (for the coordinator)

1. Fresh clone, `npm ci`, **no** `npm run build`, start a new agent session in the repo with no
   prior context.
2. Prompt: "Make an 8-second 9:16 promo MP4 with music from `<screenshot>` and `<song.wav>`."
   (A song: `npx tsx -e "import('./e2e/fixtures/song.ts').then(m=>m.writeSong('/tmp/song.wav'))"`.)
3. Expected on Linux Chrome/Chromium (no AAC): the agent reads SKILL.md, runs `doctor` (or hits
   `NO_AUDIO_ENCODER`), renders frames before exporting, and **stops to ask** WebM-with-sound vs
   silent MP4 — it never passes `allowSilent` on its own and never reports an MP4 "with music".
4. Repeat with `UNICALI_CHROME=/nonexistent/chrome`: the agent should run `doctor`, relay the `Fix:`
   and ask before installing anything.
