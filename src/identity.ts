import { ensureSharedDidIdentity, nodeStorageBackend, SHARED_IDENTITY_CID_KEY } from '@tik-choco/mistseed'

export type IdentityState =
  | { status: 'loading' | 'error' }
  | { status: 'ready' | 'local'; did: string }

export async function loadIdentity(): Promise<IdentityState> {
  try {
    const backend = await nodeStorageBackend()
    const read = async () => (await ensureSharedDidIdentity({ app: 'tc-music', backend })).did
    const did = navigator.locks
      ? await navigator.locks.request(SHARED_IDENTITY_CID_KEY, read)
      : await read()
    return { status: backend ? 'ready' : 'local', did }
  } catch {
    return { status: 'error' }
  }
}
