import { Mp3Encoder } from '@breezystack/lamejs'

const FRAME_SAMPLES = 1152

export function pcm16(sample: number): number {
  const value = Number.isNaN(sample) ? 0 : Math.max(-1, Math.min(1, sample))
  return Math.round(value * (value < 0 ? 32768 : 32767))
}

export function encodeMp3(
  left: Float32Array, right: Float32Array, onProgress?: (fraction: number) => void,
): Uint8Array<ArrayBuffer> {
  if (!left.length || left.length !== right.length) throw new Error('Invalid stereo PCM')
  const encoder = new Mp3Encoder(2, 44100, 192)
  const chunks: Uint8Array[] = []
  const a = new Int16Array(FRAME_SAMPLES)
  const b = new Int16Array(FRAME_SAMPLES)
  for (let start = 0; start < left.length; start += FRAME_SAMPLES) {
    const length = Math.min(FRAME_SAMPLES, left.length - start)
    for (let i = 0; i < length; i++) {
      a[i] = pcm16(left[start + i])
      b[i] = pcm16(right[start + i])
    }
    const chunk = encoder.encodeBuffer(a.subarray(0, length), b.subarray(0, length))
    if (chunk.length) chunks.push(new Uint8Array(chunk))
    if (start % (50 * FRAME_SAMPLES) === 0) onProgress?.((start + length) / left.length)
  }
  chunks.push(new Uint8Array(encoder.flush()))
  const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  onProgress?.(1)
  return output
}
