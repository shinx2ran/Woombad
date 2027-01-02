import { test, expect, type Page } from '@playwright/test'
import { fillMoney } from './money'

// "Staf untuk satu kos" (SPEC 7.41): a "Hanya input" member tied to Kos Melati is offered nothing of Kos Anggrek, and what
// they record carries Kos Melati. Mode Demo on a phone. Invented people.

const MELATI_ROOM = /^Kamar (A|B)\d/
const ANGGREK_ROOM = /Kamar (101|102|201|202)\b/
const PHOTO = {
  name: 'bukti.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpH6AAAAABJRU5ErkJggg==', 'base64'),
}
type Row = Record<string, unknown>

const table = (page: Page, name: string) => page.evaluate((t) => JSON.parse(localStorage.getItem('woombad.local.db.v1')!)[t] as Row[], name)

/** Mode Demo has one member: a "Hanya input" staff member tied to Kos Melati. The phone still has Kos Anggrek picked. */
async function startLimited(page: Page) {
  await page.clock.setSystemTime(new Date('2026-10-22T10:00:00+07:00'))
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
  const ids = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    const kos = (name: string) => db.properties.find((p: { name: string }) => p.name === name).id as string
    const melati = kos('Kos Melati')
    const anggrek = kos('Kos Anggrek')
    for (const m of db.organization_members) Object.assign(m, { role: 'staff', input_only: true, property_id: melati })
    // one waiting person for the other kos and one for any kos: neither is for this member
    const base = { ...db.waitlist[0], status: 'waiting', lease_id: null }
    db.waitlist.push({ ...base, id: 'w-anggrek', name: 'Calon Anggrek', property_id: anggrek })
    db.waitlist.push({ ...base, id: 'w-bebas', name: 'Calon Bebas', property_id: null })
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
    localStorage.setItem('woombad.selectedProperty', anggrek)
    return { melati, anggrek }
  })
  await page.goto('/catat')
  await expect(page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' })).toBeEnabled()
  return ids
}

test.use({ timezoneId: 'Asia/Jakarta' })

test('first screen and lists: no kos picker, nothing of the other kos', async ({ page }) => {
  await startLimited(page)
  await expect(page.getByRole('combobox', { name: 'Pilih kos' })).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('Anggrek')
  await expect(page.locator('body')).not.toContainText('Semua kos')

  const home = page.getByTestId('simple-home')
  for (const [button, list] of [
    ['Check-out', 'simple-list-keluar'],
    ['Pembayaran & biaya', 'simple-list-bayar'],
  ]) {
    await home.getByRole('button', { name: button }).click()
    const shown = page.getByTestId(list)
    await expect(shown.getByRole('listitem').first()).toBeVisible()
    await expect(shown).not.toContainText(ANGGREK_ROOM)
    await expect(shown).not.toContainText('Anggrek')
    await shown.getByRole('button', { name: 'Kembali' }).click()
  }
})

test('check-in offers only rooms of her kos', async ({ page }) => {
  await startLimited(page)
  await page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' }).click()
  const picker = page.getByRole('dialog')
  await expect(picker.getByRole('heading', { name: 'Pilih kamar' })).toBeVisible()
  await expect(picker.getByRole('button', { name: MELATI_ROOM }).first()).toBeVisible()
  await expect(picker.getByRole('button', { name: ANGGREK_ROOM })).toHaveCount(0)
  await expect(picker).not.toContainText('Anggrek')
})

test('check-in saved: stay, bill and payment are for her kos, with a number no other kos has', async ({ page }) => {
  const ids = await startLimited(page)
  // the highest number of the month belongs to a bill of the other kos
  await page.evaluate((anggrek) => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    const bill = db.invoices.find((i: { property_id: string }) => i.property_id === anggrek)
    bill.invoice_number = 'INV-202610-0900'
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
  }, ids.anggrek)
  await page.reload()
  await page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /^Kamar B3/ }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Nama penyewa').fill('Tamu Contoh')
  await form.getByLabel('Foto bukti bayar').setInputFiles(PHOTO)
  await form.getByRole('button', { name: 'Simpan check-in' }).click()
  await expect(form.getByTestId('confirm-sentence')).toContainText('Tamu Contoh')
  await form.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(page.getByTestId('saved-screen')).toBeVisible()

  const tenantId = (await table(page, 'tenants')).find((t) => t.full_name === 'Tamu Contoh')?.id
  const lease = (await table(page, 'leases')).find((l) => l.tenant_id === tenantId)
  expect(lease?.property_id).toBe(ids.melati)
  const bills = (await table(page, 'invoices')).filter((i) => i.lease_id === lease?.id)
  expect(bills.map((i) => [i.property_id, i.invoice_number])).toEqual([[ids.melati, 'INV-202610-0901']])
  const payments = (await table(page, 'payments')).filter((p) => p.invoice_id === bills[0].id)
  expect(payments.map((p) => p.property_id)).toEqual([ids.melati])
})

test('daftar tunggu: only entries of her kos, and a new one is for it', async ({ page }) => {
  const ids = await startLimited(page)
  await page.getByRole('link', { name: 'Daftar tunggu', exact: true }).click()
  await page.waitForURL(/\/daftar-tunggu$/)
  const list = page.getByTestId('waitlist-simple')
  await expect(list).toBeVisible()
  await page.getByRole('button', { name: 'Tambah daftar tunggu' }).click()
  const form = page.getByTestId('waitlist-simple-form')
  // no kos to choose: not "Kos mana saja", not the other kos
  await expect(form.getByRole('combobox', { name: /Kos/ })).toHaveCount(0)
  await expect(form).not.toContainText('Kos mana saja')
  await expect(form).not.toContainText('Anggrek')
  await form.getByLabel('Nama').fill('Tamu Contoh')
  await form.getByRole('radio', { name: 'Besok' }).click()
  await form.getByRole('button', { name: 'Simpan daftar tunggu' }).click()
  await expect(page.getByTestId('waitlist-saved')).toContainText('Tamu Contoh masuk daftar tunggu.')
  expect((await table(page, 'waitlist')).find((w) => w.name === 'Tamu Contoh')?.property_id).toBe(ids.melati)

  await page.getByRole('button', { name: 'Kembali ke daftar tunggu' }).click()
  await expect(page.locator('[data-testid="waitlist-entry"][data-name="Tamu Contoh"]')).toBeVisible()
  await expect(page.locator('body')).not.toContainText('Calon Anggrek')
  await expect(page.locator('body')).not.toContainText('Calon Bebas')
})

test('pengeluaran: no "Bersama", no other kos, and it is saved for her kos', async ({ page }) => {
  const ids = await startLimited(page)
  await page.getByTestId('simple-home').getByRole('button', { name: 'Catat pengeluaran' }).click()
  const expense = page.getByRole('dialog')
  const kos = expense.getByLabel(/^Kos/)
  await expect(kos).toHaveValue(ids.melati)
  await expect(kos.locator('option:not([value=""])')).toHaveText(['Kos Melati'])
  await expect(expense).not.toContainText('Bersama')
  await expect(expense).not.toContainText('Anggrek')
  await fillMoney(expense.getByLabel('Jumlah'), '25000')
  await expense.getByLabel('Deskripsi').fill('Beli sabun')
  await expense.getByRole('button', { name: 'Simpan pengeluaran' }).click()
  await expect(expense.getByTestId('confirm-sentence')).toContainText('Beli sabun')
  await expense.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(page.getByTestId('saved-screen')).toBeVisible()
  expect((await table(page, 'expenses')).find((e) => e.description === 'Beli sabun')?.property_id).toBe(ids.melati)
})
