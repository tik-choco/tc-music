import type { Asset, MusicState, Project } from './types'

function byId<T extends { id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function orderedState(state: MusicState): MusicState {
  return {
    assets: [...state.assets].sort(byId).map(({ id, name, kind, mime, size, duration, createdAt, updatedAt, prompt, model }) => ({
      id, name, kind, mime, size, duration, createdAt, updatedAt,
      ...(prompt === undefined ? {} : { prompt }), ...(model === undefined ? {} : { model }),
    })),
    projects: [...state.projects].sort(byId).map(({ id, name, updatedAt, tracks, clips }) => ({
      id, name, updatedAt,
      tracks: tracks.map(({ id, name, gain, muted, solo }) => ({ id, name, gain, muted, solo })),
      clips: clips.map(({ id, assetId, trackId, start, offset, duration, gain }) =>
        ({ id, assetId, trackId, start, offset, duration, gain })),
    })),
    tombstones: {
      assets: sortedTombs(state.tombstones.assets),
      projects: sortedTombs(state.tombstones.projects),
    },
  }
}

function sortedTombs(tombstones: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(tombstones).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}

export function mergeTombs(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const merged = new Map(Object.entries(a))
  for (const [id, time] of Object.entries(b)) {
    merged.set(id, Math.max(merged.get(id) ?? 0, time))
  }
  return Object.fromEntries(merged)
}

// Canonical key order makes equal-timestamp records comparable across writers.
export function revision(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
}

function mergeRecords<T extends Asset | Project>(a: readonly T[], b: readonly T[], tombs: Record<string, number>): T[] {
  const result = new Map<string, T>()
  for (const item of [...a, ...b]) {
    if (Object.hasOwn(tombs, item.id) && tombs[item.id] >= item.updatedAt) continue
    const previous = result.get(item.id)
    if (!previous || item.updatedAt > previous.updatedAt ||
      (item.updatedAt === previous.updatedAt && revision(item)! > revision(previous)!)) {
      result.set(item.id, item)
    }
  }
  return [...result.values()]
}

export function mergeState(a: MusicState, b: MusicState): MusicState {
  const assets = mergeTombs(a.tombstones.assets, b.tombstones.assets)
  const projects = mergeTombs(a.tombstones.projects, b.tombstones.projects)
  return orderedState({
    assets: mergeRecords(a.assets, b.assets, assets),
    projects: mergeRecords(a.projects, b.projects, projects),
    tombstones: { assets, projects },
  })
}
