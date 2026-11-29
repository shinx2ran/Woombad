import { test, expect, type Page } from '@playwright/test'

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.use({ timezoneId: 'Asia/Jakarta' })

test.describe('Riwayat perubahan (SPEC 6.3)', () => {
  // Mode Demo (LocalRepo) records no audit rows, and the filters live in the online card only (they need the
  // server's audit_log): what the owner sees in Mode Demo is the explanation, without filters and without side scroll.
  test('Mode Demo: Pengaturan explains that changes are not recorded, no filters, no horizontal scroll', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await loginDemo(page)
    await page.goto('/pengaturan')
    await expect(page.getByRole('heading', { name: 'Pengaturan' }).first()).toBeVisible()

    await expect(page.getByText('Riwayat perubahan', { exact: true })).toBeVisible()
    await expect(page.getByText(/hanya dicatat di/)).toBeVisible()
    await expect(page.getByText('Di Mode Demo perubahan tidak dicatat.')).toBeVisible()
    await expect(page.getByLabel('Jenis data')).toHaveCount(0)
    await expect(page.getByLabel('Tampilkan perubahan otomatis')).toHaveCount(0)
    expect(await noSideScroll(page)).toBe(true)
  })
})
