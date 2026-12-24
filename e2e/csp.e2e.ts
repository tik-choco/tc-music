import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

test.use({
  locale: 'ja-JP',
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  },
})

/** One second of a quiet 440 Hz tone as 16-bit mono PCM. */
function toneWav(): Buffer {
  const rate = 8000
  const wav = Buffer.alloc(44 + rate * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(rate * 2, 40)
  for (let i = 0; i < rate; i++) {
    wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 8000), 44 + i * 2)
  }
  return wav
}

async function watchViolations(page: Page): Promise<string[]> {
  const violations: string[] = []
  await page.exposeFunction('reportViolation', (text: string) => { violations.push(text) })
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      const { reportViolation } = window as unknown as { reportViolation(text: string): void }
      reportViolation(`${event.effectiveDirective} ${event.blockedURI}`)
    })
  })
  return violations
}

test('the main features run without policy violations', async ({ page }) => {
  const violations = await watchViolations(page)
  const workers: string[] = []
  const wasm: string[] = []
  page.on('worker', worker => { workers.push(worker.url()) })
  page.on('response', response => { if (response.url().endsWith('.wasm')) wasm.push(response.url()) })
  await page.goto('/')

  // The shared ID is stored through mistlib, whose engine is WASM.
  await expect.poll(() => wasm.length).toBeGreaterThan(0)
  await page.getByTestId('settings').click()
  await expect(page.locator('.identity-row code')).toContainText('did:key:')
  await page.keyboard.press('Escape')

  // mistlib hashes large vault blocks in a blob: worker. Saving to the vault
  // needs a paired mistl, so only check that such a worker can start.
  expect(await page.evaluate(() => new Promise(resolve => {
    const url = URL.createObjectURL(new Blob(['postMessage("ready")'], { type: 'text/javascript' }))
    const worker = new Worker(url)
    worker.onmessage = event => { resolve(event.data); worker.terminate() }
    worker.onerror = () => resolve('error')
  }))).toBe('ready')

  await page.getByTestId('file-input').setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: toneWav() })
  await expect(page.getByTestId('clip')).toHaveCount(1)

  await page.getByTestId('record').click()
  await page.waitForTimeout(500)
  await page.getByTestId('record-stop').click()
  await expect(page.getByTestId('clip')).toHaveCount(2)

  await page.getByTestId('play').click()
  await page.getByTestId('stop').click()

  const download = page.waitForEvent('download')
  await page.getByTestId('export-mp3').click()
  expect((await download).suggestedFilename()).toMatch(/\.mp3$/)
  expect(workers.some(url => url.includes('mp3.worker'))).toBe(true)
  expect(violations).toEqual([])
})

test('inline scripts, eval, plugins and <base> are blocked', async ({ page }) => {
  const violations = await watchViolations(page)
  await page.goto('/')
  const ran = await page.evaluate(async () => {
    const scope = window as unknown as { injected?: boolean }
    const script = document.createElement('script')
    script.textContent = 'window.injected = true'
    document.head.append(script)

    const base = document.createElement('base')
    base.href = 'https://example.invalid/'
    document.head.append(base)

    const plugin = document.createElement('object')
    plugin.data = '/favicon.svg'
    document.body.append(plugin)

    // Playwright lifts the eval ban while its own call runs, so use a page task.
    const evaluated = await new Promise<boolean>(resolve => setTimeout(() => {
      try { (0, eval)('1'); resolve(true) } catch { resolve(false) }
    }))
    return { inline: Boolean(scope.injected), evaluated, base: document.baseURI }
  })
  expect(ran).toEqual({ inline: false, evaluated: false, base: page.url() })
  await expect.poll(() => violations.map(text => text.split(' ')[0]).sort())
    .toEqual(['base-uri', 'object-src', 'script-src', 'script-src-elem'])
})
