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
import { NextInvoiceModal } from '../leases/InvoiceFormModal'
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
  await waitFor(() => expect(save.disabled).toBe(false), { timeout: 2000 })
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

  it('"Batalkan check-in ini" says what stays recorded', async () => {
    const cancelMistakenCheckin = slow({ payments_kept: 1, amount_kept: 450_000, invoices_voided: 0 })
    show(correction(leaseActions({ correctLease: vi.fn(), cancelMistakenCheckin })))
    press('Batalkan check-in ini')
    expect(screen.getByTestId('batal-checkin').textContent).toContain('Batalkan check-in kamar D2 atas nama Tamu Contoh?')
    const yes = screen.getByRole('button', { name: 'Ya, batalkan check-in' }) as HTMLButtonElement
    await waitFor(() => expect(yes.disabled).toBe(false), { timeout: 2000 })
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
