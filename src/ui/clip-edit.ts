import { MAX_MIX_SECONDS, MIN_CLIP_SECONDS } from '../store/types'
import type { Clip } from '../store/types'
import { clamp } from './format'

export type ClipGesture = 'move' | 'trimStart' | 'trimEnd'

export function dragClip(
  clip: Clip, mode: ClipGesture, delta: number, assetDuration: number, snap: boolean, trackId: string,
): Clip {
  const grid = (seconds: number) => snap ? Math.round(seconds * 4) / 4 : seconds
  if (mode === 'move') {
    return { ...clip, trackId, start: clamp(grid(clip.start + delta), 0, MAX_MIX_SECONDS - clip.duration) }
  }
  const min = Math.min(MIN_CLIP_SECONDS, clip.duration)
  if (mode === 'trimStart') {
    const change = clamp(grid(clip.start + delta) - clip.start, -Math.min(clip.start, clip.offset), clip.duration - min)
    return { ...clip, start: clip.start + change, offset: clip.offset + change, duration: clip.duration - change }
  }
  const duration = clamp(grid(clip.start + clip.duration + delta) - clip.start, min,
    Math.min(assetDuration - clip.offset, MAX_MIX_SECONDS - clip.start))
  return { ...clip, duration }
}

export function splitClip(clip: Clip, playhead: number): [Clip, Clip] | null {
  const first = playhead - clip.start
  if (first < MIN_CLIP_SECONDS || clip.duration - first < MIN_CLIP_SECONDS) return null
  return [
    { ...clip, duration: first },
    { ...clip, id: crypto.randomUUID(), start: playhead, offset: clip.offset + first, duration: clip.duration - first },
  ]
}
