// @vitest-environment jsdom
/**
 * SPEC 7.38, every save a "Hanya input" member can reach: the entry in one sentence first, and a double tap on "Simpan"
 * writes once. The waitlist form has its own test (rencana/SimpleWaitlist.test.tsx). Invented names.
 */
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { SimpleUiProvider } from '../../app/SimpleUiProvider'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { Invoice, Lease, Payment, Room, Tenant } from '../../types/db'
import { ExpenseFormModal } from '../expenses/ExpenseFormModal'
import { ChargeModal } from '../leases/ChargeModal'
import { CorrectionModal } from '../leases/CorrectionModal'
import { EditPaymentModal } from '../leases/EditPaymentModal'
import { EditInvoiceModal, NextInvoiceModal } from '../leases/InvoiceFormModal'
import { CheckoutModal } from '../leases/LifecycleModals'
import { DepositModal, PaymentModal } from '../leases/PaymentModal'
import type { LeaseActions } from '../leases/useLeaseActions'
import { QuickCheckInModal } from '../quick/QuickCheckInModal'
import { IntakePage } from './IntakePage'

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

const stamp = { org_id: ORG, created_at: '2026-10-17T00:00:00Z', updated_at: '2026-10-17T00:00:00Z' }
const room: Room = { ...stamp, id: 'R1', property_id: 'P1', name: 'D2', floor: null, price_daily: 150_000, price_weekly: null, price_monthly: null, status: 'active', notes: null }
const tenant = { ...stamp, id: 'T1', property_id: 'P1', full_name: 'Tamu Contoh', phone: null } as Tenant
const lease: Lease = {
  ...stamp,
  id: 'L1',
  property_id: 'P1',
  room_id: 'R1',
  tenant_id: 'T1',
  period_type: 'daily',
  price_per_period: 150_000,
  deposit_amount: 100_000,
  start_date: '2026-10-17',
  end_date: '2026-10-19',
  status: 'active',
  checkout_date: null,
  notes: null,
}
const invoice = (status: 'paid' | 'issued'): Invoice =>
  ({
    ...stamp,
    id: 'I1',
    property_id: 'P1',
    lease_id: 'L1',
    invoice_number: 'INV-202610-0001',
    period_type: 'daily',
    period_start: '2026-10-17',
    period_end: '2026-10-19',
    quantity: 3,
    base_amount: 450_000,
    addons_amount: 0,
    extra_amount: 0,
    discount_amount: 0,
    total_amount: 450_000,
    due_date: '2026-10-17',
    status,
    notes: null,
    invoice_type: 'rent',
  }) as Invoice
const paid = { ...stamp, id: 'PAY1', property_id: 'P1', invoice_id: 'I1', lease_id: 'L1', amount: 450_000, paid_at: '2026-10-17', method: 'cash', kind: 'rent', notes: null, created_by: null } as Payment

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

function show(ui: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/catat']}>
        <ToastProvider>
          <SimpleUiProvider simple>{ui}</SimpleUiProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const sentence = async () => (await screen.findByTestId('confirm-sentence')).textContent
/** "Simpan" under the sentence takes a tap after a moment; then two in a row */
async function doubleTapSimpan() {
  const save = screen.getByRole('button', { name: 'Simpan' }) as HTMLButtonElement
  await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
  fireEvent.click(save)
  fireEvent.click(save)
}
/** a moment for a second write that must not come */
const settle = () => new Promise((r) => setTimeout(r, 60))
const saved = async () => (await screen.findByTestId('saved-message')).textContent

/** one write that takes a while, as on a slow phone */
const slow = <T,>(value: T) => vi.fn(async (..._args: unknown[]) => new Promise<T>((r) => setTimeout(() => r(value), 30)))
const leaseActions = (over: Record<string, unknown>) => ({ isAdmin: false, proofRequired: false, ...over }) as unknown as LeaseActions

describe('a double tap on "Simpan" saves once', () => {
  it('check-in: one tenant, stay, bill and payment', async () => {
    show(<QuickCheckInModal room={room} onClose={() => {}} onSaved={() => {}} />)
    await screen.findByLabelText(/^Total bayar/)
    type(/^Nama penyewa/, 'Tamu Contoh')
    // a payment by a "Hanya input" member needs its photo: without one there is no sentence yet
    press('Simpan check-in')
    expect(screen.queryByTestId('confirm-sentence')).toBeNull()
    fireEvent.change(screen.getByLabelText('Foto bukti bayar'), { target: { files: [new File(['foto'], 'bukti.jpg', { type: 'image/jpeg' })] } })
    await screen.findByAltText('Pratinjau foto bukti')
    press('Simpan check-in')
    expect(await sentence()).toMatch(/^Kamar D2, atas nama Tamu Contoh, 1 malam, .+ rupiah\), diterima tunai Rp\s?150\.000/)
    expect(await repo.list('leases')).toEqual([])
    await doubleTapSimpan()
    expect(await saved()).toContain('D2')
    await settle()
    for (const table of ['leases', 'tenants', 'invoices', 'payments'] as const) expect(await repo.list(table), table).toHaveLength(1)
  })

  it('expense', async () => {
    show(
      <ExpenseFormModal
        mode="create"
        title="Catat pengeluaran"
        onClose={() => {}}
        initial={{ amount: 0, description: '', expense_date: '2026-10-18', property_id: 'P1', lease_id: null, category: 'supplies', vendor: null, receipt_path: null }}
      />,
    )
    type(/^Jumlah/, '25000')
    type(/^Deskripsi/, 'Beli sabun')
    press('Simpan pengeluaran')
    expect(await sentence()).toContain('dua puluh lima ribu rupiah')
    expect(await repo.list('expenses')).toEqual([])
    await doubleTapSimpan()
    await waitFor(async () => expect(await repo.list('expenses')).toHaveLength(1))
    await settle()
    expect(await repo.list('expenses')).toHaveLength(1)
  })

  it('check-out', async () => {
    const checkout = slow(undefined)
    show(
      <CheckoutModal
        open
        onClose={() => {}}
        lease={lease}
        invoices={[invoice('paid')]}
        payments={[paid]}
        expenses={[]}
        actions={leaseActions({ checkout })}
        roomName="D2"
        tenantName="Tamu Contoh"
      />,
    )
    press('Selesaikan checkout')
    expect(await sentence()).toContain('Check-out kamar D2, atas nama Tamu Contoh')
    expect(checkout).not.toHaveBeenCalled()
    await doubleTapSimpan()
    expect(await saved()).toContain('Check-out kamar D2')
    expect(checkout).toHaveBeenCalledTimes(1)
  })

  const correction = (actions: LeaseActions, payments: Payment[] = [paid]) => (
    <CorrectionModal onClose={() => {}} lease={lease} invoices={[invoice('paid')]} payments={payments} leases={[]} tenants={[tenant]} room={room} actions={actions} />
  )

  it('correction', async () => {
    const correctLease = slow({ plan: { moneyText: 'Tidak ada selisih uang' } })
    show(correction(leaseActions({ correctLease })))
    type('Total sewa', '500000')
    const tick = screen.queryByRole('checkbox', { name: 'Saya sudah periksa, tetap simpan' })
    if (tick) fireEvent.click(tick)
    press('Simpan koreksi')
    expect(await sentence()).toMatch(/Rp\s?500\.000/)
    expect(correctLease).not.toHaveBeenCalled()
    await doubleTapSimpan()
    expect(await saved()).toContain('Koreksi kamar D2')
    expect(correctLease).toHaveBeenCalledTimes(1)
  })

  it('correction of a deposit: the sentence and "Tersimpan" name what was really received', async () => {
    const money = { moneyText: 'Tidak ada selisih uang sewa', depositText: 'Deposit: disepakati Rp 200.000, yang tercatat diterima Rp 100.000.' }
    const correctLease = slow({ plan: money })
    const got = { ...paid, id: 'DEP1', invoice_id: null, kind: 'deposit', amount: 100_000 } as Payment
    show(correction(leaseActions({ correctLease }), [paid, got]))
    type('Deposit disepakati', '200000')
    press('Simpan koreksi')
    const text = await sentence()
    expect(text).toMatch(/Tidak ada selisih uang sewa\. Deposit: disepakati Rp\s?200\.000, yang tercatat diterima Rp\s?100\.000\.$/)
    await doubleTapSimpan()
    expect(await saved()).toContain(money.depositText)
  })

  const editPayment = (updatePayment: unknown) => (
    <EditPaymentModal payment={paid} onClose={() => {}} lease={lease} invoices={[invoice('paid')]} payments={[paid]} expenses={[]} actions={leaseActions({ updatePayment })} roomName="D2" tenantName="Tamu Contoh" />
  )

  it('"Ubah pembayaran": a question for a large change, then the sentence, then one save', async () => {
    const updatePayment = slow(undefined)
    show(editPayment(updatePayment))
    type(/^Jumlah/, '45000')
    press('Simpan')
    expect(screen.queryByTestId('confirm-sentence')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Saya sudah periksa, tetap simpan' }))
    press('Simpan')
    const text = await sentence()
    expect(text).toContain('Ubah pembayaran kamar D2, atas nama Tamu Contoh')
    expect(text).toContain('empat puluh lima ribu rupiah')
    expect(text).toMatch(/Sebelumnya Rp\s?450\.000/)
    expect(updatePayment).not.toHaveBeenCalled()
    await doubleTapSimpan()
    expect(await saved()).toContain('Pembayaran diperbarui')
    expect(updatePayment).toHaveBeenCalledTimes(1)
  })

  it('"Ubah pembayaran": no day ahead, and no "Lainnya" that leaves the cash count', () => {
    show(editPayment(vi.fn()))
    const date = screen.getByLabelText(/^Tanggal bayar/) as HTMLInputElement
    expect(date.max).toBe('2026-10-18')
    fireEvent.change(date, { target: { value: '2026-10-19' } })
    expect(screen.getByRole('alert').textContent).toBe('Tanggal bayar tidak boleh setelah hari ini.')
    expect(screen.queryByRole('option', { name: 'Lainnya' })).toBeNull()
  })

  it.each([
    ['a rent bill', invoice('issued'), /^Harga sewa \(tagihan ini\)/, '500000', /Rp\s?500\.000 \(lima ratus ribu rupiah\)/],
    ['a charge', { ...invoice('issued'), invoice_type: 'charge', base_amount: 0, extra_amount: 450_000, notes: 'Kunci hilang' } as Invoice, /^Jumlah/, '500000', /lima ratus ribu rupiah/],
  ])('"Ubah" on %s: the sentence first, one save', async (_what, row, label, value, words) => {
    const updateInvoice = slow(undefined)
    show(<EditInvoiceModal open onClose={() => {}} invoice={row} payments={[]} actions={leaseActions({ updateInvoice })} roomName="D2" tenantName="Tamu Contoh" />)
    type(label, value)
    press('Simpan')
    const text = await sentence()
    expect(text).toContain('Ubah tagihan INV-202610-0001 kamar D2')
    expect(text).toMatch(words)
    expect(updateInvoice).not.toHaveBeenCalled()
    await doubleTapSimpan()
    expect(await saved()).toContain('INV-202610-0001')
    expect(updateInvoice).toHaveBeenCalledTimes(1)
  })

  it('"Ubah" on a rent bill: a total of 0 would read as paid, so it is refused beside the field', () => {
    show(<EditInvoiceModal open onClose={() => {}} invoice={invoice('issued')} payments={[]} actions={leaseActions({ updateInvoice: vi.fn() })} />)
    type(/^Harga sewa \(tagihan ini\)/, '0')
    expect(screen.getByText('Hanya pemilik/admin yang dapat membuat total tagihan menjadi Rp 0.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Simpan' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('"Batalkan check-in ini" says what stays recorded', async () => {
    const cancelMistakenCheckin = slow({ payments_kept: 1, amount_kept: 450_000, invoices_voided: 0 })
    show(correction(leaseActions({ correctLease: vi.fn(), cancelMistakenCheckin })))
    press('Batalkan check-in ini')
    expect(screen.getByTestId('batal-checkin').textContent).toContain('Batalkan check-in kamar D2 atas nama Tamu Contoh?')
    const yes = screen.getByRole('button', { name: 'Ya, batalkan check-in' }) as HTMLButtonElement
    await waitFor(() => expect(yes.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    fireEvent.click(yes)
    fireEvent.click(yes)
    expect(await saved()).toMatch(/Sewa dibatalkan\. Uang Rp\s?450\.000 yang sudah tercatat tetap ada; pemilik akan memeriksanya\./)
    expect(cancelMistakenCheckin).toHaveBeenCalledTimes(1)
  })

  it('payment', async () => {
    const recordRentPayment = slow({ remaining: 0, excess: 0 })
    const recordPayment = slow({ remaining: 0, excess: 0 })
    show(
      <PaymentModal
        open
        onClose={() => {}}
        lease={lease}
        invoices={[invoice('issued')]}
        payments={[]}
        expenses={[]}
        property={undefined}
        room={room}
        tenant={tenant}
        actions={leaseActions({ recordRentPayment, recordPayment })}
      />,
    )
    press('Simpan pembayaran')
    expect(await sentence()).toContain('empat ratus lima puluh ribu rupiah')
    await doubleTapSimpan()
    expect(await saved()).toContain('kamar D2')
    expect(recordRentPayment.mock.calls.length + recordPayment.mock.calls.length).toBe(1)
  })

  it('a payment that is too small: giving up the rest is not offered', () => {
    show(
      <PaymentModal open onClose={() => {}} lease={lease} invoices={[invoice('issued')]} payments={[]} expenses={[]} property={undefined} room={room} tenant={tenant} actions={leaseActions({ canUpdateInvoices: true })} />,
    )
    type(/^Jumlah dibayar/, '300000')
    expect(screen.queryByText('Anggap lunas')).toBeNull()
  })

  it('deposit', async () => {
    const recordDeposit = slow(undefined)
    show(<DepositModal open onClose={() => {}} lease={lease} payments={[]} expenses={[]} actions={leaseActions({ recordDeposit })} roomName="D2" />)
    press('Simpan deposit')
    expect(await sentence()).toContain('seratus ribu rupiah')
    await doubleTapSimpan()
    expect(await saved()).toContain('Uang jaminan')
    expect(recordDeposit).toHaveBeenCalledTimes(1)
  })

  it('extra charge', async () => {
    const addCharge = slow({ invoice: invoice('issued') })
    show(<ChargeModal lease={lease} tenantName="Tamu Contoh" roomName="D2" orgInvoices={[]} payments={[]} expenses={[]} actions={leaseActions({ addCharge })} onClose={() => {}} />)
    type(/^Keterangan/, 'Kunci hilang')
    type(/^Jumlah/, '50000')
    const pay = screen.queryByRole('radio', { name: /^Tunai/ })
    if (pay) fireEvent.click(pay)
    press('Simpan biaya')
    expect(await sentence()).toContain('lima puluh ribu rupiah')
    await doubleTapSimpan()
    expect(await saved()).toContain('D2')
    expect(addCharge).toHaveBeenCalledTimes(1)
  })

  it('next bill', async () => {
    const issueInvoice = slow({ ...invoice('issued'), period_start: '2026-10-20', period_end: '2026-10-20', total_amount: 150_000 })
    const recordRentPayment = slow(undefined)
    show(
      <NextInvoiceModal
        open
        onClose={() => {}}
        lease={{ ...lease, deposit_amount: 0 }}
        room={room}
        addons={[]}
        leaseInvoices={[invoice('paid')]}
        orgInvoices={[invoice('paid')]}
        actions={leaseActions({ issueInvoice, recordRentPayment })}
        payNow
        tenantName="Tamu Contoh"
      />,
    )
    press('Simpan & perpanjang')
    expect(await sentence()).toContain('seratus lima puluh ribu rupiah')
    await doubleTapSimpan()
    expect(await saved()).toContain('Sewa diperpanjang')
    expect(issueInvoice).toHaveBeenCalledTimes(1)
    expect(recordRentPayment).toHaveBeenCalledTimes(1)
  })

  it('next bill as another rent type: the sentence names the lasting price and the deposit', async () => {
    show(
      <NextInvoiceModal
        open
        onClose={() => {}}
        lease={{ ...lease, deposit_amount: 0 }}
        room={{ ...room, price_monthly: 1_500_000 }}
        addons={[]}
        leaseInvoices={[invoice('paid')]}
        orgInvoices={[invoice('paid')]}
        actions={leaseActions({ canEditLeaseTerms: true, canWriteInvoiceStatus: true })}
        payNow
        tenantName="Tamu Contoh"
      />,
    )
    fireEvent.click(screen.getByRole('radio', { name: /^Bulanan/ }))
    type(/^Uang jaminan/, '500000')
    type('Metode deposit', 'transfer')
    press('Simpan & perpanjang')
    let text = await sentence()
    expect(text).toMatch(/Harga sewa seterusnya menjadi Rp\s?1\.500\.000 per bulan\./)
    expect(text).toMatch(/Deposit diterima Rp\s?500\.000 \(lima ratus ribu rupiah\), transfer\.$/)
    press('Ubah')
    fireEvent.click(screen.getByRole('checkbox', { name: /Deposit .*sudah diterima/ }))
    press('Simpan & perpanjang')
    text = await sentence()
    expect(text).toMatch(/Deposit Rp\s?500\.000 \(lima ratus ribu rupiah\) belum diterima\.$/)
  })

  it('chat message', async () => {
    show(<IntakePage />)
    type('Pesan', 'beli sabun 25rb')
    const send = screen.getByRole('button', { name: 'Kirim pesan' })
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(send)
    fireEvent.click(send)
    await screen.findByTestId('chat-assistant')
    await settle()
    expect((await repo.list('intake_messages')).filter((m) => m.role === 'user')).toHaveLength(1)
  })
})

/** SPEC 7.38: what is missing or went wrong is said where she is looking, beside "Simpan", and stays there. */
/** A cheap phone kills the app in the background: what was typed must be there when she opens it again. */
describe('a half-filled check-in survives the app being closed', () => {
  const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement
  const open = async () => {
    show(<QuickCheckInModal room={room} onClose={() => {}} onSaved={() => {}} />)
    await screen.findByLabelText(/^Total bayar/)
  }

  it('comes back for the same room, without the photo; "Buang isian" empties it for good', async () => {
    await open()
    expect(screen.queryByTestId('draft-restored')).toBeNull()
    type(/^Nama penyewa/, 'Tamu Contoh')
    type(/^Total bayar/, '200000')
    cleanup()
    await open()
    expect(field(/^Nama penyewa/).value).toBe('Tamu Contoh')
    expect(field(/^Total bayar/).value).toBe('200.000')
    expect(screen.getByTestId('draft-restored')).toBeTruthy()
    press('Buang isian')
    await waitFor(() => expect(field(/^Nama penyewa/).value).toBe(''))
    cleanup()
    await open()
    expect(field(/^Nama penyewa/).value).toBe('')
  })

  it('is gone after the check-in is saved', async () => {
    await open()
    type(/^Nama penyewa/, 'Tamu Contoh')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sudah dibayar lunas' }))
    press('Simpan check-in')
    await sentence()
    await doubleTapSimpan()
    await waitFor(async () => expect(await repo.list('leases')).toHaveLength(1))
    await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith('woombad.draft.'))).toEqual([]))
  })
})

describe('check-in with a part payment', () => {
  it('a tenth of the total waits for the tick; an ordinary part payment does not; "Lainnya" is not a way to pay', async () => {
    show(<QuickCheckInModal room={room} onClose={() => {}} onSaved={() => {}} />)
    await screen.findByLabelText(/^Total bayar/)
    type(/^Nama penyewa/, 'Tamu Contoh')
    type(/^Jumlah malam/, '3')
    type(/^Total bayar/, '450000')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sudah dibayar lunas' }))
    type(/^DP dibayar sekarang/, '100000')
    expect(screen.queryByTestId('stay-confirm')).toBeNull()
    expect([...(screen.getByLabelText('Metode') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['cash', 'transfer', 'qris'])
    type(/^DP dibayar sekarang/, '45000')
    expect(screen.getByTestId('stay-confirm').textContent?.replace(/\u00a0/g, ' ')).toContain('Total sewa Rp 450.000, Anda mengisi Rp 45.000. Kurang angka nol?')
    press('Simpan check-in')
    expect(screen.queryByTestId('confirm-sentence')).toBeNull()
  })
})

describe('a save that cannot happen says so beside "Simpan"', () => {
  const box = () => document.querySelector('.modal-alert')?.textContent ?? ''
  const failing = () => vi.fn(async () => Promise.reject(new Error('Kamar sedang diisi.')))

  it('check-in: what is missing, and the first field with an error takes the focus', async () => {
    show(<QuickCheckInModal room={room} onClose={() => {}} onSaved={() => {}} />)
    await screen.findByLabelText(/^Total bayar/)
    expect(box()).toBe('')
    press('Simpan check-in')
    expect(box()).toMatch(/^Belum bisa disimpan: .*[Nn]ama/)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Nama penyewa/)))
    // the name given, the photo is what is left: said by the button, and the photo's field takes the focus
    type(/^Nama penyewa/, 'Tamu Contoh')
    press('Simpan check-in')
    expect(box()).toMatch(/foto/i)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Foto bukti bayar')))
  })

  it('check-in: a refused save stays said, with everything typed', async () => {
    const insert = vi.spyOn(repo, 'insert').mockRejectedValue(new Error('Tidak ada sinyal.'))
    show(<QuickCheckInModal room={room} onClose={() => {}} onSaved={() => {}} />)
    await screen.findByLabelText(/^Total bayar/)
    type(/^Nama penyewa/, 'Tamu Contoh')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sudah dibayar lunas' }))
    press('Simpan check-in')
    await sentence()
    const save = screen.getByRole('button', { name: 'Simpan' })
    await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    fireEvent.click(save)
    await waitFor(() => expect(box()).toBe('Belum tersimpan: Tidak ada sinyal.'))
    expect((screen.getByLabelText(/^Nama penyewa/) as HTMLInputElement).value).toBe('Tamu Contoh')
    insert.mockRestore()
  })

  it('expense: what is missing, then a failed save', async () => {
    const insert = vi.spyOn(repo, 'insert').mockRejectedValue(new Error('Tidak ada sinyal.'))
    show(
      <ExpenseFormModal
        mode="create"
        title="Catat pengeluaran"
        onClose={() => {}}
        initial={{ amount: 0, description: '', expense_date: '2026-10-18', property_id: 'P1', lease_id: null, category: 'supplies', vendor: null, receipt_path: null }}
      />,
    )
    press('Simpan pengeluaran')
    expect(box()).toMatch(/^Belum bisa disimpan: /)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Jumlah/)))
    type(/^Jumlah/, '25000')
    type(/^Deskripsi/, 'Beli sabun')
    press('Simpan pengeluaran')
    const save = await screen.findByRole('button', { name: 'Simpan' })
    await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    fireEvent.click(save)
    await waitFor(() => expect(box()).toMatch(/^Belum tersimpan: /))
    insert.mockRestore()
  })

  it.each([
    ['check-out', () => <CheckoutModal open onClose={() => {}} lease={lease} invoices={[invoice('paid')]} payments={[paid]} expenses={[]} actions={leaseActions({ checkout: failing() })} roomName="D2" />, 'Selesaikan checkout'],
    ['correction', () => correctionWith({ correctLease: failing() }), 'Simpan koreksi'],
    ['deposit', () => <DepositModal open onClose={() => {}} lease={lease} payments={[]} expenses={[]} actions={leaseActions({ recordDeposit: failing() })} roomName="D2" />, 'Simpan deposit'],
  ])('%s: the failure', async (what, sheet, button) => {
    show(sheet())
    if (what === 'correction') type('Deposit disepakati', '200000')
    press(button)
    const save = await screen.findByRole('button', { name: 'Simpan' })
    await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    fireEvent.click(save)
    await waitFor(() => expect(box()).toBe('Belum tersimpan: Kamar sedang diisi.'))
  })

  it('a correction that cannot be saved says why beside the greyed button', () => {
    show(correctionWith({ correctLease: vi.fn() }))
    type('Total sewa', '300000')
    expect(box()).toContain('Belum bisa disimpan')
    expect(box()).toContain('Uang sewa diterima')
  })
})

/** SPEC 7.38: one year or month off is easy to pick on a phone's calendar, and the money then sits in the wrong month. */
describe('a date far from today waits for a tick (today is 18 Okt 2026)', () => {
  const tick = () => fireEvent.click(screen.getByRole('checkbox', { name: 'Saya sudah periksa, tetap simpan' }))

  const checkout = () => show(<CheckoutModal open onClose={() => {}} lease={lease} invoices={[invoice('paid')]} payments={[paid]} expenses={[]} actions={leaseActions({ checkout: vi.fn() })} roomName="D2" />)

  it('check-out dated five days ahead', async () => {
    checkout()
    expect(screen.queryByTestId('stay-confirm')).toBeNull()
    type(/^Tanggal checkout/, '2026-10-23')
    expect(screen.getByTestId('stay-confirm').textContent).toContain('23 Okt 2026 masih 5 hari lagi')
    press('Selesaikan checkout')
    expect(screen.queryByTestId('confirm-sentence')).toBeNull()
    tick()
    press('Selesaikan checkout')
    expect(await sentence()).toContain('Jumat 23 Okt 2026')
  })

  it('check-out dated next year: refused beside the field, no tick lets it through', () => {
    checkout()
    type(/^Tanggal checkout/, '2027-10-18')
    expect(screen.getByText('Tanggal check-out paling lama 7 hari dari sekarang. Periksa tanggalnya, atau catat check-out saat penyewa keluar.')).toBeTruthy()
    expect(screen.queryByTestId('stay-confirm')).toBeNull()
    expect((screen.getByRole('button', { name: 'Selesaikan checkout' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it.each([
    ['expense', () => <ExpenseFormModal mode="create" title="Catat pengeluaran" onClose={() => {}} initial={{ amount: 25_000, description: 'Sabun', expense_date: '2026-10-18', property_id: 'P1', lease_id: null, category: 'supplies' as const, vendor: null, receipt_path: null }} />, /^Tanggal/, 'Simpan pengeluaran'],
    ['deposit', () => <DepositModal open onClose={() => {}} lease={lease} payments={[]} expenses={[]} actions={leaseActions({ recordDeposit: vi.fn() })} roomName="D2" />, /^Tanggal/, 'Simpan deposit'],
    ['payment', () => <PaymentModal open onClose={() => {}} lease={lease} invoices={[invoice('issued')]} payments={[]} expenses={[]} property={undefined} room={room} tenant={tenant} actions={leaseActions({})} />, /^Tanggal bayar/, 'Simpan pembayaran'],
  ])('%s dated three months ago', async (_what, sheet, label, button) => {
    show(sheet())
    type(label, '2026-07-18')
    expect(screen.getByTestId('stay-confirm').textContent).toContain('sudah 92 hari yang lalu')
    press(button)
    expect(screen.queryByTestId('confirm-sentence')).toBeNull()
    tick()
    press(button)
    expect(await sentence()).toContain('18 Jul 2026')
  })
})

const correctionWith = (actions: Record<string, unknown>) => (
  <CorrectionModal onClose={() => {}} lease={lease} invoices={[invoice('paid')]} payments={[paid]} leases={[]} tenants={[tenant]} room={room} actions={leaseActions(actions)} />
)
