import { MAX_IMPORT_BYTES } from '../store/types'

export interface Recording {
  stop(): void
  result: Promise<Blob>
}

export async function startRecording(signal: AbortSignal): Promise<Recording> {
  signal.throwIfAborted()
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new DOMException('Microphone unavailable', 'NotSupportedError')
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  })
  const release = () => stream.getTracks().forEach(track => track.stop())
  try {
    signal.throwIfAborted()
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']
      .find(type => MediaRecorder.isTypeSupported(type))
    if (!mimeType) throw new DOMException('Recording format unavailable', 'NotSupportedError')
    const recorder = new MediaRecorder(stream, { mimeType })
    const chunks: Blob[] = []
    let size = 0
    let oversized = false
    const stop = () => {
      try {
        if (recorder.state !== 'inactive') recorder.stop()
      } finally {
        release()
      }
    }
    const result = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = ({ data }) => {
        size += data.size
        if (size > MAX_IMPORT_BYTES) {
          oversized = true
          stop()
        } else if (data.size) {
          chunks.push(data)
        }
      }
      recorder.onerror = () => {
        stop()
        reject(new Error('Recording failed'))
      }
      recorder.onstop = () => {
        release()
        if (oversized) reject(new RangeError('Recording exceeds size limit'))
        else if (signal.aborted) reject(signal.reason)
        else resolve(new Blob(chunks, { type: recorder.mimeType || mimeType }))
      }
      recorder.start(500)
    })
    signal.addEventListener('abort', stop, { once: true })
    void result.finally(() => {
      release()
      signal.removeEventListener('abort', stop)
    }).catch(() => {})
    return { stop, result }
  } catch (error) {
    release()
    throw error
  }
}
