---
name: unicali-mockups
description: Create and edit animated 3D device mockup videos (app promo videos, reels, TikToks, App Store previews, landing-page loops) with Unicali Mockups — capture clean screenshots and directed takes straight from a running Android app or web page, put them on a 3D phone, tell the story as camera shots (hero, focus on a feature, angle, orbit), sync it to a song's beats and sections, look at rendered frames, and export MP4/WebM/PNG with music. Use this skill whenever the user wants a phone/device mockup video, an animated app showcase, a video from a script/storyboard plus screenshots, a promo cut to music, zooms onto parts of an app screen, or mentions Unicali, its MCP tools (create_project, set_shots, fit_to_music, render_frames, export_video...) or its CLI — even if they only say "make a promo video from this screenshot and this song".
---

# Unicali Mockups

Unicali turns app screenshots/recordings and a song into animated 3D device videos. You drive
it through its **MCP tools** (preferred) or its **CLI**; a human can watch and edit the same
project live in the browser editor (URL from `create_project` / `unicali_status`).

Read this file first and whole. It routes you to the references; open a reference only when the
task needs it.

## Start here

1. **Can you reach it?** MCP tools (`create_project`, `set_shots`, …) → use them. No MCP tools →
   from the repo root, `node bin/unicali.mjs <command>` (`help` lists all); every editing tool is
   `node bin/unicali.mjs exec <projectId> <tool> '<json>'`, several at once `batch <id> steps.json`.
2. **First time on this machine, or anything fails for environment reasons** (render, export,
   capture, server): run `node bin/unicali.mjs doctor` (`--json` for structured output). It is
   read-only. `FAIL` blocks work (exit code 1); `WARN` is a limitation you must plan around —
   above all `MP4 sound (AAC)`: without it an MP4 with a song cannot have sound here. Each
   problem has a `Fix:` line; apply fixes that only change your flags or environment variables,
   and ask the user before installing software.

## Route by intent

| The user wants… | Read | Main tools |
|---|---|---|
| A video from screenshots/recordings (+ song) | `references/recipes.md` (§0, §1) | `import_media`, `set_shots` / `create_storyboard`, `fit_to_music` |
| Material captured from a running Android or web app | `references/capture.md` (before the first `capture_open`) | `capture_*`, `review_material` |
| Cuts on the beat, the song starting at its best part, a wrong tempo | `references/music.md` | `set_music`, `fit_to_music`, `set_tempo` |
| A script or brief turned into shots; pacing, easing, "more premium" | `references/camera-direction.md` | `set_shots`, `update_shot`, `set_camera_path` |
| Transparent loop, two devices, a screen recording walkthrough | `references/recipes.md` (§2–§5) | `set_background`, `add_device`, `export_video` |
| Exact names of presets, looks, shot kinds, devices, templates | `references/presets.md` (generated from code) | `get_catalog` |
| Exact arguments of one tool | `references/commands.md` (generated from code) | — |

## The model: shots on a musical grid

- **Shots** (camera story) say *what the viewer sees*, in order: `hero`, `focus` (a region of the
  screen), `angle`, `wide`, `orbit`, each with a move and an arrival. A shot's start is when the
  camera **arrives**, so starts on bars = arrivals on the beat.
- **Motions** say what the *device* does (entrances, floating, spins). They stack.
- **Music**: importing a song analyses tempo, bars and sections; `fit_to_music` puts shot changes
  on bars and ends on a full phrase.
- **Looks** set background + lighting + finish in one step (`match-media` uses the screenshot's colours).

## The loop

1. **Set up**: `create_project`; material by `import_media` or capture (route above); the song by
   `import_media` (tempo and sections come back).
   *Stop and ask* if you have no material path, app or URL, or no idea of format and length (say the
   default you would use: 9:16, 6–10 s).
2. **Propose the story**: `create_storyboard` (quick) or `set_shots` from the script.
3. **Fit to the music**: `fit_to_music` (optionally `set_music` `offset` first).
4. **Look**: `render_frames` (no `times` = one frame per shot at its settled moment). Check each
   focus frames the intended UI, nothing important is cropped, the look suits the app.
5. **Refine** with `update_shot`, `apply_look`, `undo`; re-run `fit_to_music` after changing
   lengths; render again. *Stop and ask* after two rounds that do not fix a framing: show the frames.
6. **Export**: `export_video` (mp4 for social/ads; webm/png for transparency), draft with
   `scale: 0.5`. Report the path and the `audio` field of the result.
   *Stop and ask* on `NO_AUDIO_ENCODER` (WebM with sound, or an MP4 without it?) and before
   `overwrite: true` on an existing file.

## Contract

Rules you must not break. Each names what makes it checkable; `npm test` fails if a citation stops
existing (server/skillContract.test.ts).

1. Never deliver an MP4 without sound when the project has a song or recording audio. On
   `NO_AUDIO_ENCODER`, offer WebM or ask; pass `allowSilent: true` only when the user asked for a
   silent MP4, and say so in your report. Checks: `tool:export_video` (its `audio` and `silent`
   fields), `code:src/export/audioPlan.ts#planSoundtrack`,
   `test:src/export/audioPlan.test.ts#refuses to write a silent MP4 the caller did not ask for`,
   `test:e2e/music.spec.ts#agent: song + storyboard + fit to music through MCP`.
2. Look before you export: run `render_frames` after your last change and inspect it; never export
   a video you have not seen. Checks: `tool:render_frames`, `code:server/mcp.ts#shotHoldTimes`.
3. Report only numbers a tool returned (BPM, bars, durations, regions, sizes, paths, codecs). If you
   need a value you do not have, read it with `get_project` or say you do not know. Checks:
   `tool:get_project`, `tool:import_media`, `tool:fit_to_music`.
4. Change projects only through the tools or `exec`/`batch`; never edit project JSON or workspace
   files by hand. Checks: `code:src/core/commands/index.ts#COMMANDS`, `cli:exec`, `cli:batch`,
   `npm:smoke`.
5. Leave capture devices as you found them: every `capture_open` ends with `capture_close`, also
   after an error; never clear app data or uninstall apps; no real people's personal data in
   material. Checks: `tool:capture_close`, `code:server/capture/android/source.ts#cleanOff`,
   `test:e2e/capture.spec.ts#android capture smoke test (opt-in)`.
6. Keep the server on loopback: never bind, proxy or tunnel it to another interface or publish the
   editor URL. Checks: `code:server/config.ts#loadConfig`,
   `test:server/http.test.ts#listens on loopback only (AGENTS.md rule 6)`.
7. Do not overwrite or delete the user's files or projects unless asked: `overwrite: true` and
   `delete_project` only on an explicit request. Checks: `code:server/http.ts#checkOutput`,
   `tool:delete_project`.
8. Diagnose before you work around: when the environment fails, run `doctor` and follow its `Fix:`;
   ask before installing software or changing system settings. Checks: `cli:doctor`,
   `test:server/doctor.test.ts#a broken UNICALI_CHROME fails with a fix and exit code 1`.

## When things go wrong

- Tool errors name the bad argument and the valid options (misspelled keys are rejected). Fix and retry.
- "No project yet": `create_project` or `use_project`.
- No bars after importing a song: `set_tempo` with the BPM (details in `references/music.md`).
- Render, export or capture cannot start: `node bin/unicali.mjs doctor`.
