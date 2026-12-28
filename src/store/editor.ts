import { assetId } from './asset-id'
import {
  addRestored, deleteAsset, deleteProject, discardStagedAudio, loadEditorData, putAsset, putProjects, readAudio,
  RestoreLimit, stageAudio,
} from './database'
import { readPreference, writePreference } from './preferences'
import { revision } from './state'
import {
  endTime, MAX_ASSETS, MAX_CLIPS, MAX_DOWNLOAD_BYTES, MAX_MIX_SECONDS, MAX_NAME_LENGTH,
  MAX_PROJECTS, MAX_TRACKS, newProject, newTrack,
} from './types'
import type { Asset, AssetKind, Clip, Project } from './types'
import { AudioCache, decodeAudio } from '../audio/cache'
import { createBackup, openBackup, readBackupAudio, usedAssets } from '../backup/file'

export interface Placement {
  projectId: string
  trackId?: string
  start?: number
  emptyTrack?: boolean
}

interface History {
  undo: Project[]
  redo: Project[]
}

interface EditorView {
  projects: Project[]
  project: Project | undefined
  assets: Asset[]
  available: ReadonlySet<string>
  save: 'saved' | 'saving' | 'error'
  canUndo: boolean
  canRedo: boolean
}

export class EditorLimit extends Error {
  readonly reason: 'length' | 'count' | 'bytes'

  constructor(reason: EditorLimit['reason']) {
    super(reason)
    this.reason = reason
  }
}

export class EditorStore {
  readonly db: IDBDatabase
  readonly audio: AudioCache
  private projects = new Map<string, Project>()
  private assets: Asset[] = []
  private available = new Set<string>()
  private currentId = readPreference('project') ?? ''
  private readonly pending = new Map<string, Project>()
  private readonly writes = new Set<Promise<void>>()
  private readonly history = new Map<string, History>()
  private readonly listeners = new Set<(view: EditorView) => void>()
  private readonly dirtyListeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private save: EditorView['save'] = 'saved'
  private localVersion = 0

  constructor(db: IDBDatabase) {
    this.db = db
    this.audio = new AudioCache(id => readAudio(db, id))
  }

  getView = (): EditorView => {
    const projects = [...this.projects.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    const project = this.projects.get(this.currentId)
    const history = project && this.history.get(project.id)
    return {
      projects, project, assets: this.assets, available: this.available, save: this.save,
      canUndo: Boolean(history?.undo.length), canRedo: Boolean(history?.redo.length),
    }
  }

  subscribe = (listener: (view: EditorView) => void): (() => void) => {
    this.listeners.add(listener)
    listener(this.getView())
    return () => { this.listeners.delete(listener) }
  }

  subscribeDirty = (listener: () => void): (() => void) => {
    this.dirtyListeners.add(listener)
    return () => { this.dirtyListeners.delete(listener) }
  }

  private emit(): void {
    const view = this.getView()
    for (const listener of this.listeners) listener(view)
  }

  private dirty(): void {
    this.localVersion++
    for (const listener of this.dirtyListeners) listener()
  }

  refresh = async (): Promise<void> => {
    let baseline: number
    let data: Awaited<ReturnType<typeof loadEditorData>>
    do {
      baseline = this.localVersion
      data = await loadEditorData(this.db)
    } while (baseline !== this.localVersion)
    const projects = new Map(data.state.projects.map(project => [project.id, project]))
    for (const [id, project] of this.pending) projects.set(id, project)
    for (const [id, previous] of this.projects) {
      if (revision(previous) !== revision(projects.get(id))) this.history.delete(id)
    }
    for (const id of this.available) {
      if (!data.available.has(id)) this.audio.forget(id)
    }
    this.projects = projects
    this.assets = data.state.assets.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    this.available = data.available
    if (!this.projects.has(this.currentId)) {
      this.currentId = this.getView().projects[0]?.id ?? ''
      writePreference('project', this.currentId)
    }
    this.emit()
  }

  private queue(project: Project): void {
    this.projects.set(project.id, project)
    this.pending.set(project.id, project)
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush().catch(() => {}) }, 250)
    this.save = 'saving'
    this.dirty()
    this.emit()
  }

  flush = async (): Promise<void> => {
    clearTimeout(this.timer)
    while (this.pending.size) {
      const batch = [...this.pending.values()]
      this.pending.clear()
      const write = putProjects(this.db, batch)
      this.writes.add(write)
      try {
        await write
      } catch (error) {
        for (const project of batch) {
          if (!this.pending.has(project.id)) this.pending.set(project.id, project)
        }
        this.save = 'error'
        this.emit()
        throw error
      } finally {
        this.writes.delete(write)
      }
    }
    await Promise.all(this.writes)
    if (this.pending.size === 0 && this.writes.size === 0 && this.save !== 'saved') {
      this.save = 'saved'
      this.emit()
    }
  }

  switchTo(id: string): void {
    if (!this.projects.has(id)) return
    this.currentId = id
    writePreference('project', id)
    this.emit()
  }

  create(name: string): void {
    if (this.projects.size >= MAX_PROJECTS) throw new EditorLimit('count')
    const project = newProject(name)
    this.currentId = project.id
    writePreference('project', project.id)
    this.queue(project)
  }

  async removeProject(id: string): Promise<void> {
    await this.flush()
    await deleteProject(this.db, id)
    this.dirty()
    await this.refresh()
  }

  /** Saves one project with its audio, or everything on this device. Works even when edits cannot be stored. */
  backup(id: string | undefined, signal?: AbortSignal): Promise<{ blob: Blob; missing: string[] }> {
    const projects = id === undefined ? [...this.projects.values()] : [...this.projects.values()].filter(item => item.id === id)
    const assets = id === undefined ? this.assets : usedAssets(projects, this.assets)
    return createBackup(projects, assets, assetId => readAudio(this.db, assetId), signal)
  }

  /** Adds the contents of a backup. Nothing changes unless the whole file is valid and fits. */
  async restore(file: Blob, copySuffix: (copy: number) => string, signal?: AbortSignal) {
    const backup = await openBackup(file)
    for (const part of backup.audio) {
      signal?.throwIfAborted()
      await readBackupAudio(part)
    }
    await this.flush()
    const staged: string[] = []
    let result: Awaited<ReturnType<typeof addRestored>>
    try {
      for (const part of backup.audio) {
        signal?.throwIfAborted()
        if (await stageAudio(this.db, part.id, await readBackupAudio(part))) staged.push(part.id)
      }
      signal?.throwIfAborted()
      result = await addRestored(this.db, backup.projects, backup.assets, backup.audio.map(part => part.id), copySuffix)
    } catch (error) {
      await discardStagedAudio(this.db, staged).catch(() => {})
      throw error instanceof RestoreLimit ? new EditorLimit('count') : error
    }
    this.dirty()
    await this.refresh()
    if (result.added.length) this.switchTo(result.added[0].id)
    const wanted = new Set([
      ...backup.assets.map(asset => asset.id),
      ...backup.projects.flatMap(project => project.clips.map(clip => clip.assetId)),
    ])
    return { ...result, missing: [...wanted].filter(id => !this.available.has(id)).length }
  }

  private historyFor(id: string): History {
    let history = this.history.get(id)
    if (!history) {
      history = { undo: [], redo: [] }
      this.history.set(id, history)
    }
    return history
  }

  edit(id: string, update: (project: Project) => Project): void {
    const previous = this.projects.get(id)
    if (!previous) return
    const next = update(previous)
    if (next === previous || revision(previous) === revision(next)) return
    if (next.tracks.length > MAX_TRACKS || next.clips.length > MAX_CLIPS) throw new EditorLimit('count')
    const history = this.historyFor(id)
    history.undo.push(previous)
    if (history.undo.length > 50) history.undo.shift()
    history.redo.length = 0
    this.queue({ ...next, updatedAt: Math.max(Date.now(), previous.updatedAt + 1) })
  }

  undo(redo = false): void {
    const project = this.projects.get(this.currentId)
    if (!project) return
    const history = this.historyFor(project.id)
    const old = (redo ? history.redo : history.undo).pop()
    if (!old) return
    const other = redo ? history.undo : history.redo
    other.push(project)
    this.queue({ ...old, updatedAt: Math.max(Date.now(), project.updatedAt + 1) })
  }

  async addAsset(
    bytes: Uint8Array<ArrayBuffer>,
    details: { name: string; mime: string; kind: AssetKind; prompt?: string; model?: string },
    signal?: AbortSignal,
  ): Promise<Asset> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new EditorLimit('bytes')
    const [buffer, id] = await Promise.all([decodeAudio(bytes), assetId(bytes)])
    signal?.throwIfAborted()
    if (!this.assets.some(asset => asset.id === id) && this.assets.length >= MAX_ASSETS) throw new EditorLimit('count')
    const now = Date.now()
    const asset = await putAsset(this.db, {
      ...details, id, name: details.name.slice(0, MAX_NAME_LENGTH), duration: buffer.duration,
      size: bytes.byteLength, createdAt: now, updatedAt: now,
    }, bytes)
    this.audio.remember(id, buffer)
    this.dirty()
    await this.refresh()
    return asset
  }

  placeAsset(asset: Asset, placement: Placement, trackName = asset.name): void {
    this.edit(placement.projectId, project => {
      let track = project.tracks.find(item => item.id === placement.trackId)
      if (!track && placement.emptyTrack) {
        const used = new Set(project.clips.map(clip => clip.trackId))
        track = project.tracks.find(item => !used.has(item.id))
      }
      const created = !track
      track ??= newTrack(trackName)
      const start = placement.start ?? endTime(project.clips)
      const duration = Math.min(asset.duration, Math.max(0, MAX_MIX_SECONDS - start))
      if (duration <= 0) throw new EditorLimit('length')
      const clip: Clip = { id: crypto.randomUUID(), assetId: asset.id, trackId: track.id, start, offset: 0, duration, gain: 1 }
      return { ...project, tracks: created ? [...project.tracks, track] : project.tracks, clips: [...project.clips, clip] }
    })
  }

  async removeAsset(id: string): Promise<void> {
    await this.flush()
    await deleteAsset(this.db, id)
    this.dirty()
    await this.refresh()
    this.history.clear()
    this.emit()
  }
}
