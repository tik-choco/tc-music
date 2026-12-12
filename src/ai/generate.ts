import type { JobHandle, RoomConsumers } from '@tik-choco/mistai'
import { sniffAudio } from '../audio/sniff'
import { MusicRequestError, requestHttpMusic } from './http'
import type { GenerationProgress } from './http'
import type { MusicChoice } from './models'
import { createRoomJob, discardJob, followRoomJob } from './room-job'

export interface GenerateRequest {
  choice: MusicChoice
  prompt: string
  reference?: { assetId: string }
}

interface GenerateOptions {
  signal: AbortSignal
  onProgress(progress: GenerationProgress): void
  /** Continue this accepted job instead of creating another one. */
  job?: JobHandle
  /** The job to continue later, or undefined once it has a final outcome. */
  onJob?(job: JobHandle | undefined): void
  timeoutMs?: number
  pollIntervalMs?: number
}

export async function generateMusic(
  request: GenerateRequest, rooms: RoomConsumers,
  { signal, onProgress, job: existing, onJob, timeoutMs = 15 * 60 * 1000, pollIntervalMs }: GenerateOptions,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string }> {
  if (request.reference !== undefined) throw new MusicRequestError('reference')
  const { choice, prompt } = request
  const body = { model: choice.id, prompt }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const destination = choice.destination
  let bytes: Uint8Array<ArrayBuffer>
  if (destination.kind === 'room') {
    const job = existing ?? await createRoomJob(rooms, destination.roomId, body, deadline).catch(error => {
      // Cancelling removes the job; a deadline during creation leaves its outcome unknown.
      if (deadline.aborted && !signal.aborted) throw new MusicRequestError('unknown')
      throw error
    })
    onJob?.(job)
    try {
      bytes = await followRoomJob(rooms, job, { signal: deadline, onProgress, pollIntervalMs })
    } catch (error) {
      // Keep an unfinished job when only our waiting ended: asking again would generate twice.
      if (deadline.aborted && !signal.aborted) throw new MusicRequestError('waiting')
      onJob?.(undefined)
      discardJob(rooms, job)
      throw error
    }
    onJob?.(undefined)
    discardJob(rooms, job)
  } else {
    bytes = await requestHttpMusic(destination, body, { signal: deadline, onProgress })
  }
  signal.throwIfAborted()
  const mime = sniffAudio(bytes)
  if (!mime) throw new MusicRequestError('format')
  return { bytes, mime }
}
