import { DEFAULT_MAX_PART_BYTES } from '@tik-choco/mistvault'
import type { VaultAdapter } from '@tik-choco/mistvault'
import { assetId } from '../store/asset-id'
import { applyState, hasAudio, loadState, readAudio, restoreAudio } from '../store/database'
import { mergeState } from '../store/state'
import { ASSET_ID } from '../store/types'
import type { MusicState } from '../store/types'
import { parseState, VAULT_SCHEMA } from './schema'

interface AdapterOptions {
  flush(): Promise<void>
  refresh(): Promise<void>
  subscribe(listener: () => void): () => void
}

export function createMusicAdapter(db: IDBDatabase, options: AdapterOptions): VaultAdapter<MusicState> {
  const baselines = new WeakMap<MusicState, MusicState>()
  return {
    app: 'tc-music',
    schema: VAULT_SCHEMA,
    async snapshot() {
      await options.flush()
      return loadState(db)
    },
    parse: parseState,
    merge(local, remote) {
      const merged = mergeState(local, remote)
      baselines.set(merged, local)
      return merged
    },
    async apply(next) {
      const baseline = baselines.get(next)
      if (!baseline) throw new Error('Vault apply requires a merged snapshot')
      await options.flush()
      await applyState(db, baseline, next)
      await options.refresh()
    },
    subscribe: options.subscribe,
    parts: {
      maxBytes: DEFAULT_MAX_PART_BYTES,
      list: state => state.assets.map(({ id, size }) => ({ id, size })),
      read: id => readAudio(db, id),
      has: id => hasAudio(db, id),
      async write(id, bytes) {
        if (!ASSET_ID.test(id) || bytes.byteLength === 0 || bytes.byteLength > DEFAULT_MAX_PART_BYTES) {
          throw new Error('Invalid audio part')
        }
        const copy = new Uint8Array(bytes)
        if (await assetId(copy) !== id) throw new Error('Audio part hash mismatch')
        if (await restoreAudio(db, id, copy)) await options.refresh()
      },
    },
  }
}
