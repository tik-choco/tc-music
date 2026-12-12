function matches(bytes: Uint8Array, offset: number, text: string): boolean {
  return [...text].every((character, index) => bytes[offset + index] === character.charCodeAt(0))
}

export function sniffAudio(bytes: Uint8Array): string | null {
  if (matches(bytes, 0, 'RIFF') && matches(bytes, 8, 'WAVE')) return 'audio/wav'
  if (matches(bytes, 0, 'OggS')) return 'audio/ogg'
  if (matches(bytes, 0, 'fLaC')) return 'audio/flac'
  if (matches(bytes, 4, 'ftyp')) return 'audio/mp4'
  if (matches(bytes, 0, 'ID3')) return 'audio/mpeg'
  if (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 &&
    (bytes[1] & 0x18) !== 0x08 && (bytes[1] & 0x06) !== 0 &&
    (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c) return 'audio/mpeg'
  return null
}

export function audioMime(bytes: Uint8Array, reported: string): string {
  const type = reported.split(';')[0].toLowerCase().trim()
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm'
  return sniffAudio(bytes) ?? (/^audio\/[a-z0-9][a-z0-9.+-]{0,62}$/.test(type) ? type : 'audio/unknown')
}
