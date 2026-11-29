import { test, expect } from '@playwright/test'

test.use({ timezoneId: 'Asia/Jakarta' })

// Mode Demo keeps no photos (LocalRepo.uploadFile stores nothing, getFileUrl returns null), so the photo ZIP is online
// only and is covered by the unit tests in src/features/settings/data. This checks Pengaturan still renders in Mode Demo.
test.describe('Foto di cadangan (SPEC 6.5)', () => {
  test('Pengaturan renders at 360 px and Mode Demo has no photo ZIP button', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await page.goto('/login')
    await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
    await page.waitForURL(/\/dashboard$/)
    await page.goto('/pengaturan')
    await expect(page.getByRole('button', { name: 'Unduh cadangan JSON' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Unduh foto KTP/ })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})
