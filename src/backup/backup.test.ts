import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backupFilename } from '../audio/download'
import { assetId } from '../store/asset-id'
import {
  addRestored, deleteAsset, deleteProject, loadEditorData, loadState, openMusicDatabase, putAsset, putProjects, readAudio,
} from '../store/database'
import { EditorStore } from '../store/editor'
import type { Asset, Project } from '../store/types'
import { createBackup, openBackup } from './file'

// Arbitrary bytes, not audio: the backup never decodes its sources.
const bytes = new Uint8Array(3000).map((_, index) => index * 7)
const otherBytes = new Uint8Array([9, 8, 7])
const id = await assetId(bytes)
const otherId = await assetId(otherBytes)
const asset = (assetId: string, size: number, name: string): Asset => ({
  id: assetId, name, kind: 'file', mime: 'audio/wav', size, duration: 2, createdAt: 1, updatedAt: 2,
})
const used = asset(id, bytes.length, 'Dummy used')
const unused = asset(otherId, otherBytes.length, 'Dummy unused')
const project: Project = {
  id: 'dummy-project', name: 'Dummy silent', updatedAt: 5,
  tracks: [{ id: 'dummy-track', name: 'Dummy track', gain: 0.5, muted: true, solo: false }],
  clips: [{ id: 'dummy-clip', assetId: id, trackId: 'dummy-track', start: 1, offset: 0.25, duration: 1, gain: 0.75 }],
}
const suffix = (copy: number) => ` (restored${copy > 1 ? ' ' + copy : ''})`
const databases: IDBDatabase[] = []

async function device(filled = false): Promise<EditorStore> {
  const db = await openMusicDatabase(new IDBFactory())
  databases.push(db)
  if (filled) {
    await putAsset(db, used, bytes)
    await putAsset(db, unused, otherBytes)
    await putProjects(db, [project])
  }
  const editor = new EditorStore(db)
  await editor.refresh()
  return editor
}

async function edited(blob: Blob, change: (bytes: Uint8Array<ArrayBuffer>) => void): Promise<Blob> {
  const copy = new Uint8Array(await blob.arrayBuffer())
  change(copy)
  return new Blob([copy])
}

/** A file whose checksum is right but whose contents were tampered with. */
async function forged(change: (header: Record<string, any>) => void): Promise<Blob> {
  const { blob } = await createBackup([project], [used], async () => bytes)
  const raw = new Uint8Array(await blob.arrayBuffer())
  const end = 56 + new DataView(raw.buffer).getUint32(20)
  const content = JSON.parse(new TextDecoder().decode(raw.subarray(56, end)))
  change(content)
  const header = new TextEncoder().encode(JSON.stringify(content))
  const prefix = raw.slice(0, 56)
  new DataView(prefix.buffer).setUint32(20, header.length)
  prefix.set(new Uint8Array(await crypto.subtle.digest('SHA-256', header)), 24)
  return new Blob([prefix, header, raw.slice(end)])
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const db of databases.splice(0)) db.close()
})

describe('saving', () => {
  it('saves one project with only the audio it uses, or the whole library', async () => {
    const editor = await device(true)
    const one = await openBackup((await editor.backup(project.id)).blob)
    expect(one.projects).toEqual([project])
    expect(one.assets).toEqual([used])
    expect(one.audio.map(part => part.id)).toEqual([id])
    const all = await openBackup((await editor.backup(undefined)).blob)
    expect(all.assets.map(item => item.id).sort()).toEqual([id, otherId].sort())
    expect(all.audio).toHaveLength(2)
  })

  it('leaves out fields that are not part of a project', async () => {
    const leaky = { ...project, apiKey: 'dummy-secret', tracks: [{ ...project.tracks[0], roomId: 'dummy-secret' }] }
    const { blob } = await createBackup([leaky], [{ ...used, token: 'dummy-secret' } as Asset], async () => bytes)
    const text = new TextDecoder().decode(await blob.arrayBuffer())
    expect(text).toContain('Dummy silent')
    expect(text).not.toContain('dummy-secret')
  })

  it('names audio that is absent or damaged instead of saving it silently', async () => {
    const result = await createBackup([project], [used, unused],
      async wanted => wanted === id ? null : new Uint8Array([9, 8, 6]))
    expect(result.missing.sort()).toEqual(['Dummy unused', 'Dummy used'])
    expect((await openBackup(result.blob)).audio).toEqual([])
  })

  it('includes edits that could not be stored yet', async () => {
    const editor = await device(true)
    editor.edit(project.id, current => ({ ...current, name: 'Dummy unsaved' }))
    const { blob } = await editor.backup(project.id)
    expect((await openBackup(blob)).projects[0].name).toBe('Dummy unsaved')
    await editor.flush()
  })

  it('makes a safe dated file name that fits file systems', () => {
    const date = new Date(2026, 0, 2)
    expect(backupFilename('a/b:c', date)).toBe('a_b_c 2026-01-02.tcmusic')
    expect(new TextEncoder().encode(backupFilename('音'.repeat(160), date)).length).toBeLessThan(255)
  })
})

describe('restoring', () => {
  it('brings the project and its audio to an empty device', async () => {
    const { blob } = await (await device(true)).backup(project.id)
    const target = await device()
    const result = await target.restore(blob, suffix)
    expect(result).toMatchObject({ unchanged: [], missing: 0 })
    const view = target.getView()
    expect(view.project).toMatchObject({ name: project.name, tracks: project.tracks, clips: project.clips })
    expect(view.project?.id).not.toBe(project.id)
    expect(await readAudio(target.db, id)).toEqual(bytes)
  })

  it('never changes existing projects, and restoring the same file twice adds nothing', async () => {
    const editor = await device(true)
    const { blob } = await editor.backup(undefined)
    expect((await editor.restore(blob, suffix)).unchanged).toEqual([project])
    editor.edit(project.id, current => ({ ...current, clips: [] }))
    await editor.flush()
    const before = editor.getView().projects[0]
    expect((await editor.restore(blob, suffix)).added.map(item => item.name)).toEqual(['Dummy silent (restored)'])
    expect((await editor.restore(blob, suffix)).added).toEqual([])
    const { projects, assets } = await loadState(editor.db)
    expect(projects).toHaveLength(2)
    expect(projects).toContainEqual(before)
    expect(assets).toHaveLength(2)
  })

  it('brings back a deleted project and its audio despite deletion records', async () => {
    const editor = await device(true)
    const { blob } = await editor.backup(project.id)
    await deleteProject(editor.db, project.id)
    await deleteAsset(editor.db, id)
    await editor.restore(blob, suffix)
    const { state, available } = await loadEditorData(editor.db)
    expect(state.projects[0].clips).toEqual(project.clips)
    expect(state.assets.find(item => item.id === id)!.updatedAt).toBeGreaterThan(state.tombstones.assets[id])
    expect(available.has(id)).toBe(true)
  })

  it('repairs missing audio but keeps the local record', async () => {
    const blob = await forged(content => { content.assets[0].name = 'Dummy other name' })
    const editor = await device(true)
    editor.db.transaction('audio', 'readwrite').objectStore('audio').delete(id)
    await editor.restore(blob, suffix)
    expect((await loadState(editor.db)).assets).toContainEqual(used)
    expect(await readAudio(editor.db, id)).toEqual(bytes)
  })

  it('reports audio that the file does not contain', async () => {
    const { blob } = await createBackup([project], [used], async () => null)
    expect((await (await device()).restore(blob, suffix)).missing).toBe(1)
  })

  it('rejects foreign, newer, damaged, truncated, extended, and tampered files without changes', async () => {
    const { blob } = await (await device(true)).backup(undefined)
    const cases: [Blob, string][] = [
      [new Blob([]), 'format'],
      [new Blob(['ID3 dummy']), 'format'],
      [await edited(blob, raw => { raw[19] = 2 }), 'version'],
      [await edited(blob, raw => { raw[20] = 0xff }), 'damaged'],
      [await edited(blob, raw => { raw[80] ^= 1 }), 'damaged'],
      [await edited(blob, raw => { raw[raw.length - 1] ^= 1 }), 'damaged'],
      [blob.slice(0, 40), 'damaged'],
      [blob.slice(0, blob.size - 1), 'damaged'],
      [new Blob([blob, 'x']), 'damaged'],
      [await forged(content => { content.apiKey = 'dummy' }), 'damaged'],
      [await forged(content => { content.projects[0].tracks = [] }), 'damaged'],
      [await forged(content => { content.projects[0].clips[0].duration = 1e9 }), 'damaged'],
      [await forged(content => { content.audio.push(content.audio[0]) }), 'damaged'],
      [await forged(content => { content.audio = [otherId] }), 'damaged'],
      [await forged(content => { content.audio = null }), 'damaged'],
    ]
    const target = await device()
    for (const [file, reason] of cases) await expect(target.restore(file, suffix)).rejects.toMatchObject({ reason })
    expect(await loadEditorData(target.db)).toEqual({
      state: { assets: [], projects: [], tombstones: { assets: {}, projects: {} } }, available: new Set(),
    })
  })

  it('removes staged audio when the device is out of space or the project limit is reached', async () => {
    const { blob } = await (await device(true)).backup(undefined)
    const target = await device()
    const put = IDBObjectStore.prototype.put
    let writes = 0
    const full = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name === 'audio' && ++writes === 2) throw new DOMException('Dummy quota', 'QuotaExceededError')
      return put.apply(this, args)
    })
    await expect(target.restore(blob, suffix)).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(writes).toBe(2)
    full.mockRestore()
    expect((await loadEditorData(target.db)).available.size).toBe(0)

    await putProjects(target.db, Array.from({ length: 256 }, (_, index) => ({ ...project, id: `dummy-${index}`, name: `${index}` })))
    await expect(target.restore(blob, suffix)).rejects.toMatchObject({ reason: 'count' })
    const { state, available } = await loadEditorData(target.db)
    expect(state.projects).toHaveLength(256)
    expect(state.assets).toEqual([])
    expect(available.size).toBe(0)
  })

  it('stops without changes when cancelled', async () => {
    const { blob } = await (await device(true)).backup(undefined)
    const target = await device()
    await expect(target.restore(blob, suffix, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect((await loadEditorData(target.db)).available.size).toBe(0)
  })

  it('refuses to add records whose audio was removed meanwhile', async () => {
    const { db } = await device()
    await expect(addRestored(db, [project], [used], [id], suffix)).rejects.toThrow(/removed/)
    expect((await loadState(db)).projects).toEqual([])
  })
})
