import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'

const SHOTS = join(process.cwd(), 'test-results', 'riwayat-staf')

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
}

/** Mode Demo records no history: add a staff member and the rows their actions would leave (SPEC 7.39). */
async function seedHistory(page: Page) {
  const leaseId = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    const org = db.organizations[0].id
    const lease = db.leases.find((l: { notes: string | null }) => l.notes?.startsWith('Tamu proyek'))
    db.organization_members.push({ id: 'm-staf', org_id: org, user_id: 'staf-1', email: 'staf@contoh.id', role: 'staff', input_only: true, can_correct: true, created_at: '2026-12-01T00:00:00.000Z' })
    const row = (id: string, time: string, table: string, action: string, rowId: string, oldData: object | null, newData: object | null) => ({
      id, org_id: org, table_name: table, row_id: rowId, action, changed_by: 'staf-1', changed_by_email: 'staf@contoh.id', changed_at: time, old_data: oldData, new_data: newData,
    })
    const payment = { property_id: lease.property_id, lease_id: lease.id, invoice_id: 'inv-x', amount: 250_000, paid_at: '2027-01-05', method: 'cash', kind: 'rent' }
    db.audit_log.push(
      row('h1', '2027-01-05T02:10:00.000Z', 'payments', 'insert', 'pay-x', null, payment),
      row('h2', '2027-01-04T07:30:00.000Z', 'leases', 'update', lease.id, { ...lease, price_per_period: 250_000 }, { ...lease, price_per_period: 300_000 }),
      row('h3', '2027-01-02T01:00:00.000Z', 'expenses', 'delete', 'exp-x', { property_id: lease.property_id, lease_id: null, category: 'supplies', amount: 25_000, description: 'Sabun cuci', expense_date: '2027-01-02' }, null),
    )
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
    return lease.id as string
  })
  await page.reload()
  await expect(page.getByTestId('room-board')).toBeVisible()
  return leaseId
}

/** the demo user becomes an ordinary staff member, with or without "Hanya input" */
async function asStaff(page: Page, inputOnly: boolean) {
  await page.evaluate((flag) => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    for (const m of db.organization_members) Object.assign(m, { role: 'staff', input_only: flag })
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
  }, inputOnly)
  await page.reload()
}

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.use({ timezoneId: 'Asia/Jakarta' })

test.describe('Riwayat staf (SPEC 7.39)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-05T12:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    mkdirSync(SHOTS, { recursive: true })
    await loginDemo(page)
  })

  test('the owner reads what a staff member did and opens the stay from a line', async ({ page }) => {
    const leaseId = await seedHistory(page)
    await page.getByRole('link', { name: /Riwayat staf/ }).click()
    await page.waitForURL(/\/laporan\/riwayat-staf$/)

    const lines = page.getByTestId('staff-action')
    await expect(lines).toHaveCount(3)
    await expect(lines.nth(0)).toContainText('09.10')
    await expect(lines.nth(0)).toContainText('staf@contoh.id')
    await expect(lines.nth(0)).toContainText('Terima pembayaran')
    await expect(lines.nth(0)).toContainText('Kamar 102')
    await expect(lines.nth(0)).toContainText('Dibayar Rp 250.000 tunai')
    await expect(lines.nth(1)).toContainText('Harga sewa: Rp 250.000 → Rp 300.000')
    await expect(lines.nth(2)).toContainText('Hapus pengeluaran')
    await expect(lines.nth(2)).toContainText('Dihapus')
    await expect(page.getByTestId('staff-day').first()).toHaveText('Hari ini · Selasa, 5 Januari 2027')
    expect(await noSidewaysScroll(page)).toBe(true)
    await page.screenshot({ path: join(SHOTS, 'list.png'), fullPage: true })

    // the toggle lives in the address, so it flips a render after the tap: click and wait, not check()
    await page.getByRole('checkbox', { name: 'Hanya perubahan & pembatalan' }).click()
    await expect(page.getByRole('checkbox', { name: 'Hanya perubahan & pembatalan' })).toBeChecked()
    await expect(lines).toHaveCount(2)

    await lines.first().getByRole('link').click()
    await page.waitForURL(new RegExp(`/sewa/${leaseId}$`))
    await page.goBack()
    await expect(page.getByRole('checkbox', { name: 'Hanya perubahan & pembatalan' })).toBeChecked()
    await expect(lines).toHaveCount(2)
  })

  test('says that Mode Demo records no history, and is reached from Laporan and Cek uang', async ({ page }) => {
    await page.goto('/laporan')
    await page.getByRole('link', { name: 'Riwayat staf' }).click()
    await expect(page.getByText('Mode Demo tidak mencatat riwayat perubahan.')).toBeVisible()
    await page.goto('/laporan/cek-uang')
    await page.getByRole('link', { name: 'Riwayat staf' }).click()
    await page.waitForURL(/\/laporan\/riwayat-staf$/)
  })

  test('staff cannot open it by address, and "Hanya input" lands on Catat', async ({ page }) => {
    await asStaff(page, false)
    await page.goto('/laporan/riwayat-staf')
    await expect(page.getByText('Tidak memiliki akses')).toBeVisible()
    await expect(page.getByTestId('staff-action')).toHaveCount(0)

    await asStaff(page, true)
    await page.goto('/laporan/riwayat-staf')
    await page.waitForURL(/\/catat$/)
    await expect(page.getByRole('link', { name: /Riwayat staf/ })).toHaveCount(0)
  })
})
