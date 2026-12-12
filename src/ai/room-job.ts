import { MistaiError } from '@tik-choco/mistai'
import type { JobHandle, RoomConsumers } from '@tik-choco/mistai'
import { MAX_DOWNLOAD_BYTES } from '../store/types'
import { MusicRequestError } from './http'
import type { GenerationProgress } from './http'

type Rooms = Pick<RoomConsumers, 'createMediaJob' | 'getJob' | 'downloadJob' | 'deleteJob'>
type Reply = Awaited<ReturnType<Rooms['getJob']>>

export interface RoomJobOptions {
  signal: AbortSignal
  onProgress(progress: GenerationProgress): void
  /** Reports the accepted job, which stays usable after an interrupted request. */
  onJob(job: JobHandle): void
  pollIntervalMs?: number
}

const PENDING = new Set(['queued', 'in_progress', 'pending', 'running', 'processing'])
// The request left this browser, but no reply says whether a job was created.
const UNKNOWN_CREATION = new Set(['REQUEST_TIMEOUT', 'PROVIDER_DISCONNECTED'])

function parse(reply: Reply): Record<string, unknown> {
  if (reply.status < 200 || reply.status >= 300) throw new MusicRequestError('http', reply.status)
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(reply.body))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* Reported below. */ }
  throw new MusicRequestError('invalid')
}

/** Reading a job again is harmless, so only a definite answer ends the watch. */
function isTransient(error: unknown): boolean {
  if (error instanceof MusicRequestError) {
    return error.code === 'http' && (error.status === 408 || error.status === 429 || (error.status ?? 0) >= 500)
  }
  if (!(error instanceof MistaiError)) return false
  if (['REQUEST_TIMEOUT', 'PROVIDER_DISCONNECTED', 'PROVIDER_NOT_FOUND', 'JOIN_FAILED'].includes(error.code)) return true
  const status = error.details?.status
  return typeof status === 'number' && (status === 408 || status === 429 || status >= 500)
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

export function discardJob(rooms: Pick<Rooms, 'deleteJob'>, job: JobHandle): void {
  void rooms.deleteJob(job, { signal: AbortSignal.timeout(5000) }).catch(() => {})
}

/** Sends exactly one creation request. It is never repeated, whatever the outcome. */
export async function createRoomJob(
  rooms: Rooms, roomId: string, body: { model: string; prompt: string }, signal: AbortSignal,
): Promise<JobHandle> {
  signal.throwIfAborted()
  // Not tied to the caller's signal: a job accepted after cancelling must still be found and removed.
  const creating = rooms.createMediaJob(roomId, 'music', { body: JSON.stringify(body), strictModel: true })
  let abort = () => {}
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const { response, job } = await Promise.race([creating, aborted])
    parse(response)
    if (!job) throw new MusicRequestError('unknown')
    return job
  } catch (error) {
    if (signal.aborted) {
      void creating.then(({ job }) => { if (job) discardJob(rooms, job) }, () => {})
      throw signal.reason
    }
    if (error instanceof MistaiError && UNKNOWN_CREATION.has(error.code)) throw new MusicRequestError('unknown')
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export async function followRoomJob(
  rooms: Rooms, job: JobHandle, { signal, onProgress, pollIntervalMs = 5000 }: Omit<RoomJobOptions, 'onJob'>,
): Promise<Uint8Array<ArrayBuffer>> {
  const persist = async <T>(read: () => Promise<T>): Promise<T> => {
    for (;;) {
      signal.throwIfAborted()
      try {
        return await read()
      } catch (error) {
        signal.throwIfAborted()
        if (!isTransient(error)) throw error
        await pause(pollIntervalMs, signal)
      }
    }
  }
  for (;;) {
    const status = await persist(async () => parse(await rooms.getJob(job, { signal })))
    if (status.status === 'completed') break
    if (status.status === 'failed') throw new MusicRequestError('failed')
    if (status.status === 'cancelled' || status.status === 'canceled') throw new MusicRequestError('cancelled')
    if (typeof status.status !== 'string' || !PENDING.has(status.status)) throw new MusicRequestError('invalid')
    const value = typeof status.progress === 'number' && Number.isFinite(status.progress) ? status.progress : undefined
    onProgress({ stage: 'polling', fraction: value !== undefined && value > 1 ? value / 100 : value })
    await pause(pollIntervalMs, signal)
  }
  onProgress({ stage: 'downloading' })
  return persist(async () => {
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of rooms.downloadJob(job, { signal })) {
      size += chunk.length
      if (size > MAX_DOWNLOAD_BYTES) throw new MusicRequestError('oversize')
      chunks.push(chunk)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    return bytes
  })
}
