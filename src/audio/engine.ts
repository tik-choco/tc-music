import type { Project } from '../store/types'
import { endTime, MAX_MIX_SECONDS } from '../store/types'
import type { AudioCache } from './cache'
import { scheduleMix } from './schedule'

export const SAMPLE_RATE = 44100
export const PEAK_LIMIT = 0.98

export class MissingAudioError extends Error {
  readonly assetIds: string[]

  constructor(assetIds: string[]) {
    super('Missing audio')
    this.assetIds = assetIds
  }
}

export async function loadBuffers(cache: AudioCache, ids: Iterable<string>): Promise<Map<string, AudioBuffer>> {
  const buffers = new Map<string, AudioBuffer>()
  for (const id of new Set(ids)) {
    const entry = await cache.get(id).catch(() => null)
    if (entry) buffers.set(id, entry.buffer)
  }
  return buffers
}

function scheduleSources(
  context: BaseAudioContext, output: AudioNode, project: Project, buffers: ReadonlyMap<string, AudioBuffer>,
  origin: number, from: number,
): AudioBufferSourceNode[] {
  const sources: AudioBufferSourceNode[] = []
  for (const event of scheduleMix(project, from)) {
    const buffer = buffers.get(event.assetId)
    if (!buffer || event.offset >= buffer.duration) continue
    const source = context.createBufferSource()
    const volume = context.createGain()
    volume.gain.value = event.gain
    source.buffer = buffer
    source.connect(volume).connect(output)
    source.onended = () => { source.disconnect(); volume.disconnect() }
    source.start(origin + event.when, event.offset, event.duration)
    sources.push(source)
  }
  return sources
}

export function normalizePeak(channels: Float32Array[]): void {
  let peak = 0
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) peak = Math.max(peak, Math.abs(channel[i]))
  }
  if (peak <= PEAK_LIMIT) return
  const gain = PEAK_LIMIT / peak
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) channel[i] *= gain
  }
}

export function assertMixLength(duration: number): void {
  if (duration > MAX_MIX_SECONDS + 1e-8) throw new RangeError('Mix exceeds 15 minutes')
}

export async function renderMix(
  project: Project, cache: AudioCache, signal: AbortSignal,
): Promise<[Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]> {
  const duration = endTime(project.clips)
  assertMixLength(duration)
  const ids = new Set(project.clips.map(clip => clip.assetId))
  const buffers = await loadBuffers(cache, ids)
  signal.throwIfAborted()
  const missing = [...ids].filter(id => !buffers.has(id))
  if (missing.length) throw new MissingAudioError(missing)
  if (!scheduleMix(project).length) throw new Error('No audible clips')
  const offline = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * SAMPLE_RATE)), SAMPLE_RATE)
  scheduleSources(offline, offline.destination, project, buffers, 0, 0)
  const rendered = await abortable(offline.startRendering(), signal)
  const channels = [rendered.getChannelData(0).slice(), rendered.getChannelData(1).slice()] as const
  normalizePeak([...channels])
  return [channels[0], channels[1]]
}

export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export class RealtimePlayer {
  private context?: AudioContext
  private output?: DynamicsCompressorNode
  private sources: AudioBufferSourceNode[] = []
  private session = 0
  private frame = 0

  stop(): void {
    this.session++
    cancelAnimationFrame(this.frame)
    for (const source of this.sources) source.stop()
    this.sources = []
  }

  unlock(): Promise<void> {
    this.context ??= new AudioContext({ sampleRate: SAMPLE_RATE })
    return this.context.resume()
  }

  async play(
    project: Project, cache: AudioCache, from: number, onTime: (at: number) => void,
    onEnd: () => void, onMissing: (ids: string[]) => void,
  ): Promise<void> {
    this.stop()
    const session = this.session
    const duration = endTime(project.clips)
    assertMixLength(duration)
    await this.unlock()
    if (session !== this.session) return
    const context = this.context!
    if (!this.output) {
      this.output = context.createDynamicsCompressor()
      this.output.threshold.value = 20 * Math.log10(PEAK_LIMIT)
      this.output.knee.value = 0
      this.output.ratio.value = 20
      this.output.attack.value = 0
      this.output.release.value = 0.1
      const safety = context.createWaveShaper()
      safety.curve = Float32Array.from({ length: 201 }, (_, index) =>
        Math.max(-PEAK_LIMIT, Math.min(PEAK_LIMIT, index / 100 - 1)))
      this.output.connect(safety).connect(context.destination)
    }
    const ids = new Set(scheduleMix(project, from).map(event => event.assetId))
    const buffers = await loadBuffers(cache, ids)
    if (session !== this.session) return
    const missing = [...ids].filter(id => !buffers.has(id))
    if (missing.length) onMissing(missing)
    if (!buffers.size || from >= duration) {
      onEnd()
      return
    }
    const origin = context.currentTime + 0.02
    this.sources = scheduleSources(context, this.output!, project, buffers, origin, from)
    const frame = () => {
      if (session !== this.session) return
      const at = Math.max(from, from + context.currentTime - origin)
      onTime(Math.min(at, duration))
      if (at < duration) this.frame = requestAnimationFrame(frame)
      else {
        this.sources = []
        onEnd()
      }
    }
    this.frame = requestAnimationFrame(frame)
  }
}
