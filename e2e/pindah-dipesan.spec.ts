import { test, expect, type Page } from '@playwright/test'
import { fillMoney } from './money'

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
}

/**
 * Book a room from `start` (a copy of a demo lease moved to that room and day), as the Rencana planner would. A second
 * call with the same id moves that booking to the new days.
 */
async function bookRoom(page: Page, roomName: string, id: string, start: string, end: string) {
  await page.evaluate(
    ({ roomName, id, start, end }) => {
      const raw = localStorage.getItem('woombad.local.db.v1')
      if (!raw) throw new Error('no demo data')
      const db = JSON.parse(raw)
      const room = db.rooms.find((r: { name: string }) => r.name === roomName)
      db.leases = db.leases.filter((l: { id: string }) => l.id !== id)
      db.leases.push({
        ...db.leases[0],
        id,
        room_id: room.id,
        property_id: room.property_id,
        period_type: 'daily',
        price_per_period: 150_000,
        deposit_amount: 0,
        start_date: start,
        end_date: end,
        status: 'active',
        checkout_date: null,
        planned_checkout_date: null,
        vehicle_plate: null,
        notes: 'Pesanan',
      })
      localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
    },
    { roomName, id, start, end },
  )
}

test.use({ timezoneId: 'Asia/Jakarta' })

// SPEC 7.32 (the owner, 28 Nov 2026): a guest moves into a room that is empty now and booked for later, as long as his
// stay ends before the booked guest arrives.
test.describe('Pindah kamar ke kamar yang dipesan nanti (SPEC 7.32)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await loginDemo(page)
  })

  test('a weekly guest moves into a room booked for after his stay; a booking during his stay keeps the room refused', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const kos = page.getByRole('region', { name: 'Kamar Kos Melati' })
    const vacant = kos.getByTestId('board-tile').and(page.locator('[data-tone="vacant"]'))
    expect(await vacant.count()).toBeGreaterThanOrEqual(2)
    const from = (await vacant.nth(0).getAttribute('data-room'))!
    const to = (await vacant.nth(1).getAttribute('data-room'))!

    // a weekly guest from today: last night 16 Nov, check-out 17 Nov
    await vacant.nth(0).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Check-in cepat' }).click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Nama penyewa').fill('Tamu Pindah Dipesan')
    await form.getByRole('radio', { name: /Mingguan/ }).click()
    await fillMoney(form.getByLabel('Total bayar'), '700000')
    await form.getByRole('button', { name: 'Simpan check-in' }).click()
    await page.waitForURL(/\/sewa\/[^/]+$/)

    const openMove = async () => {
      await page.goto('/dashboard')
      await expect(page.getByTestId('room-board')).toBeVisible()
      await page.locator(`[data-testid="board-tile"][data-room="${from}"]`).click()
      await page.getByRole('dialog').getByRole('link', { name: 'Pindah kamar' }).click()
      await page.waitForURL(/\/sewa\/[^/?]+/)
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByRole('heading', { name: 'Pindah kamar' })).toBeVisible()
      const select = dialog.getByLabel('Kamar tujuan')
      return { dialog, select, option: select.locator('option', { hasText: new RegExp(`^${to}\\b`) }).first() }
    }

    // the other room is booked from 14 Nov, a night he still holds: refused, with the day
    await bookRoom(page, to, 'booked-next', '2026-11-14', '2026-11-15')
    const refused = await openMove()
    await expect(refused.option).toHaveText(/· Dipesan mulai 14 Nov$/)
    await expect(refused.option).toBeDisabled()

    // booked from 20 Nov instead, after his check-out on 17 Nov: the room is his until then
    await bookRoom(page, to, 'booked-next', '2026-11-20', '2026-11-21')
    const { dialog, select, option } = await openMove()
    await expect(option).toHaveText(/· Kosong s\/d 20 Nov$/)
    await expect(option).toBeEnabled()
    await expect(dialog.getByText('Kamar yang dipesan untuk nanti tetap bisa dipakai sampai tamunya datang.', { exact: false })).toBeVisible()
    await select.selectOption((await option.getAttribute('value'))!)
    await expect(dialog.getByTestId('move-booking-note')).toHaveText(
      `Kamar ${to} dipesan mulai 20 Nov 2026: sewa ini bisa di sini sampai check-out paling lambat 20 Nov. Perpanjangan atau tagihan yang melewati tanggal itu ditolak.`,
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await dialog.getByRole('button', { name: 'Pindahkan' }).click()
    await expect(page.getByText(`Pindah ke kamar ${to} dicatat.`)).toBeVisible()

    // the board: his old room is empty, the new one is his with the booking that follows marked on it
    await page.goto('/dashboard')
    await expect(page.locator(`[data-testid="board-tile"][data-room="${from}"]`)).toHaveAttribute('data-tone', 'vacant')
    const tile = page.locator(`[data-testid="board-tile"][data-room="${to}"]`)
    await expect(tile).not.toHaveAttribute('data-tone', 'vacant')
    await expect(tile).not.toHaveAttribute('data-tone', 'reserved')
    await expect(tile.getByTestId('board-tile-booked-next')).toBeVisible()
    expect(errors).toEqual([])
  })
})
