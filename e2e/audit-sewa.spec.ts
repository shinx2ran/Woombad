import { test, expect, type Page } from '@playwright/test'
import { fillMoney } from './money'

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
}

/** A stay from today (10 Nov) on a vacant room, paid `total`, ending on its lease page. */
async function checkIn(page: Page, name: string, kind: 'Mingguan' | 'Bulanan', total: number) {
  const vacant = page.getByTestId('board-tile').and(page.locator('[data-tone="vacant"]')).first()
  await vacant.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Check-in cepat' }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Nama penyewa').fill(name)
  await form.getByRole('radio', { name: new RegExp(kind) }).click()
  await fillMoney(form.getByLabel('Total bayar'), String(total))
  await form.getByRole('button', { name: 'Simpan check-in' }).click()
  await page.waitForURL(/\/sewa\/[^/]+$/)
}

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.use({ timezoneId: 'Asia/Jakarta' })

// SPEC 7.33.2, 7.33.5, 7.33.10: the lease page's main action, the order of Lainnya, the unused nights at an early check-out
test.describe('Halaman sewa: bayar, urutan menu, checkout dini (SPEC 7.33.2, 7.33.5, 7.33.10)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await loginDemo(page)
  })

  test('a lease with an unpaid invoice: Catat pembayaran is the main button, Checkout the third menu item; paying ends in the success state', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await checkIn(page, 'Tamu Tagihan Baru', 'Mingguan', 1_000_000)
    // nothing owed: Buat tagihan berikutnya stays the main button
    await expect(page.getByTestId('lease-primary-action')).toHaveText('Buat tagihan berikutnya')
    await page.getByRole('button', { name: 'Buat tagihan berikutnya' }).click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('button', { name: 'Buat tagihan', exact: true }).click()
    // the bill is made and its share sheet opens: close it
    await expect(sheet.getByRole('heading', { name: /Kirim tagihan/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // something owed: the roles swap
    const primary = page.getByTestId('lease-primary-action')
    await expect(primary).toHaveText('Catat pembayaran')
    await expect(page.getByRole('button', { name: 'Buat tagihan berikutnya' })).not.toHaveAttribute('data-testid', 'lease-primary-action')
    const bg = (name: string) => page.getByRole('button', { name }).evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(await bg('Catat pembayaran')).not.toBe(await bg('Buat tagihan berikutnya'))
    expect(await noHorizontalScroll(page)).toBe(true)

    // Lainnya: Perpanjang, Bayar & perpanjang, Checkout, Biaya tambahan, ...
    await page.getByRole('button', { name: 'Aksi sewa' }).click()
    const items = page.getByRole('menuitem')
    await expect(items.nth(0)).toContainText('Perpanjang')
    await expect(items.nth(1)).toContainText('Bayar & perpanjang')
    await expect(items.nth(2)).toContainText('Checkout')
    await expect(items.nth(3)).toContainText('Biaya tambahan')
    await expect(items.nth(4)).toContainText('Catat deposit diterima')
    await expect(items.nth(5)).toContainText('Pindah kamar')
    await page.keyboard.press('Escape')

    // paying the whole invoice still ends with the success state
    await primary.click()
    const pay = page.getByRole('dialog')
    await pay.getByRole('button', { name: 'Simpan pembayaran' }).click()
    await expect(page.getByText('Pembayaran dicatat (Lunas)')).toBeVisible()
    await expect(pay.getByRole('heading', { name: 'Pembayaran tercatat' })).toBeVisible()
    await expect(pay).toContainText('Tagihan lunas.')
    await pay.getByRole('button', { name: 'Selesai' }).click()
    await expect(page.getByTestId('lease-primary-action')).toHaveText('Buat tagihan berikutnya')
    expect(errors).toEqual([])
  })

  test('early check-out of a paid monthly tenant: the unused paid nights are named once, nothing is prefilled', async ({ page }) => {
    // monthly from 10 Nov, Rp 1.500.000 paid: 10 Nov - 9 Dec (30 nights)
    await checkIn(page, 'Tamu Bulanan Dini', 'Bulanan', 1_500_000)
    await page.getByRole('button', { name: 'Aksi sewa' }).click()
    await page.getByRole('menuitem', { name: /^Checkout/ }).click()
    const checkout = page.getByRole('dialog')
    await expect(checkout.getByRole('heading', { name: 'Checkout penyewa' })).toBeVisible()
    await checkout.getByLabel('Tanggal checkout').fill('2026-11-12')
    // nights 12 Nov - 9 Dec = 28; floor(1.500.000 x 28 / 30) = 1.400.000
    const box = checkout.getByTestId('checkout-unused')
    await expect(box).toContainText('Sudah dibayar sampai malam 9 Des: 28 malam (Rp 1.400.000) belum terpakai bila check-out 12 Nov.')
    await expect(box).toContainText("catat sebagai pengeluaran 'Pengembalian Sewa'")
    await expect(checkout).not.toContainText('Sudah lunas untuk periode sejak hari checkout')
    expect(await noHorizontalScroll(page)).toBe(true)
    // the night after the last paid one: nothing left unused
    await checkout.getByLabel('Tanggal checkout').fill('2026-12-10')
    await expect(checkout.getByTestId('checkout-unused')).toHaveCount(0)
    await checkout.getByRole('button', { name: 'Batal' }).click()
  })

  test('tablet 820 x 1180: the unused-nights box fits', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 })
    await checkIn(page, 'Tamu Tablet Bulanan', 'Bulanan', 1_500_000)
    await page.getByRole('button', { name: 'Aksi sewa' }).click()
    await page.getByRole('menuitem', { name: /^Checkout/ }).click()
    const checkout = page.getByRole('dialog')
    await checkout.getByLabel('Tanggal checkout').fill('2026-11-12')
    await expect(checkout.getByTestId('checkout-unused')).toBeVisible()
    expect(await noHorizontalScroll(page)).toBe(true)
  })
})
