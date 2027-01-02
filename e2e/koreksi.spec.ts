import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { fillMoney } from './money'

const SHOTS = join(process.cwd(), 'test-results', 'koreksi')

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
}

/** Mode Demo has one member: turn them into a staff member with or without "Boleh koreksi harga & tanggal". */
async function asStaff(page: Page, canCorrect: boolean) {
  await page.evaluate((flag) => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    for (const m of db.organization_members) Object.assign(m, { role: 'staff', input_only: false, can_correct: flag })
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
  }, canCorrect)
  await page.reload()
}

/** the demo's daily stay in room 102: 8 nights from 4 days ago, Rp 100.000 a night or the room's rate, paid in full */
async function openDailyStay(page: Page) {
  await page.goto('/sewa')
  await page.locator('[data-testid="lease-row"][data-room="102"]').getByRole('link').click()
  await page.waitForURL(/\/sewa\/[^/]+$/)
  await expect(page.getByRole('heading', { name: 'Kamar 102' })).toBeVisible()
}

const storedStay = (page: Page) =>
  page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    const lease = db.leases.find((l: { notes: string | null }) => l.notes?.startsWith('Tamu proyek'))
    const invoice = db.invoices.find((i: { lease_id: string }) => i.lease_id === lease.id)
    return { lease, invoice }
  })

const rupiah = (n: number) => new RegExp(`Rp\\s?${n.toLocaleString('id-ID').replace(/\./g, '\\.')}`)
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.use({ timezoneId: 'Asia/Jakarta' })

test.describe('Koreksi harga / tanggal (SPEC 7.37)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-22T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    mkdirSync(SHOTS, { recursive: true })
    await loginDemo(page)
  })

  test('a staff member with the flag corrects the total and the check-out date of a stay', async ({ page }) => {
    await asStaff(page, true)
    await openDailyStay(page)
    const before = await storedStay(page)
    const price: number = before.lease.price_per_period
    // 18 Okt + 8 nights: check-out 26 Okt; one night more
    await expect(page.getByText('26 Okt 2026').first()).toBeVisible()

    await page.getByRole('button', { name: 'Koreksi harga / tanggal' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByLabel('Tanggal masuk')).toHaveValue('2026-10-18')
    await expect(dialog.getByLabel('Tanggal keluar')).toHaveValue('2026-10-26')
    const save = dialog.getByRole('button', { name: 'Simpan koreksi' })
    await expect(save).toBeDisabled()

    await dialog.getByLabel('Tanggal keluar').fill('2026-10-27')
    await fillMoney(dialog.getByLabel('Total sewa'), String(price * 9))
    const changes = dialog.getByTestId('koreksi-changes')
    await expect(changes).toContainText('27 Okt 2026')
    await expect(changes).toContainText(rupiah(price * 9))
    await expect(dialog.getByTestId('koreksi-money')).toContainText('Kurang bayar')
    await expect(dialog.getByTestId('koreksi-money')).toContainText(rupiah(price))
    await dialog.getByLabel('Alasan (opsional)').fill('tambah satu malam')
    expect(await noSidewaysScroll(page)).toBe(true)
    await page.screenshot({ path: join(SHOTS, 'form.png') })
    await changes.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'changes.png') })
    await save.click()

    await expect(page.getByText(/Koreksi tersimpan\./)).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('27 Okt 2026').first()).toBeVisible()
    await expect(page.getByText(rupiah(price * 9)).first()).toBeVisible()
    await expect(page.getByText(/Koreksi 22 Okt 2026: tanggal keluar 26 Okt 2026 → 27 Okt 2026/)).toBeVisible()
    await page.screenshot({ path: join(SHOTS, 'after.png'), fullPage: true })

    const after = await storedStay(page)
    expect(after.lease.end_date).toBe('2026-10-26')
    expect(after.lease.price_per_period).toBe(price)
    expect(after.invoice.period_end).toBe('2026-10-26')
    expect(after.invoice.total_amount).toBe(price * 9)
    expect(after.invoice.status).toBe('partial')
    expect(after.lease.notes).toContain('alasan: tambah satu malam')
  })

  test('a staff member without the flag sees no "Koreksi" button, also not through the link', async ({ page }) => {
    await asStaff(page, false)
    await openDailyStay(page)
    await expect(page.getByRole('button', { name: /Koreksi/ })).toHaveCount(0)
    await page.goto(`${page.url()}?action=koreksi`)
    await expect(page.getByRole('heading', { name: 'Kamar 102' })).toBeVisible()
    await expect(page).not.toHaveURL(/action=/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Koreksi/ })).toHaveCount(0)
  })

  test('the link opens the screen for someone who may correct', async ({ page }) => {
    await openDailyStay(page)
    await page.goto(`${page.url()}?action=koreksi`)
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Koreksi harga / tanggal' })).toBeVisible()
  })
})
