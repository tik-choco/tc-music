import { ensureSharedDidIdentity, getStoredDidIdentity, SHARED_IDENTITY_CID_KEY } from '@tik-choco/mistseed'
import { readSharedRecord, storeSharedRecord } from './shared-record'

export type IdentityState =
  | { status: 'loading' | 'error' }
  | { status: 'ready' | 'local'; did: string }

const app = 'tc-music'

async function resolve(): Promise<IdentityState> {
  try {
    const record = await readSharedRecord()
    const backend = { store: storeSharedRecord, retrieve: async () => record }
    return { status: 'ready', did: (await ensureSharedDidIdentity({ app, backend })).did }
  } catch {
    // Never create a DID here: the shared one may still exist.
    const own = getStoredDidIdentity({ app })
    return own ? { status: 'local', did: own.did } : { status: 'error' }
  }
}

export async function loadIdentity(): Promise<IdentityState> {
  try {
    return navigator.locks
      ? await navigator.locks.request(SHARED_IDENTITY_CID_KEY, resolve)
      : await resolve()
  } catch {
    return { status: 'error' }
  }
}
