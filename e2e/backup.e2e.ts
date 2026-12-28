import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test.use({ locale: 'ja-JP' })

/** Half a second of silence as 8-bit mono PCM. */
function silentWav(): Buffer {
  const wav = Buffer.alloc(44 + 4000, 128)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(4000, 40)
  return wav
}

test('a project file survives cleared site data and never overwrites', async ({ page, browser }) => {
  await page.goto('/')
  await page.getByTestId('file-input').setInputFiles({ name: 'dummy-silence.wav', mimeType: 'audio/wav', buffer: silentWav() })
  await expect(page.getByTestId('clip')).toHaveCount(1)
  await page.getByLabel('トラック名').fill('架空の無音トラック')
  await page.getByLabel('トラック名').press('Enter')

  await page.getByTestId('settings').click()
  await page.getByTestId('settings-backup').click()
  const downloading = page.waitForEvent('download')
  await page.getByTestId('backup-project').click()
  const download = await downloading
  expect(download.suggestedFilename()).toMatch(/^無題のプロジェクト \d{4}-\d\d-\d\d\.tcmusic$/)
  const file = { name: 'dummy.tcmusic', mimeType: 'application/octet-stream', buffer: await readFile(await download.path()) }

  // A new context has none of the first one's site data.
  const context = await browser.newContext({ locale: 'ja-JP' })
  const fresh = await context.newPage()
  await fresh.goto('/')
  await fresh.getByRole('button', { name: 'プロジェクトをファイルに保存・復元' }).click()
  const status = fresh.getByTestId('backup-status')
  await fresh.getByTestId('backup-file').setInputFiles({ ...file, buffer: file.buffer.subarray(0, -1) })
  await expect(status).toContainText('壊れているか')
  await fresh.getByTestId('backup-file').setInputFiles(file)
  await expect(status).toContainText('復元しました：無題のプロジェクト（復元）')
  await fresh.getByTestId('backup-file').setInputFiles(file)
  await expect(status).toContainText('すでにあります')

  // The result must be visible without scrolling on a phone.
  await fresh.setViewportSize({ width: 360, height: 640 })
  await fresh.getByTestId('backup-file').setInputFiles({ ...file, buffer: Buffer.from('dummy') })
  await expect(status).toContainText('プロジェクトファイルではありません')
  await expect(status).toBeInViewport({ ratio: 1 })
  await fresh.keyboard.press('Escape')
  await expect(fresh.getByTestId('backup-dialog')).toHaveCount(0)
  await expect(fresh.getByRole('button', { name: 'プロジェクトをファイルに保存・復元' })).toBeFocused()

  await fresh.reload()
  await expect(fresh.getByLabel('トラック名')).toHaveValue('架空の無音トラック')
  await expect(fresh.getByTestId('clip')).not.toHaveClass(/missing/)
  await expect(fresh.getByTestId('play')).toBeEnabled()
  await expect(fresh.getByLabel('プロジェクト', { exact: true }).locator('option')).toHaveCount(2)
  await context.close()
})
