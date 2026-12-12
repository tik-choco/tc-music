export async function assetId(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return 'f:' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}
