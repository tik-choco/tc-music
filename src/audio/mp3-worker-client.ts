export type Mp3Message =
  | { type: 'progress'; fraction: number }
  | { type: 'done'; bytes: ArrayBuffer }
  | { type: 'error' }

export function encodeInWorker(
  [left, right]: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>],
  signal: AbortSignal, onProgress: (fraction: number) => void,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const worker = new Worker(new URL('./mp3.worker.ts', import.meta.url), { type: 'module' })
    const finish = () => {
      signal.removeEventListener('abort', abort)
      worker.terminate()
    }
    const abort = () => {
      finish()
      reject(signal.reason)
    }
    const fail = () => {
      finish()
      reject(new Error('MP3 encoding failed'))
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }: MessageEvent<Mp3Message>) => {
      if (data.type === 'progress') onProgress(data.fraction)
      else if (data.type === 'error') fail()
      else {
        finish()
        resolve(new Blob([data.bytes], { type: 'audio/mpeg' }))
      }
    }
    worker.onerror = fail
    worker.onmessageerror = fail
    try {
      worker.postMessage([left.buffer, right.buffer], [left.buffer, right.buffer])
    } catch (error) {
      finish()
      reject(error)
    }
  })
}
