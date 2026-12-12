import { useEffect, useState } from 'preact/hooks'
import type { AudioCache } from '../audio/cache'
import type { Project } from '../store/types'

export function usePeaks(cache: AudioCache, clips: Project['clips'] | undefined, available: ReadonlySet<string>) {
  const [peaks, setPeaks] = useState(() => new Map<string, Float32Array | null>())
  useEffect(() => {
    let active = true
    const ids = [...new Set(clips?.map(clip => clip.assetId))]
      .filter(id => available.has(id) && !peaks.has(id))
    async function load() {
      for (const id of ids) {
        let result: Float32Array | null
        try {
          result = (await cache.get(id))?.peaks ?? null
        } catch {
          result = null
        }
        if (!active) return
        setPeaks(current => new Map(current).set(id, result))
      }
    }
    void load()
    return () => { active = false }
  }, [cache, clips, available])
  return peaks
}
