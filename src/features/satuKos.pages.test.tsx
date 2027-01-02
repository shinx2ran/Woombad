// @vitest-environment jsdom
/**
 * SPEC 7.41 "Staf untuk satu kos", page by page: a staff member tied to P1 gets invoice numbers that count the bills of P2
 * too, records for P1 only, is told when a shared tenant's record stays as it is, and finds every guest of P1. Invented people.
 */
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { SimpleUiProvider } from '../app/SimpleUiProvider'
import { ToastProvider } from '../components/ui'
import { saveDraft } from '../lib/formDraft'
import { LocalRepo, emptyLocalDb } from '../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../lib/repo/types'
import type { Invoice, Room } from '../types/db'
import { ExpenseFormModal } from './expenses/ExpenseFormModal'
import { ScanNotaModal } from './expenses/ScanNotaModal'
import { IntakePage } from './intake/IntakePage'
import { LeaseDetailPage } from './leases/LeaseDetailPage'
import { LeasesPage } from './leases/LeasesPage'
import { NewLeasePage } from './leases/NewLeasePage'
import { expenseDraftKey, type ExpenseKept } from './quick/checkinRecovery'
import { QuickCheckInModal } from './quick/QuickCheckInModal'
import { PlannerPage } from './rencana/PlannerPage'
import { TenantDetailPage } from './tenants/TenantDetailPage'
import { TenantsPage } from './tenants/TenantsPage'

const ORG = 'org-1'
const NIK = '3273012505900002'
let repo: OrgRepo
const who = vi.hoisted(() => ({ limit: 'P1' as string | null, selected: 'P1', inputOnly: false }))

vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: 'staf@contoh.id' } } }) }))
vi.mock('../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Dua Kos' },
    role: 'staff',
    inputOnly: who.inputOnly,
    canCorrect: false,
    memberPropertyId: who.limit,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Satu' }],
    selectedPropertyId: who.selected,
    propertyFilterIds: ['P1'],
    financePropertyIds: ['P1'],
  }),
}))
// the photo's re-encode needs a real browser
vi.mock('./expenses/scanNota', async (original) => ({ ...(await original<object>()), prepareScanImage: async (file: File) => ({ file }) }))
// these sheets have tests of their own: here only which bills they number from
const numbering = vi.hoisted(() => ({ next: [] as string[], charge: [] as string[] }))
const numbersOf = (invoices: Invoice[]) => invoices.map((i) => i.invoice_number).sort()
vi.mock('./leases/InvoiceFormModal', async (original) => ({
  ...(await original<object>()),
  NextInvoiceModal: ({ orgInvoices }: { orgInvoices: Invoice[] }) => {
    numbering.next = numbersOf(orgInvoices)
    return null
  },
}))
vi.mock('./leases/ChargeModal', () => ({
  ChargeModal: ({ orgInvoices }: { orgInvoices: Invoice[] }) => {
    numbering.charge = numbersOf(orgInvoices)
    return null
  },
}))

const stamp = { org_id: ORG, created_at: '2026-10-17T03:00:00Z', updated_at: '2026-10-17T03:00:00Z' }
const room = (id: string, property_id: string, name: string) =>
  ({ ...stamp, id, property_id, name, floor: null, price_daily: 150_000, price_weekly: null, price_monthly: 1_500_000, status: 'active', notes: null }) as Room
const tenant = (id: string, property_id: string | null, full_name: string, nik: string | null = null) => ({
  ...stamp, id, property_id, full_name, phone: '081200000000', id_type: 'ktp', nik, id_number: null, nationality: null, address: null, birth_date: null, birth_place: null, gender: null, ktp_image_path: null,
})
const BOTH = ['INV-202610-0003', 'INV-202610-0007']

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-18T10:00:00+07:00'))
  Object.assign(who, { limit: 'P1', selected: 'P1', inputOnly: false })
  Object.assign(numbering, { next: [], charge: [] })
  const db = emptyLocalDb()
  db.properties.push({ ...stamp, id: 'P1', name: 'Kos Satu' } as never, { ...stamp, id: 'P2', name: 'Kos Dua' } as never)
  db.rooms.push(room('R1', 'P1', 'A1') as never, room('R3', 'P1', 'A3') as never, room('R2', 'P2', 'B1') as never)
  db.tenants.push(
    tenant('T-own', 'P1', 'Tamu Satu') as never,
    tenant('T-other', 'P2', 'Tamu Dua') as never,
    // registered in kos 2, staying in kos 1 today
    tenant('T-back', 'P2', 'Tamu Kembali') as never,
    tenant('T-none', null, 'Tamu Tanpa Kos') as never,
    tenant('T-nik', 'P2', 'Tamu Ber NIK', NIK) as never,
  )
  for (const [kos, stay, who, no] of [['P1', 'L1', 'T-back', 3], ['P2', 'L2', 'T-other', 7]] as const) {
    const room_id = kos === 'P1' ? 'R1' : 'R2'
    db.leases.push({ ...stamp, id: stay, property_id: kos, room_id, tenant_id: who, period_type: 'daily', price_per_period: 150_000, deposit_amount: 0, start_date: '2026-10-17', end_date: '2026-10-19', status: 'active', checkout_date: null, notes: null } as never)
    db.invoices.push({ ...stamp, id: `I-${stay}`, property_id: kos, lease_id: stay, invoice_number: `INV-202610-000${no}`, invoice_type: 'rent', period_type: 'daily', period_start: '2026-10-17', period_end: '2026-10-19', quantity: 3, base_amount: 450_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 450_000, due_date: '2026-10-17', status: 'unpaid', notes: null } as never)
  }
  repo = bindOrg(new LocalRepo(db, { today: () => '2026-10-18', persist: false }), ORG)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function show(ui: ReactNode, at = '/', path = '*', client = new QueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <ToastProvider>
          <SimpleUiProvider simple={who.inputOnly}>
            <Routes>
              <Route path={path} element={ui} />
              <Route path="*" element={<p>halaman lain</p>} />
            </Routes>
          </SimpleUiProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
/** the one bill that was not there before */
async function newBill(): Promise<Invoice> {
  await waitFor(async () => expect(await repo.list('invoices')).toHaveLength(3))
  return (await repo.list('invoices')).find((i) => !BOTH.includes(i.invoice_number) || (i.id !== 'I-L1' && i.id !== 'I-L2'))!
}

describe('invoice numbers count the bills of every kos', () => {
  it('Check-in cepat: the number after the highest one, and every row is of her kos', async () => {
    show(<QuickCheckInModal room={room('R3', 'P1', 'A3')} onClose={() => {}} onSaved={() => {}} />)
    fireEvent.change(await screen.findByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Baru' } })
    press('Simpan check-in')
    const bill = await newBill()
    expect(bill).toMatchObject({ invoice_number: 'INV-202610-0008', property_id: 'P1' })
    await waitFor(async () => expect((await repo.list('payments')).map((p) => p.property_id)).toEqual(['P1']))
    expect((await repo.list('leases')).find((l) => l.id === bill.lease_id)?.property_id).toBe('P1')
  })

  it('Sewa baru', async () => {
    show(<NewLeasePage />, '/sewa/baru?room=R3')
    fireEvent.click(await screen.findByRole('button', { name: /Isi sendiri/ }))
    type(/^Nama lengkap/, 'Tamu Baru')
    type(/^Nomor HP/, '081299999999')
    fireEvent.click(screen.getByRole('radio', { name: /Belum bayar/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /A3/ }).getAttribute('aria-pressed')).toBe('true'))
    press('Simpan & check-in')
    expect(await newBill()).toMatchObject({ invoice_number: 'INV-202610-0008', property_id: 'P1' })
  })

  it('Cek kamar: "Pesan"', async () => {
    show(<PlannerPage />, '/rencana?jenis=harian&mulai=2026-10-18&jumlah=2&kamar=R3')
    fireEvent.click(await screen.findByRole('button', { name: 'Pesan kamar A3' }))
    type(/^Nama penyewa/, 'Tamu Baru')
    press('Simpan check-in')
    expect(await newBill()).toMatchObject({ invoice_number: 'INV-202610-0008', property_id: 'P1' })
  })

  it('the next bill from the list of stays', async () => {
    show(<LeasesPage />, '/sewa', '/sewa')
    fireEvent.click((await screen.findAllByRole('button', { name: /^(Menu|Aksi|Tindakan)/ }))[0])
    fireEvent.click(await screen.findByRole('menuitem', { name: /Tagihan berikutnya/ }))
    await waitFor(() => expect(numbering.next).toEqual(BOTH))
  })

  it('the next bill and an extra charge of one stay', async () => {
    who.inputOnly = true
    show(<LeaseDetailPage />, '/sewa/L1?action=biaya', '/sewa/:id')
    await waitFor(() => expect(numbering.charge).toEqual(BOTH))
    expect(numbering.next).toEqual(BOTH)
  })
})

describe('a tenant registered in another kos', () => {
  const quick = async (name: string) => {
    show(<QuickCheckInModal room={room('R3', 'P1', 'A3')} onClose={() => {}} onSaved={() => {}} />)
    fireEvent.change(await screen.findByLabelText(/^Nama penyewa/), { target: { value: name } })
  }

  it('Check-in cepat says that the NIK is not saved, and leaves the record as it is', async () => {
    await quick('Tamu Dua')
    expect((screen.getByTestId('quick-checkin-id-number') as HTMLInputElement).closest('div')?.parentElement?.textContent).not.toContain('untuk melengkapi datanya')
    expect(screen.queryByTestId('quick-checkin-not-kept')).toBeNull()
    fireEvent.change(screen.getByTestId('quick-checkin-id-number'), { target: { value: '3273012505900009' } })
    fireEvent.change(screen.getByLabelText(/^Nama ini sudah ada/), { target: { value: 'T-other' } })
    expect(screen.getByTestId('quick-checkin-not-kept').textContent).toContain('tidak disimpan')
    expect(document.body.textContent).not.toContain('ditambahkan ke data')
    press('Simpan check-in')
    const bill = await newBill()
    expect((await repo.list('leases')).find((l) => l.id === bill.lease_id)?.tenant_id).toBe('T-other')
    expect((await repo.get('tenants', 'T-other'))?.nik).toBeNull()
  })

  it('a tenant of her own kos still gets the NIK, without that message', async () => {
    await quick('Tamu Satu')
    fireEvent.change(screen.getByTestId('quick-checkin-id-number'), { target: { value: '3273012505900009' } })
    fireEvent.change(screen.getByLabelText(/^Nama ini sudah ada/), { target: { value: 'T-own' } })
    expect(screen.queryByTestId('quick-checkin-not-kept')).toBeNull()
    press('Simpan check-in')
    await newBill()
    await waitFor(async () => expect((await repo.get('tenants', 'T-own'))?.nik).toBe('3273012505900009'))
  })

  it('has no "Ubah" on his page', async () => {
    show(<TenantDetailPage />, '/penyewa/T-other', '/penyewa/:id')
    expect(await screen.findByText('Data penyewa ini hanya bisa diubah pemilik atau admin.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ubah' })).toBeNull()
  })
})

describe('Penyewa', () => {
  it('lists her kos, who is staying there although registered elsewhere, and who has no kos', async () => {
    show(<TenantsPage />, '/penyewa')
    expect(await screen.findByText('Tamu Kembali')).toBeTruthy()
    expect(screen.getByText('Tamu Satu')).toBeTruthy()
    expect(screen.getByText('Tamu Tanpa Kos')).toBeTruthy()
    expect(screen.queryByText('Tamu Dua')).toBeNull()
    expect(screen.getByText('3 penyewa di Kos Satu')).toBeTruthy()
  })

  it('without a limit the kos filter works as before', async () => {
    who.limit = null
    show(<TenantsPage />, '/penyewa')
    expect(await screen.findByText('1 penyewa di Kos Satu')).toBeTruthy()
    expect(screen.queryByText('Tamu Kembali')).toBeNull()
  })
})

describe('pengeluaran', () => {
  it('Scan nota records for her kos, whatever the phone had picked', async () => {
    who.selected = 'P2'
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:foto'), revokeObjectURL: vi.fn() }))
    show(<ScanNotaModal onClose={() => {}} />)
    fireEvent.change(screen.getByTestId('scan-input'), { target: { files: [new File(['x'], 'nota.jpg', { type: 'image/jpeg' })] } })
    const save = await screen.findByRole('button', { name: /^Simpan \d+ pengeluaran/ }, { timeout: 3000 })
    expect(screen.queryByText('Bersama (semua kos)')).toBeNull()
    fireEvent.click(save)
    await waitFor(async () => expect((await repo.list('expenses')).length).toBeGreaterThan(0))
    expect(new Set((await repo.list('expenses')).map((e) => e.property_id))).toEqual(new Set(['P1']))
    vi.unstubAllGlobals()
  })

  const kept: ExpenseKept = { expenseDate: '2026-10-18', property: 'shared', category: 'utilities', leaseId: '', amount: 150_000, description: 'Token listrik', vendor: '', split: false, before: [] }

  it('one saved as "Bersama" before she was tied to a kos is not called unsaved', async () => {
    who.inputOnly = true
    await repo.insert('expenses', { property_id: null, lease_id: null, category: 'utilities', amount: 150_000, expense_date: '2026-10-18', description: 'Token listrik', vendor: null, receipt_path: null } as never)
    saveDraft(expenseDraftKey(ORG), kept)
    show(<IntakePage />, '/catat')
    await waitFor(() => expect(localStorage.length === 0 || !JSON.stringify(localStorage).includes('Token listrik')).toBe(true))
    expect(screen.queryByTestId('checkin-notice')).toBeNull()
  })

  it('... nor put back into the form, where it would be saved twice', async () => {
    who.inputOnly = true
    const form = async (saved: boolean) => {
      saveDraft(expenseDraftKey(ORG), kept)
      const client = new QueryClient()
      // the first screen has read the expenses before the form opens
      client.setQueryData(['org', ORG, 'expenses', {}], saved ? [{ ...stamp, id: 'E1', property_id: null, lease_id: null, category: 'utilities', amount: 150_000, expense_date: '2026-10-18', description: 'Token listrik' }] : [])
      const empty = { expense_date: '2026-10-18', property_id: null, category: 'other', amount: 0, description: '', vendor: null, lease_id: null, receipt_path: null } as never
      show(<ExpenseFormModal mode="create" title="Catat pengeluaran" initial={empty} onClose={() => {}} keepDraft />, '/', '*', client)
      const text = (screen.getByLabelText(/^Deskripsi/) as HTMLInputElement).value
      cleanup()
      localStorage.clear()
      return text
    }
    expect(await form(true)).toBe('')
    expect(await form(false)).toBe('Token listrik')
  })

  it('one that was really not saved is still brought back', async () => {
    who.inputOnly = true
    saveDraft(expenseDraftKey(ORG), kept)
    show(<IntakePage />, '/catat')
    expect((await screen.findByTestId('checkin-notice')).textContent).toContain('Token listrik')
  })
})
