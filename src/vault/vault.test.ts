import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_MAX_PART_BYTES } from '@tik-choco/mistvault'
import { assetId } from '../store/asset-id'
import { loadState, openMusicDatabase, putAsset, putProjects } from '../store/database'
import { mergeState } from '../store/state'
import type { Asset, MusicState, Project } from '../store/types'
import { createMusicAdapter } from './adapter'
import { parseState, VAULT_SCHEMA } from './schema'

const bytes = new Uint8Array([12, 10, 9])
const audioId = await assetId(bytes)
const asset: Asset = {
  id: audioId, name: 'Dummy audio', kind: 'recording', mime: 'audio/webm', size: bytes.length,
  duration: 2, createdAt: 1, updatedAt: 2,
}
const project: Project = {
  id: 'dummy-a', name: 'Dummy mix', updatedAt: 2,
  tracks: [{ id: 'dummy-track', name: 'Dummy track', gain: 1, muted: false, solo: false }],
  clips: [{ id: 'dummy-clip', assetId: audioId, trackId: 'dummy-track', start: 0, offset: 0, duration: 2, gain: 1 }],
}
const state = (projects: Project[] = [project], assets: Asset[] = [asset]): MusicState =>
  ({ projects, assets, tombstones: { assets: {}, projects: {} } })

describe('vault parsing and merge', () => {
  it('accepts music state, including projects that refer to pending audio', () => {
    const sample = state([project], [])
    expect(parseState(JSON.parse(JSON.stringify(sample)), VAULT_SCHEMA, 100)).toEqual(sample)
  })

  it('rejects malformed, hostile, out-of-bounds, and future-valued input', () => {
    const cases: unknown[] = [
      null,
      { ...state(), apiKey: 'dummy-key' },
      state([{ ...project, id: '__proto__' }]),
      state([{ ...project, name: 'x'.repeat(161) }]),
      state([{ ...project, updatedAt: 99_000_000 }]),
      state([{ ...project, tracks: [{ ...project.tracks[0], gain: Infinity }] }]),
      state([{ ...project, tracks: [] }]),
      state([{ ...project, clips: [{ ...project.clips[0], duration: -1 }] }]),
      state(Array.from({ length: 257 }, (_, i) => ({ ...project, id: `dummy-${i}` }))),
      state([project], [{ ...asset, id: 'f:bad' }]),
      state([project], [{ ...asset, mime: 'text/html' }]),
      state([project], [{ ...asset, size: 32 * 1024 * 1024 + 1 }]),
      state([project], [asset, asset]),
      JSON.parse('{"assets":[],"projects":[],"tombstones":{"assets":{},"projects":{"__proto__":2}}}'),
    ]
    for (const value of cases) expect(() => parseState(value, VAULT_SCHEMA, 100)).toThrow(/Invalid TC Music/)
    expect(() => parseState(state(), 'dummy-schema')).toThrow()
  })

  it('is commutative and idempotent, with a stable JSON tie-break', () => {
    const old = state([project, { ...project, id: 'dummy-zero' }])
    const remote = state([{ ...project, name: 'Z Dummy tie' }, { ...project, id: 'dummy-b', updatedAt: 3 }])
    const merged = mergeState(old, remote)
    expect(merged).toEqual(mergeState(remote, old))
    expect(mergeState(merged, merged)).toEqual(merged)
    expect(mergeState(merged, old)).toEqual(merged)
    expect(merged.projects.map(p => p.id)).toEqual(['dummy-a', 'dummy-b', 'dummy-zero'])
    expect(merged.projects[0].name).toBe('Z Dummy tie')
  })

  it('honors tombstones on equal timestamps and preserves newer revisions', () => {
    const deleted = { assets: [], projects: [], tombstones: { assets: { [audioId]: 2 }, projects: { [project.id]: 4 } } }
    expect(mergeState(state(), deleted)).toEqual(deleted)
    expect(mergeState(deleted, state())).toEqual(deleted)
    const newer = state([{ ...project, updatedAt: 5 }], [{ ...asset, updatedAt: 3 }])
    const merged = mergeState(deleted, newer)
    expect(merged.assets).toEqual(newer.assets)
    expect(merged.projects).toEqual(newer.projects)
    expect(merged.tombstones).toEqual(deleted.tombstones)
  })
})

describe('vault restore against IndexedDB', () => {
  it('compares the exact baseline revisions and skips an intervening local edit', async () => {
    const db = await openMusicDatabase(new IDBFactory())
    await putProjects(db, [project])
    const refresh = vi.fn(async () => {})
    const adapter = createMusicAdapter(db, { flush: async () => {}, refresh, subscribe: () => () => {} })
    const before = await adapter.snapshot()
    const incoming = state([
      { ...project, name: 'Dummy remote edit', updatedAt: 5 },
      { ...project, id: 'dummy-b', name: 'Dummy remote project' },
    ])
    const next = adapter.merge(before, incoming)
    await adapter.snapshot()
    const edited = { ...project, name: 'Dummy concurrent local edit', updatedAt: 3 }
    await putProjects(db, [edited])
    await adapter.apply(next)
    const applied = await loadState(db)
    expect(applied.projects).toEqual([edited, incoming.projects[1]])
    expect(applied.assets).toEqual([asset])
    expect(await adapter.parts?.has(audioId)).toBe(false)
    expect(refresh).toHaveBeenCalledOnce()
    db.close()
  })

  it('preserves a concurrent local asset revision and applies unrelated tombstones', async () => {
    const db = await openMusicDatabase(new IDBFactory())
    await putProjects(db, [project])
    const adapter = createMusicAdapter(db, { flush: async () => {}, refresh: async () => {}, subscribe: () => () => {} })
    const before = await adapter.snapshot()
    const deleted = { assets: [], projects: [], tombstones: { assets: { [audioId]: 10 }, projects: { [project.id]: 10 } } }
    const merged = adapter.merge(before, deleted)
    await putAsset(db, asset, bytes)
    await adapter.apply(merged)
    const after = await loadState(db)
    expect(after.assets).toEqual([asset])
    expect(after.tombstones.assets).toEqual({})
    expect(after.projects).toEqual([])
    expect(after.tombstones.projects).toEqual({ [project.id]: 10 })
    expect(await adapter.parts?.read(audioId)).toEqual(bytes)
    db.close()
  })

  it('lists actual attachment sizes, verifies hashes, and refreshes on receipt', async () => {
    const db = await openMusicDatabase(new IDBFactory())
    const refresh = vi.fn(async () => {})
    const adapter = createMusicAdapter(db, { flush: async () => {}, refresh, subscribe: () => () => {} })
    const merged = adapter.merge(await adapter.snapshot(), state())
    await adapter.apply(merged)
    const parts = adapter.parts!
    expect(parts.maxBytes).toBe(DEFAULT_MAX_PART_BYTES)
    expect(parts.list(merged)).toEqual([{ id: audioId, size: bytes.length }])
    await expect(parts.write(audioId, new Uint8Array([0, 0, 0]))).rejects.toThrow(/hash/i)
    expect(await parts.read(audioId)).toBeNull()
    await parts.write(audioId, bytes)
    expect(await parts.has(audioId)).toBe(true)
    expect(await parts.read(audioId)).toEqual(bytes)
    expect(refresh).toHaveBeenCalledTimes(2)
    db.close()
  })
})
