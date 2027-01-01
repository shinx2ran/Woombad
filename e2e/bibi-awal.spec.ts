import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { fillMoney, tickStayCheck } from './money'

// The screens of a "Hanya input" member (SPEC 7.38), in Mode Demo on a phone. Invented people.
const SHOTS = process.env.BIBI_SHOTS ?? join(process.cwd(), 'test-results', 'bibi-shots')

const PHOTO = {
  name: 'bukti.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpH6AAAAABJRU5ErkJggg==', 'base64'),
}

/** Mode Demo has one member: a "Hanya input" staff member with "Boleh koreksi harga & tanggal". */
async function startAsBibi(page: Page, canCorrect = true) {
  await page.clock.setSystemTime(new Date('2026-10-22T10:00:00+07:00'))
  await page.goto('/login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
  await expect(page.getByTestId('room-board')).toBeVisible()
  await page.evaluate((flag) => {
    const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
    for (const m of db.organization_members) Object.assign(m, { role: 'staff', input_only: true, can_correct: flag })
    localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
  }, canCorrect)
  await page.goto('/catat')
  await expect(page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' })).toBeEnabled()
}

type Table = 'leases' | 'invoices' | 'payments' | 'expenses'
const rows = (page: Page, table: Table) =>
  page.evaluate((name) => JSON.parse(localStorage.getItem('woombad.local.db.v1')!)[name] as Record<string, unknown>[], table)

/**
 * The UI standard, measured on what is on screen inside `root`: buttons at least 56px tall, text at least 16px, and a
 * text contrast of at least 7:1 (disabled controls excepted). Returns what falls short.
 */
const shortfalls = (root: Locator) =>
  root.evaluate((el) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const rgba = (color: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const d = ctx.getImageData(0, 0, 1, 1).data
      return [d[0], d[1], d[2], d[3] / 255]
    }
    const luminance = ([r, g, b]: number[]) => {
      const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const background = (node: Element) => {
      for (let n: Element | null = node; n; n = n.parentElement) {
        const c = rgba(getComputedStyle(n).backgroundColor)
        if (c[3] > 0.5) return c
      }
      return [255, 255, 255, 1]
    }
    const shown = (node: Element) => {
      const box = node.getBoundingClientRect()
      const style = getComputedStyle(node)
      return box.width > 2 && box.height > 2 && style.visibility !== 'hidden' && !node.closest('.sr-only')
    }
    const out: string[] = []
    for (const node of [el, ...el.querySelectorAll('*')]) {
      if (!shown(node)) continue
      const box = node.getBoundingClientRect()
      const name = (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 40)
      if (node.matches('button') && box.height < 55.5) out.push(`button ${Math.round(box.height)}px: ${name}`)
      const own = [...node.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent ?? '').join('').trim()
      if (!own || node.matches('option') || node.closest(':disabled, [aria-disabled="true"]')) continue
      const style = getComputedStyle(node)
      if (parseFloat(style.fontSize) < 16) out.push(`text ${style.fontSize}: ${own.slice(0, 40)}`)
      const [hi, lo] = [luminance(rgba(style.color)), luminance(background(node))].sort((a, b) => b - a)
      const ratio = (hi + 0.05) / (lo + 0.05)
      if (ratio < 7) out.push(`contrast ${ratio.toFixed(1)}: ${own.slice(0, 40)}`)
    }
    return out
  })

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

/** screenshot, then measure: no sideways scrolling and nothing short of the UI standard */
async function check(page: Page, name: string, root: Locator) {
  // `animations: 'disabled'` also ends a colour transition that is still running (a button that just woke up)
  await page.screenshot({ path: join(SHOTS, `${name}.png`), animations: 'disabled' })
  await page.waitForTimeout(250)
  expect.soft(await noSidewaysScroll(page), `${name}: sideways scroll`).toBe(true)
  expect.soft(await shortfalls(root), name).toEqual([])
}

/** a double tap on the armed "Simpan" under the confirmation sentence */
async function doubleTapSave(dialog: Locator) {
  const save = dialog.getByRole('button', { name: 'Simpan', exact: true })
  await expect(save).toBeEnabled()
  await save.dblclick()
}

test.use({ timezoneId: 'Asia/Jakarta', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })

test.describe('Layar "Hanya input" (SPEC 7.38)', () => {
  test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }))

  test('five buttons, and each opens its own screen', async ({ page }) => {
    await startAsBibi(page)
    const home = page.getByTestId('simple-home')
    await expect(home.getByRole('button')).toHaveText([/Check-in baru$/, /Check-out$/, /Ubah check-in$/, /^\s*Daftar tunggu/, /Catat pengeluaran$/])
    await check(page, '01-awal', page.getByRole('main'))

    await home.getByRole('button', { name: 'Check-in baru' }).click()
    const picker = page.getByRole('dialog')
    await expect(picker.getByRole('heading', { name: 'Pilih kamar' })).toBeVisible()
    await check(page, '02-pilih-kamar', picker)
    await picker.getByRole('button', { name: 'Kembali' }).click()

    await home.getByRole('button', { name: 'Check-out' }).click()
    const out = page.getByTestId('simple-list-keluar')
    await expect(out.getByRole('listitem').first()).toContainText(/Kamar .+keluar /s)
    await check(page, '03-daftar-check-out', out)
    await out.getByRole('listitem').first().getByRole('button').click()
    await page.waitForURL(/\/sewa\/[^/?]+$/)
    const sheet = page.getByRole('dialog')
    await expect(sheet.getByRole('heading', { name: 'Checkout penyewa' })).toBeVisible()
    await check(page, '04-check-out', sheet)
    // closing the sheet goes back to the list she came from
    await sheet.getByRole('button', { name: 'Kembali' }).click()
    await page.waitForURL(/\/catat\?layar=keluar$/)
    await out.getByRole('button', { name: 'Kembali' }).click()
    await page.waitForURL(/\/catat$/)

    await home.getByRole('button', { name: 'Ubah check-in' }).click()
    const change = page.getByTestId('simple-list-ubah')
    await expect(change.getByRole('listitem').first()).toContainText(/Total Rp/)
    await check(page, '05-daftar-ubah', change)
    await change.getByRole('listitem').first().getByRole('button').click()
    await page.waitForURL(/\/sewa\/[^/?]+$/)
    const correction = page.getByRole('dialog')
    await expect(correction.getByLabel('Tanggal masuk')).toBeVisible()
    await check(page, '06-ubah-check-in', correction)
    await correction.getByRole('button', { name: 'Kembali' }).click()
    await page.waitForURL(/\/catat\?layar=ubah$/)
    await change.getByRole('button', { name: 'Kembali' }).click()

    await home.getByRole('button', { name: 'Daftar tunggu' }).click()
    await page.waitForURL(/\/daftar-tunggu$/)
    await expect(page.getByTestId('waitlist-simple')).toBeVisible()
    await check(page, '07-daftar-tunggu', page.getByRole('main'))
    await page.goBack()

    await home.getByRole('button', { name: 'Catat pengeluaran' }).click()
    const expense = page.getByRole('dialog')
    await expect(expense.getByLabel('Jumlah')).toBeVisible()
    await check(page, '08-pengeluaran', expense)
  })

  test('without the correction flag there are four buttons', async ({ page }) => {
    await startAsBibi(page, false)
    await expect(page.getByTestId('simple-home').getByRole('button')).toHaveText([/Check-in baru$/, /Check-out$/, /^\s*Daftar tunggu/, /Catat pengeluaran$/])
    // the list cannot be opened by its address either
    await page.goto('/catat?layar=ubah')
    await expect(page.getByTestId('simple-home')).toBeVisible()
    await expect(page.getByTestId('simple-list-ubah')).toHaveCount(0)
  })

  test('check-in with the sentence, one save on a double tap, Tersimpan; then "Batalkan check-in ini"', async ({ page }) => {
    await startAsBibi(page)
    const home = page.getByTestId('simple-home')
    const before = { leases: (await rows(page, 'leases')).length, payments: (await rows(page, 'payments')).length }

    await home.getByRole('button', { name: 'Check-in baru' }).click()
    await page.getByRole('dialog').getByRole('button', { name: /^Kamar B3/ }).click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Nama penyewa').fill('Tamu Contoh')
    await expect(form.getByTestId('money-words').first()).toContainText('rupiah')
    await form.getByLabel('Foto bukti bayar').setInputFiles(PHOTO)
    await check(page, '09-check-in', form)
    await form.getByRole('button', { name: 'Simpan check-in' }).click()

    const sentence = form.getByTestId('confirm-sentence')
    await expect(sentence).toContainText(/Kamar B3, .+ malam, .+ sampai .+\. Total Rp.+\(.+ rupiah\), diterima tunai Rp/)
    expect((await rows(page, 'leases')).length).toBe(before.leases)
    await check(page, '10-check-in-sudah-benar', form)
    // "Ubah" goes back with everything still typed
    await form.getByRole('button', { name: 'Ubah' }).click()
    await expect(form.getByLabel('Nama penyewa')).toHaveValue('Tamu Contoh')
    await form.getByRole('button', { name: 'Simpan check-in' }).click()
    await doubleTapSave(form)

    const saved = page.getByTestId('saved-screen')
    await expect(saved).toContainText('Tersimpan')
    await expect(saved.getByTestId('saved-message')).toContainText('B3')
    await check(page, '11-tersimpan', saved)
    expect((await rows(page, 'leases')).length).toBe(before.leases + 1)
    expect((await rows(page, 'payments')).length).toBe(before.payments + 1)
    await saved.getByRole('button', { name: 'Kembali ke awal' }).click()
    await expect(home).toBeVisible()

    // the newest check-in is on top of "Ubah check-in"
    await home.getByRole('button', { name: 'Ubah check-in' }).click()
    const first = page.getByTestId('simple-list-ubah').getByRole('listitem').first()
    await expect(first).toContainText('Tamu Contoh')
    await first.getByRole('button').click()
    const correction = page.getByRole('dialog')
    await correction.getByRole('button', { name: 'Batalkan check-in ini' }).click()
    await expect(correction.getByTestId('batal-checkin')).toContainText('Batalkan check-in kamar B3 atas nama Tamu Contoh?')
    await check(page, '12-batalkan-check-in', correction)
    const yes = correction.getByRole('button', { name: 'Ya, batalkan check-in' })
    await expect(yes).toBeEnabled()
    await yes.dblclick()
    await expect(saved).toContainText(/Sewa dibatalkan\. Uang Rp.+ yang sudah tercatat tetap ada; pemilik akan memeriksanya\./)
    await check(page, '13-dibatalkan', saved)
    const lease = (await rows(page, 'leases')).at(-1)!
    expect(lease.status).toBe('cancelled')
    expect((await rows(page, 'payments')).length).toBe(before.payments + 1)
  })

  test('check-out, correction and expense: sentence first, one save each', async ({ page }) => {
    await startAsBibi(page)
    const home = page.getByTestId('simple-home')
    const saved = page.getByTestId('saved-screen')
    const back = () => saved.getByRole('button', { name: 'Kembali ke awal' }).click()

    // expense
    const expenses = (await rows(page, 'expenses')).length
    await home.getByRole('button', { name: 'Catat pengeluaran' }).click()
    const expense = page.getByRole('dialog')
    await fillMoney(expense.getByLabel('Jumlah'), '25000')
    await expect(expense.getByTestId('money-words')).toHaveText('dua puluh lima ribu rupiah')
    await expense.getByLabel('Deskripsi').fill('Beli sabun')
    await expense.getByLabel(/^Kos/).selectOption({ label: 'Kos Melati' })
    await expense.getByRole('button', { name: 'Simpan pengeluaran' }).click()
    await expect(expense.getByTestId('confirm-sentence')).toContainText(/Beli sabun.+dua puluh lima ribu rupiah|dua puluh lima ribu rupiah.+Beli sabun/s)
    await check(page, '14-pengeluaran-sudah-benar', expense)
    await doubleTapSave(expense)
    await expect(saved).toContainText('Beli sabun')
    expect((await rows(page, 'expenses')).length).toBe(expenses + 1)
    await back()

    // correction of the demo's daily stay in room 102: one night more
    await home.getByRole('button', { name: 'Ubah check-in' }).click()
    await page.getByTestId('simple-list-ubah').getByRole('button', { name: /^Kamar 102/ }).click()
    const correction = page.getByRole('dialog')
    const quantity = (await rows(page, 'invoices')).filter((i) => i.quantity === 8).length
    await correction.getByLabel('Tanggal keluar').fill('2026-10-27')
    // the total stays, so the price warning comes first; the sentence follows the tick
    await tickStayCheck(correction)
    await correction.getByRole('button', { name: 'Simpan koreksi' }).click()
    await expect(correction.getByTestId('confirm-sentence')).toContainText('27 Okt')
    await check(page, '15-ubah-sudah-benar', correction)
    await doubleTapSave(correction)
    await expect(saved).toContainText('Koreksi kamar 102')
    // the bill says nine nights now
    expect((await rows(page, 'invoices')).filter((i) => i.quantity === 9).length).toBe(1)
    expect((await rows(page, 'invoices')).filter((i) => i.quantity === 8).length).toBe(quantity - 1)
    await back()

    // check-out
    await home.getByRole('button', { name: 'Check-out' }).click()
    await page.getByTestId('simple-list-keluar').getByRole('button', { name: /^Kamar A1/ }).click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('button', { name: 'Selesaikan checkout' }).click()
    await expect(sheet.getByTestId('confirm-sentence')).toContainText('Check-out kamar A1')
    await check(page, '16-check-out-sudah-benar', sheet)
    await doubleTapSave(sheet)
    await expect(saved).toContainText('Check-out kamar A1')
    expect((await rows(page, 'leases')).filter((l) => l.status === 'ended' && l.checkout_date === '2026-10-22').length).toBe(1)
    await back()
    await expect(home).toBeVisible()
  })

  test('a stay opened directly shows the short view, the rest behind "Lihat rincian"', async ({ page }) => {
    await startAsBibi(page)
    const id = await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
      const room = db.rooms.find((r: { name: string }) => r.name === 'A1')
      return db.leases.find((l: { room_id: string; status: string }) => l.room_id === room.id && l.status === 'active').id as string
    })
    await page.goto(`/sewa/${id}`)
    const view = page.getByTestId('lease-simple')
    await expect(view.getByRole('heading', { name: 'Kamar A1' })).toBeVisible()
    await check(page, '17-sewa', view)
    await view.getByRole('button', { name: 'Lihat rincian' }).click()
    await expect(view).toHaveCount(0)
    await page.getByRole('main').getByRole('button', { name: 'Kembali' }).click()
    await expect(view).toBeVisible()
  })
})
