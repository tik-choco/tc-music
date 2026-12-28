import { assetId } from '../store/asset-id'
import { orderedState } from '../store/state'
import type { Asset, Project } from '../store/types'
import { parseState } from '../vault/schema'

// Layout: magic (16) | version u32 | header length u32 | SHA-256 of header (32) | header JSON | audio…
// Audio stays outside the JSON so that saving and restoring hold one source in memory at a time.
const MAGIC = 'TC-MUSIC-PROJECT'
const VERSION = 1
const PREFIX_BYTES = 56
const MAX_HEADER_BYTES = 64 * 1024 * 1024
export const BACKUP_EXTENSION = '.tcmusic'

export class BackupError extends Error {
  readonly reason: 'format' | 'version' | 'damaged'

  constructor(reason: BackupError['reason'], options?: ErrorOptions) {
    super(reason, options)
    this.reason = reason
  }
}

export interface Backup {
  projects: Project[]
  assets: Asset[]
  /** Audio in the file. A source that was unavailable when saving has metadata only. */
  audio: { id: string; bytes: Blob }[]
}

type Bytes = Uint8Array<ArrayBuffer>

export function usedAssets(projects: readonly Project[], assets: readonly Asset[]): Asset[] {
  const used = new Set(projects.flatMap(project => project.clips.map(clip => clip.assetId)))
  return assets.filter(asset => used.has(asset.id))
}

function content(projects: readonly Project[], assets: readonly Asset[]) {
  // orderedState copies known fields only, so nothing else stored with a record can leak into the file.
  const state = orderedState({ projects: [...projects], assets: [...assets], tombstones: { assets: {}, projects: {} } })
  return { projects: state.projects, assets: state.assets }
}

function parseContent(value: { projects: unknown; assets: unknown }) {
  // The clock may differ between devices. Restoring assigns new times, so accept any here.
  const { projects, assets } = parseState(
    { projects: value.projects, assets: value.assets, tombstones: { assets: {}, projects: {} } }, undefined, 8.64e15)
  return { projects, assets }
}

async function readBytes(blob: Blob): Promise<Bytes> {
  return new Uint8Array(await blob.arrayBuffer())
}

/** Returns the file and the names of sources whose audio could not be included. */
export async function createBackup(
  projects: readonly Project[], assets: readonly Asset[],
  read: (id: string) => Promise<Bytes | null>, signal?: AbortSignal,
): Promise<{ blob: Blob; missing: string[] }> {
  const saved = parseContent(content(projects, assets))
  const audio: string[] = []
  const parts: Blob[] = []
  const missing: string[] = []
  for (const asset of saved.assets) {
    signal?.throwIfAborted()
    const bytes = await read(asset.id)
    if (bytes && bytes.byteLength === asset.size && await assetId(bytes) === asset.id) {
      audio.push(asset.id)
      parts.push(new Blob([bytes]))
    } else {
      missing.push(asset.name)
    }
  }
  // Clips can also refer to a source that has no library record at all.
  const known = new Set(saved.assets.map(asset => asset.id))
  for (const id of new Set(saved.projects.flatMap(project => project.clips.map(clip => clip.assetId)))) {
    if (!known.has(id)) missing.push(id.slice(2, 10))
  }
  signal?.throwIfAborted()
  const header = new TextEncoder().encode(JSON.stringify({ ...saved, audio }))
  if (header.byteLength > MAX_HEADER_BYTES) throw new Error('Project data is too large')
  const prefix = new Uint8Array(PREFIX_BYTES)
  prefix.set(new TextEncoder().encode(MAGIC))
  const view = new DataView(prefix.buffer)
  view.setUint32(16, VERSION)
  view.setUint32(20, header.byteLength)
  prefix.set(new Uint8Array(await crypto.subtle.digest('SHA-256', header)), 24)
  return { blob: new Blob([prefix, header, ...parts], { type: 'application/octet-stream' }), missing }
}

/** Checks everything except the audio itself, which readBackupAudio verifies. */
export async function openBackup(file: Blob): Promise<Backup> {
  const prefix = await readBytes(file.slice(0, PREFIX_BYTES))
  if (new TextDecoder().decode(prefix.subarray(0, 16)) !== MAGIC) throw new BackupError('format')
  if (prefix.byteLength < PREFIX_BYTES) throw new BackupError('damaged')
  const view = new DataView(prefix.buffer)
  if (view.getUint32(16) !== VERSION) throw new BackupError('version')
  const length = view.getUint32(20)
  let offset = PREFIX_BYTES + length
  if (length > MAX_HEADER_BYTES || offset > file.size) throw new BackupError('damaged')
  const header = await readBytes(file.slice(PREFIX_BYTES, offset))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', header))
  if (digest.some((byte, index) => byte !== prefix[24 + index])) throw new BackupError('damaged')
  try {
    const { audio: ids, ...value } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(header))
    if (Object.keys(value).some(key => key !== 'projects' && key !== 'assets')) throw new Error('Unknown field')
    const { projects, assets } = parseContent(value)
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length) throw new Error('Invalid audio list')
    const sizes = new Map(assets.map(asset => [asset.id, asset.size]))
    const audio = ids.map((id: string) => {
      const size = sizes.get(id)
      if (size === undefined) throw new Error('Unknown audio')
      const bytes = file.slice(offset, offset + size)
      offset += size
      return { id, bytes }
    })
    if (offset !== file.size) throw new Error('Unexpected file length')
    return { projects, assets, audio }
  } catch (cause) {
    throw new BackupError('damaged', { cause })
  }
}

export async function readBackupAudio({ id, bytes: blob }: Backup['audio'][number]): Promise<Bytes> {
  const bytes = await readBytes(blob)
  if (await assetId(bytes) !== id) throw new BackupError('damaged')
  return bytes
}
