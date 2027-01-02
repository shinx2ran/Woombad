import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { fillMoney } from './money'

/** Screenshots for a human look (test-results is git-ignored). */
const SHOTS = process.env.AUDIT_SHOTS ?? join(process.cwd(), 'test-results', 'audit-laporan')

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.use({ timezoneId: 'Asia/Jakarta' })

// SPEC 7.33.7: rent that is late but not invoiced yet. Mode Demo on 10 Nov 2026 has no such tenant. A daily guest
// ("Tamu Telat", Rp 180.000 / malam) checks in on 10 Nov paying one night, so he is paid through the night of 10 Nov and
// has no invoice for 11 Nov on. On 13 Nov: due 11 Nov, 3 nights (11, 12, 13), Rp 540.000, 2 days late.
test.describe('Belum ditagih (telat) (SPEC 7.33.7)', () => {
  test.beforeEach(async ({ page }) => {
    mkdirSync(SHOTS, { recursive: true })
    await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await page.goto('/login')
    await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
    await page.waitForURL(/\/dashboard$/)
    // the demo data exists once the board shows it; the tests below move the clock
    await expect(page.getByTestId('room-board')).toBeVisible()
  })

  async function checkInLateGuest(page: Page, total = '180000') {
    await page.getByTestId('board-tile').and(page.locator('[data-tone="vacant"]')).first().click()
    await page.getByRole('dialog').getByRole('button', { name: 'Check-in cepat' }).click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Nama penyewa').fill('Tamu Telat')
    await fillMoney(form.getByLabel('Total bayar'), total)
    // a price far from the room's rate asks for a confirmation first
    const sure = form.getByLabel('Saya sudah periksa, tetap simpan')
    if (await sure.isVisible()) await sure.check()
    await form.getByRole('button', { name: 'Simpan check-in' }).click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
  }

  test('nothing late and unbilled: no extra line on the dashboard or the report', async ({ page }) => {
    await expect(page.getByText('Piutang jatuh tempo')).toBeVisible()
    await expect(page.getByTestId('unbilled-late')).toHaveCount(0)
    await page.goto('/laporan')
    await expect(page.getByText('Piutang', { exact: true })).toBeVisible()
    await expect(page.getByTestId('kpi-unbilled-late')).toHaveCount(0)
    await expect(page.getByTestId('receivables-total-unbilled')).toHaveCount(0)
  })

  test('dashboard card, Laporan KPI and table show it apart from the invoice figures', async ({ page }) => {
    await checkInLateGuest(page)
    await page.clock.setFixedTime(new Date('2026-11-13T10:00:00+07:00'))
    await page.goto('/dashboard')

    // dashboard: a separate line, the invoice numbers stay as they were
    const line = page.getByTestId('unbilled-late')
    await expect(line).toHaveText('Belum ditagih (telat): ± Rp 540.000 · 1 kamar')
    await expect(page.getByText('Rp 0 belum jatuh tempo · total piutang Rp 6.025.000')).toBeVisible()
    expect(await noSideScroll(page)).toBe(true)
    await line.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'dashboard-card.png') })

    // Laporan: KPI under Piutang (invoice figure unchanged), table row and two totals
    await page.goto('/laporan')
    await expect(page.getByTestId('kpi-unbilled-late')).toHaveText('Belum ditagih (telat), per hari ini: ± Rp 540.000 · 1 kamar')
    await expect(page.getByText('Terlambat Rp 6.025.000 · Belum jatuh tempo Rp 0')).toBeVisible()
    const row = page.locator('tr', { hasText: 'Tamu Telat' })
    await expect(row).toContainText('Belum ditagih')
    await expect(row).toContainText('2 hari')
    await expect(row).toContainText('± Rp 540.000')
    await expect(row.getByRole('link', { name: 'Buka sewa' })).toHaveAttribute('href', /\/sewa\/.+/)
    // no phone number yet: the reminder button asks for it
    await expect(row.getByRole('link', { name: /Nomor HP Tamu Telat belum diisi/ })).toBeVisible()
    await expect(page.getByTestId('receivables-total-invoices')).toContainText('Rp 6.025.000')
    await expect(page.getByTestId('receivables-total-unbilled')).toContainText('± Rp 540.000')
    await row.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'laporan-table.png') })
  })

  // a 9-digit amount (Rp 150.xxx.xxx) in the two-column grid of a phone: shrinks, then wraps, never clipped
  test('a 9-digit amount is not clipped on the dashboard or the Laporan KPI cards at 360 px', async ({ page }) => {
    await checkInLateGuest(page, '150000000')
    for (const path of ['/dashboard', '/laporan']) {
      await page.goto(path)
      const values = page.getByTestId('stat-value')
      await expect(values.first()).toBeVisible()
      await expect(values.filter({ hasText: /Rp 1\d\d\.\d{3}\.\d{3}/ }).first()).toBeVisible()
      expect(await noSideScroll(page), path).toBe(true)
      const clipped = await values.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent))
      expect(clipped, path).toEqual([])
    }
  })

  test('due today is not late yet; one day later it is 2 nights, Rp 360.000', async ({ page }) => {
    await checkInLateGuest(page)
    await page.clock.setFixedTime(new Date('2026-11-11T10:00:00+07:00'))
    await page.goto('/dashboard')
    // due 11 Nov is today: not late yet
    await expect(page.getByTestId('unbilled-late')).toHaveCount(0)
    await page.clock.setFixedTime(new Date('2026-11-12T10:00:00+07:00'))
    await page.goto('/dashboard')
    await expect(page.getByTestId('unbilled-late')).toHaveText('Belum ditagih (telat): ± Rp 360.000 · 1 kamar')
  })
})

const rupiah = (text: string): number => Number(text.replace(/[^\d]/g, ''))
const TABS = ['Harian', 'Mingguan', 'Bulanan', 'Tahunan', 'Kustom'] as const

// SPEC 7.33.9 and 7.33.11 (Laporan on a phone). Mode Demo on 10 Nov 2026.
test.describe('Laporan di HP, 360x780 (SPEC 7.33.9, 7.33.11)', () => {
  test.beforeEach(async ({ page }) => {
    mkdirSync(SHOTS, { recursive: true })
    await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await page.goto('/login')
    await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
    await page.waitForURL(/\/dashboard$/)
    await page.goto('/laporan')
    await expect(page.getByTestId('rent-by-type')).toBeVisible()
  })

  test('every tab has no sideways scroll', async ({ page }) => {
    for (const tab of TABS) {
      await page.getByRole('tab', { name: tab }).click()
      await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByTestId('rent-by-room')).toBeVisible()
      expect(await noSideScroll(page), `tab ${tab}`).toBe(true)
    }
  })

  test('both cards add up to the rent income of the Pendapatan card, on every tab', async ({ page }) => {
    for (const tab of TABS) {
      await page.getByRole('tab', { name: tab }).click()
      await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
      const rentLine = await page.getByText(/^Sewa Rp [\d.]+ · Lain/).first().innerText()
      const rent = rupiah(/^Sewa (Rp [\d.]+)/.exec(rentLine)![1]!)
      const byType = rupiah(await page.getByTestId('rent-by-type-total').locator('td').nth(1).innerText())
      const byRoom = rupiah(await page.getByTestId('rent-by-room-total').locator('td').nth(1).innerText())
      expect(byType, `per jenis, tab ${tab}`).toBe(rent)
      expect(byRoom, `per kamar, tab ${tab}`).toBe(rent)
      // the rows really add up to the total shown
      const typeRows = page.getByTestId('rent-by-type').locator('tbody tr')
      let typeSum = 0
      for (let i = 0; i < (await typeRows.count()); i++) typeSum += rupiah(await typeRows.nth(i).locator('td').nth(1).innerText())
      expect(typeSum, `rows per jenis, tab ${tab}`).toBe(rent)
      const roomRows = page.getByTestId('rent-by-room').locator('tbody tr')
      let roomSum = 0
      for (let i = 0; i < (await roomRows.count()); i++) roomSum += rupiah(await roomRows.nth(i).locator('td').nth(1).innerText())
      expect(roomSum, `rows per kamar, tab ${tab}`).toBe(rent)
    }
  })

  test('Bulanan Nov 2026: the demo money by hand, rows sorted, columns for a phone', async ({ page }) => {
    // Rp 6.515.000 rent in 5 payments (1-10 Nov); the three jenis rows are always there
    const type = page.getByTestId('rent-by-type')
    await expect(type.locator('tbody tr')).toHaveCount(3)
    await expect(type.getByRole('row', { name: /^Harian/ })).toContainText('Rp 1.040.000')
    await expect(type.getByRole('row', { name: /^Mingguan/ })).toContainText('Rp 0')
    await expect(type.getByRole('row', { name: /^Bulanan/ })).toContainText('Rp 5.475.000')
    await expect(page.getByTestId('rent-by-type-total')).toContainText('Rp 6.515.000')
    // the shares add up to 100%
    const shares = await type.locator('tbody tr').evaluateAll((rows) => rows.map((r) => Number((r.lastElementChild?.textContent ?? '0').replace('%', ''))))
    expect(shares.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(99)

    const room = page.getByTestId('rent-by-room')
    const rows = room.locator('tbody tr')
    await expect(rows).toHaveCount(10) // the demo has 10 rooms
    const amounts: number[] = []
    for (let i = 0; i < (await rows.count()); i++) amounts.push(rupiah(await rows.nth(i).locator('td').nth(1).innerText()))
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a))
    expect(amounts[amounts.length - 1]).toBe(0) // rooms without income stay at the bottom
    // phone: kamar, pendapatan, % hunian; the other two columns start at sm
    await expect(room.getByRole('columnheader', { name: 'Kamar' })).toBeVisible()
    await expect(room.getByRole('columnheader', { name: 'Pendapatan' })).toBeVisible()
    await expect(room.getByRole('columnheader', { name: '% hunian' })).toBeVisible()
    await expect(room.getByRole('columnheader', { name: 'Malam terisi' })).toBeHidden()
    await expect(room.getByRole('columnheader', { name: 'Rata-rata per malam' })).toBeHidden()
    await expect(room.getByText('Sewa yang pindah kamar dihitung di kamar terakhirnya.')).toBeVisible()
    await room.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'laporan-per-kamar-360.png') })
    // tablet: all five columns
    await page.setViewportSize({ width: 820, height: 1180 })
    await expect(room.getByRole('columnheader', { name: 'Malam terisi' })).toBeVisible()
    await expect(room.getByRole('columnheader', { name: 'Rata-rata per malam' })).toBeVisible()
    // 1..10 Nov = 10 nights. 101: monthly Rp 1.900.000, 10 nights -> Rp 190.000 a night. 102: the project guest, daily
    // Rp 1.040.000 for 5 nights (6..10 Nov) -> Rp 208.000, 50%. 202 is in maintenance: no %, no night, no average.
    await expect(rows.nth(0)).toContainText('101')
    await expect(rows.nth(0).locator('td')).toHaveText([/^101/, 'Rp 1.900.000', '100%', '10', 'Rp 190.000'])
    await expect(rows.nth(3).locator('td')).toHaveText([/^102/, 'Rp 1.040.000', '50%', '5', 'Rp 208.000'])
    await expect(room.getByRole('row', { name: /^202/ }).locator('td')).toHaveText([/^202.*Perbaikan/, 'Rp 0', '–', '0', '–'])
    // a room occupied but paid in an earlier month: a night average of Rp 0; a room with no night: a dash
    await expect(room.getByRole('row', { name: /^A3/ }).locator('td')).toHaveText([/^A3/, 'Rp 0', '0%', '0', '–'])
    await room.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'laporan-per-kamar-820.png') })
  })

  test('Ringkasan per kos: Laba is visible without sideways scrolling', async ({ page }) => {
    await page.getByRole('tab', { name: 'Bulanan' }).click()
    const card = page.locator('.print-break-inside-avoid', { has: page.getByRole('heading', { name: 'Ringkasan per kos' }) })
    const laba = card.getByRole('columnheader', { name: 'Laba' })
    await expect(laba).toBeVisible()
    const box = (await laba.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(360)
    const scroller = card.locator('.overflow-x-auto')
    expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(card.getByRole('columnheader', { name: 'Pendapatan' })).toBeVisible()
    await laba.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'ringkasan-per-kos-360.png') })
  })

  test('period controls are not sticky on a phone, sticky from md', async ({ page }) => {
    const controls = page.getByRole('tablist', { name: 'Preset periode' }).locator('..').locator('..')
    expect(await controls.evaluate((el) => getComputedStyle(el).position)).toBe('static')
    await page.mouse.wheel(0, 900)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
    expect(await controls.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(0)
    await page.setViewportSize({ width: 820, height: 1180 })
    expect(await controls.evaluate((el) => getComputedStyle(el).position)).toBe('sticky')
  })

  test('no delta when the previous period is 0', async ({ page }) => {
    // Tahunan 2026 vs 2025: nothing was earned in 2025, so "▲ Rp 50.515.000" says nothing
    await page.getByRole('tab', { name: 'Tahunan' }).click()
    const kpi = page.getByRole('region', { name: 'Ringkasan angka' })
    await expect(kpi).toContainText('Rp 50.515.000')
    await expect(kpi).not.toContainText('▲ Rp')
    await expect(kpi).toContainText('vs periode lalu')
    // a month that has a previous month keeps its delta, with the percentage (Nov to date 6.515.000 vs Okt 7.500.000)
    await page.getByRole('tab', { name: 'Bulanan' }).click()
    await expect(kpi).toContainText('▼ Rp 985.000 (13%)')
  })
})

// "Belum ditagih (telat)" on the demo data. The demo is seeded relative to the day of the first login, so the clock is
// moved AFTER login (a clock set before login only moves the seed with it): on 10 Jan 2027 the demo tenants are past
// the periods they paid.
test.describe('Belum ditagih (telat) with the demo tenants a month later', () => {
  test('dashboard and the receivables table show it', async ({ page }) => {
    mkdirSync(SHOTS, { recursive: true })
    await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await page.goto('/login')
    await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
    await page.waitForURL(/\/dashboard$/)
    // The demo data is written a moment after the URL changes. The clock may only move once it exists (the board shows
    // it): on a slow machine the seed was otherwise built for January and nobody was late.
    await expect(page.getByTestId('room-board')).toBeVisible()
    await page.clock.setFixedTime(new Date('2027-01-10T10:00:00+07:00'))
    await page.goto('/dashboard')
    const line = page.getByTestId('unbilled-late')
    await expect(line).toBeVisible()
    await expect(line).toHaveText(/^Belum ditagih \(telat\): ± Rp [\d.]+ · \d+ kamar$/)
    expect(await noSideScroll(page)).toBe(true)
    const dash = rupiah((await line.innerText()).split('±')[1]!.split('·')[0]!)
    expect(dash).toBeGreaterThan(0)
    await line.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'telat-dashboard.png') })

    await page.goto('/laporan')
    await expect(page.getByTestId('kpi-unbilled-late')).toContainText('Belum ditagih (telat), per hari ini')
    const total = page.getByTestId('receivables-total-unbilled')
    await expect(total).toBeVisible()
    expect(rupiah(await total.innerText())).toBe(dash)
    await expect(page.locator('tr', { hasText: 'Belum ditagih' }).first()).toBeVisible()
    for (const tab of TABS) {
      await page.getByRole('tab', { name: tab }).click()
      expect(await noSideScroll(page), `tab ${tab}`).toBe(true)
    }
    await total.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'telat-laporan.png') })
  })
})
