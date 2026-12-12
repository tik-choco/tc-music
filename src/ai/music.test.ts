import { describe, expect, it, vi } from 'vitest'
import { MistaiError } from '@tik-choco/mistai'
import type { RoomConsumers } from '@tik-choco/mistai'
import { generateMusic } from './generate'
import { MusicRequestError, requestHttpMusic } from './http'
import { httpMusicModels, roomMusicModels } from './models'
import { MAX_DOWNLOAD_BYTES } from '../store/types'

const connection = { baseUrl: 'https://dummy.invalid/v1/', apiKey: 'dummy-key' }
const body = { model: 'dummy-music', prompt: 'Dummy prompt' }
const signal = () => new AbortController().signal
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })
const fixture = Uint8Array.from([0x66, 0x4c, 0x61, 0x43, 0, 0, 0])

describe('music model filtering', () => {
  it('uses explicit kinds, restricts room fallbacks to oai, and combines duplicates', () => {
    expect(roomMusicModels({
      phase: 'connected', providerId: 'dummy-a',
      providers: [
        {
          id: 'dummy-a', services: ['oai'], models: ['Lyria-X', 'fake-song', 'dummy-1', 'plain'],
          modelInfo: { 'fake-song': { kind: 'chat' }, 'dummy-1': { kind: 'music' } },
        },
        {
          id: 'dummy-b', services: ['chat'], models: ['ace-step', 'dummy-1', 'dummy-2'],
          modelInfo: { 'dummy-1': { kind: 'music', metered: true }, 'dummy-2': { kind: 'music' } },
        },
      ],
    })).toEqual([
      { id: 'Lyria-X', metered: false }, { id: 'dummy-1', metered: true }, { id: 'dummy-2', metered: false },
    ])
    expect(roomMusicModels({ phase: 'searching' })).toEqual([])
  })

  it('filters /models entries by kind and uses the name only when kind is absent', () => {
    expect(httpMusicModels({ data: [
      { id: 'dummy-song' }, { id: 'HeartMuLa' }, { id: 'dummy-1', kind: 'music', metered: true },
      { id: 'ace_step', kind: 'tts' }, { id: 'dummy' }, { id: 'x'.repeat(600), kind: 'music' }, false,
    ] })).toEqual([
      { id: 'dummy-song', metered: false }, { id: 'HeartMuLa', metered: false }, { id: 'dummy-1', metered: true },
    ])
    expect(() => httpMusicModels({ error: true })).toThrow(MusicRequestError)
  })
})

describe('HTTP music generation', () => {
  it('posts the prompt, follows every pending status, and downloads job content', async () => {
    const responses = [
      json({ id: 'dummy_42', status: 'queued' }), json({ status: 'in_progress' }), json({ status: 'pending' }),
      json({ status: 'running' }), json({ status: 'processing', progress: 75 }),
      json({ status: 'completed' }), new Response(fixture),
    ]
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => responses.shift()!)
    const progress = vi.fn()
    const output = await requestHttpMusic(connection, body, { signal: signal(), fetcher, pollIntervalMs: 0, onProgress: progress })
    expect(output).toEqual(fixture)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://dummy.invalid/v1/music', ...Array(5).fill('https://dummy.invalid/v1/music/dummy_42'),
      'https://dummy.invalid/v1/music/dummy_42/content',
    ])
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual(body)
    expect(fetcher.mock.calls[0][1]?.method).toBe('POST')
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer dummy-key')
    }
    expect(progress).toHaveBeenCalledWith({ stage: 'polling', fraction: 0.75 })
    expect(progress).toHaveBeenLastCalledWith({ stage: 'completed' })
  })

  it('stops on a terminal failure and rejects unsafe job identifiers', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ id: 'dummy', status: 'queued' }))
      .mockResolvedValueOnce(json({ status: 'failed' }))
    await expect(requestHttpMusic(connection, body, { signal: signal(), fetcher, pollIntervalMs: 0 }))
      .rejects.toMatchObject({ code: 'failed' })
    expect(fetcher).toHaveBeenCalledTimes(2)
    fetcher.mockReset().mockResolvedValueOnce(json({ id: '../dummy', status: 'completed' }))
    await expect(requestHttpMusic(connection, body, { signal: signal(), fetcher })).rejects.toMatchObject({ code: 'invalid' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('cancels the remote job with a fresh signal and bearer credentials', async () => {
    const controller = new AbortController()
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ id: 'dummy', status: 'queued' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(requestHttpMusic(connection, body, {
      signal: controller.signal, fetcher, onProgress: () => controller.abort(),
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[1][0]).toBe('https://dummy.invalid/v1/music/dummy')
    const deleteOptions = fetcher.mock.calls[1][1]
    expect(deleteOptions?.method).toBe('DELETE')
    expect(deleteOptions?.signal).not.toBe(controller.signal)
    expect(deleteOptions?.signal?.aborted).toBe(false)
    expect(new Headers(deleteOptions?.headers).get('Authorization')).toBe('Bearer dummy-key')
  })

  it('rejects oversized Content-Length and an oversized stream without a length header', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ id: 'dummy', status: 'completed' }))
      .mockResolvedValueOnce(new Response(fixture, { headers: { 'Content-Length': String(MAX_DOWNLOAD_BYTES + 1) } }))
    await expect(requestHttpMusic(connection, body, { signal: signal(), fetcher })).rejects.toMatchObject({ code: 'oversize' })
    const cancel = vi.fn()
    const chunk = new Uint8Array(4 * 1024 * 1024)
    const stream = new ReadableStream({ pull(controller) { controller.enqueue(chunk) }, cancel })
    fetcher.mockReset().mockResolvedValueOnce(json({ id: 'dummy', status: 'completed' }))
      .mockResolvedValueOnce(new Response(stream))
    await expect(requestHttpMusic(connection, body, { signal: signal(), fetcher })).rejects.toMatchObject({ code: 'oversize' })
    expect(cancel).toHaveBeenCalledTimes(1)
  })
})

describe('room music generation', () => {
  const choice = { id: body.model, label: 'Dummy', key: 'dummy', metered: false,
    destination: { kind: 'room' as const, roomId: 'dummy' } }
  const job = { roomId: 'dummy', family: 'music' as const, id: 'dummy-job', providerId: 'dummy-peer' }
  const reply = (value: unknown, status = 200) => ({
    status, body: new TextEncoder().encode(JSON.stringify(value)), contentType: 'application/json', providerId: job.providerId,
  })
  function fakeRooms(data = fixture) {
    return {
      createMediaJob: vi.fn().mockResolvedValue({ response: reply({ id: job.id, status: 'queued' }, 202), job }),
      getJob: vi.fn().mockResolvedValue(reply({ id: job.id, status: 'completed' })),
      downloadJob: vi.fn(async function* () { yield data.slice(0, 3); yield data.slice(3) }),
      deleteJob: vi.fn().mockResolvedValue(reply({})),
    }
  }
  const run = (rooms: ReturnType<typeof fakeRooms>, options: Partial<Parameters<typeof generateMusic>[2]> = {}) =>
    generateMusic({ choice, prompt: body.prompt }, rooms as unknown as RoomConsumers,
      { signal: signal(), onProgress: vi.fn(), pollIntervalMs: 0, ...options })

  it('creates one strict job, downloads its audio, and removes it', async () => {
    const rooms = fakeRooms()
    await expect(run(rooms)).resolves.toEqual({ bytes: fixture, mime: 'audio/flac' })
    expect(rooms.createMediaJob).toHaveBeenCalledExactlyOnceWith('dummy', 'music', { body: JSON.stringify(body), strictModel: true })
    expect(rooms.deleteJob).toHaveBeenCalledExactlyOnceWith(job, { signal: expect.any(AbortSignal) })
    await expect(run(fakeRooms(new TextEncoder().encode('dummy')))).rejects.toMatchObject({ code: 'format' })
  })

  it('keeps following the same job through transient failures', async () => {
    const rooms = fakeRooms()
    rooms.getJob.mockRejectedValueOnce(new MistaiError('REQUEST_TIMEOUT', 'dummy'))
      .mockResolvedValueOnce(reply({ error: {} }, 503))
      .mockRejectedValueOnce(new MistaiError('PROVIDER_DISCONNECTED', 'dummy'))
      .mockResolvedValueOnce(reply({ status: 'in_progress' }))
    await expect(run(rooms)).resolves.toMatchObject({ mime: 'audio/flac' })
    expect(rooms.createMediaJob).toHaveBeenCalledTimes(1)
    expect(rooms.getJob.mock.calls.map(([handle]) => handle)).toEqual(Array(5).fill(job))
  })

  it('never resends a request whose acceptance is unknown', async () => {
    const rooms = fakeRooms()
    rooms.createMediaJob.mockRejectedValue(new MistaiError('REQUEST_TIMEOUT', 'dummy'))
    await expect(run(rooms)).rejects.toMatchObject({ code: 'unknown' })
    expect(rooms.createMediaJob).toHaveBeenCalledTimes(1)
    expect(rooms.getJob).not.toHaveBeenCalled()
  })

  it('keeps an unfinished job at the deadline and resumes it without creating another', async () => {
    const rooms = fakeRooms()
    rooms.getJob.mockResolvedValue(reply({ status: 'queued' }))
    const onJob = vi.fn()
    await expect(run(rooms, { onJob, timeoutMs: 30, pollIntervalMs: 5 })).rejects.toMatchObject({ code: 'waiting' })
    expect(onJob.mock.calls).toEqual([[job]])
    expect(rooms.deleteJob).not.toHaveBeenCalled()
    rooms.getJob.mockResolvedValue(reply({ status: 'completed' }))
    await expect(run(rooms, { onJob, job })).resolves.toMatchObject({ mime: 'audio/flac' })
    expect(onJob).toHaveBeenLastCalledWith(undefined)
    expect(rooms.createMediaJob).toHaveBeenCalledTimes(1)
  })

  it('removes the job when the user cancels, even if it is accepted afterwards', async () => {
    const running = fakeRooms()
    running.getJob.mockResolvedValue(reply({ status: 'queued' }))
    const first = new AbortController()
    await expect(run(running, { signal: first.signal, onProgress: () => first.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    expect(running.deleteJob).toHaveBeenCalledTimes(1)
    expect(running.deleteJob.mock.calls[0][1].signal.aborted).toBe(false)

    const late = fakeRooms()
    let accept!: (value: unknown) => void
    late.createMediaJob.mockReturnValue(new Promise(resolve => { accept = resolve }))
    const second = new AbortController()
    const pending = run(late, { signal: second.signal })
    second.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    accept({ response: reply({ id: job.id, status: 'queued' }, 202), job })
    await vi.waitFor(() => expect(late.deleteJob).toHaveBeenCalledWith(job, expect.anything()))
  })

  it('reports provider failures and rejects reference audio before sending', async () => {
    const rooms = fakeRooms()
    rooms.getJob.mockResolvedValue(reply({ status: 'failed' }))
    await expect(run(rooms)).rejects.toMatchObject({ code: 'failed' })
    rooms.createMediaJob.mockClear()
    await expect(generateMusic({ choice, prompt: body.prompt, reference: { assetId: 'dummy' } },
      rooms as unknown as RoomConsumers, { signal: signal(), onProgress: vi.fn() })).rejects.toMatchObject({ code: 'reference' })
    expect(rooms.createMediaJob).not.toHaveBeenCalled()
  })
})
