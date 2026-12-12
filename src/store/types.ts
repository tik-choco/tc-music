export type AssetKind = 'generated' | 'recording' | 'file'

export interface Asset {
  id: string
  name: string
  kind: AssetKind
  mime: string
  size: number
  duration: number
  createdAt: number
  updatedAt: number
  prompt?: string
  model?: string
}

export interface Track {
  id: string
  name: string
  gain: number
  muted: boolean
  solo: boolean
}

export interface Clip {
  id: string
  assetId: string
  trackId: string
  start: number
  offset: number
  duration: number
  gain: number
}

export interface Project {
  id: string
  name: string
  updatedAt: number
  tracks: Track[]
  clips: Clip[]
}

export interface Tombstones {
  assets: Record<string, number>
  projects: Record<string, number>
}

export interface MusicState {
  assets: Asset[]
  projects: Project[]
  tombstones: Tombstones
}

export const MAX_MIX_SECONDS = 15 * 60
export const MAX_ASSET_SECONDS = 24 * 60 * 60
export const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024
export const MAX_IMPORT_BYTES = MAX_DOWNLOAD_BYTES - 64 * 1024
export const MIN_CLIP_SECONDS = 0.01
export const MAX_NAME_LENGTH = 160
export const MAX_PROMPT_LENGTH = 4000
export const MAX_MODEL_LENGTH = 512
export const MAX_TRACKS = 128
export const MAX_CLIPS = 2000
export const MAX_PROJECTS = 256
export const MAX_ASSETS = 4096
export const ASSET_ID = /^f:[a-f0-9]{64}$/
export const ENTITY_ID = /^[A-Za-z0-9_-]{1,128}$/

export function newProject(name: string): Project {
  return { id: crypto.randomUUID(), name, updatedAt: Date.now(), tracks: [], clips: [] }
}

export function newTrack(name: string): Track {
  return { id: crypto.randomUUID(), name, gain: 1, muted: false, solo: false }
}

export function endTime(clips: readonly Clip[]): number {
  return clips.reduce((end, clip) => Math.max(end, clip.start + clip.duration), 0)
}
