// @vitest-environment happy-dom
import { createDidIdentity, SHARED_IDENTITY_CID_KEY } from '@tik-choco/mistseed'
import { beforeEach, expect, it, vi } from 'vitest'
import { loadIdentity } from './identity'

const RECORD = 'tc-shared-did-identity-v1'
const POINTER = `kv:${RECORD}`
const MIRROR = 'tc-music-did-identity-v1'
const CID = `bafyrei${'a'.repeat(52)}`
const CHUNK = `bafkrei${'b'.repeat(52)}`
const fake = vi.hoisted(() => ({
  kv: new Map<string, Uint8Array>(),
  blocks: new Map<string, Uint8Array>(),
  node: true, readable: true, writable: true,
}))

vi.mock('@tik-choco/mistlib-web', () => ({
  storage_kv_get: async (key: string) => {
    if (!fake.readable) throw new Error('unreadable')
    return fake.kv.get(key)
  },
  storage_kv_set: async (key: string, bytes: Uint8Array) => {
    if (!fake.writable) throw new Error('unwritable')
    fake.kv.set(key, bytes)
  },
  // The record must stay out of these.
  storage_add: () => { throw new Error('storage_add') },
  storage_get: () => { throw new Error('storage_get') },
}))
vi.mock('@tik-choco/mistseed', async original => ({
  ...await original<typeof import('@tik-choco/mistseed')>(),
  ensureNode: async () => { if (!fake.node) throw new Error('no node') },
}))

const encode = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))
const pointer = () => localStorage.getItem(SHARED_IDENTITY_CID_KEY)
const setPointer = (value: string) => localStorage.setItem(SHARED_IDENTITY_CID_KEY, value)

async function oldRecord() {
  const identity = await createDidIdentity()
  fake.blocks.set(CID, encode(`manifest ${CHUNK}`))
  fake.blocks.set(CHUNK, encode(identity))
  setPointer(CID)
  return identity
}

beforeEach(() => {
  localStorage.clear()
  fake.kv.clear()
  fake.blocks.clear()
  fake.node = fake.readable = fake.writable = true
  const dir = {
    getDirectoryHandle: async () => dir,
    getFileHandle: async (name: string) => {
      const bytes = fake.blocks.get(name)
      if (!bytes) throw new Error('NotFoundError')
      return { getFile: async () => ({ arrayBuffer: async () => bytes.slice().buffer }) }
    },
    removeEntry: async (name: string) => { fake.blocks.delete(name) },
  }
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => dir } })
})

it('creates one DID and keeps it', async () => {
  const first = await loadIdentity()
  expect(first.status).toBe('ready')
  expect(pointer()).toBe(POINTER)
  expect(await loadIdentity()).toEqual(first)
})

it('moves an old record and deletes its blocks', async () => {
  const { did } = await oldRecord()
  expect(await loadIdentity()).toEqual({ status: 'ready', did })
  expect(pointer()).toBe(POINTER)
  expect(fake.kv.size).toBe(1)
  expect(fake.blocks.size).toBe(0)
})

it('keeps an old record that it could not move, and tries again', async () => {
  const { did } = await oldRecord()
  fake.writable = false
  expect(await loadIdentity()).toEqual({ status: 'ready', did })
  expect(pointer()).toBe(CID)
  expect(fake.blocks.size).toBe(2)
  fake.writable = true
  expect(await loadIdentity()).toEqual({ status: 'ready', did })
  expect(pointer()).toBe(POINTER)
  expect(fake.blocks.size).toBe(0)
})

it('prefers the moved record to one that an older app stored later', async () => {
  const shared = await createDidIdentity()
  fake.kv.set(RECORD, encode(shared))
  await oldRecord()
  expect(await loadIdentity()).toEqual({ status: 'ready', did: shared.did })
  expect(pointer()).toBe(POINTER)
  expect(fake.blocks.size).toBe(0)
})

it('follows the shared record when its DID changes', async () => {
  const first = await loadIdentity()
  const next = await createDidIdentity()
  fake.kv.set(RECORD, encode(next))
  expect(await loadIdentity()).toEqual({ status: 'ready', did: next.did })
  expect(localStorage.getItem(MIRROR)).toContain(next.did)
  expect(localStorage.getItem(MIRROR)).not.toContain('did' in first && first.did)
})

it('finds a record without its pointer', async () => {
  const shared = await createDidIdentity()
  fake.kv.set(RECORD, encode(shared))
  expect(await loadIdentity()).toEqual({ status: 'ready', did: shared.did })
  expect(pointer()).toBe(POINTER)
})

const unreadable: [string, () => void][] = [
  ['the node cannot start', () => { fake.node = false }],
  ['the entry cannot be read', () => { fake.readable = false }],
  ['the entry is damaged', () => { fake.kv.set(RECORD, encode('{')) }],
  ['the entry is missing', () => { fake.kv.clear() }],
  ['the old blocks are missing', () => { fake.kv.clear(); setPointer(CID) }],
]
it.each(unreadable)('neither creates nor replaces a DID when %s', async (_, damage) => {
  fake.kv.set(RECORD, encode(await createDidIdentity()))
  setPointer(POINTER)
  damage()
  const before = [pointer(), new Map(fake.kv)]
  expect(await loadIdentity()).toEqual({ status: 'error' })
  expect(localStorage.getItem(MIRROR)).toBeNull()

  const own = await createDidIdentity()
  localStorage.setItem(MIRROR, JSON.stringify(own))
  expect(await loadIdentity()).toEqual({ status: 'local', did: own.did })
  expect([pointer(), fake.kv]).toEqual(before)
})
