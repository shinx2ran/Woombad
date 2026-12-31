import { test, expect, type Page } from '@playwright/test'
import { fillMoney } from './money'

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
}

const cards = (page: Page) => page.getByTestId('intake-card')
const box = (page: Page) => page.getByLabel('Tempel pesan WhatsApp di sini')

async function openCatat(page: Page) {
  await page.getByRole('link', { name: 'Catat', exact: true }).click()
  await page.waitForURL(/\/catat$/)
  await expect(page.getByRole('list', { name: 'Daftar kamar' })).toContainText('Terisi: Budi Santoso')
}

test.use({ timezoneId: 'Asia/Jakarta' })

test.describe('Catat: tempel pesan (SPEC 7.36)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-29T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await loginDemo(page)
  })

  test('a pasted check-in fills Check-in cepat, which saves the lease', async ({ page }) => {
    await openCatat(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await box(page).fill('check in kamar a3\nimran\ntanggal 28 des sampai tanggal 4 (7 hari)\nbayar 950 rb dan deposit 200rb. bayar cash tunai')
    await page.getByRole('button', { name: 'Baca pesan' }).click()

    await expect(page.getByText('Dibaca tanpa AI, periksa lebih teliti.')).toBeVisible()
    await expect(cards(page)).toHaveCount(1)
    const card = cards(page).first()
    for (const value of ['A3', 'Imran', '28 Des 2026', '7 malam', 'Rp 950.000', 'Rp 200.000', 'Tunai']) await expect(card).toContainText(value)
    // 950.000 does not split over 7 nights: the person types the total
    await expect(card).toContainText('tidak habis dibagi 7 malam')

    await card.getByRole('button', { name: 'Lanjut check-in' }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByRole('heading', { name: 'Check-in cepat · Kamar A3' })).toBeVisible()
    await expect(form.getByLabel('Nama penyewa')).toHaveValue('Imran')
    await expect(form.getByLabel('Tanggal check-in')).toHaveValue('2026-12-28')
    await expect(form.getByLabel('Jumlah malam')).toHaveValue('7')
    await expect(form.getByLabel('Total bayar')).toHaveValue('')
    await expect(form.getByLabel('Uang jaminan (deposit)')).toHaveValue('200.000')
    await expect(form.getByLabel('Metode')).toHaveValue('cash')
    await fillMoney(form.getByLabel('Total bayar'), '950000')

    await form.getByRole('button', { name: 'Simpan check-in' }).click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
    await expect(page.getByRole('heading', { name: 'Kamar A3' })).toBeVisible()
    await expect(page.getByText('28 Des 2026 – 4 Jan 2027 · 7 malam')).toBeVisible()

    // back on Catat the message is still there, and the card now says the room is taken
    await openCatat(page)
    await expect(cards(page).first()).toContainText('terisi: Imran')
    await expect(page.getByRole('list', { name: 'Daftar kamar' })).toContainText('Terisi: Imran, sampai 4 Jan 2027')
  })

  test('a shared check-out and expense: the message fills the box, the lease opens, the expense saves once', async ({ page }) => {
    const message = 'hari ini a1 sudah checkout, deposit sudah dikembalikan\n\nbeli sabun hari ini 25rb cash'
    await page.goto(`/catat?title=WhatsApp&text=${encodeURIComponent(message)}`)
    await expect(box(page)).toHaveValue(message)
    await expect(page).toHaveURL(/\/catat$/)
    await page.getByRole('button', { name: 'Baca pesan' }).click()
    await expect(cards(page)).toHaveCount(2)

    const expense = cards(page).filter({ hasText: 'Pengeluaran' })
    await expense.getByRole('button', { name: 'Catat pengeluaran' }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByLabel('Jumlah')).toHaveValue('25.000')
    await expect(form.getByLabel('Deskripsi')).toHaveValue('Beli sabun')
    await expect(form.getByLabel('Tanggal')).toHaveValue('2026-12-29')
    await form.getByLabel(/^Kos/).selectOption({ label: 'Kos Melati' })
    await form.getByRole('button', { name: 'Simpan' }).click()
    await expect(expense).toContainText('Sudah dicatat')

    const out = cards(page).filter({ hasText: 'Check-out' })
    await expect(out).toContainText('sudah dikembalikan')
    await expect(out).toContainText('Sewa aktif: Budi Santoso')
    await out.getByRole('button', { name: 'Buka sewa untuk check-out' }).click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
    await expect(page.getByRole('heading', { name: 'Kamar A1' })).toBeVisible()
  })

  test('text that reports nothing gives no entries; the empty forms stay one tap away', async ({ page }) => {
    await openCatat(page)
    await box(page).fill('asdf qwer zxcv')
    await page.getByRole('button', { name: 'Baca pesan' }).click()
    await expect(page.getByText('Tidak ada kejadian yang dikenali.')).toBeVisible()
    await expect(cards(page)).toHaveCount(0)

    await page.getByRole('button', { name: 'Check-in cepat' }).click()
    await page.getByRole('dialog').getByRole('button', { name: /^B3/ }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByRole('heading', { name: 'Check-in cepat · Kamar B3' })).toBeVisible()
    await expect(form.getByLabel('Nama penyewa')).toHaveValue('')
    await expect(form.getByTestId('quick-checkin-note')).toHaveCount(0)
  })
})
