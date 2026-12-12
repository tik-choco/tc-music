import type { Project } from '../store/types'

export interface ScheduledClip {
  assetId: string
  when: number
  offset: number
  duration: number
  gain: number
}

export function scheduleMix(project: Project, from = 0): ScheduledClip[] {
  const tracks = new Map(project.tracks.map(track => [track.id, track]))
  const hasSolo = project.tracks.some(track => track.solo)
  const schedule: ScheduledClip[] = []
  for (const clip of project.clips) {
    const track = tracks.get(clip.trackId)
    if (!track || track.muted || (hasSolo && !track.solo)) continue
    const trim = Math.max(0, from - clip.start)
    const duration = clip.duration - trim
    const gain = track.gain * clip.gain
    if (duration <= 0 || gain <= 0) continue
    schedule.push({
      assetId: clip.assetId,
      when: Math.max(0, clip.start - from),
      offset: clip.offset + trim,
      duration,
      gain,
    })
  }
  return schedule
}
