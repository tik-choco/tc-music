// @vitest-environment happy-dom

import type { RoomConsumers } from '@tik-choco/mistai'
import { createVault } from '@tik-choco/mistvault'
import { IDBFactory } from 'fake-indexeddb'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import type { DiscoveryView } from '../ai/discovery'
import { openMusicDatabase, putProjects } from '../store/database'
import { EditorStore } from '../store/editor'
import { createMusicAdapter } from '../vault/adapter'
import { App } from './App'

it('renders a restored project and names audio that is blocking export', async () => {
  const db = await openMusicDatabase(new IDBFactory())
  const editor = new EditorStore(db)
  const fakeId = 'f:' + 'a'.repeat(64)
  const adapter = createMusicAdapter(db, {
    flush: editor.flush, refresh: editor.refresh, subscribe: editor.subscribeDirty,
  })
  await putProjects(db, [{
    id: 'dummy-project', name: 'Dummy restored project', updatedAt: 10,
    tracks: [{ id: 'dummy-track', name: 'Dummy track', gain: 1, muted: false, solo: false }],
    clips: [{ id: 'dummy-clip', assetId: fakeId, trackId: 'dummy-track', start: 0, offset: 0, duration: 2, gain: 1 }],
  }])
  const local = await adapter.snapshot()
  await adapter.apply(adapter.merge(local, {
    ...local,
    assets: [{
      id: fakeId, name: 'Dummy missing audio', size: 12, mime: 'audio/flac', kind: 'generated',
      duration: 2, createdAt: 1, updatedAt: 2,
    }],
  }))

  const vault = createVault({ adapter, transport: () => { throw new Error('Unexpected network activity') } })
  const view: DiscoveryView = { configured: false, searching: false, models: [], failures: [] }
  const discovery = {
    getView: () => view,
    subscribe: (next: (view: DiscoveryView) => void) => { next(view); return () => {} },
    retry() {},
    dispose() {},
  }
  const root = document.createElement('div')
  document.body.append(root)
  const select = <T extends Element,>(id: string) => root.querySelector<T>(`[data-testid="${id}"]`)!
  try {
    await act(async () => render(<App editor={editor} vault={vault} discovery={discovery} initialLocale="en"
      identity={Promise.resolve({ status: 'error' })} rooms={{} as RoomConsumers} initialPendingCode={null} />, root))
    expect(root.textContent).toContain('Dummy restored project')
    expect(select('clip').textContent).toContain('Audio restoring / unavailable')
    expect(select('library-item').textContent).toContain('Dummy missing audio')
    expect(select<HTMLButtonElement>('play').disabled).toBe(true)
    expect(select<HTMLButtonElement>('export-mp3').disabled).toBe(true)
    expect(root.querySelector('#transport-reason')?.textContent).toBe('Cannot export. Missing audio: Dummy missing audio')
    expect(select<HTMLButtonElement>('generate').disabled).toBe(true)

    await act(async () => select<HTMLButtonElement>('settings').click())
    const settings = root.querySelector('.tc-settings')
    expect(settings?.textContent).toContain('You can still edit audio')
    expect(settings?.querySelector('[role="tablist"]')).toBeNull()
    expect(settings?.querySelector('mistvault-panel')).toBeTruthy()
  } finally {
    await act(async () => render(null, root))
    vault.dispose()
    root.remove()
    db.close()
  }
})
