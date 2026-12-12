import { memo } from 'preact/compat'
import { useEffect, useRef } from 'preact/hooks'

export const Waveform = memo(function Waveform({ peaks, offset, duration, total }: {
  peaks?: Float32Array; offset: number; duration: number; total: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !peaks || total <= 0) return
    const draw = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1)
      const width = Math.min(8192, Math.ceil(canvas.clientWidth * ratio))
      const height = Math.ceil(canvas.clientHeight * ratio)
      if (!width || !height) return
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) return
      context.fillStyle = getComputedStyle(canvas).color
      const step = Math.max(1, Math.round(3 * width / canvas.clientWidth))
      const bins = peaks.length
      for (let x = 0; x < width; x += step) {
        const first = Math.min(bins - 1, Math.floor((offset + (x / width) * duration) / total * bins))
        const last = Math.min(bins, Math.ceil((offset + ((x + step) / width) * duration) / total * bins))
        let peak = 0.02
        for (let i = first; i < last; i++) peak = Math.max(peak, peaks[i])
        const bar = Math.max(1, Math.min(1, peak) * (height - 2))
        context.fillRect(x, (height - bar) / 2, Math.max(1, step * 0.65), bar)
      }
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    scheme.addEventListener('change', draw)
    return () => { observer.disconnect(); scheme.removeEventListener('change', draw) }
  }, [peaks, offset, duration, total])
  return <canvas ref={ref} class="waveform" aria-hidden="true" />
})
