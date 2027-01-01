// @vitest-environment jsdom
/**
 * SPEC 7.38: a cheap phone closes the app behind her back. Opened again, the first screen says which check-in did not
 * finish: typed and not saved, cut off before anything was written, or saved with the money missing. Invented people.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router'
import { SimpleUiProvider } from '../../app/SimpleUiProvider'
import { SimpleUiContext } from '../../components/ui/simpleUi'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { Room } from '../../types/db'
import { saveDraft } from '../../lib/formDraft'
import { IntakePage } from '../intake/IntakePage'
import { LeaseDetailPage } from '../leases/LeaseDetailPage'
import { checkInNotices, correctionNoteKey, newEntryDraftKey, type PaymentDraft } from './checkinRecovery'

const ORG = 'org-1'
let repo: OrgRepo

// the photo's re-encode needs a real browser
vi.mock('../expenses/scanNota', async (original) => ({ ...(await original<object>()), prepareScanImage: async (file: File) => ({ file }) }))
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: 'penjaga@contoh.id' } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'staff',
    inputOnly: true,
    canCorrect: true,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'P1',
    propertyFilterIds: ['P1'],
    financePropertyIds: [],
  }),
}))

const room = { org_id: ORG, id: 'R1', property_id: 'P1', name: 'D2', floor: null, price_daily: 150_000, price_weekly: null, price_monthly: null, status: 'active', notes: null } as unknown as Room

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-18T10:00:00+07:00'))
  localStorage.clear()
  repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  await repo.insert('properties', { id: 'P1', name: 'Kos Contoh', address: null, notes: null, payment_info: null } as never)
  await repo.insert('rooms', room)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const app = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/catat']}>
        <ToastProvider>
          <SimpleUiProvider simple>
            <IntakePage />
          </SimpleUiProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const notice = () => screen.queryByTestId('checkin-notice')
const ready = () => waitFor(() => expect((screen.getByRole('button', { name: 'Check-in baru' }) as HTMLButtonElement).disabled).toBe(false))

async function startCheckIn() {
  await ready()
  press('Check-in baru')
  fireEvent.click(await screen.findByRole('button', { name: /D2/ }))
  await screen.findByLabelText(/^Total bayar/)
}

/** the whole check-in with money and its photo, up to the tap on "Simpan" */
async function saveCheckIn() {
  await startCheckIn()
  fireEvent.change(screen.getByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Contoh' } })
  fireEvent.change(screen.getByLabelText('Foto bukti bayar'), { target: { files: [new File(['foto'], 'bukti.jpg', { type: 'image/jpeg' })] } })
  await screen.findByAltText('Pratinjau foto bukti')
  press('Simpan check-in')
  const save = (await screen.findByRole('button', { name: 'Simpan' })) as HTMLButtonElement
  await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
  fireEvent.click(save)
}

/** the write of `table` never answers: the app is closed while it waits */
function hang(table: string) {
  const insert = repo.insert.bind(repo)
  const spy = vi.fn()
  repo.insert = ((name: Parameters<OrgRepo['insert']>[0], row: never) => {
    if (name !== table) return insert(name, row)
    spy()
    return new Promise<never>(() => {})
  }) as OrgRepo['insert']
  return {
    reached: () => waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 3000 }),
    end: () => {
      repo.insert = insert as OrgRepo['insert']
    },
  }
}

describe('the first screen after the app was closed', () => {
  it('a form that was typed and not saved: "Lanjutkan" brings it back', async () => {
    app()
    await startCheckIn()
    fireEvent.change(screen.getByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Contoh' } })
    cleanup()
    app()
    await ready()
    expect(notice()?.textContent).toContain('Check-in kamar D2 belum disimpan')
    press('Lanjutkan check-in kamar D2')
    expect(((await screen.findByLabelText(/^Nama penyewa/)) as HTMLInputElement).value).toBe('Tamu Contoh')
    expect(notice()).toBeNull()
  })

  it('brought back the next day, it keeps the check-in day it was typed for, and says so', async () => {
    app()
    await startCheckIn()
    fireEvent.change(screen.getByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Contoh' } })
    cleanup()
    vi.setSystemTime(new Date('2026-10-19T08:00:00+07:00'))
    app()
    await ready()
    press('Lanjutkan check-in kamar D2')
    expect((await screen.findByTestId('draft-restored')).textContent).toMatch(/Tanggal check-in tetap Minggu, 18 Okt/)
  })

  it('cut off after the stay, before the money: says how much is missing and opens the stay', async () => {
    const net = hang('payments')
    app()
    await saveCheckIn()
    await net.reached()
    cleanup()
    net.end()
    app()
    await ready()
    await waitFor(() => expect(notice()?.getAttribute('data-kind')).toBe('unpaid'))
    expect(notice()!.textContent).toMatch(/tersimpan sebagian.*Rp\s?150\.000 belum tercatat/s)
    expect(screen.getByRole('button', { name: 'Buka sewa kamar D2' })).toBeTruthy()
    // only a deliberate yes takes the warning away
    press('Tutup peringatan')
    press('Jangan tutup')
    expect(notice()).not.toBeNull()
  })

  it('cut off before anything was written: says so and offers to do it again', async () => {
    const net = hang('tenants')
    app()
    await saveCheckIn()
    await net.reached()
    cleanup()
    net.end()
    app()
    await ready()
    await waitFor(() => expect(notice()?.getAttribute('data-kind')).toBe('interrupted'))
    expect(screen.getByRole('button', { name: 'Ulangi check-in kamar D2' })).toBeTruthy()
  })

  it('nothing is said after a save that finished', async () => {
    app()
    await saveCheckIn()
    await screen.findByTestId('saved-message')
    await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith('woombad.draft.'))).toEqual([]))
    cleanup()
    app()
    await ready()
    expect(notice()).toBeNull()
  })
})

describe('checkInNotices', () => {
  // two guests on one room and day: the first one's stay must not stand in for the second one's lost save
  it('a stay that was there before the save is not taken for it', () => {
    const earlier = { id: 'L0', room_id: 'R1', status: 'ended', start_date: '2026-10-18' }
    const { notices, complete } = checkInNotices({
      rooms: [room],
      leases: [earlier] as never,
      invoices: [{ lease_id: 'L0', status: 'paid' }] as never,
      payments: [{ lease_id: 'L0', method: 'cash', amount: 150_000 }] as never,
      taken: () => false,
      saving: [{ id: 'R1', values: { tenantName: 'Tamu Contoh', startDate: '2026-10-18', expected: 150_000, before: ['L0'] } }],
      drafts: [],
    })
    expect(complete).toEqual([])
    expect(notices.map((n) => n.kind)).toEqual(['interrupted'])
  })
})

describe('a payment and a daftar tunggu check-in left unsaved', () => {
  const lease = { id: 'L1', room_id: 'R1', tenant_id: 'T1', status: 'active', start_date: '2026-10-01' }
  const draft: PaymentDraft = { invoiceId: 'I1', amount: 50_000, method: 'cash', paidAt: '2026-10-18', notes: '', before: ['P1'] }
  const entry = { id: 'W1', name: 'Tamu Antre', status: 'waiting' }
  const bill = { id: 'I1', lease_id: 'L1', status: 'unpaid', total_amount: 150_000 }
  const notices = (payments: { id: string; lease_id: string }[], status = 'waiting', invoices: unknown[] = [bill]) =>
    checkInNotices({
      rooms: [room],
      leases: [lease] as never,
      invoices: invoices as never,
      payments: payments as never,
      taken: () => false,
      saving: [],
      drafts: [],
      paymentDrafts: [{ id: 'L1', values: draft }],
      waitlistDrafts: [{ id: 'W1', values: { roomId: 'R1' } }],
      entries: [{ ...entry, status }] as never,
      tenants: [{ id: 'T1', full_name: 'Tamu Contoh' }] as never,
    }).notices.map((n) => n.kind)

  it('both are said, the money first', () => {
    expect(notices([{ id: 'P1', lease_id: 'L1' }])).toEqual(['payment', 'waitlist'])
  })

  // saying "belum disimpan" then would have the money recorded twice
  it('a payment recorded on the stay since the sheet opened drops the payment note; an entry no longer waiting drops its own', () => {
    expect(notices([{ id: 'P1', lease_id: 'L1' }, { id: 'P2', lease_id: 'L1' }], 'booked')).toEqual([])
  })

  // the stay offers no "Terima pembayaran" then: "Lanjutkan pembayaran" would lead nowhere
  it('a payment left on a stay that owes nothing is not said', () => {
    expect(notices([{ id: 'P1', lease_id: 'L1' }], 'booked', [])).toEqual([])
    expect(notices([{ id: 'P1', lease_id: 'L1' }], 'booked', [{ ...bill, status: 'void' }])).toEqual([])
  })
})

describe('Bayar & perpanjang or Tambah biaya opened and neither saved nor closed', () => {
  const lease = { id: 'L1', room_id: 'R1', tenant_id: 'T1', status: 'active', start_date: '2026-10-01' }
  const old = { id: 'I1', lease_id: 'L1', status: 'paid', total_amount: 150_000 }
  const note = (kind: 'perpanjang' | 'biaya') => ({ id: 'L1', values: { kind, bills: ['I1'], payments: ['P1'] } })
  const paid = { id: 'P1', lease_id: 'L1', invoice_id: 'I1', kind: 'rent', amount: 150_000 }
  const check = (kind: 'perpanjang' | 'biaya', over: { invoices?: unknown[]; payments?: unknown[]; status?: string } = {}) => {
    const { notices, sheetsDone } = checkInNotices({
      rooms: [room],
      leases: [{ ...lease, status: over.status ?? 'active' }] as never,
      invoices: (over.invoices ?? [old]) as never,
      payments: (over.payments ?? [paid]) as never,
      taken: () => true,
      saving: [],
      drafts: [],
      sheets: [note(kind)],
    })
    return { said: notices.map((n) => (n.kind === 'sheet' ? `${n.sheet}:${n.billed ? 'billed' : 'nothing'}` : n.kind)), sheetsDone }
  }
  const newBill = { id: 'I2', lease_id: 'L1', status: 'unpaid', total_amount: 150_000 }

  it('nothing written: it was not saved', () => {
    expect(check('perpanjang')).toEqual({ said: ['perpanjang:nothing'], sheetsDone: [] })
    expect(check('biaya', { status: 'ended' })).toEqual({ said: ['biaya:nothing'], sheetsDone: [] })
  })

  // saying "belum disimpan" would have the period billed twice
  it('the bill written and no money: saved in part', () => {
    expect(check('perpanjang', { invoices: [old, newBill] })).toEqual({ said: ['perpanjang:billed'], sheetsDone: [] })
  })

  it('a payment recorded since, or a stay that cannot take it any more, drops the note', () => {
    expect(check('perpanjang', { invoices: [old, newBill], payments: [paid, { ...paid, id: 'P2', invoice_id: 'I2' }] })).toEqual({ said: [], sheetsDone: ['L1'] })
    expect(check('perpanjang', { status: 'ended' })).toEqual({ said: [], sheetsDone: ['L1'] })
    expect(check('biaya', { status: 'cancelled' })).toEqual({ said: [], sheetsDone: ['L1'] })
  })
})

// each step of a correction is saved by itself: closed in between, half of it is there and nobody says so
describe('the first screen after the app was closed while "Ubah check-in" was being saved', () => {
  const LINE = 'Koreksi 18 Okt 2026: total sewa Rp 360.000 → Rp 540.000'
  const note = { line: LINE, before: 0, wanted: [{ label: 'Total sewa', to: 'Rp 540.000' }] }
  const check = (notes: string | null, status = 'active', before = 0) => {
    const { notices, correctionsDone } = checkInNotices({
      rooms: [room],
      leases: [{ id: 'L1', room_id: 'R1', tenant_id: 'T1', status, start_date: '2026-10-17', notes }] as never,
      invoices: [],
      payments: [],
      taken: () => true,
      saving: [],
      drafts: [],
      tenants: [{ id: 'T1', full_name: 'Tamu Contoh' }] as never,
      corrections: [{ id: 'L1', values: { ...note, before } }],
    })
    return { said: notices.map((n) => n.kind), correctionsDone }
  }

  it('without its line in the stay\'s notes (the last step) it is said; with it, or cancelled, it is done', () => {
    expect(check('Titip kunci')).toEqual({ said: ['correction'], correctionsDone: [] })
    expect(check(`Titip kunci\n${LINE}`)).toEqual({ said: [], correctionsDone: ['L1'] })
    expect(check(null, 'cancelled')).toEqual({ said: [], correctionsDone: ['L1'] })
    // the same correction made earlier that day does not count
    expect(check(LINE, 'ended', 1)).toEqual({ said: ['correction'], correctionsDone: [] })
  })

  it('the card says what was being changed and opens the sheet again', async () => {
    await repo.insert('tenants', { id: 'T1', property_id: 'P1', full_name: 'Tamu Contoh', phone: null } as never)
    await repo.insert('leases', { id: 'L1', property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 180_000, deposit_amount: 0, start_date: '2026-10-17', end_date: '2026-10-18', status: 'active', checkout_date: null, notes: null } as never)
    saveDraft(correctionNoteKey(ORG, 'L1'), note)
    app()
    await ready()
    await waitFor(() => expect(notice()?.getAttribute('data-kind')).toBe('correction'))
    const said = notice()!.textContent!.replace(/\u00a0/g, ' ')
    expect(said).toContain('Ubah check-in kamar D2 atas nama Tamu Contoh terputus.')
    expect(said).toContain('Seharusnya: Total sewa Rp 540.000.')
    expect(screen.getByRole('button', { name: 'Buka lagi ubah check-in kamar D2' })).toBeTruthy()
  })
})

describe('the first screen after the app was closed on a sheet of a running stay', () => {
  beforeEach(async () => {
    await repo.insert('tenants', { id: 'T1', property_id: 'P1', full_name: 'Tamu Contoh', phone: null } as never)
    await repo.insert('leases', { id: 'L1', property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 150_000, deposit_amount: 0, start_date: '2026-10-17', end_date: '2026-10-19', status: 'active', checkout_date: null, notes: null } as never)
    await repo.insert('invoices', { id: 'I1', property_id: 'P1', lease_id: 'L1', invoice_number: 'D2-1', invoice_type: 'rent', period_type: 'daily', period_start: '2026-10-17', period_end: '2026-10-19', quantity: 3, base_amount: 450_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 450_000, due_date: '2026-10-17', status: 'paid', notes: null } as never)
    await repo.insert('payments', { id: 'P1', property_id: 'P1', invoice_id: 'I1', lease_id: 'L1', amount: 450_000, paid_at: '2026-10-17', method: 'cash', kind: 'rent', notes: null } as never)
  })

  const full = () => {
    const router = createMemoryRouter(
      [
        { path: '/catat', element: <IntakePage /> },
        { path: '/sewa/:id', element: <LeaseDetailPage /> },
      ],
      { initialEntries: ['/sewa/L1'] },
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <SimpleUiContext.Provider value={{ simple: true, showSaved: vi.fn() }}>
            <RouterProvider router={router} />
          </SimpleUiContext.Provider>
        </ToastProvider>
      </QueryClientProvider>,
    )
    return router
  }
  const noted = () => Object.keys(localStorage).filter((k) => k.startsWith('woombad.draft.lembar.'))

  it.each([
    ['Bayar & perpanjang', 'Bayar & perpanjang kamar D2', 'Lanjutkan bayar & perpanjang kamar D2'],
    ['Tambah biaya', 'Tambah biaya kamar D2', 'Lanjutkan tambah biaya kamar D2'],
  ])('%s: the card says it was not saved and opens it again; closed by hand, nothing is said', async (button, said, again) => {
    full()
    fireEvent.click(await screen.findByRole('button', { name: button }))
    await screen.findByRole('dialog')
    expect(noted()).toHaveLength(1)
    // the app is closed
    cleanup()
    app()
    await ready()
    await waitFor(() => expect(notice()?.getAttribute('data-kind')).toBe('sheet'))
    expect(notice()!.textContent).toContain(`${said} atas nama Tamu Contoh belum disimpan.`)
    cleanup()
    const router = full()
    await screen.findByTestId('lease-simple')
    await act(() => router.navigate('/catat'))
    await ready()
    press(again)
    const sheet = await screen.findByRole('dialog')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Kembali' }))
    await waitFor(() => expect(noted()).toEqual([]))
  })
})

// SPEC 7.38: the deposit receipt and a check-out with a deduction need the camera, which can close the app
describe('Terima uang jaminan, Check-out or Ubah check-in neither saved nor closed', () => {
  const lease = { id: 'L1', room_id: 'R1', tenant_id: 'T1', status: 'active', start_date: '2026-10-17', end_date: '2026-10-19', deposit_amount: 100_000 }
  const old = { id: 'P1', lease_id: 'L1', invoice_id: 'I1', kind: 'rent', method: 'cash', amount: 150_000 }
  const deposit = { id: 'P2', lease_id: 'L1', invoice_id: null, kind: 'deposit', method: 'cash', amount: 100_000 }
  const check = (kind: 'jaminan' | 'checkout' | 'koreksi', over: { payments?: unknown[]; status?: string; corrections?: unknown[] } = {}) => {
    const { notices, sheetsDone } = checkInNotices({
      rooms: [room],
      leases: [{ ...lease, status: over.status ?? 'active' }] as never,
      invoices: [] as never,
      payments: (over.payments ?? [old]) as never,
      taken: () => true,
      saving: [],
      drafts: [],
      sheets: [{ id: 'L1', values: { kind, bills: [], payments: ['P1'] } }],
      corrections: (over.corrections ?? []) as never,
    })
    return { said: notices.map((n) => (n.kind === 'sheet' ? `${n.sheet}:${n.billed ? 'billed' : 'nothing'}` : n.kind)), sheetsDone }
  }

  it('the deposit: said until its payment is there or the stay has ended', () => {
    expect(check('jaminan')).toEqual({ said: ['jaminan:nothing'], sheetsDone: [] })
    expect(check('jaminan', { payments: [old, deposit] })).toEqual({ said: [], sheetsDone: ['L1'] })
    expect(check('jaminan', { status: 'ended' })).toEqual({ said: [], sheetsDone: ['L1'] })
  })

  // a check-out records the deductions (payments) before it ends the stay: only the ended stay says it arrived
  it('the check-out: said until the stay has ended, also when a part of it was stored', () => {
    expect(check('checkout')).toEqual({ said: ['checkout:nothing'], sheetsDone: [] })
    expect(check('checkout', { payments: [old, { ...deposit, id: 'P3', method: 'deposit' }] })).toEqual({ said: ['checkout:nothing'], sheetsDone: [] })
    expect(check('checkout', { status: 'ended' })).toEqual({ said: [], sheetsDone: ['L1'] })
  })

  it('Ubah check-in: also of a stay that has ended; a save under way has its own note', () => {
    expect(check('koreksi')).toEqual({ said: ['koreksi:nothing'], sheetsDone: [] })
    expect(check('koreksi', { status: 'ended' })).toEqual({ said: ['koreksi:nothing'], sheetsDone: [] })
    expect(check('koreksi', { status: 'cancelled' })).toEqual({ said: [], sheetsDone: ['L1'] })
    const note = { id: 'L1', values: { line: 'Koreksi', before: 0, wanted: [{ label: 'Total sewa', to: 'Rp 1' }] } }
    expect(check('koreksi', { corrections: [note] })).toEqual({ said: ['correction'], sheetsDone: ['L1'] })
  })
})

describe('the first screen after the app was closed on the deposit, the check-out or Ubah check-in', () => {
  beforeEach(async () => {
    await repo.insert('tenants', { id: 'T1', property_id: 'P1', full_name: 'Tamu Contoh', phone: null } as never)
    await repo.insert('leases', { id: 'L1', property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 150_000, deposit_amount: 100_000, start_date: '2026-10-17', end_date: '2026-10-19', status: 'active', checkout_date: null, notes: null } as never)
    await repo.insert('invoices', { id: 'I1', property_id: 'P1', lease_id: 'L1', invoice_number: 'D2-1', invoice_type: 'rent', period_type: 'daily', period_start: '2026-10-17', period_end: '2026-10-19', quantity: 3, base_amount: 450_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 450_000, due_date: '2026-10-17', status: 'paid', notes: null } as never)
    await repo.insert('payments', { id: 'P1', property_id: 'P1', invoice_id: 'I1', lease_id: 'L1', amount: 450_000, paid_at: '2026-10-17', method: 'cash', kind: 'rent', notes: null } as never)
  })

  const full = () => {
    const router = createMemoryRouter(
      [
        { path: '/catat', element: <IntakePage /> },
        { path: '/sewa/:id', element: <LeaseDetailPage /> },
      ],
      { initialEntries: ['/sewa/L1'] },
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <SimpleUiContext.Provider value={{ simple: true, showSaved: vi.fn() }}>
            <RouterProvider router={router} />
          </SimpleUiContext.Provider>
        </ToastProvider>
      </QueryClientProvider>,
    )
    return router
  }
  const noted = () => Object.keys(localStorage).filter((k) => k.startsWith('woombad.draft.lembar.'))

  it.each([
    ['Terima uang jaminan', 'Terima uang jaminan kamar D2 atas nama Tamu Contoh belum disimpan.', 'Lanjutkan terima uang jaminan kamar D2'],
    ['Check-out penyewa', 'Check-out kamar D2 atas nama Tamu Contoh belum selesai disimpan.', 'Lanjutkan check-out kamar D2'],
    ['Ubah check-in', 'Ubah check-in kamar D2 atas nama Tamu Contoh belum disimpan.', 'Lanjutkan ubah check-in kamar D2'],
  ])('%s: the card says it and opens it again; closed by hand, nothing is said', async (button, said, again) => {
    full()
    fireEvent.click(await screen.findByRole('button', { name: button }))
    await screen.findByRole('dialog')
    await waitFor(() => expect(noted()).toHaveLength(1))
    // the app is closed
    cleanup()
    app()
    await ready()
    await waitFor(() => expect(notice()?.getAttribute('data-kind')).toBe('sheet'))
    expect(notice()!.textContent).toContain(said)
    cleanup()
    const router = full()
    await screen.findByTestId('lease-simple')
    await act(() => router.navigate('/catat'))
    await ready()
    press(again)
    const sheet = await screen.findByRole('dialog')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Kembali' }))
    await waitFor(() => expect(noted()).toEqual([]))
  })
})

describe('the first screen after a new daftar tunggu entry was left', () => {
  it('says so and opens the form with what was typed', async () => {
    saveDraft(newEntryDraftKey(ORG), { form: { name: 'Tamu Antre' }, when: null })
    app()
    await ready()
    await waitFor(() => expect(notice()?.getAttribute('data-kind')).toBe('newEntry'))
    expect(notice()!.textContent).toContain('Daftar tunggu Tamu Antre belum disimpan.')
    expect(screen.getByRole('button', { name: 'Lanjutkan daftar tunggu' })).toBeTruthy()
  })
})

// the receipt camera closes the app on a cheap phone: money paid out must not vanish without a word
describe('an expense typed and not saved', () => {
  const amount = () => screen.getByLabelText(/^Jumlah/) as HTMLInputElement
  const expenseCard = () => notice()?.textContent?.replace(/\u00a0/g, ' ') ?? ''
  async function typeExpense() {
    await ready()
    press('Catat pengeluaran')
    fireEvent.click(await screen.findByRole('button', { name: 'Listrik' }))
    fireEvent.change(amount(), { target: { value: '250000' } })
  }
  /** the phone kills the app: nothing is closed by hand */
  const kill = () => {
    cleanup()
    app()
  }

  it('is said on the first screen, comes back as typed, and is gone once saved', async () => {
    app()
    await typeExpense()
    kill()
    await waitFor(() => expect(expenseCard()).toContain('Pengeluaran Rp 250.000'))
    expect(expenseCard()).toContain('belum disimpan')
    await ready()
    press('Lanjutkan catat pengeluaran')
    expect(amount().value).toBe('250.000')
    expect(screen.getByTestId('expense-draft-restored')).toBeTruthy()
    press('Simpan pengeluaran')
    const save = await screen.findByRole('button', { name: 'Simpan' })
    await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    fireEvent.click(save)
    await waitFor(async () => expect(await repo.list('expenses')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    kill()
    await ready()
    expect(notice()).toBeNull()
  })

  it('"Buang isian" drops it for good', async () => {
    app()
    await typeExpense()
    kill()
    await waitFor(() => expect(notice()).not.toBeNull())
    await ready()
    press('Lanjutkan catat pengeluaran')
    press('Buang isian')
    expect(amount().value).toBe('')
    kill()
    await ready()
    expect(notice()).toBeNull()
  })

  it('that was saved after all (closed in the middle of the save) is not offered again', async () => {
    app()
    await typeExpense()
    cleanup()
    await repo.insert('expenses', { property_id: 'P1', lease_id: null, category: 'utilities', amount: 250_000, expense_date: '2026-10-18', description: 'Listrik', vendor: null, receipt_path: null })
    app()
    await ready()
    await waitFor(() => expect(notice()).toBeNull())
  })

  it('left with "Kembali" and "Buang isian" leaves no note', async () => {
    app()
    await typeExpense()
    press('Kembali')
    const discard = await screen.findByRole('button', { name: 'Buang isian' })
    fireEvent.click(discard)
    await ready()
    expect(notice()).toBeNull()
  })
})

// "Check-in baru" for somebody on the daftar tunggu must not leave them waiting, to be checked in a second time
describe('a check-in of someone who is still on the daftar tunggu', () => {
  const add = (over: object = {}) =>
    repo.insert('waitlist', { property_id: null, name: 'Tamu Tunggu', phone: '+6281200000001', nik: null, wanted_from: '2026-10-18', period_type: 'daily', quantity: 1, status: 'waiting', lease_id: null, ...over } as never)
  const box = () => screen.queryByTestId('quick-checkin-waiting-match')
  const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  /** no money yet: no photo is asked */
  async function fill(name: string, phone = '') {
    app()
    await startCheckIn()
    type(/^Nama penyewa/, name)
    if (phone) type(/^Nomor HP/, phone)
    fireEvent.click(screen.getByLabelText('Sudah dibayar lunas'))
  }
  async function saveIt() {
    press('Simpan check-in')
    const save = await screen.findByRole('button', { name: 'Simpan' })
    await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    fireEvent.click(save)
    await waitFor(async () => expect(await repo.list('leases')).toHaveLength(1))
  }

  it.each([
    ['the same phone number', 'Nama Lain', '081200000001'],
    ['the same name', 'Bu tamu tunggu', ''],
  ])('%s asks, and the save waits for the answer; "Ya" takes them off the list', async (_case, name, phone) => {
    const entry = await add()
    await fill(name, phone)
    await waitFor(() => expect(box()?.textContent).toContain('Tamu Tunggu'))
    press('Simpan check-in')
    expect(screen.queryByTestId('confirm-sentence')).toBeNull()
    expect(document.querySelector('.modal-alert')?.textContent).toContain('daftar tunggu')
    press('Ya, orang yang sama')
    await saveIt()
    const [lease] = await repo.list('leases')
    await waitFor(async () => expect(await repo.get('waitlist', entry.id)).toMatchObject({ status: 'booked', lease_id: lease.id }))
  })

  it('"Bukan, orang lain" leaves the entry waiting', async () => {
    const entry = await add()
    await fill('Tamu Tunggu')
    await waitFor(() => expect(box()).not.toBeNull())
    press('Bukan, orang lain')
    await saveIt()
    expect(await repo.get('waitlist', entry.id)).toMatchObject({ status: 'waiting', lease_id: null })
  })

  it('another name and number, or an entry no longer waiting, asks nothing', async () => {
    await add()
    await add({ name: 'Sudah Batal', phone: null, status: 'cancelled' })
    await fill('Sudah Batal', '081299999999')
    expect(box()).toBeNull()
    type(/^Nama penyewa/, 'Tamu')
    expect(box()).toBeNull()
  })
})
