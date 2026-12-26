// The shared identity record of every TC app on this origin. It holds the private key, so it stays in mistlib's
// key-value store, which is local to this device, and out of storage_add and storage_get, which work with peers.
// Same keys and format as nodeStorageBackend of mistseed 0.4.3 and later, which can replace this file.
import { ensureNode, parseStoredDidIdentity, SHARED_IDENTITY_CID_KEY } from '@tik-choco/mistseed'

const KV_KEY = 'tc-shared-did-identity-v1'
const KV_POINTER = `kv:${KV_KEY}`

const parse = (bytes: Uint8Array | undefined) => bytes && parseStoredDidIdentity(new TextDecoder().decode(bytes))
const readPointer = () => localStorage.getItem(SHARED_IDENTITY_CID_KEY)?.trim()

async function openKv() {
  await ensureNode()
  const { storage_kv_get, storage_kv_set } = await import('@tik-choco/mistlib-web')
  return {
    get: async () => await storage_kv_get(KV_KEY) ?? undefined,
    set: (bytes: Uint8Array) => storage_kv_set(KV_KEY, bytes),
  }
}

/** Stores the record on this device only, and returns its pointer. */
export async function storeSharedRecord(bytes: Uint8Array): Promise<string> {
  await (await openKv()).set(bytes)
  return KV_POINTER
}

/**
 * Undefined only when there is no record. Throws when there is one that cannot be read, so that nobody replaces it.
 * A record that an earlier version kept under a CID is moved here, and its blocks are deleted.
 */
export async function readSharedRecord(): Promise<Uint8Array | undefined> {
  const kv = await openKv()
  const pointer = readPointer()
  const kept = await kv.get()
  if (kept && !parse(kept)) throw new Error('The shared identity record is damaged')
  if (!pointer || pointer === KV_POINTER) {
    if (kept) localStorage.setItem(SHARED_IDENTITY_CID_KEY, KV_POINTER)
    else if (pointer) throw new Error('The shared identity record is missing')
    return kept
  }

  const blocks = await openBlocks(pointer).catch(() => undefined)
  const old = parse(blocks?.content) && blocks
  // A moved record wins: an app that cannot read it yet may have published a DID of its own.
  const record = kept ?? old?.content
  if (!record) throw new Error('The shared identity record is not on this device')
  try {
    if (!kept) await kv.set(record)
    // Delete the blocks only when the copy can be read back and the pointer leads to it.
    if (parse(await kv.get())?.privateKeyPkcs8 === parse(record)?.privateKeyPkcs8 && readPointer() === pointer) {
      localStorage.setItem(SHARED_IDENTITY_CID_KEY, KV_POINTER)
      await old?.remove()
    }
  } catch {
    // The record itself was read. A move that failed is retried on the next start.
  }
  return record
}

/** A small file (one chunk) in mistlib's block store, read from this device only. */
async function openBlocks(cid: string) {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('mistlib-blocks')
  const read = async (name: string) => new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer())
  // The manifest lists its chunks as CIDv1 of raw bytes.
  const chunks = new TextDecoder('latin1').decode(await read(cid)).match(/bafkrei[a-z2-7]{52}/g)
  if (chunks?.length !== 1) return undefined
  const chunk = chunks[0]
  return {
    content: await read(chunk),
    // The chunk first: without it the manifest gives nothing away.
    remove: async () => { for (const name of [chunk, cid]) await dir.removeEntry(name) },
  }
}
