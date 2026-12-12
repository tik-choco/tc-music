import type { ConsumerStatus } from '@tik-choco/mistai'
import { MAX_MODEL_LENGTH } from '../store/types'
import { readJson, requestHttp, MusicRequestError } from './http'
import type { HttpConnection } from './http'

export interface MusicModel {
  id: string
  metered: boolean
}

export type MusicDestination =
  | { kind: 'room'; roomId: string }
  | ({ kind: 'http' } & HttpConnection)

export interface MusicChoice extends MusicModel {
  key: string
  label: string
  destination: MusicDestination
}

const MUSIC_NAME = /lyria|music|song|ace[-_]?step|heartmula/i

export function isMusicModel(id: unknown, kind: unknown, legacyOai: boolean): id is string {
  return typeof id === 'string' && id.trim().length > 0 && id.length <= MAX_MODEL_LENGTH &&
    (kind === 'music' || (kind === undefined && legacyOai && MUSIC_NAME.test(id)))
}

function addModel(models: Map<string, MusicModel>, id: string, metered: boolean): void {
  models.set(id, { id, metered: metered || models.get(id)?.metered === true })
}

export function roomMusicModels(status: ConsumerStatus): MusicModel[] {
  const models = new Map<string, MusicModel>()
  if (status.phase === 'connected') {
    for (const provider of status.providers) {
      for (const id of provider.models ?? []) {
        const info = Object.hasOwn(provider.modelInfo ?? {}, id) ? provider.modelInfo?.[id] : undefined
        if (isMusicModel(id, info?.kind, provider.services.includes('oai'))) addModel(models, id, info?.metered === true)
      }
    }
  }
  return [...models.values()]
}

export function httpMusicModels(body: unknown): MusicModel[] {
  const models = new Map<string, MusicModel>()
  const data = body && typeof body === 'object' && 'data' in body ? body.data : undefined
  if (!Array.isArray(data)) throw new MusicRequestError('invalid')
  for (const row of data) {
    if (!row || typeof row !== 'object') continue
    if (isMusicModel(row.id, row.kind, true)) addModel(models, row.id, row.metered === true)
  }
  return [...models.values()]
}

export async function fetchMusicModels(connection: HttpConnection, signal: AbortSignal): Promise<MusicModel[]> {
  return httpMusicModels(await readJson(await requestHttp(connection, '/models', { signal }), 2 * 1024 * 1024, signal))
}
