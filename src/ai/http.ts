import { MAX_DOWNLOAD_BYTES } from '../store/types'

export interface HttpConnection {
  baseUrl: string
  apiKey: string
}

export type GenerationProgress = { stage: 'polling' | 'downloading' | 'completed'; fraction?: number }

type RequestErrorCode = 'http' | 'invalid' | 'failed' | 'cancelled' | 'oversize' | 'reference' | 'format' | 'unknown' | 'waiting'

export class MusicRequestError extends Error {
  readonly code: RequestErrorCode
  readonly status?: number

  constructor(code: RequestErrorCode, status?: number) {
    super(status === undefined ? code : `${code} (${status})`)
    this.code = code
    this.status = status
  }
}

const JOB_ID = /^[A-Za-z0-9_-]{1,128}$/
const IN_PROGRESS = new Set(['queued', 'in_progress', 'pending', 'running', 'processing'])

export function endpoint(baseUrl: string, path: string): string {
  let url: URL
  try { url = new URL(baseUrl.trim()) } catch { throw new MusicRequestError('invalid') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new MusicRequestError('invalid')
  }
  return url.href.replace(/\/+$/, '') + path
}

export async function requestHttp(
  connection: HttpConnection, path: string, init: RequestInit = {}, fetcher = fetch,
): Promise<Response> {
  const headers = new Headers(init.headers)
  if (connection.apiKey) headers.set('Authorization', 'Bearer ' + connection.apiKey)
  const response = await fetcher(endpoint(connection.baseUrl, path), {
    ...init, headers, credentials: 'omit', redirect: 'error',
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new MusicRequestError('http', response.status)
  }
  return response
}

export async function readBounded(
  response: Response, limit: number, signal?: AbortSignal, progress?: (fraction: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const length = Number(response.headers.get('Content-Length'))
  if (length > limit) {
    void response.body?.cancel().catch(() => {})
    throw new MusicRequestError('oversize')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new MusicRequestError('invalid')
  const chunks: Uint8Array[] = []
  let bytes = 0
  let done = false
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    for (;;) {
      const chunk = await reader.read()
      signal?.throwIfAborted()
      if (chunk.done) {
        done = true
        break
      }
      if (chunk.value.byteLength > limit - bytes) throw new MusicRequestError('oversize')
      chunks.push(chunk.value)
      bytes += chunk.value.byteLength
      if (length > 0) progress?.(Math.min(1, bytes / length))
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    if (!done) cancel()
    reader.releaseLock()
  }
  const result = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

export async function readJson(response: Response, limit: number, signal?: AbortSignal): Promise<unknown> {
  const bytes = await readBounded(response, limit, signal)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new MusicRequestError('invalid')
  }
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new MusicRequestError('invalid')
  }
  return value as Record<string, unknown>
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

interface HttpMusicOptions {
  signal: AbortSignal
  onProgress?: (progress: GenerationProgress) => void
  fetcher?: typeof fetch
  pollIntervalMs?: number
}

export async function requestHttpMusic(
  connection: HttpConnection, body: { model: string; prompt: string }, options: HttpMusicOptions,
): Promise<Uint8Array<ArrayBuffer>> {
  const { signal, onProgress, fetcher = fetch, pollIntervalMs = 3000 } = options
  let jobPath: string | undefined
  try {
    signal.throwIfAborted()
    let job = object(await readJson(await requestHttp(connection, '/music', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: body.model, prompt: body.prompt }), signal,
    }, fetcher), 128 * 1024, signal))
    if (typeof job.id !== 'string' || !JOB_ID.test(job.id)) throw new MusicRequestError('invalid')
    jobPath = '/music/' + job.id
    for (;;) {
      signal.throwIfAborted()
      if (job.status === 'completed') break
      if (job.status === 'failed') throw new MusicRequestError('failed')
      if (job.status === 'cancelled' || job.status === 'canceled') throw new MusicRequestError('cancelled')
      if (typeof job.status !== 'string' || !IN_PROGRESS.has(job.status)) throw new MusicRequestError('invalid')
      const fraction = typeof job.progress === 'number' && Number.isFinite(job.progress)
        ? (job.progress > 1 ? job.progress / 100 : job.progress) : undefined
      onProgress?.({ stage: 'polling', fraction })
      await wait(pollIntervalMs, signal)
      job = object(await readJson(await requestHttp(connection, jobPath, { signal }, fetcher), 128 * 1024, signal))
    }
    onProgress?.({ stage: 'downloading' })
    const response = await requestHttp(connection, jobPath + '/content', { signal }, fetcher)
    const bytes = await readBounded(response, MAX_DOWNLOAD_BYTES, signal,
      fraction => onProgress?.({ stage: 'downloading', fraction }))
    onProgress?.({ stage: 'completed' })
    return bytes
  } finally {
    if (signal.aborted && jobPath) {
      void requestHttp(connection, jobPath, {
        method: 'DELETE', signal: AbortSignal.timeout(5000),
      }, fetcher).then(response => response.body?.cancel()).catch(() => {})
    }
  }
}
