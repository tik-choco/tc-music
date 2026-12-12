import { createMistVaultTransport, createVault } from '@tik-choco/mistvault'
import { createSharedMistaiNode, currentNodeId, ensureNode } from '@tik-choco/mistseed'
import type { EditorStore } from '../store/editor'
import { createMusicAdapter } from './adapter'

async function storageAdd(name: string, bytes: Uint8Array): Promise<string> {
  const { storage_add } = await import('@tik-choco/mistlib-web')
  await ensureNode()
  return storage_add(name, bytes)
}

async function storageGet(cid: string): Promise<Uint8Array> {
  const { storage_get } = await import('@tik-choco/mistlib-web')
  await ensureNode()
  return storage_get(cid)
}

export function openVault(editor: EditorStore) {
  return createVault({
    adapter: createMusicAdapter(editor.db, {
      flush: editor.flush, refresh: editor.refresh, subscribe: editor.subscribeDirty,
    }),
    transport: () => createMistVaultTransport({
      createNode: () => createSharedMistaiNode(currentNodeId()), storageAdd, storageGet,
    }),
  })
}
