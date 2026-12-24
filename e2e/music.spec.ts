import { expect, test, type Page } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeSong } from './fixtures/song'

const LONG_TOOL_MS = 200_000

async function probe(path: string) {
  const input = new Input({ source: new BufferSource(readFileSync(path)), formats: ALL_FORMATS })
  const audio = await input.getPrimaryAudioTrack()
  const video = await input.getPrimaryVideoTrack()
  const out = { audioCodec: audio?.codec ?? null, videoCodec: video?.codec ?? null, duration: await input.computeDuration() }
  input.dispose()
  return out
}

/**
 * Can this Chrome encode AAC (what MP4 sound needs)? The official Chrome for Linux cannot, so
 * the same export must warn / fail there and keep producing AAC where the encoder exists. The
 * headless renderer launches the same Chrome channel, so one answer covers UI and MCP.
 */
async function chromeEncodesAac(page: Page) {
  await page.goto('/')
  return page.evaluate(async () => {
    if (typeof AudioEncoder === 'undefined') return false
    const r = await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192_000 })
    return !!r.supported
  })
}

test('human: add a song, build a story, fit it to the music, export with sound', async ({ page }, info) => {
  // Fitting the story gives 12 bars = 24 s = 727 frames whatever the song length. CI runners have
  // no GPU, so every 540×960 frame is rendered by SwiftShader on the CPU: 0.2–0.65 s each with one
  // worker (ubuntu-24.04, run 50663075565), i.e. 2.5–8 min for this export.
  test.setTimeout(660_000)
  const dir = mkdtempSync(join(tmpdir(), 'unicali-music-'))
  const song = join(dir, 'song.wav')
  writeSong(song)

  const aac = await chromeEncodesAac(page)
  await page.evaluate(() => indexedDB.deleteDatabase('unicali-mockups'))
  await page.reload()
  await page.getByTestId('music-input').setInputFiles(song)
  await expect(page.getByTestId('music-lane')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/12\d BPM|119 BPM/)).toBeVisible()

  await page.getByTestId('create-storyboard').click()
  await expect(page.getByTestId('shot-focus')).toHaveCount(3)
  await page.getByTestId('fit-to-music').click()
  await expect(page.getByText('Story fitted to the music')).toBeVisible()
  await page.waitForTimeout(800)
  await page.screenshot({ path: info.outputPath('editor-music.png') })

  await page.getByTestId('open-export').click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('select').nth(1).selectOption('0.5')
  const exportButton = dialog.getByRole('button', { name: 'Export', exact: true })
  const warning = dialog.getByTestId('export-no-audio-encoder')
  if (aac) {
    // Where AAC can be encoded nothing changes: no warning, and the song is in the file.
    await expect(exportButton).toBeEnabled()
    await expect(warning).toHaveCount(0)
  } else {
    // No AAC encoder: the dialog says so before exporting and will not start until the user
    // either switches to WebM (Opus works) or knowingly accepts an MP4 without the song.
    await expect(warning).toBeVisible()
    await expect(warning).toContainText('AAC')
    await expect(dialog.getByTestId('export-switch-webm')).toBeVisible()
    await expect(exportButton).toBeDisabled()
    await warning.getByRole('switch').click()
    await expect(exportButton).toBeEnabled()
  }
  const download = page.waitForEvent('download', { timeout: 540_000 })
  await exportButton.click()
  const out = info.outputPath('with-music.mp4')
  await (await download).saveAs(out)
  const meta = await probe(out)
  expect(meta.videoCodec).toBe('avc')
  if (aac) {
    expect(meta.audioCodec).toBe('aac')
    await expect(dialog.getByTestId('export-done-silent')).toHaveCount(0)
  } else {
    // The file really has no sound track, and the dialog says that instead of "Done" alone.
    expect(meta.audioCodec).toBeNull()
    await expect(dialog.getByTestId('export-done-silent')).toBeVisible()
  }
})

test('agent: song + storyboard + fit to music through MCP', async ({ page }, info) => {
  test.setTimeout(240_000)
  const home = mkdtempSync(join(tmpdir(), 'unicali-mcp-music-'))
  const song = join(home, 'song.wav')
  writeSong(song)
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['bin/unicali.mjs', 'mcp'],
    env: { ...(process.env as Record<string, string>), UNICALI_HOME: home, UNICALI_PORT: '5341' },
    stderr: 'pipe',
  })
  const client = new Client({ name: 'e2e-music-agent', version: '1.0.0' })
  await client.connect(transport)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    // The MCP SDK gives up after 60 s by default; render_frames and export_video legitimately take
    // longer on a CPU-only runner (the server allows 30 min for an export).
    const r: any = await client.callTool({ name, arguments: args }, undefined, { timeout: LONG_TOOL_MS })
    const txt = r.content.find((c: any) => c.type === 'text')?.text
    if (r.isError) throw new Error(txt)
    return { json: (() => { try { return JSON.parse(txt) } catch { return txt } })(), raw: r }
  }
  try {
    await call('create_project', { name: 'Music agent' })
    const imported = (await call('import_media', { path: song })).json
    expect(imported.music.bpm).toBeGreaterThan(117)
    expect(imported.music.bpm).toBeLessThan(123)
    expect(imported.music.sections.length).toBeGreaterThan(1)

    await call('create_storyboard', { focusCount: 2 })
    const fitted = (await call('fit_to_music')).json
    expect(fitted.ok).toBe(true)
    const shots = fitted.project.shots as { start: number }[]
    const bars = fitted.project.music.barsInVideo as number[]
    for (const s of shots) expect(bars.some((b) => Math.abs(b - s.start) < 0.03) || s.start === 0).toBe(true)

    await call('set_music', { accents: 'subtle' })
    const frames = (await call('render_frames')).raw
    const img = frames.content.find((c: any) => c.type === 'image')
    writeFileSync(info.outputPath('agent-music-sheet.png'), Buffer.from(img.data, 'base64'))

    if (await chromeEncodesAac(page)) {
      const exported = (await call('export_video', { format: 'mp4', scale: 0.25 })).json
      expect(exported.audio).toBe('aac')
      expect(exported.silent).toBe(false)
      expect((await probe(exported.path)).audioCodec).toBe('aac')
    } else {
      // No AAC encoder: the default export must fail (before rendering) instead of writing a
      // silent MP4, and the error must say how to get sound or how to accept silence.
      await expect(call('export_video', { format: 'mp4', scale: 0.25 })).rejects.toThrow(/NO_AUDIO_ENCODER.*AAC.*(WebM|webm).*allowSilent=true/)
      // Knowingly silent: allowed, and the result says so.
      const silent = (await call('export_video', { format: 'mp4', scale: 0.25, allowSilent: true })).json
      expect(silent.audio).toBeNull()
      expect(silent.silent).toBe(true)
      expect(silent.warning).toMatch(/NO audio/)
      expect((await probe(silent.path)).audioCodec).toBeNull()
    }
  } finally {
    await client.close()
  }
})
