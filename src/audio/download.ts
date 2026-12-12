export function mp3Filename(name: string): string {
  const sanitized = name
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '_')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
    .replace(/\.mp3$/i, '')
  const encoder = new TextEncoder()
  let size = 0
  let stem = ''
  for (const character of Array.from(sanitized).slice(0, 100)) {
    size += encoder.encode(character).byteLength
    if (size > 240) break
    stem += character
  }
  let base = stem.replace(/[. ]+$/g, '') || 'TC Music'
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(base)) base = '_' + base
  return base + '.mp3'
}

export function downloadMp3(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = mp3Filename(name)
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
