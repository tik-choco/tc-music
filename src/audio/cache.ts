import { MAX_ASSET_SECONDS } from '../store/types'

const PEAK_COUNT = 2048
const CACHE_BYTES = 128 * 1024 * 1024
let decoder: OfflineAudioContext | undefined

export class AudioDecodeError extends Error {}

export async function decodeAudio(bytes: Uint8Array<ArrayBuffer>): Promise<AudioBuffer> {
  try {
    decoder ??= new OfflineAudioContext(2, 1, 44100)
    const buffer = await decoder.decodeAudioData(bytes.slice().buffer)
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0 || buffer.duration > MAX_ASSET_SECONDS) {
      throw new RangeError('Invalid decoded audio duration')
    }
    return buffer
  } catch (cause) {
    throw new AudioDecodeError('Audio decoding failed', { cause })
  }
}

export function computePeaks(buffer: AudioBuffer): Float32Array {
  const peaks = new Float32Array(Math.min(PEAK_COUNT, buffer.length))
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index))
  for (let bin = 0; bin < peaks.length; bin++) {
    const start = Math.floor(bin * buffer.length / peaks.length)
    const end = Math.floor((bin + 1) * buffer.length / peaks.length)
    let peak = 0
    for (const channel of channels) {
      for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(channel[i]))
    }
    peaks[bin] = peak
  }
  return peaks
}

export interface AudioEntry { buffer: AudioBuffer; peaks: Float32Array }

export class AudioCache {
  private readonly read: (id: string) => Promise<Uint8Array<ArrayBuffer> | null>
  private readonly entries = new Map<string, AudioEntry>()
  private readonly pending = new Map<string, Promise<AudioEntry | null>>()
  private totalBytes = 0

  constructor(read: AudioCache['read']) {
    this.read = read
  }

  remember(id: string, buffer: AudioBuffer): AudioEntry {
    this.forget(id)
    const entry = { buffer, peaks: computePeaks(buffer) }
    this.entries.set(id, entry)
    this.totalBytes += buffer.length * buffer.numberOfChannels * 4
    for (const key of this.entries.keys()) {
      if (this.totalBytes <= CACHE_BYTES || this.entries.size === 1) break
      this.forget(key)
    }
    return entry
  }

  forget(id: string): void {
    const buffer = this.entries.get(id)?.buffer
    if (buffer) this.totalBytes -= buffer.length * buffer.numberOfChannels * 4
    this.entries.delete(id)
  }

  async get(id: string): Promise<AudioEntry | null> {
    const cached = this.entries.get(id)
    if (cached) {
      this.entries.delete(id)
      this.entries.set(id, cached)
      return cached
    }
    const pending = this.pending.get(id)
    if (pending) return pending
    const decoding = this.read(id).then(async bytes => bytes ? this.remember(id, await decodeAudio(bytes)) : null)
    this.pending.set(id, decoding)
    try {
      return await decoding
    } finally {
      this.pending.delete(id)
    }
  }
}
