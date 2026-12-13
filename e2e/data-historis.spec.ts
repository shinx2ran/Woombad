import { test, expect, type Page } from '@playwright/test'

// SPEC 7.34: data historis. Mode Demo on 10 Nov 2026 has eight rows d1..d8 in 2024 (two years before today's year):
// Dihitung 7 baris Rp 10.800.000 (one of them Perlu dicek Rp 1.600.000), Tidak dihitung 1 baris Rp 1.500.000.

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.use({ timezoneId: 'Asia/Jakarta' })

test.describe('Data historis (SPEC 7.34)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
    await page.goto('/login')
    await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
    await page.waitForURL(/\/dashboard$/)
    await expect(page.getByTestId('room-board')).toBeVisible()
  })

  async function expectTotals(page: Page, t: { counted: string; review: string; excluded: string; source: string }) {
    await expect(page.getByTestId('history-total-counted')).toContainText(t.counted)
    await expect(page.getByTestId('history-total-review')).toContainText(t.review)
    await expect(page.getByTestId('history-total-excluded')).toContainText(t.excluded)
    await expect(page.getByTestId('history-total-source')).toContainText(t.source)
  }

  test('the page shows the four totals of the demo rows', async ({ page }) => {
    await page.goto('/laporan/historis')
    await expect(page.getByRole('heading', { name: 'Data historis' })).toBeVisible()
    await expectTotals(page, {
      counted: 'Rp 10.800.0007 baris',
      review: 'Rp 1.600.0001 baris',
      excluded: 'Rp 1.500.0001 baris',
      source: 'Rp 12.300.0008 baris',
    })
    // the latest (only) year is chosen, its months are listed with a total row, and a tap on a month filters the list
    await expect(page.getByTestId('history-months-total')).toContainText('8')
    await page.getByTestId('history-month-2024-04').click()
    await expect(page.getByTestId('history-range')).toHaveText('Menampilkan 1–2 dari 2')
    await page.getByTestId('history-month-2024-04').click()
    await expect(page.getByTestId('history-range')).toHaveText('Menampilkan 1–8 dari 8')
  })

  test('changing a row to Tidak dihitung needs a reason, then saves, updates the totals and survives a reload', async ({ page }) => {
    await page.goto('/laporan/historis')
    await expect(page.getByTestId('history-total-counted')).toContainText('7 baris')
    await page.getByTestId('history-edit-d1').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Tidak dihitung').check()
    await dialog.getByRole('button', { name: 'Simpan' }).click()
    await expect(dialog.getByText('Alasan wajib diisi.')).toBeVisible()
    await expect(page.getByTestId('history-total-counted')).toContainText('Rp 10.800.000')

    await dialog.getByLabel('Alasan').fill('Sudah tercatat sebagai pembayaran Woombad')
    await dialog.getByRole('button', { name: 'Simpan' }).click()
    await expect(page.getByText('Status diperbarui')).toBeVisible()
    await expectTotals(page, {
      counted: 'Rp 9.300.0006 baris',
      review: 'Rp 1.600.0001 baris',
      excluded: 'Rp 3.000.0002 baris',
      source: 'Rp 12.300.0008 baris',
    })

    await page.reload()
    await expect(page.getByTestId('history-total-counted')).toContainText('Rp 9.300.0006 baris')
    await expect(page.getByTestId('history-row-d1')).toContainText('Sudah tercatat sebagai pembayaran Woombad')
  })

  test('Laporan: a range over 2024 shows Historis and the Data historis card; the current month shows none', async ({ page }) => {
    await page.goto('/laporan?preset=custom&from=2024-01-01&to=2024-12-31')
    await expect(page.getByText('Sewa Rp 0 · Lain Rp 0 · Historis Rp 10.800.000')).toBeVisible()
    const card = page.getByTestId('history-card')
    await expect(card).toContainText('Pemasukan dari aplikasi sebelumnya yang dihitung dalam periode ini: Rp 10.800.000 (7 baris).')
    await expect(card.getByRole('link', { name: 'Buka data historis' })).toHaveAttribute('href', '/laporan/historis')
    await expect(page.getByText('Ditambah pemasukan historis (aplikasi sebelumnya): Rp 10.800.000')).toBeVisible()

    await page.goto('/laporan')
    await expect(page.getByTestId('history-card')).toContainText('Tidak ada pemasukan historis dalam periode ini.')
    await expect(page.getByText('Historis Rp')).toHaveCount(0)
    await expect(page.getByText('Ditambah pemasukan historis')).toHaveCount(0)
  })

  test('at 360 px the page has no horizontal scroll', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    await page.goto('/laporan/historis')
    await expect(page.getByTestId('history-rows')).toBeVisible()
    expect(await noSideScroll(page)).toBe(true)
    await page.getByTestId('history-edit-d2').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    expect(await noSideScroll(page)).toBe(true)
  })
})
