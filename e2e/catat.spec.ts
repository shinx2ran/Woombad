import { test, expect, type Page } from '@playwright/test'

async function loginDemo(page: Page) {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
}

const cards = (page: Page) => page.getByTestId('intake-card')
const box = (page: Page) => page.getByLabel('Pesan', { exact: true })
const mine = (page: Page) => page.getByTestId('chat-user')
const answers = (page: Page) => page.getByTestId('chat-assistant')
// "Kirim pesan" is the worded button of a "Hanya input" member (SPEC 7.38)
const sendButton = (page: Page) => page.getByRole('button', { name: /^Kirim( pesan)?$/ })

/** a 1×1 picture standing for the photo of a receipt */
const PHOTO = {
  name: 'bukti.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpH6AAAAABJRU5ErkJggg==', 'base64'),
}

const CHECK_IN = 'check in kamar a3\nimran\ntanggal 28 des sampai tanggal 4 (7 hari)\nbayar 950 rb dan deposit 200rb. bayar cash tunai'

async function openCatat(page: Page) {
  await page.getByRole('link', { name: 'Catat', exact: true }).click()
  await page.waitForURL(/\/catat$/)
  await expect(page.getByRole('button', { name: 'Kamar', exact: true })).toBeEnabled()
}

async function send(page: Page, text: string) {
  await box(page).fill(text)
  await sendButton(page).click()
}

async function attachProof(page: Page) {
  await page.getByTestId('chat-photo-input').setInputFiles(PHOTO)
  await page.getByRole('button', { name: 'Bukti bayar', exact: true }).click()
  await expect(answers(page).filter({ hasText: 'Foto bukti diterima. Akan diperiksa setelah disimpan.' })).toBeVisible()
}

async function roomList(page: Page) {
  await page.getByRole('button', { name: 'Kamar', exact: true }).click()
  return page.getByRole('list', { name: 'Daftar kamar' })
}

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.use({ timezoneId: 'Asia/Jakarta' })

test.describe('Catat: percakapan (SPEC 7.36)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-29T10:00:00+07:00'))
    await page.setViewportSize({ width: 360, height: 780 })
    await loginDemo(page)
  })

  test('a weekly check-in: reply and card, proof photo, save from the pre-filled form, history after a reload', async ({ page }) => {
    await openCatat(page)
    await expect(await roomList(page)).toContainText('Terisi: Budi Santoso')
    await page.keyboard.press('Escape')

    await send(page, CHECK_IN)
    await expect(mine(page).first()).toContainText('check in kamar a3')
    await expect(answers(page).first()).toContainText('Terbaca:')
    await expect(answers(page).first()).toContainText('foto bukti bayar')
    await expect(page.getByText('Dibaca tanpa AI, periksa lebih teliti.')).toBeVisible()
    await expect(cards(page)).toHaveCount(1)
    const card = cards(page).first()
    for (const value of ['A3', 'Imran', '28 Des 2026', '7 malam', 'Rp 950.000', 'Rp 200.000', 'Tunai']) await expect(card).toContainText(value)
    expect(await noSidewaysScroll(page)).toBe(true)

    await attachProof(page)
    await card.getByRole('button', { name: 'Simpan check-in' }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByRole('heading', { name: 'Check-in cepat · Kamar A3' })).toBeVisible()
    await expect(form.getByLabel('Nama penyewa')).toHaveValue('Imran')
    await expect(form.getByLabel('Tanggal check-in')).toHaveValue('2026-12-28')
    await expect(form.getByLabel('Jumlah malam')).toHaveValue('7')
    // the total as written, also though 950.000 does not split over 7 nights
    await expect(form.getByLabel('Total bayar')).toHaveValue('950.000')
    await expect(form.getByLabel('Uang jaminan (deposit)')).toHaveValue('200.000')
    await expect(form.getByLabel('Metode')).toHaveValue('cash')
    await expect(form.getByAltText('Pratinjau foto bukti')).toBeVisible()
    // Save waits for a person to say that the money is here
    const save = form.getByRole('button', { name: /^Simpan · terima Rp/ })
    await save.click()
    await expect(form.getByTestId('quick-checkin-unticked')).toHaveText('Centang dulu bahwa uangnya sudah diterima.')
    await expect(form).toBeVisible()
    await form.getByRole('checkbox', { name: /^Uang Rp\s?1\.150\.000 sudah saya terima tunai/ }).check()
    expect(await noSidewaysScroll(page)).toBe(true)
    await save.click()

    // the chat stays; the entry is done
    await expect(answers(page).filter({ hasText: 'Tersimpan: check-in kamar A3, Imran' })).toBeVisible()
    await expect(page).toHaveURL(/\/catat$/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(cards(page)).toHaveCount(0)
    await expect(await roomList(page)).toContainText('Terisi: Imran, sampai 4 Jan 2027')
    await page.keyboard.press('Escape')

    await page.reload()
    await expect(mine(page).filter({ hasText: 'check in kamar a3' })).toBeVisible()
    await expect(mine(page).filter({ hasText: '[foto bukti bayar]' })).toBeVisible()
    await expect(answers(page).filter({ hasText: 'Tersimpan: check-in kamar A3, Imran' })).toBeVisible()
    await expect(cards(page)).toHaveCount(0)
  })

  test('a shared check-out and expense: the message fills the box, the expense saves once, the lease opens', async ({ page }) => {
    const message = 'hari ini a1 sudah checkout, deposit sudah dikembalikan\n\nbeli sabun hari ini 25rb cash'
    await page.goto(`/catat?title=WhatsApp&text=${encodeURIComponent(message)}`)
    await expect(box(page)).toHaveValue(message)
    await expect(page).toHaveURL(/\/catat$/)
    await sendButton(page).click()
    await expect(cards(page)).toHaveCount(2)

    await cards(page).filter({ hasText: 'Pengeluaran' }).getByRole('button', { name: 'Catat pengeluaran' }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByLabel('Jumlah')).toHaveValue('25.000')
    await expect(form.getByLabel('Deskripsi')).toHaveValue('Beli sabun')
    await expect(form.getByLabel('Tanggal')).toHaveValue('2026-12-29')
    await form.getByLabel(/^Kos/).selectOption({ label: 'Kos Melati' })
    await form.getByRole('checkbox', { name: /^Pengeluaran Rp\s?25\.000 sudah benar$/ }).check()
    await form.getByRole('button', { name: 'Simpan' }).click()
    await expect(answers(page).filter({ hasText: /Tersimpan: pengeluaran Rp\s?25\.000, Beli sabun/ })).toBeVisible()
    await expect(cards(page)).toHaveCount(1)

    const out = cards(page).filter({ hasText: 'Check-out' })
    await expect(out).toContainText('sudah dikembalikan')
    await expect(out).toContainText('Sewa aktif: Budi Santoso')
    await out.getByRole('button', { name: 'Buka sewa untuk check-out' }).click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
    // the lease opens with its check-out sheet
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Checkout penyewa' })).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: 'Batal' }).click()
    await expect(page.getByRole('heading', { name: 'Kamar A1' })).toBeVisible()
  })

  test('text that reports nothing gets a reply and no card; the empty form stays one tap away', async ({ page }) => {
    await openCatat(page)
    await send(page, 'asdf qwer zxcv')
    await expect(answers(page)).toContainText('Saya hanya membantu mencatat check-in, check-out, dan pengeluaran kos.')
    await expect(cards(page)).toHaveCount(0)

    await page.getByRole('button', { name: 'Check-in cepat' }).click()
    await page.getByRole('dialog').getByRole('button', { name: /^B3/ }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByRole('heading', { name: 'Check-in cepat · Kamar B3' })).toBeVisible()
    await expect(form.getByLabel('Nama penyewa')).toHaveValue('')
    await expect(form.getByTestId('quick-checkin-note')).toHaveCount(0)
  })

  test('a "Hanya input" member must send the proof photo before a payment is saved; the owner reads the history', async ({ page }) => {
    // Mode Demo has one member: turn them into a "Hanya input" staff member (and back) in the demo data
    const setMember = (inputOnly: boolean) =>
      page.evaluate((only) => {
        const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
        for (const m of db.organization_members) Object.assign(m, only ? { role: 'staff', input_only: true } : { role: 'owner', input_only: false })
        localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
      }, inputOnly)

    await setMember(true)
    await page.goto('/dashboard')
    await page.waitForURL(/\/catat$/)
    await send(page, CHECK_IN)
    const card = cards(page).first()
    const save = card.getByRole('button', { name: 'Simpan check-in' })
    await expect(save).toBeDisabled()
    await expect(card).toContainText('Kirim foto bukti bayar dulu.')
    await attachProof(page)
    await expect(save).toBeEnabled()
    await save.click()
    await page.getByRole('dialog').getByRole('checkbox', { name: /^Uang Rp.+ sudah saya terima/ }).check()
    await page.getByRole('dialog').getByRole('button', { name: /^Simpan · terima Rp/ }).click()
    // SPEC 7.38: the entry in one sentence first, then "Tersimpan"
    await expect(page.getByRole('dialog').getByTestId('confirm-sentence')).toContainText('Kamar A3')
    await page.getByRole('dialog').getByRole('button', { name: 'Simpan', exact: true }).click()
    await page.getByTestId('saved-screen').getByRole('button', { name: 'Kembali ke awal' }).click()
    await expect(answers(page).filter({ hasText: 'Tersimpan: check-in kamar A3, Imran' })).toBeVisible()
    await page.goto('/pengaturan/riwayat-catat')
    await page.waitForURL(/\/catat$/)

    await setMember(false)
    await page.goto('/pengaturan')
    await page.getByRole('link', { name: 'Buka riwayat percakapan' }).click()
    await page.waitForURL(/\/pengaturan\/riwayat-catat$/)
    await expect(page.getByText('Pesan dihapus otomatis setelah 60 hari.')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'demo@woombad.local' })).toBeVisible()
    await expect(page.getByRole('main')).toContainText('check in kamar a3')
    await expect(page.getByRole('main')).toContainText('Tersimpan: check-in kamar A3, Imran')
    expect(await noSidewaysScroll(page)).toBe(true)
  })

  /** Mode Demo has one member: turn them into a "Hanya input" staff member (and back) in the demo data */
  const asInputOnly = (page: Page, inputOnly: boolean) =>
    page.evaluate((only) => {
      const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
      for (const m of db.organization_members) Object.assign(m, only ? { role: 'staff', input_only: true } : { role: 'owner', input_only: false })
      localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
    }, inputOnly)

  test('a DP from the message unticks "lunas" and only the DP is recorded', async ({ page }) => {
    await openCatat(page)
    await send(page, 'check in kamar a3\nimran\n3 hari bayar 200rb kurang 100rb cash')
    const card = cards(page).first()
    await expect(card).toContainText('Rp 300.000')
    await expect(card).toContainText('Dibayar')
    await card.getByRole('button', { name: 'Simpan check-in' }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByLabel('Total bayar')).toHaveValue('300.000')
    await expect(form.getByLabel('Sudah dibayar lunas')).not.toBeChecked()
    await expect(form.getByLabel('DP dibayar sekarang')).toHaveValue('200.000')
    await expect(form.getByTestId('quick-checkin-warnings')).toContainText('Ada DP atau kekurangan bayar')
    // what a plain Save records as received, right above the button
    await expect(form.getByTestId('quick-checkin-received')).toContainText('Uang diterima sekarang: Rp 200.000')
    await expect(form.getByTestId('quick-checkin-received')).toContainText('belum dibayar Rp 100.000')
    await expect(form.getByRole('button', { name: 'Simpan · terima Rp 200.000' })).toBeVisible()
    await form.getByRole('checkbox', { name: /^Uang Rp.+ sudah saya terima/ }).check()
    await form.getByRole('button', { name: /^Simpan · terima Rp/ }).click()
    await expect(answers(page).filter({ hasText: /Tersimpan: check-in kamar A3, Imran.*dibayar Rp\s?200\.000/ })).toBeVisible()
    const rows = await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
      const tenant = db.tenants.find((t: { full_name: string }) => t.full_name === 'Imran')
      const lease = db.leases.find((l: { tenant_id: string }) => l.tenant_id === tenant.id)
      const invoice = db.invoices.find((i: { lease_id: string }) => i.lease_id === lease.id)
      const payments = db.payments.filter((x: { lease_id: string }) => x.lease_id === lease.id)
      return { invoice: [invoice.total_amount, invoice.status], payments: payments.map((x: { kind: string; amount: number }) => [x.kind, x.amount]) }
    })
    expect(rows).toEqual({ invoice: [300_000, 'partial'], payments: [['rent', 200_000]] })
  })

  test('the proof photo stays with its own guest until it is moved by hand, and leaves with the form', async ({ page }) => {
    await openCatat(page)
    await send(page, 'check in kamar a3\nimran\nbayar 300rb cash')
    await attachProof(page)
    await expect(page.getByText('Foto bukti untuk check-in kamar A3: bukti.png')).toBeVisible()
    await send(page, 'check in kamar b3\nsari\nbayar 250rb cash')
    await expect(cards(page)).toHaveCount(2)
    const first = cards(page).nth(0)
    const second = cards(page).nth(1)
    await expect(first).toContainText('Foto bukti dipakai untuk check-in ini.')

    // the other guest's form does not get it
    await second.getByRole('button', { name: 'Simpan check-in' }).click()
    const form = page.getByRole('dialog')
    await expect(form.getByRole('heading', { name: 'Check-in cepat · Kamar B3' })).toBeVisible()
    await expect(form.getByLabel('Nama penyewa')).toHaveValue('Sari')
    await expect(form.getByAltText('Pratinjau foto bukti')).toHaveCount(0)
    await form.getByRole('button', { name: 'Batal' }).click()

    await second.getByRole('button', { name: 'Pakai foto ini' }).click()
    await expect(page.getByText('Foto bukti untuk check-in kamar B3: bukti.png')).toBeVisible()
    await expect(first.getByRole('button', { name: 'Pakai foto ini' })).toBeVisible()
    await second.getByRole('button', { name: 'Simpan check-in' }).click()
    await expect(form.getByAltText('Pratinjau foto bukti')).toBeVisible()
    // taking it out in the form takes it out of the chat too
    await form.getByRole('button', { name: 'Hapus foto bukti' }).click()
    await form.getByRole('button', { name: 'Batal' }).click()
    await expect(page.getByText(/^Foto bukti/).filter({ hasText: 'bukti.png' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Pakai foto ini' })).toHaveCount(0)
  })

  test('a photo sent before any entry is a removable chip and goes to the next check-in; dismissing it drops it', async ({ page }) => {
    await openCatat(page)
    await attachProof(page)
    await expect(page.getByText('Foto bukti belum dipasang ke isian: bukti.png')).toBeVisible()
    await send(page, 'asdf qwer zxcv')
    await expect(page.getByText('Foto bukti belum dipasang ke isian: bukti.png')).toBeVisible()
    await send(page, 'check in kamar a3\nimran\nbayar 300rb cash')
    await expect(page.getByText('Foto bukti untuk check-in kamar A3: bukti.png')).toBeVisible()
    await cards(page).first().getByRole('button', { name: 'Abaikan check-in' }).click()
    await expect(cards(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Hapus foto bukti' })).toHaveCount(0)
  })

  test('a check-out whose room was picked by hand finishes that entry, not the first one without a room', async ({ page }) => {
    await openCatat(page)
    await send(page, 'checkout hari ini\nsiti\n\ncheckout hari ini\nbudi')
    await expect(cards(page)).toHaveCount(2)
    const second = cards(page).nth(1)
    await second.getByLabel('Pilih kamar').selectOption({ label: 'A1 · Kos Melati' })
    await second.getByRole('button', { name: 'Buka sewa untuk check-out' }).click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
    await page.getByRole('dialog').getByRole('button', { name: 'Selesaikan checkout' }).click()
    await expect(page.getByText('Checkout dicatat. Sewa selesai.')).toBeVisible()

    await page.getByRole('link', { name: 'Catat', exact: true }).click()
    await expect(answers(page).filter({ hasText: 'Tersimpan: check-out kamar A1.' })).toBeVisible()
    await expect(cards(page)).toHaveCount(1)
    // the one left is the other guest's entry
    await expect(cards(page).first()).toContainText('Siti')
    const left = await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
      const last = db.intake_messages.filter((m: { payload?: { entries?: unknown } }) => m.payload?.entries).at(-1)
      return last.payload.entries.map((e: { tenant_name: string | null }) => e.tenant_name)
    })
    expect(left).toEqual(['Siti'])
  })

  test('a "Hanya input" member has no "Hapus add-on" button on a lease', async ({ page }) => {
    const remove = page.getByRole('button', { name: 'Hapus add-on Parkir motor' })
    await asInputOnly(page, true)
    await page.goto('/dashboard')
    await page.waitForURL(/\/catat$/)
    await send(page, 'a1 checkout hari ini')
    await cards(page).first().getByRole('button', { name: 'Buka sewa untuk check-out' }).click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
    const lease = new URL(page.url()).pathname
    // SPEC 7.38: a "Hanya input" sheet has "Kembali" at the top, no "Batal" in its footer
    await page.getByRole('dialog').getByRole('button', { name: 'Kembali' }).click()
    await page.goto(lease)
    await expect(page.getByTestId('lease-simple').getByRole('button', { name: 'Tambah biaya' })).toBeVisible()
    await expect(page.getByText('Parkir motor')).toBeVisible()
    await expect(remove).toHaveCount(0)

    await asInputOnly(page, false)
    await page.reload()
    await expect(page.getByText('Parkir motor')).toBeVisible()
    await expect(remove).toBeVisible()
  })
})
