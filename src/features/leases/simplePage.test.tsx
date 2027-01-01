// @vitest-environment jsdom
/**
 * SPEC 7.38, what a "Hanya input" member can do with one stay: the whole lease page on the demo repo, which keeps the same
 * rules as the database. Invented names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { SimpleUiContext } from '../../components/ui/simpleUi'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { PAYMENT_STAY_OVER_MESSAGE, bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { Lease } from '../../types/db'
import { LeaseDetailPage } from './LeaseDetailPage'

const ORG = 'org-1'
const ctx = { inputOnly: true, canCorrect: true }
let repo: OrgRepo
let client: QueryClient
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: null } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'staff',
    inputOnly: ctx.inputOnly,
    canCorrect: ctx.canCorrect,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'P1',
    propertyFilterIds: ['P1'],
    financePropertyIds: ['P1'],
  }),
}))
// the photo has its own tests; here every payment is saved without one
vi.mock('../proof/proofUpload', async (original) => ({ ...(await original<object>()), withProof: (_r: unknown, _l: string, _p: unknown, save: () => Promise<unknown>) => save() }))
vi.mock('../proof/ProofPhotoField', () => ({
  ProofPhotoField: ({ onChange }: { onChange: (f: File) => void }) => <button onClick={() => onChange(new File(['x'], 'bukti.jpg', { type: 'image/jpeg' }))}>foto</button>,
}))

const showSaved = vi.fn()
const stamp = { org_id: ORG, property_id: 'P1', created_at: '2026-10-17T03:00:00Z', updated_at: '2026-10-17T03:00:00Z' }

/** D2, 17–20 Okt, Rp 450.000, `paid` of it received, and a deposit of Rp 100.000 */
function setUp(lease: Partial<Lease> = {}, paid = 450_000) {
  const db = emptyLocalDb()
  db.organization_members.push({ id: 'M1', org_id: ORG, user_id: 'u1', email: null, role: 'staff', created_at: stamp.created_at } as never)
  db.properties.push({ ...stamp, id: 'P1', name: 'Kos Contoh' } as never)
  db.rooms.push({ ...stamp, id: 'R1', name: 'D2', floor: null, price_daily: 150_000, price_weekly: null, price_monthly: null, status: 'active', notes: null } as never)
  db.tenants.push({ ...stamp, id: 'T1', full_name: 'Tamu Contoh', phone: '0811000000' } as never)
  db.leases.push({ ...stamp, id: 'L1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 150_000, deposit_amount: 100_000, start_date: '2026-10-17', end_date: '2026-10-19', status: 'active', checkout_date: null, notes: null, ...lease } as never)
  db.invoices.push({ ...stamp, id: 'I1', lease_id: 'L1', invoice_number: 'INV-202610-0001', invoice_type: 'rent', period_type: 'daily', period_start: '2026-10-17', period_end: '2026-10-19', quantity: 3, base_amount: 450_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 450_000, due_date: '2026-10-17', status: paid >= 450_000 ? 'paid' : 'unpaid', notes: null } as never)
  // names only its bill, as a payment may
  if (paid > 0) db.payments.push({ ...stamp, id: 'PAY1', invoice_id: 'I1', lease_id: null, amount: paid, paid_at: '2026-10-17', method: 'cash', kind: 'rent', notes: null } as never)
  db.payments.push({ ...stamp, id: 'DEP1', invoice_id: null, lease_id: 'L1', amount: 100_000, paid_at: '2026-10-17', method: 'cash', kind: 'deposit', notes: null } as never)
  repo = bindOrg(new LocalRepo(db, { today: () => '2026-10-18', persist: false }), ORG)
}

function open(search = '') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(
    [
      { path: '/catat', element: <p>Layar awal</p> },
      { path: '/sewa/:id', element: <LeaseDetailPage /> },
      { path: '*', element: <p>Halaman tertutup</p> },
    ],
    { initialEntries: [`/sewa/L1${search}`] },
  )
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <SimpleUiContext.Provider value={{ simple: ctx.inputOnly, showSaved }}>
          <RouterProvider router={router} />
        </SimpleUiContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return router
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-18T10:00:00+07:00'))
  showSaved.mockClear()
})
afterEach(() => {
  cleanup()
  ctx.inputOnly = true
  ctx.canCorrect = true
  vi.useRealTimers()
})

const view = () => screen.findByTestId('lease-simple')
const buttons = async () =>
  within(await view())
    .getAllByRole('button')
    .map((b) => b.textContent?.trim())
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const sentence = () => screen.getByTestId('confirm-sentence').textContent?.replace(/\u00a0/g, ' ')
const alertText = () => document.querySelector('.modal-alert')?.textContent ?? ''
/** both taps of a double tap */
async function simpan() {
  const save = screen.getByRole('button', { name: 'Simpan' })
  await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
  fireEvent.click(save)
  fireEvent.click(save)
}
const invoices = () => repo.list('invoices')
const payment = async (id: string) => (await repo.list('payments')).find((p) => p.id === id)

describe('the buttons of the short view', () => {
  it.each([
    ['running, paid', {}, 450_000, true, ['Kembali', 'Bayar & perpanjang', 'Tambah biaya', 'Check-out penyewa', 'Ubah check-in', 'Ubah pembayaran']],
    ['running, owes', {}, 100_000, true, ['Kembali', 'Terima pembayaran', 'Tambah biaya', 'Check-out penyewa', 'Ubah check-in', 'Ubah pembayaran']],
    ['running, without the correction flag', {}, 450_000, false, ['Kembali', 'Bayar & perpanjang', 'Tambah biaya', 'Check-out penyewa']],
    ['booked for later', { start_date: '2026-10-25', end_date: '2026-10-27' }, 450_000, true, ['Kembali', 'Bayar & perpanjang', 'Tambah biaya', 'Ubah check-in', 'Ubah pembayaran']],
    ['checked out, owes', { status: 'ended', checkout_date: '2026-10-18' }, 100_000, true, ['Kembali', 'Terima pembayaran', 'Tambah biaya', 'Ubah check-in']],
    ['checked out, paid', { status: 'ended', checkout_date: '2026-10-18' }, 450_000, true, ['Kembali', 'Tambah biaya', 'Ubah check-in']],
    ['cancelled', { status: 'cancelled' }, 100_000, true, ['Kembali']],
  ] as const)('%s', async (_name, lease, paid, flag, expected) => {
    ctx.canCorrect = flag
    setUp(lease as Partial<Lease>, paid)
    open()
    expect(await buttons()).toEqual(expected)
    // nothing of the detailed page: no menu, no reminder, no link to another page
    for (const closed of [/rincian/i, /Lainnya/, /Pindah/, /Pengingat WA/, /Buat tagihan/]) expect(screen.queryByText(closed)).toBeNull()
    expect(screen.queryAllByRole('link')).toEqual([])
  })

  it('an ordinary staff member still gets the detailed page', async () => {
    ctx.inputOnly = false
    setUp()
    open()
    expect(await screen.findByText('Buat tagihan berikutnya')).toBeTruthy()
    expect(screen.queryByTestId('lease-simple')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Ubah pembayaran' }).length).toBeGreaterThan(0)
  })
})

// SPEC 7.38.1: a guest who hands over the uang jaminan after the check-in
describe('Terima uang jaminan', () => {
  it('says what is still due and saves it as a deposit of today', async () => {
    setUp({ deposit_amount: 500_000 })
    open()
    expect((await view()).textContent?.replace(/\u00a0/g, ' ')).toContain('Uang jaminan belum diterima: Rp 400.000')
    expect(await buttons()).toEqual(['Kembali', 'Bayar & perpanjang', 'Terima uang jaminan', 'Tambah biaya', 'Check-out penyewa', 'Ubah check-in', 'Ubah pembayaran'])
    press('Terima uang jaminan')
    press('foto')
    press('Simpan deposit')
    expect(sentence()).toContain('Terima uang jaminan kamar D2, atas nama Tamu Contoh: Rp 400.000')
    await simpan()
    await waitFor(() => expect(showSaved).toHaveBeenCalledTimes(1))
    const deposits = (await repo.list('payments')).filter((p) => p.kind === 'deposit')
    expect(deposits.map((p) => [p.amount, p.paid_at]).sort()).toEqual([
      [100_000, '2026-10-17'],
      [400_000, '2026-10-18'],
    ])
  })

  it('no button and no line once it is in', async () => {
    setUp()
    open()
    expect((await view()).textContent).not.toContain('belum diterima')
    expect(screen.queryByRole('button', { name: 'Terima uang jaminan' })).toBeNull()
  })
})

// SPEC 7.38.2: the buttons stand where a room card was tapped: the second tap of a double tap opens nothing
describe('the short view just opened', () => {
  it('its buttons take no tap for a moment', async () => {
    setUp()
    open()
    const button = await screen.findByRole('button', { name: 'Tambah biaya' })
    expect(button.closest('[inert]')).not.toBeNull()
    await waitFor(() => expect(button.closest('[inert]')).toBeNull(), { timeout: 2000 })
  })
})

describe('deep links', () => {
  it.each(['pindah', 'tagih', 'bayar', 'addon', 'redate', 'edit', 'cancel', 'charge', 'payments', 'deposit', 'keluar', 'plate'])('?action=%s opens nothing on a paid stay', async (action) => {
    setUp()
    const router = open(`?action=${action}`)
    await view()
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    ['checkout', {}, true, /Checkout|Check-out/],
    ['koreksi', {}, true, /^Ubah check-in/],
    ['bayar-perpanjang', {}, true, /perpanjang/i],
    ['koreksi', {}, false, null],
    ['checkout', { start_date: '2026-10-25', end_date: '2026-10-27' }, true, null],
    ['checkout', { status: 'ended', checkout_date: '2026-10-18' }, true, null],
    ['bayar-perpanjang', { status: 'ended', checkout_date: '2026-10-18' }, true, null],
    ['koreksi', { status: 'cancelled' }, true, null],
  ] as const)('?action=%s on %o (flag %s) opens the sheet only when its button is there', async (action, lease, flag, title) => {
    ctx.canCorrect = flag
    setUp(lease as Partial<Lease>)
    const router = open(`?action=${action}`)
    await view()
    await waitFor(() => expect(router.state.location.search).toBe(''))
    if (title) expect(within(await screen.findByRole('dialog')).getByRole('heading', { level: 2 }).textContent).toMatch(title)
    else expect(screen.queryByRole('dialog')).toBeNull()
  })

  // the day the chat card showed must be the day the sheet starts on
  it.each([true, false])('?action=checkout&tanggal= starts the check-out on that day (input only: %s)', async (inputOnly) => {
    ctx.inputOnly = inputOnly
    setUp()
    const router = open('?action=checkout&tanggal=2026-10-17')
    const date = (await screen.findByLabelText(/^Tanggal check-?out/i)) as HTMLInputElement
    // the sheet sets its day just after it opens
    await waitFor(() => expect(date.value).toBe('2026-10-17'))
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })

  it('?deposit=belum (the chat said so): giving the deposit back waits for the tick; opened by its button it does not', async () => {
    setUp()
    const router = open('?action=checkout&deposit=belum')
    await waitFor(() => expect(screen.getByTestId('stay-confirm').textContent).toContain('Di pesan tertulis uang jaminan belum dikembalikan'))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    cleanup()
    open('?action=checkout')
    await screen.findByLabelText(/^Tanggal check-?out/i)
    expect(screen.queryByTestId('stay-confirm')).toBeNull()
  })

  it('a day that is none is ignored: today', async () => {
    setUp()
    open('?action=checkout&tanggal=2026-13-99')
    expect(((await screen.findByLabelText(/^Tanggal check-?out/i)) as HTMLInputElement).value).toBe('2026-10-18')
  })

  // large type on a narrow phone cuts off the end of what the picker shows
  it('the bill picker says what is owed first, without a bill number', async () => {
    setUp({}, 100_000)
    open('?action=bayar')
    const picker = (await screen.findByLabelText(/^Tagihan/)) as HTMLSelectElement
    expect(picker.selectedOptions[0].textContent?.replace(/\u00a0/g, ' ')).toMatch(/^sisa Rp 350\.000 · 17 Okt – /)
  })

  it('?action=bayar opens the payment when something is owed', async () => {
    setUp({}, 100_000)
    open('?action=bayar')
    expect(await screen.findByRole('button', { name: 'Simpan pembayaran' })).toBeTruthy()
  })

  it('a stay that is not there leads back to the first screen, not to the list', async () => {
    setUp()
    await act(async () => void repo)
    const router = open()
    await view()
    await act(() => router.navigate('/sewa/TIDAK-ADA'))
    fireEvent.click(await screen.findByRole('button', { name: 'Kembali ke awal' }))
    expect(await screen.findByText('Layar awal')).toBeTruthy()
  })
})

describe('Tambah biaya', () => {
  const fill = async (amount: string) => {
    await view()
    press('Tambah biaya')
    type(/^Keterangan/, 'Kunci hilang')
    type(/^Jumlah/, amount)
  }

  it('an extra zero is asked about; a double tap saves one charge, and it is what the sentence said', async () => {
    setUp()
    open()
    await fill('500000')
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Tambah biaya · Kamar D2 · Tamu Contoh')
    press('foto')
    press('Simpan biaya')
    expect(screen.queryByTestId('confirm-sentence')).toBeNull()
    expect(screen.getByTestId('stay-confirm').textContent).toContain('Kelebihan angka nol?')
    type(/^Jumlah/, '50000')
    press('Simpan biaya')
    expect(sentence()).toBe('Biaya tambahan kamar D2, atas nama Tamu Contoh: Rp 50.000 (lima puluh ribu rupiah), tunai, tanggal Minggu 18 Okt 2026. Untuk: Kunci hilang.')
    await simpan()
    await waitFor(() => expect(showSaved).toHaveBeenCalledTimes(1))
    const charges = (await invoices()).filter((i) => i.invoice_type === 'charge')
    expect(charges).toHaveLength(1)
    expect(charges[0]).toMatchObject({ total_amount: 50_000, notes: 'Kunci hilang', period_start: '2026-10-18', status: 'paid', lease_id: 'L1' })
    const paid = (await repo.list('payments')).filter((p) => p.invoice_id === charges[0].id)
    expect(paid).toHaveLength(1)
    expect(paid[0]).toMatchObject({ amount: 50_000, method: 'cash', paid_at: '2026-10-18' })
  })

  it('a charge for an earlier day paid now: the sentence says the day the money is recorded on, and the other one', async () => {
    setUp()
    open()
    await fill('50000')
    type(/^Tanggal/, '2026-10-17')
    press('foto')
    press('Simpan biaya')
    expect(sentence()).toContain('tunai, tanggal Minggu 18 Okt 2026. Untuk: Kunci hilang, biaya tanggal Sabtu 17 Okt 2026.')
    await simpan()
    await waitFor(() => expect(showSaved).toHaveBeenCalledTimes(1))
    const charge = (await invoices()).find((i) => i.invoice_type === 'charge')!
    expect(charge.period_start).toBe('2026-10-17')
    expect((await repo.list('payments')).find((p) => p.invoice_id === charge.id)?.paid_at).toBe('2026-10-18')
  })

  it('the charge is stored but its payment failed: said beside the button, and it cannot be saved a second time', async () => {
    setUp()
    const insert = repo.insert.bind(repo)
    repo = { ...repo, insert: ((table: string, row: never) => (table === 'payments' ? Promise.reject(new Error('ditolak')) : insert(table as 'invoices', row))) as typeof repo.insert }
    open()
    await fill('50000')
    press('foto')
    press('Simpan biaya')
    await simpan()
    await waitFor(() => expect(alertText()).toBe('Biaya tersimpan, tetapi pembayarannya gagal: ditolak. Tutup, lalu tekan “Terima pembayaran”.'))
    expect(screen.queryByRole('button', { name: 'Simpan biaya' })).toBeNull()
    expect(showSaved).not.toHaveBeenCalled()
    press('Tutup')
    // and the button it names is there
    expect(await screen.findByRole('button', { name: 'Terima pembayaran' })).toBeTruthy()
    expect((await invoices()).filter((i) => i.invoice_type === 'charge')).toHaveLength(1)
  })

  it('"Bayar nanti" names the button that takes the money later', async () => {
    setUp()
    open()
    await fill('50000')
    fireEvent.click(screen.getByRole('radio', { name: 'Bayar nanti' }))
    expect(screen.getByTestId('charge-summary').textContent).toContain('tekan “Terima pembayaran”')
  })
})

describe('Ubah pembayaran', () => {
  const pick = async (amount: RegExp) => {
    await view()
    press('Ubah pembayaran')
    press(amount)
  }

  it('lists the payments of this stay, also one that names only its bill, and saves one correction', async () => {
    setUp()
    open()
    await view()
    press('Ubah pembayaran')
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Ubah pembayaran · Kamar D2 · Tamu Contoh')
    const list = within(screen.getByTestId('simple-payments')).getAllByRole('button')
    expect(list.map((b) => b.textContent?.replace(/\u00a0/g, ' '))).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Rp 450\.000Sabtu 17 Okt 2026, tunaiSewa 17/), expect.stringMatching(/^Rp 100\.000Sabtu 17 Okt 2026, tunai/)]),
    )
    press(/450\.000/)
    // a slip of a zero waits for its tick
    type(/^Jumlah/, '45000')
    press('Simpan')
    expect(screen.queryByTestId('confirm-sentence')).toBeNull()
    type(/^Jumlah/, '400000')
    press('Simpan')
    expect(sentence()).toBe('Ubah pembayaran kamar D2, atas nama Tamu Contoh: Rp 400.000 (empat ratus ribu rupiah), tunai, tanggal Sabtu 17 Okt 2026. Sebelumnya Rp 450.000. Sisa tagihan sesudahnya Rp 50.000.')
    await simpan()
    await waitFor(() => expect(showSaved).toHaveBeenCalledTimes(1))
    expect(await payment('PAY1')).toMatchObject({ amount: 400_000 })
    // saved: back to the stay, not to the list
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('"Kembali" goes back to the list', async () => {
    setUp()
    open()
    await pick(/450\.000/)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Kembali' }))
    expect(await screen.findByTestId('simple-payments')).toBeTruthy()
  })

  it('a running stay\'s rent payment takes no deposit: that money would get the old payment date', async () => {
    setUp()
    open()
    await pick(/450\.000/)
    expect((screen.getByLabelText(/^Jumlah/) as HTMLInputElement).value).toBe('450.000')
    expect(screen.queryByLabelText(/^Deposit diterima/)).toBeNull()
  })

  it('checked out on another phone while the sheet is open: nothing is written, and it says why', async () => {
    setUp()
    open()
    await pick(/450\.000/)
    type(/^Jumlah/, '400000')
    press('Simpan')
    await repo.update('leases', 'L1', { status: 'ended', checkout_date: '2026-10-18' })
    await simpan()
    await waitFor(() => expect(alertText()).toBe(PAYMENT_STAY_OVER_MESSAGE))
    expect(await payment('PAY1')).toMatchObject({ amount: 450_000 })
    await waitFor(() => expect((screen.getByRole('button', { name: 'Simpan' }) as HTMLButtonElement).disabled).toBe(true))
    // what was typed is still there, and the button that led here is gone
    expect((screen.getByLabelText(/^Jumlah/) as HTMLInputElement).value).toBe('400.000')
    expect(within(await view()).queryByRole('button', { name: 'Ubah pembayaran', hidden: true })).toBeNull()
  })
})

// SPEC 7.38.2: the server stored it and the answer was lost: "Belum tersimpan" would have it done a second time
describe('a lost answer after the money row was stored', () => {
  const loseAnswer = (method: 'insert' | 'update', table: string) => {
    const real = repo
    const inner = real[method] as (...args: unknown[]) => Promise<unknown>
    repo = {
      ...real,
      [method]: async (name: string, ...rest: unknown[]) => {
        const row = await inner(name, ...rest)
        if (name === table) throw new Error('Tidak dapat terhubung ke server. Periksa koneksi internet.')
        return row
      },
    } as OrgRepo
  }

  it('check-out: "Mungkin sudah tersimpan", never "Belum tersimpan"', async () => {
    setUp()
    loseAnswer('insert', 'expenses')
    open()
    await view()
    press('Check-out penyewa')
    press('Selesaikan checkout')
    await simpan()
    await waitFor(() => expect(alertText()).toMatch(/Mungkin sudah tersimpan/))
    expect(alertText()).not.toMatch(/Belum tersimpan/i)
    expect((await repo.list('expenses')).map((e) => e.amount)).toEqual([100_000])
  })

  it('Ubah pembayaran: the same', async () => {
    setUp()
    loseAnswer('update', 'payments')
    open()
    await view()
    press('Ubah pembayaran')
    press(/450\.000/)
    type(/^Jumlah/, '400000')
    press('Simpan')
    await simpan()
    await waitFor(() => expect(alertText()).toMatch(/Mungkin sudah tersimpan/))
    expect(alertText()).not.toMatch(/Belum tersimpan/i)
  })
})
