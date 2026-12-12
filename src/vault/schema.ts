import { mergeState } from '../store/state'
import {
  ASSET_ID, ENTITY_ID, MAX_ASSETS, MAX_ASSET_SECONDS, MAX_CLIPS, MAX_DOWNLOAD_BYTES, MAX_MIX_SECONDS, MAX_MODEL_LENGTH,
  MAX_NAME_LENGTH, MAX_PROJECTS, MAX_PROMPT_LENGTH, MAX_TRACKS,
} from '../store/types'
import type { Asset, Clip, MusicState, Project, Track } from '../store/types'

export const VAULT_SCHEMA = 'tc-music/vault/1'
const FUTURE_TOLERANCE = 24 * 60 * 60 * 1000
const MAX_TOMBSTONES = 50_000
const MAX_TOTAL_CLIPS = 50_000
const MAX_TOTAL_TRACKS = 16_384

function invalid(): never {
  throw new Error('Invalid TC Music vault data')
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || !value || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid()
  return value as Record<string, unknown>
}

function fields(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  const record = object(value)
  const allowed = new Set([...required, ...optional])
  if (required.some(key => !Object.hasOwn(record, key)) || Object.keys(record).some(key => !allowed.has(key))) invalid()
  return record
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return invalid()
  return value
}

function id(value: unknown, pattern = ENTITY_ID): string {
  const key = text(value, 128)
  if (!pattern.test(key) || Object.hasOwn(Object.prototype, key) || key === 'prototype') invalid()
  return key
}

function range(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return invalid()
  return value === 0 ? 0 : value
}

function integer(value: unknown, min: number, max: number): number {
  const result = range(value, min, max)
  return Number.isSafeInteger(result) ? result : invalid()
}

function bool(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalid()
}

function list<T extends { id: string }>(value: unknown, max: number, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > max) return invalid()
  const items = Array.from(value, parse)
  if (new Set(items.map(entry => entry.id)).size !== items.length) invalid()
  return items
}

function track(value: unknown): Track {
  const entry = fields(value, ['id', 'name', 'gain', 'muted', 'solo'])
  return {
    id: id(entry.id), name: text(entry.name, MAX_NAME_LENGTH), gain: range(entry.gain, 0, 2),
    muted: bool(entry.muted), solo: bool(entry.solo),
  }
}

function clip(value: unknown): Clip {
  const entry = fields(value, ['id', 'assetId', 'trackId', 'start', 'offset', 'duration', 'gain'])
  const duration = range(entry.duration, Number.MIN_VALUE, MAX_MIX_SECONDS)
  const start = range(entry.start, 0, MAX_MIX_SECONDS)
  const offset = range(entry.offset, 0, MAX_ASSET_SECONDS)
  if (offset + duration > MAX_ASSET_SECONDS + 1e-8 || start + duration > MAX_MIX_SECONDS + 1e-8) invalid()
  return {
    id: id(entry.id), assetId: id(entry.assetId, ASSET_ID), trackId: id(entry.trackId),
    start, offset, duration, gain: range(entry.gain, 0, 2),
  }
}

export function parseState(value: unknown, schema = VAULT_SCHEMA, now = Date.now()): MusicState {
  if (schema !== VAULT_SCHEMA) invalid()
  const timestamp = (value: unknown) => integer(value, 0, now + FUTURE_TOLERANCE)
  const root = fields(value, ['assets', 'projects', 'tombstones'])
  const assets = list(root.assets, MAX_ASSETS, (value): Asset => {
    const entry = fields(value, ['id', 'name', 'kind', 'mime', 'size', 'duration', 'createdAt', 'updatedAt'], ['prompt', 'model'])
    const { kind, mime } = entry
    if (kind !== 'generated' && kind !== 'recording' && kind !== 'file') return invalid()
    if (typeof mime !== 'string' || !/^audio\/[a-z0-9][a-z0-9.+-]{0,62}$/i.test(mime)) return invalid()
    const createdAt = timestamp(entry.createdAt)
    const asset: Asset = {
      id: id(entry.id, ASSET_ID), name: text(entry.name, MAX_NAME_LENGTH), kind, mime,
      size: integer(entry.size, 1, MAX_DOWNLOAD_BYTES), duration: range(entry.duration, Number.MIN_VALUE, MAX_ASSET_SECONDS),
      createdAt, updatedAt: integer(entry.updatedAt, createdAt, now + FUTURE_TOLERANCE),
    }
    if (Object.hasOwn(entry, 'prompt')) asset.prompt = text(entry.prompt, MAX_PROMPT_LENGTH)
    if (Object.hasOwn(entry, 'model')) asset.model = text(entry.model, MAX_MODEL_LENGTH)
    return asset
  })
  let clipCount = 0
  let trackCount = 0
  const projects = list(root.projects, MAX_PROJECTS, (value): Project => {
    const entry = fields(value, ['id', 'name', 'updatedAt', 'tracks', 'clips'])
    const tracks = list(entry.tracks, MAX_TRACKS, track)
    const clips = list(entry.clips, MAX_CLIPS, clip)
    clipCount += clips.length
    trackCount += tracks.length
    if (clipCount > MAX_TOTAL_CLIPS || trackCount > MAX_TOTAL_TRACKS) invalid()
    const trackIds = new Set(tracks.map(track => track.id))
    if (clips.some(clip => !trackIds.has(clip.trackId))) invalid()
    return { id: id(entry.id), name: text(entry.name, MAX_NAME_LENGTH), updatedAt: timestamp(entry.updatedAt), tracks, clips }
  })
  const deleted = fields(root.tombstones, ['assets', 'projects'])
  function tombstones(value: unknown, pattern: RegExp): Record<string, number> {
    const entries = Object.entries(object(value))
    if (entries.length > MAX_TOMBSTONES) invalid()
    return Object.fromEntries(entries.map(([key, at]) => [id(key, pattern), timestamp(at)]))
  }
  const input = { assets, projects, tombstones: {
    assets: tombstones(deleted.assets, ASSET_ID), projects: tombstones(deleted.projects, ENTITY_ID),
  } }
  return mergeState(input, input)
}
