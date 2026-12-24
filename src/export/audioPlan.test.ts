import { describe, expect, it } from 'vitest'
import { addAssetToProject } from '../core/commands/assets'
import { createProject } from '../core/factory'
import type { Project } from '../core/schema/project'
import { AudioEncoderUnavailableError, NO_AUDIO_ENCODER, planSoundtrack, soundtrackCodec, wantsSoundtrack } from './audioPlan'

const silentProject = (): Project => createProject('audio plan')

const withSong = (p: Project): Project =>
  addAssetToProject(p, { id: 'song', kind: 'audio', name: 'song.mp3', mime: 'audio/mpeg', width: 0, height: 0, duration: 30 })

/** A screen recording with a sound track, assigned to the first device. */
const withRecordingAudio = (p: Project): Project =>
  addAssetToProject(p, { id: 'rec', kind: 'video', name: 'rec.mp4', mime: 'video/mp4', width: 1080, height: 2400, duration: 5, hasAudio: true }, { assign: true })

const plan = (p: Project, o: Partial<Parameters<typeof planSoundtrack>[1]>) =>
  planSoundtrack(p, { format: 'mp4', includeAudio: true, allowSilent: false, canEncode: true, ...o })

describe('soundtrack plan', () => {
  it('MP4 carries AAC, WebM carries Opus, PNG has no sound', () => {
    expect(soundtrackCodec('mp4')).toBe('aac')
    expect(soundtrackCodec('webm')).toBe('opus')
    expect(soundtrackCodec('png')).toBeNull()
  })

  it('has nothing to hear without a song or recording audio, so a missing encoder is irrelevant', () => {
    const p = silentProject()
    expect(wantsSoundtrack(p, true)).toBe(false)
    expect(plan(p, { canEncode: false })).toEqual({ kind: 'none' })
  })

  it('a song is always wanted; recording audio only when asked for', () => {
    expect(wantsSoundtrack(withSong(silentProject()), false)).toBe(true)
    const rec = withRecordingAudio(silentProject())
    expect(wantsSoundtrack(rec, true)).toBe(true)
    expect(wantsSoundtrack(rec, false)).toBe(false)
  })

  it('encodes when the browser can', () => {
    expect(plan(withSong(silentProject()), {})).toEqual({ kind: 'encode', codec: 'aac' })
    expect(plan(withSong(silentProject()), { format: 'webm' })).toEqual({ kind: 'encode', codec: 'opus' })
  })

  it('refuses to write a silent MP4 the caller did not ask for', () => {
    const run = () => plan(withSong(silentProject()), { canEncode: false })
    expect(run).toThrow(AudioEncoderUnavailableError)
    expect(run).toThrow(new RegExp(`^${NO_AUDIO_ENCODER}: .*AAC.*WebM.*allowSilent=true`))
  })

  it('refuses for recording audio too', () => {
    expect(() => plan(withRecordingAudio(silentProject()), { canEncode: false })).toThrow(NO_AUDIO_ENCODER)
  })

  it('exports silently only when the caller accepted it, and says so', () => {
    expect(plan(withSong(silentProject()), { canEncode: false, allowSilent: true })).toEqual({ kind: 'silent', codec: 'aac' })
  })

  it('never blocks PNG', () => {
    expect(plan(withSong(silentProject()), { format: 'png', canEncode: false })).toEqual({ kind: 'none' })
  })
})
