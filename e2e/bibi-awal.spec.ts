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
 * The UI standard, measured on what is on screen inside `root`: buttons at least 56px tall, text at least 18px (a
 * field's label may be 16px), and a text contrast of at least 7:1 (disabled controls excepted); things to tap at least 12px apart. Returns what falls short.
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
      if (parseFloat(style.fontSize) < (node.closest('label') ? 16 : 18) - 0.1) out.push(`text ${style.fontSize}: ${own.slice(0, 40)}`)
      const [hi, lo] = [luminance(rgba(style.color)), luminance(background(node))].sort((a, b) => b - a)
      const ratio = (hi + 0.05) / (lo + 0.05)
      if (ratio < 7) out.push(`contrast ${ratio.toFixed(1)}: ${own.slice(0, 40)}`)
    }
    const targets = [...el.querySelectorAll('button, label:has(input[type="checkbox"], input[type="radio"])')].filter(shown)
    const label = (node: Element) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 30)
    // the part of it on screen: a button half scrolled out of the form ends where the form ends, its hidden rest is not
    // near the button below the form
    const seen = (node: Element) => {
      const r = node.getBoundingClientRect()
      const box = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      for (let n = node.parentElement; n; n = n.parentElement) {
        if (getComputedStyle(n).overflowY === 'visible') continue
        const c = n.getBoundingClientRect()
        box.top = Math.max(box.top, c.top)
        box.bottom = Math.min(box.bottom, c.bottom)
      }
      return box
    }
    targets.forEach((a, i) => {
      for (const b of targets.slice(i + 1)) {
        if (a.contains(b) || b.contains(a)) continue
        const [p, q] = [seen(a), seen(b)]
        const gap = Math.max(q.left - p.right, p.left - q.right, q.top - p.bottom, p.top - q.bottom)
        // under 0 = one is drawn over the other (the footer over a form that scrolls below it)
        if (gap >= 0 && gap < 11.5) out.push(`apart ${Math.round(gap)}px: ${label(a)} | ${label(b)}`)
      }
    })
    return out
  })

/** words drawn over other words (a squeezed column spills onto its neighbour): the pairs of texts whose lines cross */
const drawnOver = (root: Locator) =>
  root.evaluate((el) => {
    const texts: { node: Text; boxes: DOMRect[] }[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const parent = n.parentElement!
      if (!n.textContent!.trim() || parent.closest('.sr-only, option, select') || getComputedStyle(parent).visibility === 'hidden') continue
      const range = document.createRange()
      range.selectNodeContents(n)
      texts.push({ node: n, boxes: [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0) })
    }
    const out: string[] = []
    texts.forEach((a, i) => {
      for (const b of texts.slice(i + 1)) {
        // a few pixels: the line boxes of two lines of one block touch
        const cross = a.boxes.some((p) => b.boxes.some((q) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 3 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 6))
        if (cross) out.push(`${a.node.textContent!.trim().slice(0, 30)} | ${b.node.textContent!.trim().slice(0, 30)}`)
      }
    })
    return out
  })

/** links, buttons and pickers inside `root` with less than 12px between them */
const tooClose = (root: Locator) =>
  root.evaluate((el) => {
    const targets = [...el.querySelectorAll('a, button, select')].filter((n) => n.getBoundingClientRect().width > 2 && n.getBoundingClientRect().height > 2)
    const out: string[] = []
    const name = (n: Element) => (n.getAttribute('aria-label') ?? n.textContent ?? '').trim().slice(0, 30)
    targets.forEach((a, i) => {
      for (const b of targets.slice(i + 1)) {
        const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()]
        const gap = Math.max(q.left - p.right, p.left - q.right, q.top - p.bottom, p.top - q.bottom)
        if (gap > -1 && gap < 11.5) out.push(`apart ${Math.round(gap)}px: ${name(a)} | ${name(b)}`)
      }
    })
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

  test('six buttons, and each opens its own screen', async ({ page }) => {
    await startAsBibi(page)
    const home = page.getByTestId('simple-home')
    await expect(home.getByRole('button')).toHaveText([/Check-in baru$/, /Check-out$/, /Ubah check-in$/, /Pembayaran & biaya$/, /^\s*Daftar tunggu/, /Catat pengeluaran$/])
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
    await expect(sheet.getByRole('heading', { name: /^Check-out · Kamar / })).toBeVisible()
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

    await home.getByRole('button', { name: 'Pembayaran & biaya' }).click()
    const money = page.getByTestId('simple-list-bayar')
    await expect(money.getByRole('heading', { name: 'Pembayaran & biaya kamar mana?' })).toBeVisible()
    await check(page, '06b-daftar-pembayaran', money)
    await money.getByRole('listitem').first().getByRole('button').click()
    await page.waitForURL(/\/sewa\/[^/?]+$/)
    const stay = page.getByTestId('lease-simple')
    await expect(stay.getByRole('button', { name: 'Tambah biaya' })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await stay.getByRole('button', { name: 'Kembali' }).click()
    await page.waitForURL(/\/catat\?layar=bayar$/)
    await money.getByRole('button', { name: 'Kembali' }).click()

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

  test('without the correction flag there are five buttons', async ({ page }) => {
    await startAsBibi(page, false)
    await expect(page.getByTestId('simple-home').getByRole('button')).toHaveText([/Check-in baru$/, /Check-out$/, /Pembayaran & biaya$/, /^\s*Daftar tunggu/, /Catat pengeluaran$/])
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
    await expect(sentence).toContainText(/Kamar B3 · Kos Melati, .+ malam, .+ sampai .+\. Total Rp.+\(.+ rupiah\), diterima tunai Rp/)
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
    await expect(correction.getByTestId('batal-checkin')).toContainText('Batalkan check-in kamar B3 · Kos Melati atas nama Tamu Contoh?')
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

  test('a stay opened directly shows the short view and nothing behind it', async ({ page }) => {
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
    await expect(page.getByText('Lihat rincian')).toHaveCount(0)
    await view.getByRole('button', { name: 'Kembali' }).click()
    await page.waitForURL(/\/catat$/)
  })

  test('the rows of a scanned KTP stand apart, each with its tick', async ({ page }) => {
    await startAsBibi(page)
    await page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' }).click()
    await page.getByRole('dialog').getByRole('button', { name: /^Kamar B3/ }).click()
    const form = page.getByRole('dialog')
    await form.getByRole('button', { name: /Scan KTP/ }).click()
    await form.getByTestId('scanner-file-input').setInputFiles(PHOTO)
    const scanner = form.getByTestId('document-scanner')
    await expect(scanner.getByText('Periksa data KTP')).toBeVisible()
    await check(page, '18-hasil-scan', scanner)
  })

  test('a cancelled stay whose bill was paid in part owes nothing and takes no money', async ({ page }) => {
    await startAsBibi(page)
    const id = await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
      const room = db.rooms.find((r: { name: string }) => r.name === 'A1')
      const lease = db.leases.find((l: { room_id: string; status: string }) => l.room_id === room.id && l.status === 'active')
      const invoice = db.invoices.find((i: { lease_id: string; status: string }) => i.lease_id === lease.id && i.status !== 'void')
      lease.status = 'cancelled'
      Object.assign(invoice, { status: 'partial', base_amount: invoice.base_amount + 700_000, total_amount: invoice.total_amount + 700_000 })
      localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
      return lease.id as string
    })
    await page.goto(`/sewa/${id}?action=bayar`)
    const view = page.getByTestId('lease-simple')
    await expect(view.getByRole('heading', { name: 'Kamar A1' })).toBeVisible()
    await expect(view.getByText('Belum dibayar')).toHaveCount(0)
    await expect(view.getByRole('button', { name: 'Terima pembayaran' })).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // a cancelled stay offers nothing at all, its old payments least of all
    await expect(view.getByRole('button')).toHaveText([/Kembali$/])
  })

  test('large system text on a 360px phone: the top bar, the stays, the short view and the list of payments keep every word', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await startAsBibi(page)
    const enlarge = () => page.addStyleTag({ content: 'html { font-size: 20.8px }' })
    // nothing is cut off: no element that hides its overflow holds more than it shows
    const clipped = (root: Locator) =>
      root.evaluate((el) =>
        [el, ...el.querySelectorAll('*')]
          .filter((n) => n instanceof HTMLElement && !n.closest('.sr-only') && getComputedStyle(n).overflowX !== 'visible' && n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0)
          .map((n) => (n.textContent ?? '').trim().slice(0, 60)),
      )

    await enlarge()
    // the kos picker has a line of its own, wide enough to read the kos name
    const kos = page.locator('.kos-switcher > select')
    expect((await kos.boundingBox())!.width).toBeGreaterThan(300)
    expect(await noSidewaysScroll(page)).toBe(true)

    await page.getByTestId('simple-home').getByRole('button', { name: 'Pembayaran & biaya' }).click()
    const list = page.getByTestId('simple-list-bayar')
    await expect(list.getByRole('listitem').first()).toBeVisible()
    expect(await clipped(page.getByRole('main'))).toEqual([])
    await check(page, '19-daftar-pembayaran', list)

    await list.getByRole('listitem').first().getByRole('button').click()
    const view = page.getByTestId('lease-simple')
    await expect(view.getByRole('button', { name: 'Ubah pembayaran' })).toBeVisible()
    expect(await clipped(page.getByRole('main'))).toEqual([])
    await check(page, '20-sewa-singkat', view)
    expect(await drawnOver(page.getByRole('main'))).toEqual([])
    await view.getByRole('button', { name: 'Ubah pembayaran' }).click()
    const sheet = page.getByRole('dialog')
    await expect(sheet.getByTestId('simple-payments').getByRole('button').first()).toBeVisible()
    await check(page, '21-daftar-uang', sheet)
    // the payment rows: day, kind, method and amount each readable, also on the smallest phone
    for (const size of [{ width: 360, height: 800 }, { width: 320, height: 640 }]) {
      await page.setViewportSize(size)
      expect(await drawnOver(sheet), `words over words at ${size.width}px`).toEqual([])
      expect(await clipped(sheet), `cut off at ${size.width}px`).toEqual([])
      expect(await noSidewaysScroll(page), `sideways scroll at ${size.width}px`).toBe(true)
    }
  })

  test('around the screens: the top bar scrolls away, things to tap stand apart, a message closes with a thumb, no update pill', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await startAsBibi(page)
    await page.addStyleTag({ content: 'html { font-size: 20.8px }' })
    await expect(page.locator('.app-header')).toHaveCSS('position', 'static')
    expect(await tooClose(page.locator('.app-header')), 'top bar').toEqual([])
    expect(await tooClose(page.locator('.app-tabbar')), 'bottom tabs').toEqual([])
    expect(await noSidewaysScroll(page)).toBe(true)

    // a waiting version is taken on the next page change; its small button would drop a half-filled form
    const pill = await page.evaluate(() => {
      const el = document.body.appendChild(document.createElement('div'))
      el.className = 'app-update flex'
      el.textContent = 'Versi baru siap'
      const display = getComputedStyle(el).display
      el.remove()
      return display
    })
    expect(pill).toBe('none')

    // the cross of a message: the same button the app draws, put where the messages are drawn
    const cross = await page.evaluate(() => {
      const button = document.querySelector('.app-toasts')!.appendChild(document.createElement('button'))
      button.setAttribute('aria-label', 'Tutup')
      const { width, height } = button.getBoundingClientRect()
      button.remove()
      return Math.min(width, height)
    })
    expect(cross).toBeGreaterThanOrEqual(56)

    await page.goto('/catat?layar=bayar')
    await page.addStyleTag({ content: 'html { font-size: 20.8px }' })
    await expect(page.getByTestId('simple-list-bayar').getByRole('listitem').first()).toBeVisible()
    expect(await tooClose(page.getByRole('main')), 'rows of stays').toEqual([])
  })

  // 'wide': a phone whose own font is wider than the one of the machine the tests run on (the title then wraps sooner)
  for (const font of [16, 18.4, 20.8, 'wide'] as const) {
    test(`a check-in from the chat at text size ${font === 'wide' ? '20.8px in a wide font' : `${font}px`}: the form keeps the screen, Simpan is on it`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 800 })
      await startAsBibi(page)
      const enlarge = () =>
        page.addStyleTag({ content: font === 'wide' ? 'html { font-size: 20.8px } * { font-family: "DejaVu Sans", Verdana, sans-serif !important }' : `html { font-size: ${font}px }` })
      await enlarge()
      await page.getByLabel('Pesan', { exact: true }).fill('check in kamar a3\nimran\n3 hari bayar 200rb kurang 100rb cash')
      await page.getByRole('button', { name: /^Kirim( pesan)?$/ }).click()
      await page.getByTestId('chat-photo-input').setInputFiles(PHOTO)
      await page.getByRole('button', { name: 'Bukti bayar', exact: true }).click()
      await page.getByTestId('intake-card').getByRole('button', { name: 'Simpan check-in' }).click()
      const form = page.getByRole('dialog')
      await expect(form.getByTestId('quick-checkin-received')).toBeAttached()
      await expect(form.getByLabel('Nama penyewa')).toHaveValue('Imran')
      // the fields keep most of the screen, and the button to save is on it
      const body = form.getByLabel('Nama penyewa').locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]')
      expect((await body.boundingBox())!.height).toBeGreaterThan(300)
      const save = form.getByRole('button', { name: /^Simpan · terima Rp/ })
      const box = (await save.boundingBox())!
      expect(box.y + box.height).toBeLessThanOrEqual(800)
      // without the tick nothing is saved, and the tick comes into view
      const before = (await rows(page, 'leases')).length
      await save.click()
      const tick = form.getByRole('checkbox', { name: /^Uang Rp.+ sudah saya terima/ })
      await expect(tick).toBeInViewport()
      await expect(tick).toBeFocused()
      expect((await rows(page, 'leases')).length).toBe(before)
      await tick.check()
      await save.click()
      await doubleTapSave(form)
      await expect(page.getByTestId('saved-screen')).toContainText('Tersimpan')
      expect((await rows(page, 'leases')).length).toBe(before + 1)
    })
  }

  // the camera of a small phone closes the app: a reload is what she gets back
  test('a daftar tunggu check-in and a payment cut off by the camera come back from the first screen', async ({ page }) => {
    await startAsBibi(page)
    const notice = page.getByTestId('checkin-notice')
    const dialog = page.getByRole('dialog')
    await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
      db.waitlist = [...(db.waitlist ?? []), { id: 'w-antre', org_id: db.organization_members[0].org_id, property_id: null, room_id: null, name: 'Tamu Antre', phone: null, nik: null, notes: null, room_note: null, max_price: null, status: 'waiting', period_type: 'daily', quantity: 2, wanted_from: null, lease_id: null, tenant_prefill: null, created_at: '2026-10-20T01:00:00Z', updated_at: '2026-10-20T01:00:00Z' }]
      localStorage.setItem('woombad.local.db.v1', JSON.stringify(db))
    })
    const openFromList = async () => {
      await page.goto('/daftar-tunggu')
      await page.locator('[data-name="Tamu Antre"]').getByRole('button', { name: 'Jadikan check-in' }).click()
      await page.getByRole('button', { name: /Pilih kamar B3/ }).click()
      await expect(dialog.getByLabel('Nama penyewa')).toHaveValue('Tamu Antre')
    }

    // closed on purpose with nothing changed: nothing is said
    await openFromList()
    await dialog.getByRole('button', { name: 'Kembali' }).click()
    await expect(dialog).toHaveCount(0)
    await page.goto('/catat')
    await expect(page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' })).toBeEnabled()
    await expect(notice).toHaveCount(0)

    await openFromList()
    await page.goto('/catat')
    await expect(notice).toContainText('Check-in Tamu Antre dari daftar tunggu ke kamar B3 · Kos Melati belum disimpan.')
    await check(page, '30-isian-daftar-tunggu', page.getByRole('main'))
    await notice.getByRole('button', { name: 'Lanjutkan check-in kamar B3' }).click()
    await page.waitForURL(/\/daftar-tunggu$/)
    await expect(dialog.getByLabel('Nama penyewa')).toHaveValue('Tamu Antre')
    await expect(dialog.getByTestId('draft-restored')).toBeVisible()
    await dialog.getByRole('button', { name: 'Buang isian' }).click()
    await dialog.getByRole('button', { name: 'Kembali' }).click()
    await page.goto('/catat')
    await expect(notice).toHaveCount(0)

    // a payment on a stay that still owes
    const leaseId = await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('woombad.local.db.v1')!)
      const paid = (id: string) => db.payments.filter((p: { invoice_id: string }) => p.invoice_id === id).reduce((n: number, p: { amount: number }) => n + p.amount, 0)
      const owing = db.invoices.find((i: { id: string; lease_id: string; status: string; total_amount: number }) => i.status !== 'void' && i.total_amount - paid(i.id) > 50_000 && db.leases.some((l: { id: string; status: string }) => l.id === i.lease_id && l.status === 'active'))
      return owing.lease_id as string
    })
    await page.goto(`/sewa/${leaseId}?action=bayar`)
    const amount = dialog.getByLabel('Jumlah dibayar')
    await expect(amount).not.toHaveValue('')
    await dialog.getByRole('button', { name: 'Kembali' }).click()
    await page.goto('/catat')
    await expect(page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' })).toBeEnabled()
    await expect(notice).toHaveCount(0)

    await page.goto(`/sewa/${leaseId}?action=bayar`)
    await fillMoney(amount, '50000')
    await dialog.getByLabel('Metode').selectOption('transfer')
    await page.goto('/catat')
    await expect(notice).toContainText(/Pembayaran kamar .+ belum disimpan\./)
    await notice.getByRole('button', { name: /^Lanjutkan pembayaran kamar / }).click()
    await expect(amount).toHaveValue('50.000')
    await expect(dialog.getByLabel('Metode')).toHaveValue('transfer')
    await expect(dialog.getByTestId('payment-draft-restored')).toBeVisible()
    await check(page, '31-isian-pembayaran', dialog)
    const before = (await rows(page, 'payments')).length
    await dialog.getByLabel('Foto bukti bayar').setInputFiles(PHOTO)
    await tickStayCheck(dialog)
    await dialog.getByRole('button', { name: 'Simpan pembayaran' }).click()
    await doubleTapSave(dialog)
    await expect(page.getByTestId('saved-screen')).toContainText('Tersimpan')
    expect((await rows(page, 'payments')).length).toBe(before + 1)
    await page.goto('/catat')
    await expect(page.getByTestId('simple-home').getByRole('button', { name: 'Check-in baru' })).toBeEnabled()
    await expect(notice).toHaveCount(0)
  })
})
