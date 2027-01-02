// @vitest-environment jsdom
/**
 * SPEC 7.38, a "Hanya input" member: money that looks like a slip of a zero waits for a tick (or is refused), and a
 * check-out that stopped half-way says what is saved. Invented names.
 */
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { SimpleUiContext } from '../../components/ui/simpleUi'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg } from '../../lib/repo/types'
import type { Expense, Invoice, Lease, Payment, Room, Tenant } from '../../types/db'
import { ExpenseFormModal } from '../expenses/ExpenseFormModal'
import { EditPaymentModal } from './EditPaymentModal'
import { NextInvoiceModal } from './InvoiceFormModal'
import { ChargeModal } from './ChargeModal'
import { CheckoutModal, MoveRoomModal } from './LifecycleModals'
import { LEASE_DATA_CHANGED_MESSAGE } from './leaseUtils'
import { DepositModal, PaymentModal } from './PaymentModal'
import { CheckoutPartialError, InvoiceIssuedError, type LeaseActions } from './useLeaseActions'

const ORG = 'org-1'
const TICK = 'Saya sudah periksa, tetap simpan'
const TOO_OLD = 'Tanggal bayar terlalu lama yang lalu. Periksa bulan dan tahunnya.'
const local = new LocalRepo(emptyLocalDb())
const repo = bindOrg(local, ORG)
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ repo, org: { id: ORG, name: 'Kos' }, role: 'staff', inputOnly: true, canCorrect: true, isLocalMode: true, properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }], selectedPropertyId: 'P1', propertyFilterIds: ['P1'], financePropertyIds: [] }),
}))

const stamp = { org_id: ORG, created_at: '2026-10-17T00:00:00Z', updated_at: '2026-10-17T00:00:00Z' }
const room = { ...stamp, id: 'R1', property_id: 'P1', name: 'D2', floor: null, price_daily: 150_000, price_weekly: 900_000, price_monthly: 1_700_000, status: 'active', notes: null } as Room
const tenant = { ...stamp, id: 'T1', property_id: 'P1', full_name: 'Tamu Contoh', phone: null } as Tenant
const lease: Lease = {
  ...stamp,
  id: 'L1',
  property_id: 'P1',
  room_id: 'R1',
  tenant_id: 'T1',
  period_type: 'monthly',
  price_per_period: 1_700_000,
  deposit_amount: 500_000,
  start_date: '2026-10-17',
  end_date: '2026-11-16',
  status: 'active',
  checkout_date: null,
  notes: null,
}
const bill = {
  ...stamp,
  id: 'I1',
  property_id: 'P1',
  lease_id: 'L1',
  invoice_number: 'INV-202610-0001',
  period_type: 'monthly',
  period_start: '2026-10-17',
  period_end: '2026-11-16',
  quantity: 1,
  base_amount: 1_700_000,
  addons_amount: 0,
  extra_amount: 0,
  discount_amount: 0,
  total_amount: 1_700_000,
  due_date: '2026-10-17',
  status: 'issued',
  notes: null,
  invoice_type: 'rent',
} as unknown as Invoice
const deposit = { ...stamp, id: 'DEP1', property_id: 'P1', invoice_id: null, lease_id: 'L1', amount: 500_000, paid_at: '2026-10-17', method: 'cash', kind: 'deposit', notes: null } as unknown as Payment

beforeEach(() => {
  // an open sheet keeps what is in it on the phone (formDraft)
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-18T10:00:00+07:00'))
  showSaved.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const showSaved = vi.fn()
function show(ui: ReactNode, simple = true) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ToastProvider>
          <SimpleUiContext.Provider value={{ simple, showSaved }}>{ui}</SimpleUiContext.Provider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const leaseActions = (over: Record<string, unknown> = {}) => ({ isAdmin: false, proofRequired: false, ...over }) as unknown as LeaseActions
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const block = () => screen.queryByTestId('stay-confirm')?.textContent ?? null
const sentence = () => screen.queryByTestId('confirm-sentence')?.textContent?.replace(/\u00a0/g, ' ') ?? null
const failure = () => document.querySelector('.modal-alert')?.textContent?.replace(/\u00a0/g, ' ') ?? ''
const tick = () => fireEvent.click(screen.getByRole('checkbox', { name: TICK }))
async function simpan() {
  const save = screen.getByRole('button', { name: 'Simpan' })
  await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
  fireEvent.click(save)
}

describe('Catat pembayaran: more than the bill', () => {
  const modal = (actions: LeaseActions) => <PaymentModal open onClose={() => {}} lease={lease} invoices={[bill]} payments={[]} expenses={[]} property={undefined} room={room} tenant={tenant} actions={actions} />

  it('an extra zero is refused beside the field; "pemasukan lain" is not on offer', () => {
    show(modal(leaseActions()))
    type(/^Jumlah dibayar/, '17000000')
    expect(screen.queryByText(/sebagai Pemasukan Lain/)).toBeNull()
    expect(screen.getByText('Lebih besar dari sisa tagihan Rp 1.700.000. Mungkin kelebihan angka nol. Kalau uangnya memang lebih, beri tahu pemilik.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Simpan pembayaran' }) as HTMLButtonElement).disabled).toBe(true)
    // what she typed is still there to correct
    expect((screen.getByLabelText(/^Jumlah dibayar/) as HTMLInputElement).value).toBe('17.000.000')
  })

  it('other members keep the choice', () => {
    show(modal(leaseActions({ isAdmin: true })), false)
    type(/^Jumlah dibayar/, '1800000')
    expect(screen.getByText(/sebagai Pemasukan Lain/)).toBeTruthy()
  })
})

describe('Catat deposit diterima', () => {
  const modal = (actions: LeaseActions, over: Partial<Lease> = {}, payments: Payment[] = []) => <DepositModal open onClose={() => {}} lease={{ ...lease, ...over }} payments={payments} expenses={[]} actions={actions} roomName="D2" tenantName="Tamu Contoh" />

  it.each([
    ['a zero too many', '5000000', 'Deposit yang disepakati Rp 500.000, tetapi yang diterima menjadi Rp 5.000.000. Kelebihan angka nol?'],
    ['a zero too few', '50000', 'Deposit yang belum diterima Rp 500.000, Anda mengisi Rp 50.000. Kurang angka nol?'],
  ])('%s waits for the tick, and the sentence names the agreed deposit', (_name, value, message) => {
    const recordDeposit = vi.fn()
    show(modal(leaseActions({ recordDeposit })))
    type(/^Jumlah diterima/, value)
    expect(block()).toContain(message)
    press('Simpan deposit')
    expect(sentence()).toBeNull()
    tick()
    press('Simpan deposit')
    expect(sentence()).toContain('Deposit yang disepakati Rp 500.000')
    expect(recordDeposit).not.toHaveBeenCalled()
  })

  it('the agreed deposit: no question; nothing agreed: against the rent', () => {
    show(modal(leaseActions()))
    expect(block()).toBeNull()
    press('Simpan deposit')
    expect(sentence()).toContain('Terima uang jaminan kamar D2')
    cleanup()
    show(modal(leaseActions(), { deposit_amount: 0 }))
    type(/^Jumlah diterima/, '5000000')
    expect(block()).toContain('besar sekali dibanding harga sewa Rp 1.700.000 / bulan')
  })
})

describe('"Ubah pembayaran" changes that payment only', () => {
  const rent = { ...deposit, id: 'PAY1', kind: 'rent', invoice_id: 'I1', amount: 1_700_000, paid_at: '2026-10-17' } as Payment
  const modal = <EditPaymentModal payment={rent} onClose={() => {}} lease={lease} invoices={[bill]} payments={[rent]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" />

  it('no deposit field for a "Hanya input" member: it would be dated as the old rent and change what was agreed', () => {
    show(modal)
    expect(screen.queryByLabelText(/jaminan|[Dd]eposit/)).toBeNull()
    type(/^Jumlah/, '1600000')
    press('Simpan')
    expect(sentence()).toContain('Ubah pembayaran kamar D2')
  })

  it('other members keep it, with its checks', () => {
    show(modal, false)
    type(/jaminan|[Dd]eposit/, '500000')
    expect(screen.queryByText('Tanggal bayar tidak boleh setelah hari ini.')).toBeNull()
    type(/^Tanggal bayar/, '2026-10-19')
    expect(screen.getByText('Tanggal bayar tidak boleh setelah hari ini.')).toBeTruthy()
  })
})

describe('Bayar & perpanjang', () => {
  const modal = (over: Partial<Lease> = {}) => (
    <NextInvoiceModal open onClose={() => {}} lease={{ ...lease, ...over }} room={room} addons={[]} leaseInvoices={[bill]} orgInvoices={[bill]} payments={[deposit]} actions={leaseActions({ canEditLeaseTerms: true, canWriteInvoiceStatus: true })} payNow tenantName="Tamu Contoh" />
  )
  const save = () => press('Simpan & perpanjang')

  it('an ordinary month: no question', () => {
    show(modal())
    expect(block()).toBeNull()
    save()
    expect(sentence()).toContain('Tagihan berikutnya kamar D2')
  })

  it('a changed price far from the rate waits for the tick; the price agreed before does not', () => {
    show(modal())
    type(/^Harga per bulan/, '1100000')
    expect(block()).toContain('Tarif kamar ini Rp 1.700.000 / bulan, Anda mengisi Rp 1.100.000 / bulan.')
    save()
    expect(sentence()).toBeNull()
    tick()
    save()
    expect(sentence()).not.toBeNull()
    cleanup()
    show(modal({ price_per_period: 1_100_000 }))
    expect(block()).toBeNull()
  })

  it('far too many periods, and an own price far from the pro-rata one', () => {
    show(modal())
    type(/^Jumlah periode/, '25')
    expect(block()).toContain('Sewa bulanan 25 bulan. Tanggalnya sudah benar?')
    type(/^Jumlah periode/, '1')
    expect(block()).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Periode khusus/ }))
    expect(block()).toBeNull()
    type(/^Harga periode khusus/, '17000000')
    expect(block()).toContain('Harga yang disarankan Rp 1.700.000 untuk 30 malam, Anda mengisi Rp 17.000.000. Sudah benar?')
  })

  it('no discount and no extras in this sheet: a discount is the owner\'s, electricity or a fine is "Tambah biaya"', () => {
    show(modal())
    expect(screen.queryByText(/diskon/i)).toBeNull()
    expect(screen.queryByLabelText(/^(Diskon|Listrik|Denda|Lainnya)/)).toBeNull()
    cleanup()
    show(modal(), false)
    press('Tambahan & diskon')
    for (const field of [/^Diskon/, /^Listrik/, /^Denda/, /^Lainnya/]) expect(screen.getByLabelText(field)).toBeTruthy()
  })

  it('a period of its own price for nothing is not saved, and a payment day years ago is refused', () => {
    show(modal())
    fireEvent.click(screen.getByRole('checkbox', { name: /^Periode khusus/ }))
    type(/^Harga periode khusus/, '0')
    save()
    expect(sentence()).toBeNull()
    expect(screen.getByText('Isi harga periode khusus.')).toBeTruthy()
    cleanup()
    show(modal())
    type(/^Tanggal bayar/, '2016-10-18')
    save()
    expect(sentence()).toBeNull()
    expect(screen.getByText(TOO_OLD)).toBeTruthy()
  })

  it('owner and ordinary staff screens stay as they are', () => {
    show(modal(), false)
    type(/^Harga per bulan/, '1100000')
    type(/^Jumlah periode/, '25')
    expect(block()).toBeNull()
  })
})

describe('Catat pengeluaran', () => {
  const modal = <ExpenseFormModal mode="create" title="Catat pengeluaran" onClose={() => {}} initial={{ amount: 0, description: 'Beli sabun', expense_date: '2026-10-18', property_id: 'P1', lease_id: null, category: 'supplies', vendor: null, receipt_path: null }} />

  it('above Rp 1.000.000, or below Rp 5.000, waits for the tick', () => {
    show(modal)
    type(/^Jumlah/, '200')
    expect(block()).toContain('Pengeluaran Rp 200 sangat kecil. Kurang angka nol?')
    type(/^Jumlah/, '1000000')
    expect(block()).toBeNull()
    type(/^Jumlah/, '2000000')
    expect(block()).toContain('Pengeluaran Rp 2.000.000 besar sekali. Kelebihan angka nol?')
    type(/^Jumlah/, '7500000')
    expect(block()).toContain('Pengeluaran Rp 7.500.000 besar sekali. Kelebihan angka nol?')
    press('Simpan pengeluaran')
    expect(sentence()).toBeNull()
    tick()
    press('Simpan pengeluaran')
    expect(sentence()).toContain('tujuh juta lima ratus ribu rupiah')
    cleanup()
    show(modal, false)
    type(/^Jumlah/, '7500000')
    expect(block()).toBeNull()
  })
})

describe('Catat pengeluaran: dates and refunds that cannot be right', () => {
  const draft = { amount: 25_000, description: 'Beli sabun', expense_date: '2026-10-18', property_id: 'P1', lease_id: null, category: 'supplies' as const, vendor: null, receipt_path: null }
  const modal = (over: object = {}) => <ExpenseFormModal mode="create" title="Catat pengeluaran" onClose={() => {}} initial={{ ...draft, ...over }} />

  it.each([
    ['2007-10-18', 'Tanggal pengeluaran terlalu lama yang lalu. Periksa bulan dan tahunnya.'],
    ['2099-10-18', 'Tanggal pengeluaran tidak boleh setelah hari ini.'],
  ])('%s is refused beside the field, and what was typed stays', (date, message) => {
    show(modal())
    type(/^Tanggal/, date)
    expect(screen.getByText(message)).toBeTruthy()
    expect(block()).toBeNull()
    press('Simpan pengeluaran')
    expect(sentence()).toBeNull()
    expect((screen.getByLabelText(/^Jumlah/) as HTMLInputElement).value).toBe('25.000')
    type(/^Tanggal/, '2026-10-17')
    press('Simpan pengeluaran')
    expect(sentence()).toContain('Sabtu 17 Okt 2026')
    cleanup()
    show(modal(), false)
    type(/^Tanggal/, date)
    expect(screen.queryByText(message)).toBeNull()
  })

  describe('money returned to a tenant', () => {
    const rent = { ...deposit, id: 'PAY1', kind: 'rent', invoice_id: 'I1', amount: 450_000 } as Payment
    const refund = (amount: number, over: object = {}) => ({ ...draft, amount, category: 'rent_refund' as const, lease_id: 'L1', description: 'Pulang awal', ...over })
    beforeEach(async () => {
      const db = emptyLocalDb()
      db.leases.push(lease)
      db.rooms.push(room)
      db.tenants.push(tenant)
      db.payments.push(rent, deposit)
      local.replaceAll(db)
    })
    const ready = () => waitFor(() => expect(screen.getByRole('option', { name: /D2/ })).toBeTruthy())

    it('above the rent received: refused, with what was received', async () => {
      show(modal(refund(4_500_000)))
      await ready()
      press('Simpan pengeluaran')
      await waitFor(() => expect(failure()).toContain('Uang sewa yang diterima dari penyewa ini Rp 450.000, jadi tidak bisa dikembalikan lebih dari itu. Periksa jumlahnya.'))
      expect(sentence()).toBeNull()
      expect(await repo.list('expenses')).toEqual([])
    })

    it('an earlier refund counts, also one another phone recorded since the form opened', async () => {
      show(modal(refund(300_000)))
      await ready()
      press('Simpan pengeluaran')
      expect(sentence()).toContain('dikembalikan ke kamar D2, atas nama Tamu Contoh')
      await repo.insert('expenses', { property_id: 'P1', lease_id: 'L1', category: 'rent_refund', amount: 200_000, expense_date: '2026-10-18', description: 'x', vendor: null, receipt_path: null })
      await simpan()
      await waitFor(() => expect(failure()).toContain('sudah dikembalikan Rp 200.000, jadi sisa yang bisa dikembalikan Rp 250.000.'))
      expect(await repo.list('expenses')).toHaveLength(1)
    })

    it('a deposit refund names the room and the tenant too', async () => {
      show(modal(refund(500_000, { category: 'deposit_refund' })))
      await ready()
      press('Simpan pengeluaran')
      expect(sentence()).toContain('dikembalikan ke kamar D2, atas nama Tamu Contoh')
    })

    it('other members are not limited: the owner may return more', async () => {
      show(modal(refund(4_500_000)), false)
      await ready()
      press('Simpan')
      await waitFor(async () => expect(await repo.list('expenses')).toHaveLength(1))
    })
  })
})

describe('a check-out that stopped half-way', () => {
  const refund = { ...stamp, id: 'EX1', property_id: 'P1', lease_id: 'L1', category: 'deposit_refund', amount: 400_000, expense_date: '2026-10-18', description: 'x', vendor: null, receipt_path: null } as unknown as Expense

  it('says what is saved, and the second save records only the rest', async () => {
    const checkout = vi
      .fn()
      .mockRejectedValueOnce(new CheckoutPartialError(['pengembalian uang jaminan Rp 400.000'], { refund: 0, rent: 0, damage: 100_000, damageNotes: 'Kunci hilang' }, 'Tidak dapat terhubung ke server'))
      .mockRejectedValueOnce(new Error('Tidak dapat terhubung ke server.'))
      .mockResolvedValue(undefined)
    function Page() {
      const [expenses, setExpenses] = useState<Expense[]>([])
      const save = async (input: unknown) => {
        try {
          await checkout(input)
        } finally {
          // the tables are read again after every try, as the action does
          setExpenses([refund])
        }
      }
      return <CheckoutModal open onClose={() => {}} lease={lease} invoices={[]} payments={[deposit]} expenses={expenses} actions={leaseActions({ checkout: save })} roomName="D2" tenantName="Tamu Contoh" />
    }
    show(<Page />)
    type(/^Potong untuk kerusakan/, '100000')
    type(/^Keterangan potongan/, 'Kunci hilang')
    type(/^Kembalikan ke penyewa/, '400000')
    press('Selesaikan checkout')
    await simpan()
    await waitFor(() => expect(failure()).toMatch(/^Check-out belum selesai\. Sudah tersimpan: pengembalian uang jaminan Rp 400\.000\. BELUM tersimpan: check-out\./))
    expect(checkout.mock.calls[0][0]).toMatchObject({ settlement: { refund: 400_000, damage: 100_000 } })

    press('Selesaikan checkout')
    expect(sentence()).toContain('Sudah tersimpan sebelumnya: pengembalian uang jaminan Rp 400.000. Uang jaminan Rp 100.000: dikembalikan Rp 0')
    await simpan()
    // a later failure still does not read as "nothing saved"
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(failure()).toContain('Sudah tersimpan: pengembalian uang jaminan Rp 400.000.'))
    press('Selesaikan checkout')
    await simpan()
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(3))
    expect(checkout.mock.calls[2][0]).toMatchObject({ settlement: { refund: 0, rent: 0, damage: 100_000, damageNotes: 'Kunci hilang' } })
  })
})

describe('check-out a whole month too early', () => {
  it('waits for the tick, and the owner is not asked', () => {
    vi.setSystemTime(new Date('2027-01-01T10:00:00+07:00'))
    const stay = { ...lease, start_date: '2026-09-01', end_date: '2026-12-31' }
    const paid = (id: string, start: string, end: string) => [{ ...bill, id, period_start: start, period_end: end }, { ...deposit, id: `P-${id}`, kind: 'rent', invoice_id: id, amount: 1_700_000 }] as unknown as [Invoice, Payment]
    const months = [paid('S', '2026-09-01', '2026-09-30'), paid('O', '2026-10-01', '2026-10-31'), paid('N', '2026-11-01', '2026-11-30'), paid('D', '2026-12-01', '2026-12-31')]
    const modal = <CheckoutModal open onClose={() => {}} lease={stay} invoices={months.map((m) => m[0])} payments={[deposit, ...months.map((m) => m[1])]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" initialDate="2026-12-01" />
    show(modal)
    expect(block()).toContain('Tanggal check-out 1 Des 2026 sudah 31 hari yang lalu. Sudah benar?')
    press('Selesaikan checkout')
    expect(sentence()).toBeNull()
    tick()
    press('Selesaikan checkout')
    expect(sentence()).not.toBeNull()
    cleanup()
    show(modal, false)
    expect(block()).toBeNull()
  })
})

describe('check-out with a deduction from the deposit', () => {
  const modal = () => (
    <CheckoutModal open onClose={() => {}} lease={{ ...lease, start_date: '2026-10-01', end_date: '2026-10-31' }} invoices={[]} payments={[deposit]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" />
  )

  it('the refund follows the deduction, so nothing is left to work out', () => {
    show(modal())
    type(/^Potong untuk kerusakan/, '50000')
    expect((screen.getByLabelText(/^Kembalikan ke penyewa/) as HTMLInputElement).value).toBe('450.000')
  })

  it('what keeps "Selesaikan checkout" off is said beside it', () => {
    show(modal())
    expect(failure()).toBe('')
    type(/^Potong untuk kerusakan/, '50000')
    // the reason for the deduction is still missing
    expect((screen.getByRole('button', { name: 'Selesaikan checkout' }) as HTMLButtonElement).disabled).toBe(true)
    expect(failure()).toMatch(/^Belum bisa diselesaikan: /)
  })
})

describe('Catat pembayaran: which bill the money is for', () => {
  it('names the period in the summary and in the sentence', async () => {
    show(<PaymentModal open onClose={() => {}} lease={lease} invoices={[bill]} payments={[]} expenses={[]} property={undefined} room={room} tenant={tenant} actions={leaseActions()} />)
    expect(screen.getByText('Untuk sewa')).toBeTruthy()
    press('Simpan pembayaran')
    await waitFor(() => expect(sentence()).not.toBeNull())
    expect(sentence()).toMatch(/Untuk sewa 17 Okt.*17 Nov/)
  })
})

describe('Catat pembayaran and Catat deposit: a zero too few, a wrong month, a day ahead', () => {
  const pay = (actions: LeaseActions) => <PaymentModal open onClose={() => {}} lease={lease} invoices={[bill]} payments={[]} expenses={[]} property={undefined} room={room} tenant={tenant} actions={actions} />
  const receive = (actions: LeaseActions) => <DepositModal open onClose={() => {}} lease={lease} payments={[]} expenses={[]} actions={actions} roomName="D2" tenantName="Tamu Contoh" />

  it('a tenth of the bill waits for the tick; an ordinary part payment does not', () => {
    show(pay(leaseActions()))
    type(/^Jumlah dibayar/, '170000')
    expect(block()).toContain('Sisa tagihan Rp 1.700.000, Anda mengisi Rp 170.000. Kurang angka nol?')
    press('Simpan pembayaran')
    expect(sentence()).toBeNull()
    tick()
    press('Simpan pembayaran')
    expect(sentence()).toContain('Rp 170.000')
    cleanup()
    show(pay(leaseActions()))
    type(/^Jumlah dibayar/, '500000')
    expect(block()).toBeNull()
  })

  it('a month back waits for the tick', () => {
    show(pay(leaseActions()))
    type(/^Tanggal bayar/, '2026-09-18')
    expect(block()).toContain('Tanggal bayar 18 Sep 2026 sudah 30 hari yang lalu. Sudah benar?')
    press('Simpan pembayaran')
    expect(sentence()).toBeNull()
  })

  it.each([
    ['payment', pay, /^Tanggal bayar/, 'Simpan pembayaran'],
    ['deposit', receive, /^Tanggal/, 'Simpan deposit'],
  ] as const)('a %s dated tomorrow is refused beside the field, not a question to tick', (_name, modal, label, button) => {
    show(modal(leaseActions()))
    type(label, '2026-10-19')
    expect(screen.getByText('Tanggal bayar tidak boleh setelah hari ini.')).toBeTruthy()
    expect(block()).toBeNull()
    expect((screen.getByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(true)
    type(label, '2026-10-18')
    expect((screen.getByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('the owner may still date a payment ahead', () => {
    show(pay(leaseActions({ isAdmin: true })), false)
    type(/^Tanggal bayar/, '2026-10-19')
    expect((screen.getByRole('button', { name: 'Simpan pembayaran' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('Biaya tambahan', () => {
  const modal = (actions: LeaseActions) => <ChargeModal lease={lease} tenantName="Tamu Contoh" roomName="D2" orgInvoices={[bill]} payments={[]} expenses={[]} actions={actions} onClose={() => {}} />

  it('a zero too many waits for the tick', () => {
    show(modal(leaseActions()))
    type(/^Keterangan/, 'kunci hilang')
    type(/^Jumlah/, '500000')
    expect(block()).toContain('Biaya tambahan Rp 500.000 besar sekali. Kelebihan angka nol?')
    press('Simpan biaya')
    expect(sentence()).toBeNull()
    tick()
    press('Simpan biaya')
    expect(sentence()).toContain('Biaya tambahan kamar D2')
  })

  it('paid now and dated ahead is refused; "Bayar nanti" may be', () => {
    show(modal(leaseActions()))
    type(/^Keterangan/, 'kunci hilang')
    type(/^Jumlah/, '50000')
    type(/^Tanggal/, '2026-10-25')
    expect(screen.getByText('Biaya yang dibayar sekarang tidak boleh bertanggal setelah hari ini.')).toBeTruthy()
    press('Simpan biaya')
    expect(sentence()).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Bayar nanti' }))
    expect(block()).toContain('Tanggal biaya 25 Okt 2026 masih 7 hari lagi. Sudah benar?')
    tick()
    press('Simpan biaya')
    expect(sentence()).toContain('belum dibayar')
  })

  it('"Bayar nanti" dated ten years ahead waits for the tick; the owner is not asked', () => {
    const later = () => {
      type(/^Keterangan/, 'kunci hilang')
      type(/^Jumlah/, '50000')
      fireEvent.click(screen.getByRole('radio', { name: 'Bayar nanti' }))
      type(/^Tanggal/, '2036-10-18')
    }
    show(modal(leaseActions()))
    later()
    expect(block()).toContain('Tanggal biaya 18 Okt 2036 masih 3653 hari lagi. Sudah benar?')
    press('Simpan biaya')
    expect(sentence()).toBeNull()
    type(/^Tanggal/, '2026-10-20')
    expect(block()).toBeNull()
    cleanup()
    show(modal(leaseActions()), false)
    later()
    expect(block()).toBeNull()
  })

  it('a booking that has not started: its first day is the ordinary day, not a question', () => {
    const booked = { ...lease, start_date: '2026-11-20', end_date: '2026-12-19' }
    show(<ChargeModal lease={booked} tenantName="Tamu Contoh" roomName="D2" orgInvoices={[bill]} payments={[]} expenses={[]} actions={leaseActions()} onClose={() => {}} />)
    type(/^Jumlah/, '50000')
    fireEvent.click(screen.getByRole('radio', { name: 'Bayar nanti' }))
    expect(block()).toBeNull()
    type(/^Tanggal/, '2027-11-20')
    expect(block()).toContain('Tanggal biaya 20 Nov 2027')
  })

  it('a failed save stays beside the button, with what was typed', async () => {
    show(modal(leaseActions({ addCharge: vi.fn(async () => Promise.reject(new Error('Tidak dapat terhubung ke server.'))) })))
    type(/^Keterangan/, 'kunci hilang')
    type(/^Jumlah/, '50000')
    press('Simpan biaya')
    await simpan()
    await waitFor(() => expect(failure()).toContain('Tidak dapat terhubung ke server.'))
    expect((screen.getByLabelText(/^Jumlah/) as HTMLInputElement).value).toBe('50.000')
  })
})

describe('Catat pengeluaran from a chat message', () => {
  it('a zero too many is named above its tick', () => {
    const draft = { expense_date: '2026-10-18', property_id: 'P1', lease_id: null, category: 'supplies' as const, amount: 9_000_000, description: 'Sabun', vendor: null, receipt_path: null }
    show(<ExpenseFormModal mode="create" title="Pengeluaran" initial={draft} confirmAmount onClose={() => {}} />)
    expect(screen.getByTestId('expense-amount-warning').textContent?.replace(/\u00a0/g, ' ')).toBe('Pengeluaran Rp 9.000.000 besar sekali. Kelebihan angka nol?')
    // one tick, not two
    expect(block()).toBeNull()
    type(/^Jumlah/, '900000')
    expect(screen.queryByTestId('expense-amount-warning')).toBeNull()
  })
})

describe('Checkout penyewa: nights nobody billed', () => {
  // daily, billed 17-19 Okt (leaving 20 Okt); today is 23 Okt
  const daily = { ...lease, period_type: 'daily' as const, price_per_period: 150_000, end_date: '2026-10-19', deposit_amount: 0 }
  const days = { ...bill, period_type: 'daily', period_end: '2026-10-19', quantity: 3, base_amount: 450_000, total_amount: 450_000 } as Invoice
  const paid = { ...deposit, id: 'P3', kind: 'rent', invoice_id: 'I1', amount: 450_000 } as Payment
  const modal = <CheckoutModal open onClose={() => {}} lease={daily} invoices={[days]} payments={[paid]} expenses={[]} actions={leaseActions({ canEditInvoices: false })} roomName="D2" tenantName="Tamu Contoh" />
  const TEXT = 'Tagihan hanya sampai 20 Okt 2026: 3 malam sesudahnya belum ditagih.'

  it('wait for the tick and are in the sentence; the day the bill ends asks nothing', () => {
    vi.setSystemTime(new Date('2026-10-23T10:00:00+07:00'))
    show(modal)
    expect(block()).toContain(TEXT)
    press('Selesaikan checkout')
    expect(sentence()).toBeNull()
    tick()
    press('Selesaikan checkout')
    expect(sentence()).toContain('3 malam belum ditagih.')
    press('Ubah')
    type(/^Tanggal checkout/, '2026-10-20')
    expect(block()).toBeNull()
  })

  it('the owner reads it too, without a tick', () => {
    vi.setSystemTime(new Date('2026-10-23T10:00:00+07:00'))
    show(modal, false)
    expect(block()).toBeNull()
    expect(screen.getByTestId('checkout-unbilled').textContent).toContain(TEXT)
  })
})

// the chat message said "deposit belum dikembalikan": the sheet starts on giving all of it back
describe('Checkout penyewa opened from a message that says the deposit was not given back', () => {
  const stay = { ...lease, start_date: '2026-10-01', end_date: '2026-10-31' }
  const modal = (kept: boolean) => (
    <CheckoutModal open onClose={() => {}} lease={stay} invoices={[]} payments={[deposit]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" depositSaidKept={kept} />
  )
  const text = () => block()?.replace(/\u00a0/g, ' ') ?? null
  it('a refund waits for the tick, and another amount asks again; nothing given back asks nothing', () => {
    show(modal(true))
    expect(text()).toContain('Di pesan tertulis uang jaminan belum dikembalikan, tetapi di sini Rp 500.000 dicatat sudah dikembalikan. Simpan hanya kalau uangnya sudah diberikan ke penyewa.')
    press('Selesaikan checkout')
    expect(sentence()).toBeNull()
    tick()
    type(/^Potong untuk kerusakan/, '100000')
    type(/^Keterangan potongan/, 'kunci hilang')
    press('Selesaikan checkout')
    expect(sentence()).toBeNull()
    expect(text()).toContain('di sini Rp 400.000 dicatat')
    tick()
    press('Selesaikan checkout')
    expect(sentence()).toContain('dikembalikan Rp 400.000 (empat ratus ribu rupiah)')
    press('Ubah')
    type(/^Potong untuk kerusakan/, '500000')
    expect(text()).toBeNull()
  })

  it('without such a message, and on the owner\'s screen, nothing is asked', () => {
    show(modal(false))
    expect(block()).toBeNull()
    cleanup()
    show(modal(true), false)
    expect(block()).toBeNull()
  })
})

describe('Bayar & perpanjang: another agreed deposit (SPEC 7.38)', () => {
  const sheet = (payments: Payment[] = []) => (
    <NextInvoiceModal open onClose={() => {}} lease={{ ...lease, period_type: 'daily', price_per_period: 150_000, end_date: '2026-10-17' }} room={room} addons={[]} leaseInvoices={[{ ...bill, period_type: 'daily', period_end: '2026-10-17', base_amount: 150_000, total_amount: 150_000 }]} orgInvoices={[]} payments={payments} actions={leaseActions({ canEditLeaseTerms: true, canWriteInvoiceStatus: true })} payNow tenantName="Tamu Contoh" />
  )
  const weekly = () => fireEvent.click(screen.getByRole('radio', { name: 'Mingguan' }))

  it('emptied to Rp 0 it waits for the tick, and the sentence says what it was', () => {
    show(sheet([deposit]))
    weekly()
    type(/^Uang jaminan/, '0')
    expect(block()?.replace(/\u00a0/g, ' ')).toContain('Deposit disepakati berubah dari Rp 500.000 menjadi Rp 0. Sudah benar?')
    press('Simpan & perpanjang')
    expect(sentence()).toBeNull()
    tick()
    press('Simpan & perpanjang')
    expect(sentence()).toContain('Deposit disepakati berubah dari Rp 500.000 menjadi Rp 0.')
  })

  it('lowered it is in the sentence; left alone it is not', () => {
    show(sheet([deposit]))
    weekly()
    type(/^Uang jaminan/, '400000')
    press('Simpan & perpanjang')
    expect(sentence()).toContain('Deposit disepakati berubah dari Rp 500.000 menjadi Rp 400.000.')
    cleanup()
    show(sheet([deposit]))
    weekly()
    press('Simpan & perpanjang')
    expect(sentence()).not.toContain('Deposit disepakati')
  })
})

describe('"Ubah pembayaran": what the bill still owes afterwards', () => {
  const rent = { ...deposit, id: 'PAY1', kind: 'rent', invoice_id: 'I1', amount: 1_700_000 } as Payment
  const edit = (payment: Payment) => show(<EditPaymentModal payment={payment} onClose={() => {}} lease={lease} invoices={[bill]} payments={[payment]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" />)
  const change = (value: string) => {
    type(/^Jumlah/, value)
    press('Simpan')
  }

  it('a lowered payment says the debt it makes, a raised one that the bill is paid', () => {
    edit(rent)
    change('1500000')
    expect(sentence()).toContain('Sisa tagihan sesudahnya Rp 200.000.')
    cleanup()
    edit({ ...rent, amount: 1_500_000 })
    change('1700000')
    expect(sentence()).toContain('Tagihan menjadi lunas.')
  })

  it('a deposit belongs to no bill, and another day changes no debt', () => {
    edit(deposit)
    change('450000')
    expect(sentence()).not.toBeNull()
    expect(sentence()).not.toMatch(/[Tt]agihan/)
    cleanup()
    edit(rent)
    type(/^Tanggal bayar/, '2026-10-18')
    press('Simpan')
    expect(sentence()).not.toBeNull()
    expect(sentence()).not.toMatch(/[Tt]agihan/)
  })
})

describe('Buat tagihan whose lease update failed after the bill was saved', () => {
  it.each([[true], [false]])('the sheet closes, so no second bill is made (paying: %s)', async (payNow) => {
    const onClose = vi.fn()
    const issueInvoice = vi.fn(async () => Promise.reject(new InvoiceIssuedError('Tagihan INV-202611-0002 sudah dibuat, tetapi data sewa gagal diperbarui.', bill)))
    show(
      <NextInvoiceModal open onClose={onClose} lease={lease} room={room} addons={[]} leaseInvoices={[bill]} orgInvoices={[bill]} payments={[deposit]} actions={leaseActions({ canEditLeaseTerms: true, canWriteInvoiceStatus: true, issueInvoice })} payNow={payNow} tenantName="Tamu Contoh" />,
    )
    press(payNow ? 'Simpan & perpanjang' : 'Buat tagihan')
    await simpan()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(issueInvoice).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('Jangan buat tagihan lagi; minta pemilik memeriksa sewa ini.')
  })
})

describe('Ubah pembayaran on a screen that gets new data in the background', () => {
  it('a payment corrected elsewhere is still compared with what the sheet opened with, and the sheet closes', async () => {
    const rent = { ...deposit, id: 'PAY1', kind: 'rent', invoice_id: 'I1', amount: 1_700_000 } as Payment
    const onClose = vi.fn()
    const updatePayment = vi.fn(async (..._args: unknown[]) => Promise.reject(new Error(LEASE_DATA_CHANGED_MESSAGE)))
    function Page() {
      const [payment, setPayment] = useState(rent)
      return (
        <>
          <button onClick={() => setPayment({ ...rent, amount: 1_500_000 })}>data baru</button>
          <EditPaymentModal payment={payment} onClose={onClose} lease={lease} invoices={[bill]} payments={[payment]} expenses={[]} actions={leaseActions({ updatePayment })} roomName="D2" tenantName="Tamu Contoh" />
        </>
      )
    }
    show(<Page />)
    fireEvent.click(screen.getByText('data baru'))
    type(/^Metode/, 'transfer')
    press('Simpan')
    await simpan()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(updatePayment.mock.calls[0]![0]).toMatchObject({ amount: 1_700_000 })
  })
})

describe('Pindah kamar', () => {
  // an agreed price below the rate of both rooms
  const agreed = { ...lease, price_per_period: 1_200_000 }
  const other = { ...room, id: 'R2', name: 'D3', price_monthly: 1_900_000 } as Room
  const modal = (moveRoom: unknown, canEditLeaseTerms: boolean) => (
    <MoveRoomModal open onClose={() => {}} lease={agreed} rooms={[room, other]} leases={[agreed]} currentRoom={room} tenantName="Tamu Contoh" actions={leaseActions({ canEditLeaseTerms, moveRoom })} />
  )

  it.each([[true], [false]])('keeps the agreed price, says it in one sentence and ends on Tersimpan (correction flag: %s)', async (flag) => {
    const moveRoom = vi.fn(async () => undefined)
    show(modal(moveRoom, flag))
    type(/^Kamar tujuan/, 'R2')
    expect(screen.queryByLabelText(/Harga baru/)).toBeNull()
    press('Pindahkan penyewa')
    expect(moveRoom).not.toHaveBeenCalled()
    expect(sentence()).toBe('Pindah dari kamar D2 ke kamar D3, atas nama Tamu Contoh, tanggal Minggu 18 Okt 2026. Harga sewa tetap Rp 1.200.000 (satu juta dua ratus ribu rupiah) / bulan.')
    await simpan()
    await waitFor(() => expect(showSaved).toHaveBeenCalledTimes(1))
    expect(moveRoom).toHaveBeenCalledWith(agreed, room, other, null, '2026-10-18')
  })
})

describe('how the money came: "Lainnya" is in neither the cash count nor the transfers to match', () => {
  const methods = (label: string) => [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.value)
  const sheets: [string, () => ReactNode, string, string[]][] = [
    ['Terima pembayaran', () => <PaymentModal open onClose={() => {}} lease={lease} invoices={[bill]} payments={[]} expenses={[]} property={undefined} room={room} tenant={tenant} actions={leaseActions()} />, 'Metode', ['cash', 'transfer', 'qris', 'deposit']],
    ['Catat deposit', () => <DepositModal open onClose={() => {}} lease={lease} payments={[]} expenses={[]} actions={leaseActions()} />, 'Metode', ['cash', 'transfer', 'qris']],
    ['Bayar & perpanjang', () => <NextInvoiceModal open onClose={() => {}} lease={lease} room={room} addons={[]} leaseInvoices={[bill]} orgInvoices={[bill]} payments={[deposit]} actions={leaseActions()} payNow />, 'Metode bayar', ['cash', 'transfer', 'qris']],
  ]
  it.each(sheets)('%s: not offered to her, as before to the others', (_name, sheet, label, hers) => {
    show(sheet())
    expect(methods(label)).toEqual(hers)
    cleanup()
    show(sheet(), false)
    expect(methods(label)).toEqual([...hers, 'other'])
  })
})

describe('a payment day years ago is refused beside the date, not ticked away', () => {
  it.each([
    ['Terima pembayaran', () => <PaymentModal open onClose={() => {}} lease={lease} invoices={[bill]} payments={[]} expenses={[]} property={undefined} room={room} tenant={tenant} actions={leaseActions()} />, 'Tanggal bayar', 'Simpan pembayaran'],
    ['Catat deposit', () => <DepositModal open onClose={() => {}} lease={lease} payments={[]} expenses={[]} actions={leaseActions()} />, 'Tanggal', 'Simpan deposit'],
  ] as [string, () => ReactNode, string, string][])('%s', (_name, sheet, label, button) => {
    show(sheet())
    type(new RegExp(`^${label}`), '2016-10-18')
    expect(screen.getByText(TOO_OLD)).toBeTruthy()
    expect(block()).toBeNull()
    expect((screen.getByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('"Ubah pembayaran" of a deposit', () => {
  const edit = (payment: Payment, simple = true) =>
    show(<EditPaymentModal payment={payment} onClose={() => {}} lease={lease} invoices={[bill]} payments={[payment]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" />, simple)

  it('more than the agreed deposit waits for the tick; the agreed one does not', () => {
    edit(deposit)
    type(/^Jumlah/, '950000')
    expect(block()).toContain('Deposit yang disepakati Rp 500.000, tetapi yang diterima menjadi Rp 950.000.')
    press('Simpan')
    expect(sentence()).toBeNull()
    cleanup()
    edit({ ...deposit, amount: 450_000 })
    type(/^Jumlah/, '500000')
    expect(block()).toBeNull()
  })

  it('a change of double or more is asked about once; other staff are asked as before', () => {
    edit(deposit)
    type(/^Jumlah/, '5000000')
    expect(block()).toContain('Jumlah berubah dari Rp 500.000 menjadi Rp 5.000.000.')
    expect(block()).not.toContain('Deposit yang disepakati')
    cleanup()
    edit(deposit, false)
    type(/^Jumlah/, '950000')
    expect(block()).toBeNull()
  })
})

describe('Tambah biaya', () => {
  it('a zero too few waits for the tick', () => {
    const charge = (simple: boolean) => show(<ChargeModal onClose={() => {}} lease={lease} orgInvoices={[bill]} payments={[]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" />, simple)
    charge(true)
    type(/^Jumlah/, '5000')
    expect(block()).toContain('Biaya tambahan Rp 5.000 sangat kecil. Kurang angka nol?')
    cleanup()
    charge(false)
    type(/^Jumlah/, '5000')
    expect(block()).toBeNull()
  })
})

describe('Bayar & perpanjang that is not saved', () => {
  it('keeps the reason beside the button, with what was typed, until the next try', async () => {
    const issueInvoice = vi.fn(async () => Promise.reject(new Error('Kamar ini sudah dipesan Tamu Lain mulai 17 Nov 2026')))
    show(
      <NextInvoiceModal open onClose={() => {}} lease={lease} room={room} addons={[]} leaseInvoices={[bill]} orgInvoices={[bill]} payments={[deposit]} actions={leaseActions({ canEditLeaseTerms: true, canWriteInvoiceStatus: true, issueInvoice })} payNow tenantName="Tamu Contoh" />,
    )
    press('Simpan & perpanjang')
    await simpan()
    await waitFor(() => expect(failure()).toContain('sudah dipesan Tamu Lain'))
    expect(screen.getByRole('button', { name: 'Simpan & perpanjang' })).toBeTruthy()
    // gone while the sentence is shown again
    press('Simpan & perpanjang')
    expect(failure()).toBe('')
  })
})

describe('an empty or zero amount says why "Simpan" is off', () => {
  it.each(['0', ''])('Terima pembayaran with "%s"', (value) => {
    show(<PaymentModal open onClose={() => {}} lease={lease} invoices={[bill]} payments={[]} expenses={[]} property={undefined} room={room} tenant={tenant} actions={leaseActions()} />)
    expect(screen.queryByText('Isi jumlah yang diterima.')).toBeNull()
    type(/^Jumlah dibayar/, value)
    expect(screen.getByText('Isi jumlah yang diterima.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Simpan pembayaran' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Catat deposit with "0"', () => {
    show(<DepositModal open onClose={() => {}} lease={lease} payments={[]} expenses={[]} actions={leaseActions()} />)
    expect(screen.queryByText('Isi jumlah yang diterima.')).toBeNull()
    type(/^Jumlah diterima/, '0')
    expect(screen.getByText('Isi jumlah yang diterima.')).toBeTruthy()
  })
})

describe('Check-out left for a charge or the deposit and come back to', () => {
  const stay = { ...lease, start_date: '2026-10-01', end_date: '2026-10-31' }
  function Page({ button }: { button: string }) {
    const [open, setOpen] = useState(true)
    return (
      <>
        {!open && (
          <button type="button" onClick={() => setOpen(true)}>
            kembali ke check-out
          </button>
        )}
        <CheckoutModal
          open={open}
          onClose={() => setOpen(false)}
          lease={stay}
          invoices={[]}
          payments={button === 'Catat deposit diterima' ? [] : [deposit]}
          expenses={[]}
          actions={leaseActions()}
          roomName="D2"
          tenantName="Tamu Contoh"
          onAddCharge={() => setOpen(false)}
          onRecordDeposit={() => setOpen(false)}
        />
      </>
    )
  }

  it.each(['Tambah biaya tambahan (late checkout, kerusakan)', 'Catat deposit diterima'])('"%s": "Kembali" still asks before what was typed is dropped', (button) => {
    show(<Page button={button} />)
    type(/^Tanggal checkout/, '2026-10-19')
    press(button)
    press('kembali ke check-out')
    expect((screen.getByLabelText(/^Tanggal checkout/) as HTMLInputElement).value).toBe('2026-10-19')
    press('Kembali')
    expect(screen.getByText('Buang isian?')).toBeTruthy()
  })

  it('nothing typed: the round trip adds no question', () => {
    show(<Page button="Tambah biaya tambahan (late checkout, kerusakan)" />)
    press('Tambah biaya tambahan (late checkout, kerusakan)')
    press('kembali ke check-out')
    press('Kembali')
    expect(screen.queryByText('Buang isian?')).toBeNull()
    expect(screen.getByRole('button', { name: 'kembali ke check-out' })).toBeTruthy()
  })
})
