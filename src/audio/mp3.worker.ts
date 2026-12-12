import { encodeMp3 } from './mp3'
import type { Mp3Message } from './mp3-worker-client'

self.onmessage = ({ data }: MessageEvent<[ArrayBuffer, ArrayBuffer]>) => {
  function post(message: Mp3Message, transfer: Transferable[] = []) {
    self.postMessage(message, { transfer })
  }
  try {
    const output = encodeMp3(new Float32Array(data[0]), new Float32Array(data[1]),
      fraction => post({ type: 'progress', fraction }))
    post({ type: 'done', bytes: output.buffer }, [output.buffer])
  } catch {
    post({ type: 'error' })
  }
}
