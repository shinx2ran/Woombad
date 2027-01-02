import { test, expect, type Locator, type Page } from '@playwright/test'
import { fillMoney } from './money'

// SPEC 7.38, what a "Hanya input" member may open and may not (the owner's decision A), on the small phone. Mode Demo;
// invented people.

const PHOTO = {
  name: 'bukti.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpH6AAAAABJRU5ErkJggg==', 'base64'),
}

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

type Row = Record<string, unknown> & { id: string }
const rows = (page: Page, table: 'leases' | 'invoices' | 'payments') =>
  page.evaluate((name) => JSON.parse(localStorage.getItem('woombad.local.db.v1')!)[name] as Row[], table)

/** the running stay in a room of the demo */
const stayIn = (page: Page, room: string) =>
  page.evaluate((name) => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    const { id } = db.rooms.find((r: { name: string }) => r.name === name)
    return db.leases.find((l: { room_id: string; status: string }) => l.room_id === id && l.status === 'active').id as string
  }, room)

/** from the first screen: the sixth button, the room, its short view */
async function openMoney(page: Page, room: string): Promise<Locator> {
  await page.getByTestId('simple-home').getByRole('button', { name: 'Pembayaran & biaya' }).click()
  await page.getByTestId('simple-list-bayar').getByRole('button', { name: new RegExp(`^Kamar ${room}\\b`) }).click()
  await page.waitForURL(/\/sewa\/[^/?]+$/)
  return page.getByTestId('lease-simple')
}

async function doubleTapSave(sheet: Locator) {
  const save = sheet.getByRole('button', { name: 'Simpan', exact: true })
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')
  await save.dblclick()
}

test.use({ timezoneId: 'Asia/Jakarta', viewport: { width: 360, height: 800 } })

test('the button "Pembayaran & biaya" to a payment: one payment, on the bill of that room', async ({ page }) => {
  await startAsBibi(page)
  const room = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    const paid = (id: string) => db.payments.filter((p: { invoice_id: string }) => p.invoice_id === id).reduce((n: number, p: { amount: number }) => n + p.amount, 0)
    const owing = db.invoices.find((i: { id: string; lease_id: string; status: string; total_amount: number }) => i.status !== 'void' && i.total_amount - paid(i.id) > 50_000 && db.leases.some((l: { id: string; status: string }) => l.id === i.lease_id && l.status === 'active'))
    const lease = db.leases.find((l: { id: string }) => l.id === owing.lease_id)
    return db.rooms.find((r: { id: string }) => r.id === lease.room_id).name as string
  })
  const view = await openMoney(page, room)
  const before = await rows(page, 'payments')
  await view.getByRole('button', { name: 'Terima pembayaran' }).click()
  const sheet = page.getByRole('dialog')
  await fillMoney(sheet.getByLabel('Jumlah dibayar'), '50000')
  await sheet.getByLabel('Foto bukti bayar').setInputFiles(PHOTO)
  const tick = sheet.getByRole('checkbox', { name: 'Saya sudah periksa, tetap simpan' })
  if (await tick.isVisible()) await tick.check()
  await sheet.getByRole('button', { name: 'Simpan pembayaran' }).click()
  await expect(sheet.getByTestId('confirm-sentence')).toContainText(`kamar ${room}`)
  await expect(sheet.getByTestId('confirm-sentence')).toContainText('lima puluh ribu rupiah')
  await doubleTapSave(sheet)
  await expect(page.getByTestId('saved-screen')).toContainText('Tersimpan')
  const added = (await rows(page, 'payments')).filter((p) => !before.some((b) => b.id === p.id))
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({ amount: 50_000 })
})

test('the button "Pembayaran & biaya" to a charge: an extra zero is asked about, one charge is saved as said', async ({ page }) => {
  await startAsBibi(page)
  const id = await stayIn(page, '102')
  const view = await openMoney(page, '102')
  const before = (await rows(page, 'invoices')).length
  await view.getByRole('button', { name: 'Tambah biaya' }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByRole('heading', { name: /^Tambah biaya · Kamar 102/ })).toBeVisible()
  await sheet.getByLabel(/^Keterangan/).fill('Kunci hilang')
  await fillMoney(sheet.getByLabel(/^Jumlah/), '5000000')
  await sheet.getByLabel('Foto bukti bayar').setInputFiles(PHOTO)
  await sheet.getByRole('button', { name: 'Simpan biaya' }).click()
  await expect(sheet.getByTestId('confirm-sentence')).toHaveCount(0)
  await expect(sheet.getByTestId('stay-confirm')).toBeInViewport()
  await fillMoney(sheet.getByLabel(/^Jumlah/), '50000')
  await sheet.getByRole('button', { name: 'Simpan biaya' }).click()
  await expect(sheet.getByTestId('confirm-sentence')).toContainText('Rp 50.000 (lima puluh ribu rupiah)')
  await expect(sheet.getByTestId('confirm-sentence')).toContainText('Untuk: Kunci hilang')
  await doubleTapSave(sheet)
  await expect(page.getByTestId('saved-screen')).toContainText('Tersimpan')
  const invoices = await rows(page, 'invoices')
  expect(invoices).toHaveLength(before + 1)
  const charge = invoices.find((i) => i.invoice_type === 'charge' && i.notes === 'Kunci hilang')!
  expect(charge).toMatchObject({ lease_id: id, total_amount: 50_000 })
  const paid = (await rows(page, 'payments')).filter((p) => p.invoice_id === charge.id)
  expect(paid.map((p) => p.amount)).toEqual([50_000])
})

test('"Ubah pembayaran" corrects one payment; once the tenant has left the button is gone', async ({ page }) => {
  await startAsBibi(page)
  const id = await stayIn(page, '102')
  const view = await openMoney(page, '102')
  const openFirst = async () => {
    await view.getByRole('button', { name: 'Ubah pembayaran' }).click()
    await page.getByTestId('simple-payments').getByRole('button').first().click()
    await expect(page.getByRole('dialog').getByLabel(/^Jumlah/)).toBeVisible()
  }
  const sheet = page.getByRole('dialog')
  await openFirst()
  const amount = Number((await sheet.getByLabel(/^Jumlah/).inputValue()).replace(/\D/g, ''))
  await fillMoney(sheet.getByLabel(/^Jumlah/), String(amount - 10_000))
  await sheet.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(sheet.getByTestId('confirm-sentence')).toContainText('Ubah pembayaran kamar 102')
  await doubleTapSave(sheet)
  const saved = page.getByTestId('saved-screen')
  await expect(saved).toContainText('Tersimpan')
  expect((await rows(page, 'payments')).filter((p) => p.amount === amount - 10_000).length).toBeGreaterThan(0)

  // the stay as the owner's phone left it: checked out
  await page.evaluate((lease) => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    Object.assign(db.leases.find((l: { id: string }) => l.id === lease), { status: 'ended', checkout_date: '2026-10-22' })
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
  }, id)
  await page.goto(`/sewa/${id}`)
  await expect(view.getByRole('button', { name: 'Tambah biaya' })).toBeVisible()
  await expect(view.getByRole('button', { name: 'Ubah pembayaran' })).toHaveCount(0)
  // "Ubah check-in" of that stay shows what was received, without a field to change it
  await view.getByRole('button', { name: 'Ubah check-in' }).click()
  await expect(sheet.getByText('uang yang sudah diterima hanya bisa diubah pemilik', { exact: false }).first()).toBeVisible()
  await expect(sheet.getByLabel('Uang sewa diterima')).toHaveCount(0)
})

test('closed addresses lead to the first screen; the old links of a stay open only a sheet she has', async ({ page }) => {
  await startAsBibi(page)
  await expect(page.locator('.app-tabbar').getByRole('link')).toHaveText([/Catat/, /Daftar tunggu/])
  for (const address of ['/sewa', '/sewa/', '/sewa?urut=kamar', '/sewa/baru', '/sewa/baru/', '/sewa/BARU', '/sewa/baru?jenis=daily']) {
    await page.goto(address)
    await expect(page, address).toHaveURL(/\/catat$/)
    await expect(page.getByTestId('simple-home')).toBeVisible()
  }
  const id = await stayIn(page, '102')
  const stay = new RegExp(`/sewa/${id}$`)
  for (const action of ['tagih', 'pindah', 'addon', 'edit', 'redate', 'cancel', 'charge', 'payments', 'deposit', 'apa-saja']) {
    await page.goto(`/sewa/${id}?action=${action}`)
    await expect(page.getByTestId('lease-simple').getByRole('button', { name: 'Tambah biaya' })).toBeVisible()
    await expect(page, action).toHaveURL(stay)
    await expect(page.getByRole('dialog'), action).toHaveCount(0)
  }
  for (const [action, title] of [
    ['checkout', /^Check-out · Kamar 102/],
    ['koreksi', /^Ubah check-in/],
    ['bayar-perpanjang', /perpanjang/i],
  ] as const) {
    await page.goto(`/sewa/${id}?action=${action}`)
    await expect(page.getByRole('dialog').getByRole('heading', { name: title })).toBeVisible()
    // and behind it is the short view
    await expect(page.getByTestId('lease-simple')).toHaveCount(1)
  }
  // back from a stay opened by its address, nothing before it: the first screen, never the list
  const fresh = await page.context().newPage()
  await fresh.goto(`/sewa/${id}`)
  await fresh.getByTestId('lease-simple').getByRole('button', { name: 'Kembali' }).click()
  await expect(fresh).toHaveURL(/\/catat$/)
})
