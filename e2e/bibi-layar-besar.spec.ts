import { test, expect, type Page } from '@playwright/test'
import { fillMoney } from './money'

// SPEC 7.38: with the phone's system font enlarged, the message beside the button must not take the sheet away from the
// form it is about. Mode Demo.

async function startAsBibi(page: Page) {
  await page.clock.setSystemTime(new Date('2026-10-22T10:00:00+07:00'))
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
  await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    for (const m of db.organization_members) Object.assign(m, { role: 'staff', input_only: true, can_correct: true })
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
  })
  await page.goto('/catat')
  await expect(page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' })).toBeEnabled()
}

test.use({ timezoneId: 'Asia/Jakarta', viewport: { width: 360, height: 640 } })

for (const [width, height, font] of [
  [360, 800, 100],
  [360, 640, 130],
  [320, 640, 130],
  [360, 800, 150],
] as const) {
  test(`check-out warning at ${width}x${height}, font ${font}%: the form keeps room and "Selesaikan checkout" can be reached`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await startAsBibi(page)
    await page.addStyleTag({ content: `html { font-size: ${font}% }` })
    // a running stay that has a deposit: a refund that no longer matches it raises the warning
    const room = await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
      const lease = db.leases.find((l: { id: string; status: string; start_date: string }) => l.status === 'active' && l.start_date <= '2026-10-22' && db.payments.some((p: { lease_id: string; kind: string }) => p.lease_id === l.id && p.kind === 'deposit'))
      return db.rooms.find((r: { id: string }) => r.id === lease.room_id).name as string
    })
    await page.getByTestId('simple-home').getByRole('button', { name: 'Check-out' }).click()
    await page.getByTestId('simple-list-keluar').getByRole('button', { name: new RegExp(`^Kamar ${room}\\b`) }).click()
    const sheet = page.getByRole('dialog')
    const refund = sheet.getByLabel('Kembalikan ke penyewa')
    await fillMoney(refund, '1000')
    await expect(sheet.locator('.modal-alert')).toContainText('Belum bisa diselesaikan')
    // the field she is typing in stays on screen
    await expect(refund).toBeInViewport({ ratio: 1 })
    // the keyboard is closed again: the sheet has the whole screen
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    const sizes = await sheet.evaluate((dialog) => {
      const body = dialog.querySelector('.modal-panel > .flex-1')!
      const alert = dialog.querySelector('.modal-alert')!
      return { wholeSheetScrolls: dialog.hasAttribute('data-compact'), body: body.clientHeight, cut: alert.scrollHeight - alert.clientHeight }
    })
    // the message is whole, and the fields are either left a fair part of the sheet or scroll with everything else
    expect(sizes.cut).toBeLessThanOrEqual(0)
    if (!sizes.wholeSheetScrolls) expect(sizes.body).toBeGreaterThanOrEqual(200)
    if (font === 100) expect(sizes.wholeSheetScrolls).toBe(false)
    const save = sheet.locator('.modal-footer > button').last()
    if (sizes.wholeSheetScrolls) await save.scrollIntoViewIfNeeded()
    await expect(save).toBeInViewport({ ratio: 1 })
    await refund.scrollIntoViewIfNeeded()
    await expect(refund).toBeInViewport({ ratio: 1 })
    // the amount put right: the message goes and the fixed rows come back
    await refund.fill('')
  })
}
