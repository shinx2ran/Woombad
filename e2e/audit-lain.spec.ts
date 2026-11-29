import { test, expect, type Locator, type Page } from '@playwright/test'
import { fillMoney } from './money'

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  // Mode Demo's sample data is made at the dashboard's first draw (SPEC 7.9): wait for it
  await expect(page.getByTestId('room-board')).toBeVisible()
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.use({ timezoneId: 'Asia/Jakarta' })

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-10T10:00:00+07:00'))
  await page.setViewportSize({ width: 360, height: 780 })
  await loginDemo(page)
})

/** Pick an option of a native select by a part of its label. */
async function pickOption(select: Locator, text: string | RegExp) {
  const value = await select.locator('option', { hasText: text }).first().getAttribute('value')
  expect(value).toBeTruthy()
  await select.selectOption(value!)
}

/** A weekly guest with a deposit of Rp 500.000 who is checked out at once: the check-out refunds the deposit. */
async function checkInAndCheckOut(page: Page, name: string) {
  const vacant = page.getByTestId('board-tile').and(page.locator('[data-tone="vacant"]')).first()
  await vacant.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Check-in cepat' }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Nama penyewa').fill(name)
  await form.getByRole('radio', { name: /Mingguan/ }).click()
  await fillMoney(form.getByLabel('Total bayar'), '1000000')
  await fillMoney(form.getByLabel('Uang jaminan (deposit)'), '500000')
  await form.getByRole('button', { name: 'Simpan check-in' }).click()
  await page.waitForURL(/\/sewa\/[^/]+$/)
  await expect(page.getByText('Diterima Rp 500.000 · dipotong Rp 0 · dikembalikan Rp 0')).toBeVisible()

  await page.getByText('Lainnya ▾').click()
  await page.getByRole('menuitem', { name: /^Checkout/ }).click()
  const checkout = page.getByRole('dialog')
  await expect(checkout.getByRole('heading', { name: 'Checkout penyewa' })).toBeVisible()
  await checkout.getByRole('button', { name: 'Selesaikan checkout' }).click()
  await expect(page.getByText('Checkout dicatat. Sewa selesai.')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

const storedRefunds = (page: Page, category: string) =>
  page.evaluate((cat) => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1') ?? '{}')
    return (db.expenses as { category: string; amount: number }[]).filter((e) => e.category === cat).map((e) => e.amount)
  }, category)

async function openExpenseForm(page: Page) {
  await page.goto('/pengeluaran')
  await expect(page.getByRole('heading', { name: 'Pengeluaran', level: 1 })).toBeVisible()
  await page.getByRole('button', { name: 'Catat pengeluaran' }).first().click()
  const form = page.getByRole('dialog')
  await expect(form.getByRole('heading', { name: 'Catat pengeluaran' })).toBeVisible()
  return form
}

test.describe('Pengembalian tidak dicatat dua kali (SPEC 2a)', () => {
  test('a second deposit refund for a checked-out lease is refused; the rent refund note is not blocking', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await checkInAndCheckOut(page, 'Tamu Jaminan')
    expect(await storedRefunds(page, 'deposit_refund')).toEqual([500_000])

    const form = await openExpenseForm(page)
    await pickOption(form.getByLabel('Kategori'), 'Pengembalian Uang Jaminan')
    await pickOption(form.getByLabel('Sewa yang menerima pengembalian'), /Tamu Jaminan/)
    await expect(form.getByTestId('deposit-refund-held')).toHaveText(
      'Jaminan dipegang Rp 0 (diterima Rp 500.000, sudah dikembalikan atau dipotong Rp 500.000)',
    )
    await fillMoney(form.getByLabel('Jumlah'), '500000')
    await form.getByLabel('Deskripsi').fill('Pengembalian jaminan lagi')
    expect(await noSideScroll(page)).toBe(true)
    await form.getByRole('button', { name: 'Simpan' }).click()
    await expect(form.getByText('Melebihi jaminan yang dipegang (Rp 0). Pengembalian saat checkout sudah tercatat otomatis.')).toBeVisible()
    await expect(form).toBeVisible()
    expect(await storedRefunds(page, 'deposit_refund')).toEqual([500_000])

    // a rent refund of the same lease is a different thing: first one saves, and the next form lists it
    await pickOption(form.getByLabel('Kategori'), 'Pengembalian sewa')
    await expect(form.getByTestId('deposit-refund-held')).toHaveCount(0)
    await expect(form.getByTestId('rent-refund-note')).toHaveCount(0)
    await form.getByLabel('Tanggal').fill('2026-11-03')
    await fillMoney(form.getByLabel('Jumlah'), '300000')
    await form.getByLabel('Deskripsi').fill('Sewa dikembalikan')
    await form.getByRole('button', { name: 'Simpan' }).click()
    await expect(page.getByText('Pengeluaran dicatat.')).toBeVisible()
    await expect(form).toBeHidden()
    expect(await storedRefunds(page, 'rent_refund')).toEqual([300_000])

    await page.getByRole('button', { name: 'Catat pengeluaran' }).first().click()
    const again = page.getByRole('dialog')
    await pickOption(again.getByLabel('Kategori'), 'Pengembalian sewa')
    await pickOption(again.getByLabel('Sewa yang menerima pengembalian'), /Tamu Jaminan/)
    await expect(again.getByTestId('rent-refund-note')).toHaveText('Sudah ada pengembalian sewa Rp 300.000 pada 3 Nov 2026.')
    // only a note: a second rent refund still saves
    await again.getByLabel('Tanggal').fill('2026-11-04')
    await fillMoney(again.getByLabel('Jumlah'), '100000')
    await again.getByLabel('Deskripsi').fill('Sewa dikembalikan lagi')
    await again.getByRole('button', { name: 'Simpan' }).click()
    await expect(again).toBeHidden()
    expect(await storedRefunds(page, 'rent_refund')).toEqual([300_000, 100_000])
    expect(errors).toEqual([])
  })

  test('editing the recorded refund down to Rp 400.000 is allowed', async ({ page }) => {
    await checkInAndCheckOut(page, 'Tamu Ubah')
    await page.goto('/pengeluaran')
    await page.getByRole('button', { name: /^Pengembalian uang jaminan/ }).click()
    // on a phone the row opens its details first
    await page.getByRole('dialog').getByRole('button', { name: 'Ubah' }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByRole('heading', { name: 'Ubah pengeluaran' })).toBeVisible()
    await expect(form.getByTestId('deposit-refund-held')).toHaveText(
      'Jaminan dipegang Rp 500.000 (diterima Rp 500.000, sudah dikembalikan atau dipotong Rp 0)',
    )
    await fillMoney(form.getByLabel('Jumlah'), '500001')
    await form.getByRole('button', { name: 'Simpan perubahan' }).click()
    await expect(form.getByText('Melebihi jaminan yang dipegang (Rp 500.000).')).toBeVisible()
    await fillMoney(form.getByLabel('Jumlah'), '400000')
    await form.getByRole('button', { name: 'Simpan perubahan' }).click()
    await expect(page.getByText('Pengeluaran diperbarui.')).toBeVisible()
    expect(await storedRefunds(page, 'deposit_refund')).toEqual([400_000])
  })
})

test.describe('Penyewa kembar (SPEC 7.33.4)', () => {
  async function openNewTenant(page: Page) {
    await page.goto('/penyewa?new=1')
    const form = page.getByRole('dialog')
    await expect(form.getByRole('heading', { name: 'Tambah Penyewa' })).toBeVisible()
    await form.getByRole('combobox', { name: /^Kos/ }).selectOption({ index: 1 })
    return form
  }

  test('the same phone in another format warns once, "Tetap simpan" saves, a changed number starts over', async ({ page }) => {
    const form = await openNewTenant(page)
    await form.getByLabel('Nama lengkap').fill('Budi Kembar')
    // Budi Santoso of the sample data has +6281234567801
    await form.getByLabel('Nomor HP / WhatsApp').fill('+62 812 3456 7801')
    await expect(form.getByTestId('tenant-duplicate')).toHaveCount(0)
    await form.getByRole('button', { name: 'Simpan', exact: true }).click()
    const warning = form.getByTestId('tenant-duplicate')
    await expect(warning).toContainText('Sudah ada penyewa dengan no. HP ini: Budi Santoso.')
    await expect(warning.getByRole('link', { name: 'Buka penyewa itu' })).toHaveAttribute('href', /\/penyewa\/[^/]+$/)
    await expect(warning).toBeInViewport()
    expect(await noSideScroll(page)).toBe(true)
    await expect(form.getByRole('button', { name: 'Tetap simpan' })).toBeVisible()

    // another number: the warning goes, the button is Simpan again and saves without asking
    await form.getByLabel('Nomor HP / WhatsApp').fill('0812-3456-7899')
    await expect(warning).toHaveCount(0)
    await expect(form.getByRole('button', { name: 'Simpan', exact: true })).toBeVisible()
    await form.getByLabel('Nomor HP / WhatsApp').fill('0812-3456-7801')
    await form.getByRole('button', { name: 'Simpan', exact: true }).click()
    await expect(form.getByTestId('tenant-duplicate')).toBeVisible()
    await form.getByRole('button', { name: 'Tetap simpan' }).click()
    await expect(page.getByText('Penyewa Budi Kembar ditambahkan.')).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('the same NIK warns; "Buka penyewa itu" opens that tenant', async ({ page }) => {
    const first = await openNewTenant(page)
    await first.getByLabel('Nama lengkap').fill('Nik Satu')
    await first.getByLabel('NIK', { exact: true }).fill('3273010503900099')
    await first.getByRole('button', { name: 'Simpan', exact: true }).click()
    await expect(page.getByText('Penyewa Nik Satu ditambahkan.')).toBeVisible()

    const second = await openNewTenant(page)
    await second.getByLabel('Nama lengkap').fill('Nik Dua')
    await second.getByLabel('NIK', { exact: true }).fill('3273 0105 0390 0099')
    await second.getByRole('button', { name: 'Simpan', exact: true }).click()
    await expect(second.getByTestId('tenant-duplicate')).toContainText('Sudah ada penyewa dengan NIK ini: Nik Satu.')
    await second.getByRole('link', { name: 'Buka penyewa itu' }).click()
    await expect(page).toHaveURL(/\/penyewa\/[^/?]+$/)
    await expect(page.getByRole('heading', { name: 'Nik Satu', level: 1 })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('editing a tenant never matches itself', async ({ page }) => {
    await page.goto('/penyewa')
    await page.getByRole('link', { name: /Budi Santoso/ }).first().click()
    await page.getByRole('button', { name: 'Ubah' }).first().click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Pekerjaan').fill('Dosen')
    await form.getByRole('button', { name: 'Simpan perubahan' }).click()
    await expect(page.getByText('Data penyewa diperbarui.')).toBeVisible()
  })
})

test.describe('Keluar dari akun menanyakan dulu', () => {
  test('the log-out icon asks first; Batal keeps the session, Keluar ends it', async ({ page }) => {
    await page.getByRole('button', { name: 'Keluar', exact: true }).click()
    const ask = page.getByRole('dialog')
    await expect(ask.getByRole('heading', { name: 'Keluar dari akun?' })).toBeVisible()
    await ask.getByRole('button', { name: 'Batal' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByTestId('room-board')).toBeVisible()

    await page.getByRole('button', { name: 'Keluar', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Keluar', exact: true }).click()
    await page.waitForURL(/\/login$/)
  })

  test('the sidebar on an iPad asks first too', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 })
    await page.getByRole('complementary').getByRole('button', { name: 'Keluar' }).click()
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Keluar dari akun?' })).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: 'Batal' }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
  })

  test('the bottom tab for expenses reads Biaya and opens Pengeluaran', async ({ page }) => {
    const tabs = page.locator('nav.app-tabbar')
    await expect(tabs.getByRole('link', { name: 'Keluar' })).toHaveCount(0)
    await tabs.getByRole('link', { name: 'Biaya' }).click()
    await expect(page).toHaveURL(/\/pengeluaran$/)
    await expect(page.getByRole('heading', { name: 'Pengeluaran', level: 1 })).toBeVisible()
    expect(await noSideScroll(page)).toBe(true)
  })
})
