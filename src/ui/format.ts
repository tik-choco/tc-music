export function formatTime(seconds: number, precise = false): string {
  const total = Math.floor(Math.max(0, seconds) * 100 + 1e-6)
  const minutes = String(Math.floor(total / 6000)).padStart(2, '0')
  const whole = String(Math.floor(total / 100) % 60).padStart(2, '0')
  const fraction = String(total % 100).padStart(2, '0')
  return precise ? `${minutes}:${whole}.${fraction}` : `${minutes}:${whole}`
}

export function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high))
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.ceil(bytes / 1024))} KB`
  const mib = bytes / 1024 / 1024
  return mib < 1024 ? `${mib.toFixed(1)} MB` : `${(mib / 1024).toFixed(1)} GB`
}
