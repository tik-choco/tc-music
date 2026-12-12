import { expect, test } from '@playwright/test'

const cases = [
  { name: 'Japanese, desktop', locale: 'ja-JP', viewport: { width: 1100, height: 850 }, room: 'ルーム' },
  { name: 'English, phone', locale: 'en-US', viewport: { width: 375, height: 740 }, room: 'Room' },
]

for (const { name, locale, viewport, room } of cases) {
  test.describe(name, () => {
    test.use({ locale, viewport })

    test('the shared-room guide opens the add form on the Room tab', async ({ page }) => {
      await page.goto('/')
      await page.getByTestId('connect-model').click()
      await expect(page.getByTestId('room-guide')).toBeVisible()
      await page.getByTestId('join-room').click()

      const form = page.locator('.connection-popup')
      await expect(form.getByRole('tab', { name: room, exact: true })).toHaveAttribute('aria-selected', 'true')
      await expect(form.getByRole('tab', { name: 'HTTP', exact: true })).toHaveAttribute('aria-selected', 'false')
      await expect(form.locator('.connection-room-id')).toBeVisible()
      await expect(form.locator('.connection-room-id')).toHaveValue('')
      await expect(form.locator('.connection-url')).toHaveCount(0)
    })
  })
}
