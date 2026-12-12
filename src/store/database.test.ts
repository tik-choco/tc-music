import { IDBFactory } from 'fake-indexeddb'
import { expect, it } from 'vitest'
import { assetId } from './asset-id'
import {
  deleteAsset, deleteProject, hasAudio, loadEditorData, loadState, openMusicDatabase, putAsset, putProjects, readAudio,
} from './database'
import { EditorStore } from './editor'
import type { Asset, Project } from './types'

it('persists projects, content-addressed original audio, and tombstones across reopen', async () => {
  const factory = new IDBFactory()
  const raw = new Uint8Array([1, 4, 9, 16])
  const id = await assetId(raw)
  expect(id).toMatch(/^f:[a-f0-9]{64}$/)
  expect(await assetId(raw.slice())).toBe(id)
  expect(await assetId(new Uint8Array([1, 4, 9, 25]))).not.toBe(id)
  const db = await openMusicDatabase(factory)
  const asset: Asset = {
    id, name: 'Dummy audio', kind: 'file', size: raw.byteLength, mime: 'audio/wav',
    duration: 2, createdAt: 10, updatedAt: 10,
  }
  const project: Project = {
    id: 'dummy-project', name: 'Dummy project', updatedAt: 11,
    tracks: [{ id: 'dummy-track', name: 'Dummy track', gain: 0.7, muted: false, solo: true }],
    clips: [{ id: 'dummy-clip', assetId: id, trackId: 'dummy-track', start: 2, offset: 0.25, duration: 1, gain: 0.5 }],
  }
  await putAsset(db, asset, raw)
  await putProjects(db, [project])
  db.close()

  const reloaded = await openMusicDatabase(factory)
  expect(reloaded.version).toBe(1)
  expect(await loadEditorData(reloaded)).toEqual({
    state: { assets: [asset], projects: [project], tombstones: { assets: {}, projects: {} } },
    available: new Set([id]),
  })
  expect(await readAudio(reloaded, id)).toEqual(raw)
  await deleteAsset(reloaded, id)
  expect(await hasAudio(reloaded, id)).toBe(false)
  expect(await readAudio(reloaded, id)).toBeNull()
  const afterAsset = await loadState(reloaded)
  expect(afterAsset.projects[0].clips).toEqual([])
  expect(afterAsset.tombstones.assets[id]).toBeGreaterThan(asset.updatedAt)
  await deleteProject(reloaded, project.id)
  await putProjects(reloaded, [project])
  const final = await loadState(reloaded)
  expect(final.projects).toEqual([])
  expect(final.tombstones.projects[project.id]).toBeGreaterThan(project.updatedAt)
  reloaded.close()
})

it('debounces edits and flushes project history to IndexedDB', async () => {
  const db = await openMusicDatabase(new IDBFactory())
  const editor = new EditorStore(db)
  editor.create('Dummy project')
  const id = editor.getView().project!.id
  await editor.flush()
  editor.edit(id, project => ({ ...project, name: 'Dummy rename' }))
  expect(editor.getView()).toMatchObject({ save: 'saving', canUndo: true })
  expect((await loadState(db)).projects[0].name).toBe('Dummy project')
  editor.undo()
  expect(editor.getView().project?.name).toBe('Dummy project')
  editor.undo(true)
  await editor.flush()
  expect(editor.getView()).toMatchObject({ save: 'saved', canUndo: true, canRedo: false })
  expect((await loadState(db)).projects[0].name).toBe('Dummy rename')
  db.close()
})
