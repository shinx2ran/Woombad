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
const repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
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

describe('a deposit added in "Ubah pembayaran"', () => {
  it('a zero too many waits for the tick too', () => {
    const rent = { ...deposit, id: 'PAY1', kind: 'rent', invoice_id: 'I1', amount: 1_700_000 } as Payment
    show(<EditPaymentModal payment={rent} onClose={() => {}} lease={lease} invoices={[bill]} payments={[rent]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" />)
    type(/jaminan|[Dd]eposit/, '500000')
    expect(block()).toBeNull()
    type(/jaminan|[Dd]eposit/, '5000000')
    expect(block()).toContain('Deposit yang disepakati Rp 500.000, tetapi yang diterima menjadi Rp 5.000.000.')
  })

  it('on a payment that is dated ahead: the deposit would be a new payment of that day, so it is refused', () => {
    const rent = { ...deposit, id: 'PAY1', kind: 'rent', invoice_id: 'I1', amount: 1_700_000, paid_at: '2026-10-25' } as Payment
    show(<EditPaymentModal payment={rent} onClose={() => {}} lease={lease} invoices={[bill]} payments={[rent]} expenses={[]} actions={leaseActions()} roomName="D2" tenantName="Tamu Contoh" />)
    expect(screen.queryByText('Tanggal bayar tidak boleh setelah hari ini.')).toBeNull()
    type(/jaminan|[Dd]eposit/, '500000')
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

  it('owner and ordinary staff screens stay as they are', () => {
    show(modal(), false)
    type(/^Harga per bulan/, '1100000')
    type(/^Jumlah periode/, '25')
    expect(block()).toBeNull()
  })
})

describe('Catat pengeluaran', () => {
  const modal = <ExpenseFormModal mode="create" title="Catat pengeluaran" onClose={() => {}} initial={{ amount: 0, description: 'Beli sabun', expense_date: '2026-10-18', property_id: 'P1', lease_id: null, category: 'supplies', vendor: null, receipt_path: null }} />

  it('above Rp 5.000.000 waits for the tick', () => {
    show(modal)
    type(/^Jumlah/, '5000000')
    expect(block()).toBeNull()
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
    press('Simpan biaya')
    expect(sentence()).toContain('belum dibayar')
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
