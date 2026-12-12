import type { ConsumerStatus, RoomConsumers } from '@tik-choco/mistai'
import {
  emptyLlmConfig, loadLlmConfig, migrateSharedLlmConfig, providerKind, roomIdFromBaseUrl,
  saveLlmConfig, subscribeLlmConfig,
} from '@tik-choco/mistai/llm-config'
import type { LlmProviderV1, SharedLlmConfigV1 } from '@tik-choco/mistai/llm-config'
import { fetchMusicModels, roomMusicModels } from './models'
import type { MusicChoice, MusicDestination, MusicModel } from './models'

type Phase = 'looking' | 'ready' | 'error'
interface Connection {
  destination: MusicDestination
  phase: Phase
  models: MusicModel[]
  close(): void
  retry(): void
}
export interface DiscoveryView {
  models: MusicChoice[]
  configured: boolean
  searching: boolean
  failures: string[]
}

export function watchMusicModels(rooms: RoomConsumers) {
  let view: DiscoveryView = { models: [], configured: false, searching: false, failures: [] }
  let config = loadLlmConfig() ?? emptyLlmConfig()
  if (migrateSharedLlmConfig(config).changed) saveLlmConfig(config)
  const listeners = new Set<(next: DiscoveryView) => void>()
  const connections = new Map<string, Connection>()

  function fingerprint(provider: LlmProviderV1): string {
    return providerKind(provider) === 'room'
      ? JSON.stringify(['room', roomIdFromBaseUrl(provider.baseUrl).trim()])
      : JSON.stringify(['http', provider.baseUrl.trim().replace(/\/+$/, ''), provider.apiKey])
  }

  function providers() {
    return config.providers.filter(provider => provider.enabled !== false && provider.baseUrl.trim())
  }

  function update() {
    const models = new Map<string, MusicChoice>()
    const failures = new Set<string>()
    let searching = false
    const active = providers()
    for (const provider of active) {
      const connection = connections.get(fingerprint(provider))
      if (!connection) continue
      if (connection.phase === 'looking') searching = true
      const label = provider.label.trim() || displayDestination(connection.destination)
      if (connection.phase === 'error') failures.add(label)
      for (const model of connection.models) {
        const key = JSON.stringify([provider.id, model.id])
        models.set(key, { ...model, key, label, destination: connection.destination })
      }
    }
    view = {
      models: [...models.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
      configured: active.length > 0, searching, failures: [...failures],
    }
    listeners.forEach(listener => listener(view))
  }

  function open(provider: LlmProviderV1): Connection {
    if (providerKind(provider) === 'room') {
      const roomId = roomIdFromBaseUrl(provider.baseUrl.trim()).trim()
      const client = rooms.roomConsumer(roomId)
      const connection: Connection = {
        destination: { kind: 'room', roomId }, phase: 'looking', models: [],
        close() { unsubscribe(); rooms.disconnectRoom(roomId) },
        retry() { void client.connect(roomId) },
      }
      function adopt(status: ConsumerStatus) {
        connection.phase = status.phase === 'connected' ? 'ready' : status.phase === 'error' ? 'error' : 'looking'
        connection.models = roomMusicModels(status)
        update()
      }
      const unsubscribe = client.onStatusChange(adopt)
      adopt(client.status)
      if (roomId) connection.retry()
      else connection.phase = 'error'
      return connection
    }
    const destination = { kind: 'http' as const, baseUrl: provider.baseUrl.trim(), apiKey: provider.apiKey }
    let controller: AbortController | undefined
    const connection: Connection = {
      destination, phase: 'looking', models: [],
      close() { controller?.abort() },
      retry() {
        controller?.abort()
        const fetchJob = new AbortController()
        controller = fetchJob
        connection.phase = 'looking'
        update()
        void fetchMusicModels(destination, AbortSignal.any([fetchJob.signal, AbortSignal.timeout(15_000)]))
          .then(models => {
            if (fetchJob.signal.aborted) return
            connection.models = models
            connection.phase = 'ready'
            update()
          }, () => {
            if (fetchJob.signal.aborted) return
            connection.models = []
            connection.phase = 'error'
            update()
          })
      },
    }
    connection.retry()
    return connection
  }

  function sync(next: SharedLlmConfigV1 | null) {
    config = next ?? emptyLlmConfig()
    if (migrateSharedLlmConfig(config).changed) saveLlmConfig(config)
    const active = new Map(providers().map(provider => [fingerprint(provider), provider]))
    for (const [key, connection] of connections) {
      if (!active.has(key)) {
        connections.delete(key)
        connection.close()
      }
    }
    for (const [key, provider] of active) {
      if (!connections.has(key)) connections.set(key, open(provider))
    }
    update()
  }

  function retry() {
    connections.forEach(connection => connection.retry())
  }

  sync(config)
  const unsubscribeConfig = subscribeLlmConfig(sync)
  window.addEventListener('online', retry)
  return {
    getView: () => view,
    subscribe(listener: (next: DiscoveryView) => void) {
      listeners.add(listener)
      listener(view)
      return () => { listeners.delete(listener) }
    },
    retry,
    dispose() {
      unsubscribeConfig()
      window.removeEventListener('online', retry)
      connections.forEach(connection => connection.close())
      connections.clear()
      listeners.clear()
    },
  }
}


function displayDestination(destination: MusicDestination): string {
  if (destination.kind === 'room') return destination.roomId
  try { return new URL(destination.baseUrl).host } catch { return 'HTTP' }
}
