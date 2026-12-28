import { BACKUP_EXTENSION } from '../backup/file'

function filename(name: string, suffix: string): string {
  const sanitized = name
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '_')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
  const encoder = new TextEncoder()
  let size = 0
  let stem = ''
  for (const character of Array.from(sanitized).slice(0, 100)) {
    size += encoder.encode(character).byteLength
    if (size > 244 - suffix.length) break
    stem += character
  }
  let base = stem.replace(/[. ]+$/g, '') || 'TC Music'
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(base)) base = '_' + base
  return base + suffix
}

export function mp3Filename(name: string): string {
  return filename(name.replace(/\.mp3[. ]*$/i, ''), '.mp3')
}

export function backupFilename(name: string, now = new Date()): string {
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-')
  return filename(name, ` ${date}${BACKUP_EXTENSION}`)
}

export function downloadFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
