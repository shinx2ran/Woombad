import { test, expect, type Locator, type Page } from '@playwright/test'
import { fillMoney } from './money'

// SPEC 7.38, what a real phone does that a unit test does not: the second tap of a double tap, a tab tapped by mistake,
// what is in view, and how big things are at the phone's own text size. Mode Demo; invented people.

async function startAsBibi(page: Page, at = '2026-10-22T10:00:00+07:00') {
  await page.clock.setSystemTime(new Date(at))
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

/** two taps on the same spot, 150 ms apart, wherever what was under it has gone by then */
async function doubleTapAt(page: Page, target: Locator) {
  const box = (await target.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.click(x, y)
  await page.waitForTimeout(150)
  await page.mouse.click(x, y)
}

test.use({ timezoneId: 'Asia/Jakarta', viewport: { width: 360, height: 800 } })

test('a double tap on "Tetap mengisi", and a tab tapped by mistake, keep the waitlist form', async ({ page }) => {
  await startAsBibi(page)
  await page.getByRole('link', { name: 'Daftar tunggu', exact: true }).click()
  await page.getByRole('button', { name: 'Tambah daftar tunggu' }).click()
  const form = page.getByTestId('waitlist-simple-form')
  await form.getByLabel('Nama').fill('Tamu Contoh')

  await form.getByRole('button', { name: 'Kembali' }).click()
  const keep = page.getByRole('button', { name: 'Tetap mengisi' })
  await expect(keep).toBeEnabled()
  await page.waitForTimeout(600)
  await doubleTapAt(page, keep)
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(/\/daftar-tunggu$/)
  await expect(form.getByLabel('Nama')).toHaveValue('Tamu Contoh')

  const tab = page.locator('.app-tabbar').getByRole('link', { name: /Sewa/ })
  await page.waitForTimeout(600)
  await tab.click()
  await expect(page.getByRole('heading', { name: 'Buang isian?' })).toBeVisible()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Tetap mengisi' }).click()
  await expect(page).toHaveURL(/\/daftar-tunggu$/)
  await expect(form.getByLabel('Nama')).toHaveValue('Tamu Contoh')

  await page.waitForTimeout(600)
  await tab.click()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Buang isian', exact: true }).click()
  await page.waitForURL(/\/sewa$/)
})

test('a double tap on "Simpan" of a waitlist check-in stays on "Tersimpan"', async ({ page }) => {
  await startAsBibi(page, '2027-01-01T10:00:00+07:00')
  await page.getByRole('link', { name: 'Daftar tunggu', exact: true }).click()
  await page.getByRole('button', { name: 'Tambah daftar tunggu' }).click()
  const form = page.getByTestId('waitlist-simple-form')
  await form.getByLabel('Nama').fill('Tamu Contoh')
  await form.getByRole('radio', { name: 'Hari ini' }).click()
  await form.getByRole('button', { name: 'Simpan daftar tunggu' }).click()
  await page.getByRole('button', { name: 'Kembali ke daftar tunggu' }).click()
  const card = page.locator('[data-testid="waitlist-entry"][data-name="Tamu Contoh"]')
  await card.getByRole('button', { name: 'Jadikan check-in' }).click()
  await page.getByTestId('waitlist-rooms').getByRole('button', { name: /^Pilih kamar/ }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: 'Sudah dibayar lunas' }).uncheck()
  const deposit = dialog.getByLabel(/^Deposit|^Uang jaminan/).first()
  if (await deposit.isVisible()) await fillMoney(deposit, '0')
  await dialog.getByRole('button', { name: 'Simpan check-in' }).click()
  await expect(dialog.getByTestId('confirm-sentence')).toBeVisible()
  const save = dialog.getByRole('button', { name: 'Simpan', exact: true })
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')
  await doubleTapAt(page, save)
  await page.waitForTimeout(400)
  await expect(page).toHaveURL(/\/daftar-tunggu$/)
  await expect(page.getByTestId('waitlist-saved')).toContainText('untuk Tamu Contoh tersimpan.')
})

test('check-out with a deduction: the refund follows, and a missing reason is said beside the button', async ({ page }) => {
  await startAsBibi(page)
  // a running stay whose deposit is held
  const id = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    const lease = db.leases.find((l: { status: string }) => l.status === 'active')
    db.payments = db.payments.filter((p: { lease_id: string; kind: string }) => p.lease_id !== lease.id || p.kind !== 'deposit')
    db.payments.push({ ...db.payments[0], id: crypto.randomUUID(), org_id: lease.org_id, property_id: lease.property_id, lease_id: lease.id, invoice_id: null, kind: 'deposit', method: 'cash', amount: 1_200_000, paid_at: lease.start_date })
    lease.deposit_amount = 1_200_000
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
    return lease.id as string
  })
  await page.goto(`/sewa/${id}?action=checkout`)
  const sheet = page.getByRole('dialog')
  await fillMoney(sheet.getByLabel('Potong untuk kerusakan / lainnya'), '50000')
  await expect(sheet.getByLabel('Kembalikan ke penyewa')).toHaveValue('1.150.000')
  const save = sheet.getByRole('button', { name: 'Selesaikan checkout' })
  await expect(save).toBeDisabled()
  const why = sheet.getByRole('alert').filter({ hasText: 'Belum bisa diselesaikan' })
  await expect(why).toBeInViewport()
})

test('"Lihat rincian" at the default text size: amounts at 22px or more, one card per line', async ({ page }) => {
  await startAsBibi(page)
  await page.goto('/sewa')
  await page.getByTestId('lease-row').first().getByRole('link').click()
  await page.getByTestId('lease-simple').getByRole('button', { name: 'Lihat rincian' }).click()
  const values = page.getByTestId('stat-value')
  await expect(values.first()).toBeVisible()
  const measured = await values.evaluateAll((nodes) => nodes.map((n) => ({ size: parseFloat(getComputedStyle(n).fontSize), x: Math.round(n.getBoundingClientRect().x) })))
  for (const v of measured) expect(v.size).toBeGreaterThanOrEqual(22)
  expect(new Set(measured.map((v) => v.x)).size).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('the day shortcuts stand clear of the date field above them', async ({ page }) => {
  await startAsBibi(page)
  await page.getByTestId('simple-home').getByRole('button', { name: 'Ubah check-in' }).click()
  await page.getByTestId('simple-list-ubah').getByRole('listitem').first().getByRole('button').click()
  const sheet = page.getByRole('dialog')
  const field = (await sheet.getByLabel('Tanggal masuk').boundingBox())!
  const shortcut = (await sheet.getByRole('button', { name: 'Hari ini' }).first().boundingBox())!
  expect(shortcut.y - (field.y + field.height)).toBeGreaterThanOrEqual(11.5)
})

test('"Pindah kamar" keeps the agreed price and says the move in one sentence; no "Tambah add-on"', async ({ page }) => {
  await startAsBibi(page)
  // a monthly stay at an agreed price below the room's rate
  const id = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    const lease = db.leases.find((l: { status: string; period_type: string }) => l.status === 'active' && l.period_type === 'monthly')
    lease.price_per_period = 900_000
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
    return lease.id as string
  })
  await page.goto(`/sewa/${id}`)
  await page.getByRole('button', { name: 'Lihat rincian' }).click()
  await expect(page.getByText('Add-on', { exact: false }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Tambah', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: /Lainnya|Aksi sewa/ }).first().click()
  await expect(page.getByText('sambil ganti harian')).toHaveCount(0)
  await page.getByText('Pindah kamar', { exact: true }).click()
  const sheet = page.getByRole('dialog')
  const rooms = sheet.getByLabel(/Kamar tujuan/)
  const free = await rooms.locator('option:not([disabled])').evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value).filter(Boolean))
  await rooms.selectOption(free[0]!)
  await expect(sheet.getByLabel(/Harga baru/)).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Pindahkan penyewa' }).click()
  await expect(sheet.getByTestId('confirm-sentence')).toContainText('Harga sewa tetap Rp 900.000')
  const save = sheet.getByRole('button', { name: 'Simpan', exact: true })
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')
  await save.click()
  await expect(page.getByText(/sudah tersimpan\. Harga sewa tetap Rp\s900\.000/)).toBeVisible()
  const after = await page.evaluate((lease) => JSON.parse(localStorage.getItem('woombad.local.db.v1')!).leases.find((l: { id: string }) => l.id === lease), id)
  expect(after).toMatchObject({ price_per_period: 900_000, room_id: free[0] })
})
