/**
 * Pure decisions about the soundtrack of an export, kept apart from the encoder so they can be
 * unit-tested and shared by the editor dialog, the headless renderer and the MCP error.
 * No DOM, no mediabunny.
 */
import type { Project } from '../core/schema/project'

export type AudioFormat = 'mp4' | 'webm' | 'png'
export type SoundtrackCodec = 'aac' | 'opus'

/** Stable prefix: the headless page can only fail with a string, and the server matches on it. */
export const NO_AUDIO_ENCODER = 'NO_AUDIO_ENCODER'

/** MP4 carries AAC (what players and platforms expect); WebM carries Opus. PNG has no sound. */
export function soundtrackCodec(format: AudioFormat): SoundtrackCodec | null {
  return format === 'mp4' ? 'aac' : format === 'webm' ? 'opus' : null
}

/**
 * Whether the export has anything to hear: a song, or screen-recording audio on a device
 * (only when the user asked for it). Mirrors what `mixdown` mixes, without decoding anything.
 */
export function wantsSoundtrack(project: Project, includeRecordingAudio: boolean): boolean {
  if (project.music) return true
  if (!includeRecordingAudio) return false
  return project.nodes.some((n) => n.type === 'device' && !!n.screen.assetId && !!project.assets[n.screen.assetId]?.hasAudio)
}

export class AudioEncoderUnavailableError extends Error {
  readonly format: AudioFormat
  readonly codec: SoundtrackCodec
  constructor(format: AudioFormat, codec: SoundtrackCodec) {
    super(audioEncoderMessage(format, codec))
    this.name = 'AudioEncoderUnavailableError'
    this.format = format
    this.codec = codec
  }
}

export function audioEncoderMessage(format: AudioFormat, codec: SoundtrackCodec): string {
  const name = format.toUpperCase()
  const alt = format === 'mp4' ? ' Export WebM instead (Opus audio is supported here), or use Chrome on Windows/macOS, Edge or Safari for an MP4 with sound.' : ''
  return (
    `${NO_AUDIO_ENCODER}: this browser cannot encode ${codec.toUpperCase()} audio, so the ${name} would have no sound.${alt} ` +
    'To export without the soundtrack on purpose, set allowSilent=true (the editor has a checkbox for it).'
  )
}

export type SoundtrackPlan =
  | { kind: 'none' } // nothing to hear: no song, no recording audio
  | { kind: 'encode'; codec: SoundtrackCodec }
  | { kind: 'silent'; codec: SoundtrackCodec } // wanted, not encodable, and the caller accepted a silent file

/**
 * Decides what to do with the audio. The one forbidden outcome is a silent file the caller did
 * not ask for: that throws instead of exporting.
 */
export function planSoundtrack(
  project: Project,
  opts: { format: AudioFormat; includeAudio: boolean; allowSilent: boolean; canEncode: boolean },
): SoundtrackPlan {
  const codec = soundtrackCodec(opts.format)
  if (!codec || !wantsSoundtrack(project, opts.includeAudio)) return { kind: 'none' }
  if (opts.canEncode) return { kind: 'encode', codec }
  if (opts.allowSilent) return { kind: 'silent', codec }
  throw new AudioEncoderUnavailableError(opts.format, codec)
}
