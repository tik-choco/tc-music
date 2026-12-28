import { mergeState, orderedState, revision } from './state'
import type { Asset, MusicState, Project, Tombstones } from './types'
import { MAX_ASSETS, MAX_NAME_LENGTH, MAX_PROJECTS } from './types'

const STORES = ['assets', 'audio', 'projects', 'tombstones'] as const
type Store = typeof STORES[number]
type RecordStore = Exclude<Store, 'audio' | 'tombstones'>
interface Deletion { id: string; kind: RecordStore; at: number }

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result)
    operation.onerror = () => reject(operation.error)
  })
}

export function openMusicDatabase(factory = indexedDB, name = 'tc-music'): Promise<IDBDatabase> {
  const opening = factory.open(name, 1)
  opening.onupgradeneeded = () => {
    const db = opening.result
    db.createObjectStore('assets', { keyPath: 'id' })
    db.createObjectStore('projects', { keyPath: 'id' })
    db.createObjectStore('audio')
    db.createObjectStore('tombstones')
  }
  return request(opening).then(db => {
    db.onversionchange = () => db.close()
    return db
  })
}

async function transaction<T>(
  db: IDBDatabase, stores: Store[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(stores, mode)
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('Database transaction aborted'))
  })
  try {
    const [result] = await Promise.all([work(tx), done])
    return result
  } catch (error) {
    try { tx.abort() } catch { /* Already settled. */ }
    await done.catch(() => {})
    throw error
  }
}

function tombKey(kind: RecordStore, id: string): string {
  return kind + ':' + id
}

async function readState(tx: IDBTransaction): Promise<MusicState> {
  const [assets, projects, deletions] = await Promise.all([
    request<Asset[]>(tx.objectStore('assets').getAll()),
    request<Project[]>(tx.objectStore('projects').getAll()),
    request<Deletion[]>(tx.objectStore('tombstones').getAll()),
  ])
  const tombstones: Tombstones = { assets: {}, projects: {} }
  for (const { kind, id, at } of deletions) tombstones[kind][id] = at
  return orderedState({ assets, projects, tombstones })
}

export function loadState(db: IDBDatabase): Promise<MusicState> {
  return transaction(db, ['assets', 'projects', 'tombstones'], 'readonly', readState)
}

export function loadEditorData(db: IDBDatabase): Promise<{ state: MusicState; available: Set<string> }> {
  return transaction(db, [...STORES], 'readonly', async tx => {
    const [state, keys] = await Promise.all([readState(tx), request(tx.objectStore('audio').getAllKeys())])
    return { state, available: new Set(keys.map(String)) }
  })
}

export async function readAudio(db: IDBDatabase, id: string): Promise<Uint8Array<ArrayBuffer> | null> {
  return transaction(db, ['audio'], 'readonly', async tx => {
    const buffer = await request<ArrayBuffer | undefined>(tx.objectStore('audio').get(id))
    return buffer ? new Uint8Array(buffer) : null
  })
}

export function hasAudio(db: IDBDatabase, id: string): Promise<boolean> {
  return transaction(db, ['audio'], 'readonly', async tx =>
    (await request(tx.objectStore('audio').getKey(id))) !== undefined)
}

function encodedBuffer(bytes: Uint8Array<ArrayBuffer>): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer
}

export function restoreAudio(db: IDBDatabase, id: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  return transaction(db, ['assets', 'audio'], 'readwrite', async tx => {
    const asset = await request<Asset | undefined>(tx.objectStore('assets').get(id))
    if (!asset) return false
    if (asset.size !== bytes.byteLength) throw new Error('Audio length does not match its metadata')
    tx.objectStore('audio').put(encodedBuffer(bytes), id)
    return true
  })
}

export function putAsset(db: IDBDatabase, asset: Asset, bytes: Uint8Array<ArrayBuffer>): Promise<Asset> {
  return transaction(db, ['assets', 'audio', 'tombstones'], 'readwrite', async tx => {
    const assets = tx.objectStore('assets')
    const [current, deletion, count] = await Promise.all([
      request<Asset | undefined>(assets.get(asset.id)),
      request<Deletion | undefined>(tx.objectStore('tombstones').get(tombKey('assets', asset.id))),
      request(assets.count()),
    ])
    if (!current && count >= MAX_ASSETS) throw new Error('Asset library limit')
    const chosen = current
      ? { ...current, size: asset.size, duration: asset.duration }
      : { ...asset, updatedAt: Math.max(asset.updatedAt, (deletion?.at ?? 0) + 1) }
    if (revision(current) !== revision(chosen)) {
      chosen.updatedAt = Math.max(chosen.updatedAt, (current?.updatedAt ?? 0) + 1)
      assets.put(chosen)
    }
    tx.objectStore('audio').put(encodedBuffer(bytes), asset.id)
    return chosen
  })
}

/**
 * Stores audio ahead of its record. It stays invisible until addRestored commits the record.
 * Returns whether the audio is new here.
 */
export function stageAudio(db: IDBDatabase, id: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  return transaction(db, ['audio'], 'readwrite', async tx => {
    const audio = tx.objectStore('audio')
    const existed = await request(audio.getKey(id)) !== undefined
    // The id is the hash of the audio, so writing over it can only repair a damaged copy.
    audio.put(encodedBuffer(bytes), id)
    return !existed
  })
}

export function discardStagedAudio(db: IDBDatabase, ids: readonly string[]): Promise<void> {
  return transaction(db, ['assets', 'audio'], 'readwrite', async tx => {
    for (const id of ids) {
      if (await request(tx.objectStore('assets').getKey(id)) === undefined) tx.objectStore('audio').delete(id)
    }
  })
}

export class RestoreLimit extends Error {}

/**
 * Adds restored records in one transaction and never changes existing ones. Projects always get a
 * new id: reusing the old one could override a newer copy, here or in the vault. A project that is
 * already here unchanged is left out.
 */
export function addRestored(
  db: IDBDatabase, projects: readonly Project[], assets: readonly Asset[], audio: readonly string[],
  copySuffix: (copy: number) => string,
): Promise<{ added: Project[]; unchanged: Project[] }> {
  return transaction(db, [...STORES], 'readwrite', async tx => {
    const state = await readState(tx)
    const now = Date.now()
    const known = new Set(state.assets.map(asset => asset.id))
    const newAssets = assets.filter(asset => !known.has(asset.id))
    if (state.assets.length + newAssets.length > MAX_ASSETS) throw new RestoreLimit()
    for (const id of audio) {
      if (await request(tx.objectStore('audio').getKey(id)) === undefined) throw new Error('Restored audio was removed')
    }
    for (const asset of newAssets) {
      tx.objectStore('assets').put({
        ...asset, createdAt: Math.min(asset.createdAt, now),
        updatedAt: Math.max(now, (state.tombstones.assets[asset.id] ?? 0) + 1),
      })
    }
    const content = (project: Project) => revision([project.tracks, project.clips])
    const existing = [...state.projects]
    const added: Project[] = []
    const unchanged: Project[] = []
    for (const project of projects) {
      let name = project.name
      let same: Project | undefined
      for (let copy = 1; ; copy++) {
        const named = existing.filter(item => item.name === name)
        same = named.find(item => content(item) === content(project))
        if (same || !named.length) break
        const suffix = copySuffix(copy)
        name = project.name.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix
      }
      if (same) {
        unchanged.push(same)
        continue
      }
      if (existing.length >= MAX_PROJECTS) throw new RestoreLimit()
      const restored = { ...project, id: crypto.randomUUID(), name, updatedAt: now }
      existing.push(restored)
      added.push(restored)
      tx.objectStore('projects').put(restored)
    }
    return { added, unchanged }
  })
}

export function putProjects(db: IDBDatabase, projects: readonly Project[]): Promise<void> {
  return transaction(db, ['projects', 'tombstones'], 'readwrite', async tx => {
    const store = tx.objectStore('projects')
    const keys = new Set(await request(store.getAllKeys()))
    for (const project of projects) {
      const deletion = await request<Deletion | undefined>(tx.objectStore('tombstones').get(tombKey('projects', project.id)))
      if (deletion && deletion.at >= project.updatedAt) continue
      if (!keys.has(project.id) && keys.size >= MAX_PROJECTS) throw new Error('Project limit')
      keys.add(project.id)
      const current = await request<Project | undefined>(store.get(project.id))
      if (!current || current.updatedAt < project.updatedAt ||
        (current.updatedAt === project.updatedAt && revision(current)! < revision(project)!)) {
        store.put(project)
      }
    }
  })
}

function putDeletion(tx: IDBTransaction, kind: RecordStore, id: string, at: number): void {
  tx.objectStore('tombstones').put({ kind, id, at } satisfies Deletion, tombKey(kind, id))
}

export function deleteProject(db: IDBDatabase, id: string): Promise<void> {
  return transaction(db, ['projects', 'tombstones'], 'readwrite', async tx => {
    const store = tx.objectStore('projects')
    const current = await request<Project | undefined>(store.get(id))
    if (!current) return
    putDeletion(tx, 'projects', id, Math.max(Date.now(), current.updatedAt + 1))
    store.delete(id)
  })
}

export function deleteAsset(db: IDBDatabase, id: string): Promise<void> {
  return transaction(db, [...STORES], 'readwrite', async tx => {
    const [current, projects] = await Promise.all([
      request<Asset | undefined>(tx.objectStore('assets').get(id)),
      request<Project[]>(tx.objectStore('projects').getAll()),
    ])
    if (!current) return
    const now = Math.max(Date.now(), current.updatedAt + 1)
    putDeletion(tx, 'assets', id, now)
    tx.objectStore('assets').delete(id)
    tx.objectStore('audio').delete(id)
    for (const project of projects) {
      const clips = project.clips.filter(clip => clip.assetId !== id)
      if (clips.length !== project.clips.length) {
        tx.objectStore('projects').put({ ...project, clips, updatedAt: Math.max(now, project.updatedAt + 1) })
      }
    }
  })
}

export function applyState(db: IDBDatabase, baseline: MusicState, proposed: MusicState): Promise<void> {
  const next = mergeState(baseline, proposed)
  return transaction(db, [...STORES], 'readwrite', async tx => {
    const current = await readState(tx)
    for (const kind of ['assets', 'projects'] as const) {
      const before = new Map<string, Asset | Project>(baseline[kind].map(record => [record.id, record]))
      const after = new Map<string, Asset | Project>(next[kind].map(record => [record.id, record]))
      const stored = new Map<string, Asset | Project>(current[kind].map(record => [record.id, record]))
      const ids = new Set([...after.keys(), ...Object.keys(next.tombstones[kind])])
      for (const id of ids) {
        const oldTomb = baseline.tombstones[kind][id]
        const newTomb = next.tombstones[kind][id]
        const oldRevision = revision(before.get(id))
        const newRevision = revision(after.get(id))
        if (oldTomb === newTomb && oldRevision === newRevision) continue
        if (oldTomb !== current.tombstones[kind][id] || oldRevision !== revision(stored.get(id))) continue
        if (newTomb !== undefined && (oldTomb === undefined || newTomb > oldTomb)) putDeletion(tx, kind, id, newTomb)
        const record = after.get(id)
        if (record && newRevision !== oldRevision) tx.objectStore(kind).put(record)
        if (!record && newTomb !== undefined) {
          tx.objectStore(kind).delete(id)
          if (kind === 'assets') tx.objectStore('audio').delete(id)
        }
      }
    }
  })
}
