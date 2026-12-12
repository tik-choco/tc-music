export function readPreference(key: string): string | null {
  try {
    return localStorage.getItem(`tc-music:${key}`)
  } catch {
    return null
  }
}

export function writePreference(key: string, value: string): void {
  try {
    localStorage.setItem(`tc-music:${key}`, value)
  } catch {
    // Preferences can fall back to their defaults when browser storage is disabled.
  }
}
