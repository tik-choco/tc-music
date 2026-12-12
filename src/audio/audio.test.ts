import { describe, expect, it } from 'vitest'
import { mp3Filename } from './download'
import { assertMixLength, normalizePeak } from './engine'
import { encodeMp3, pcm16 } from './mp3'
import { scheduleMix } from './schedule'
import { audioMime, sniffAudio } from './sniff'
import { dragClip, splitClip } from '../ui/clip-edit'
import type { Clip, Project } from '../store/types'

const tone: Clip = { id: 'clip-a', assetId: 'asset-a', trackId: 'track-a', start: 1, offset: 0.5, duration: 3, gain: 0.5 }
const project: Project = {
  id: 'project-a', name: 'Dummy mix', updatedAt: 10,
  tracks: [
    { id: 'track-a', name: 'A', gain: 0.8, muted: false, solo: false },
    { id: 'track-b', name: 'B', gain: 1.5, muted: false, solo: false },
  ],
  clips: [tone, { id: 'clip-b', assetId: 'asset-b', trackId: 'track-b', start: 2, offset: 0, duration: 4, gain: 1 }],
}

describe('scheduling', () => {
  it('preserves overlaps, trims, offsets and both gains', () => {
    expect(scheduleMix(project)).toEqual([
      { assetId: 'asset-a', when: 1, offset: 0.5, duration: 3, gain: 0.4 },
      { assetId: 'asset-b', when: 2, offset: 0, duration: 4, gain: 1.5 },
    ])
    expect(scheduleMix(project, 3)).toEqual([
      { assetId: 'asset-a', when: 0, offset: 2.5, duration: 1, gain: 0.4 },
      { assetId: 'asset-b', when: 0, offset: 1, duration: 3, gain: 1.5 },
    ])
    expect(scheduleMix(project, 4).map(clip => clip.assetId)).toEqual(['asset-b'])
    expect(scheduleMix(project, 6)).toEqual([])
  })

  it('honors mute, solo, and silent gains', () => {
    const altered = structuredClone(project)
    altered.tracks[1].muted = true
    expect(scheduleMix(altered).map(clip => clip.assetId)).toEqual(['asset-a'])
    altered.tracks[1].solo = true
    expect(scheduleMix(altered)).toEqual([])
    altered.tracks[1].muted = false
    expect(scheduleMix(altered).map(clip => clip.assetId)).toEqual(['asset-b'])
    altered.clips[1].gain = 0
    expect(scheduleMix(altered)).toEqual([])
  })

  it('edits clip positions and trim non-destructively', () => {
    const moved = dragClip(tone, 'move', 0.29, 5, true, 'track-b')
    expect(moved).toMatchObject({ trackId: 'track-b', start: 1.25, offset: 0.5, duration: 3 })
    expect(dragClip(moved, 'trimStart', -10, 5, false, 'track-a'))
      .toMatchObject({ trackId: 'track-b', start: 0.75, offset: 0, duration: 3.5 })
    expect(dragClip(moved, 'trimEnd', 15, 5, false, 'track-a').duration).toBe(4.5)
    const split = splitClip(tone, 2)
    expect(split?.[0]).toMatchObject({ start: 1, offset: 0.5, duration: 1 })
    expect(split?.[1]).toMatchObject({ start: 2, offset: 1.5, duration: 2 })
    expect(splitClip(tone, 4)).toBeNull()
    expect(tone).toMatchObject({ start: 1, offset: 0.5, duration: 3 })
  })

  it('limits 15-minute renders and scales both channels by one gain', () => {
    expect(() => assertMixLength(900)).not.toThrow()
    expect(() => assertMixLength(900.01)).toThrow(/15 minutes/)
    const left = new Float32Array([-4, 2, 0])
    const right = new Float32Array([1, -2, 0.5])
    normalizePeak([left, right])
    expect(left[0]).toBeCloseTo(-0.98)
    expect(left[1]).toBeCloseTo(0.49)
    expect(right[0]).toBeCloseTo(0.245)
    expect(right[2]).toBeCloseTo(0.1225)
  })
})

describe('encoded audio', () => {
  const encode = (input: string) => new TextEncoder().encode(input)
  it('recognizes supported signatures and rejects non-audio responses', () => {
    expect(sniffAudio(encode('ID3\u0004'))).toBe('audio/mpeg')
    expect(sniffAudio(new Uint8Array([0xff, 0xfb, 0xb0, 0]))).toBe('audio/mpeg')
    expect(sniffAudio(encode('RIFFxxxxWAVEfmt '))).toBe('audio/wav')
    expect(sniffAudio(encode('OggS'))).toBe('audio/ogg')
    expect(sniffAudio(encode('fLaC'))).toBe('audio/flac')
    expect(sniffAudio(encode('\u0000\u0000\u0000 ftypM4A '))).toBe('audio/mp4')
    expect(sniffAudio(encode('RIFFxxxxWEBP'))).toBeNull()
    expect(sniffAudio(new Uint8Array([0xff, 0xf1, 0x50, 0x40]))).toBeNull()
    expect(sniffAudio(encode('{"error":"dummy"}'))).toBeNull()
    expect(audioMime(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), 'video/webm')).toBe('audio/webm')
  })

  it('encodes synthesized stereo PCM as complete 44.1 kHz 192 kbps MP3 frames', () => {
    const left = Float32Array.from({ length: 13337 }, (_, i) => 0.3 * Math.sin(i * 2 * Math.PI * 440 / 44100))
    const right = Float32Array.from(left, sample => -sample * 0.5)
    const progress: number[] = []
    const output = encodeMp3(left, right, value => progress.push(value))
    expect(sniffAudio(output)).toBe('audio/mpeg')
    let frames = 0
    let offset = 0
    while (offset < output.length) {
      expect(output[offset]).toBe(0xff)
      expect(output[offset + 1] & 0xfe).toBe(0xfa)
      expect(output[offset + 2] >> 4).toBe(11)
      expect(output[offset + 2] & 0x0c).toBe(0)
      expect(output[offset + 3] >> 6).not.toBe(3)
      offset += Math.floor(144 * 192000 / 44100) + ((output[offset + 2] >> 1) & 1)
      frames++
    }
    expect(offset).toBe(output.length)
    expect(frames).toBeGreaterThan(10)
    expect(progress.at(-1)).toBe(1)
  })

  it('clamps full scale to the asymmetric PCM16 bounds', () => {
    expect([-2, -1, -0.5, 0, 0.5, 1, 2, NaN].map(pcm16)).toEqual(
      [-32768, -32768, -16384, 0, 16384, 32767, 32767, 0])
  })

  it('produces a single usable filename with a lowercase MP3 suffix', () => {
    expect(mp3Filename('  ./dummy:mix?.MP3  ')).toBe('_dummy_mix_.mp3')
    expect(mp3Filename('...')).toBe('TC Music.mp3')
    expect(mp3Filename('CON')).toBe('_CON.mp3')
    expect(mp3Filename('試作曲')).toBe('試作曲.mp3')
    expect(Array.from(mp3Filename('音'.repeat(120))).length).toBe(84)
  })
})
