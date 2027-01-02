import { test, expect, type Page } from '@playwright/test'

// Daftar tunggu for a "Hanya input" member (SPEC 7.7), in Mode Demo on a small phone. Invented people.

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
}

/** Mode Demo has one member: turn them into a "Hanya input" staff member in the demo data (as e2e/catat.spec.ts does). */
async function asInputOnly(page: Page) {
  await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    for (const m of db.organization_members) Object.assign(m, { role: 'staff', input_only: true })
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
  })
  await page.reload()
}

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
/** every button of the simple screens is tall enough for a thumb */
const shortButtons = (page: Page) =>
  page.getByTestId('waitlist-simple').evaluate((root) => [...root.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().height < 56).map((b) => b.textContent))

test.use({ timezoneId: 'Asia/Jakarta' })

test('add an entry, see its computed check-out, turn it into a check-in', async ({ page }) => {
  // Friday
  await page.clock.setFixedTime(new Date('2027-01-01T10:00:00+07:00'))
  await page.setViewportSize({ width: 360, height: 780 })
  await loginDemo(page)
  await asInputOnly(page)

  await page.getByRole('link', { name: 'Daftar tunggu', exact: true }).click()
  await page.waitForURL(/\/daftar-tunggu$/)
  await page.getByRole('button', { name: 'Tambah daftar tunggu' }).click()
  const form = page.getByTestId('waitlist-simple-form')
  await expect(form.getByRole('button', { name: 'Foto KTP' })).toBeVisible()
  await form.getByLabel('Nama').fill('Tamu Contoh')
  await form.getByLabel('Nomor HP').fill('0812-0000-0099')
  await form.getByRole('radio', { name: 'Besok' }).click()
  await form.getByRole('button', { name: 'Tambah malam' }).click()
  await form.getByRole('button', { name: 'Tambah malam' }).click()
  await expect(form.getByTestId('wl-checkout')).toHaveText('Keluar Selasa, 5 Jan')
  expect(await shortButtons(page)).toEqual([])
  expect(await noSidewaysScroll(page)).toBe(true)
  await form.getByRole('button', { name: 'Simpan daftar tunggu' }).click()
  await expect(page.getByTestId('waitlist-saved')).toContainText('Tamu Contoh masuk daftar tunggu.')
  await page.getByRole('button', { name: 'Kembali ke daftar tunggu' }).click()

  const card = page.locator('[data-testid="waitlist-entry"][data-name="Tamu Contoh"]')
  await expect(card).toContainText('Mau masuk: Sabtu, 2 Jan')
  await expect(card).toContainText('3 malam, keluar Selasa, 5 Jan')
  await expect(card).toContainText('Dicatat hari ini')
  expect(await shortButtons(page)).toEqual([])
  expect(await noSidewaysScroll(page)).toBe(true)

  await card.getByRole('button', { name: 'Jadikan check-in' }).click()
  await page.getByTestId('waitlist-rooms').getByRole('button', { name: /^Pilih kamar/ }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Nama penyewa')).toHaveValue('Tamu Contoh')
  await expect(dialog.getByLabel('Tanggal check-in')).toHaveValue('2027-01-02')
  await expect(dialog.getByLabel('Jumlah malam')).toHaveValue('3')
  await dialog.getByRole('button', { name: 'Simpan check-in' }).click()
  // SPEC 7.38: the entry in one sentence before it is saved
  await expect(dialog.getByTestId('confirm-sentence')).toContainText('atas nama Tamu Contoh')
  await dialog.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(page.getByTestId('waitlist-saved')).toContainText('untuk Tamu Contoh tersimpan.')
  await page.getByRole('button', { name: 'Kembali ke daftar tunggu' }).click()

  await expect(card).toHaveCount(0)
  await page.getByRole('button', { name: /^Sudah selesai/ }).click()
  const done = page.locator('[data-testid="waitlist-done-entry"][data-name="Tamu Contoh"]')
  await expect(done).toContainText('Sudah dapat kamar')
  await done.getByRole('link', { name: 'Lihat sewa' }).click()
  await page.waitForURL(/\/sewa\//)
})

test('the planner stays closed to them', async ({ page }) => {
  await loginDemo(page)
  await asInputOnly(page)
  await page.goto('/rencana')
  await page.waitForURL(/\/catat$/)
})
