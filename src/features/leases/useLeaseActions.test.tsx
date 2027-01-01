// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import type { Invoice, Lease, MemberRole, Payment } from '../../types/db'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { CANCEL_CHECKIN_TOO_OLD_MESSAGE, DELETE_DENIED_MESSAGE, PAYMENT_STAY_OVER_MESSAGE, VOID_PAID_INVOICE_MESSAGE, bindOrg, type OrgRepo } from '../../lib/repo/types'
import { outstandingInvoices, summarizeFinance } from '../../domain/finance'
import { LEASE_DATA_CHANGED_MESSAGE, type DepositSettlement } from './leaseUtils'

const state: { repo: OrgRepo | null; role: MemberRole; canCorrect?: boolean; inputOnly?: boolean } = { repo: null, role: 'owner' }
const invalidate = vi.fn(async (..._tables: string[]) => undefined)

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, repo: state.repo, role: state.role, canCorrect: state.canCorrect, inputOnly: state.inputOnly }),
}))
vi.mock('../../hooks/useTable', () => ({ useInvalidate: () => invalidate }))

import {
  CancelUnsureError,
  CHECKOUT_CANCELLED_MESSAGE,
  CHECKOUT_ENDED_MESSAGE,
  CheckoutPartialError,
  CORRECTION_NOTHING_MESSAGE,
  CorrectionPartialError,
  DISCOUNT_STAFF_MESSAGE,
  EXCESS_STAFF_MESSAGE,
  INVOICE_ZERO_MESSAGE,
  LEASE_NOT_ACTIVE_MESSAGE,
  PAYMENT_CANCELLED_MESSAGE,
  SETTLE_DISCOUNT_MESSAGE,
  useLeaseActions,
} from './useLeaseActions'
import { PAYMENT_DATE_FUTURE_MESSAGE, PAYMENT_METHOD_OTHER_MESSAGE } from './paymentEdit'
import { correctionBase, initialCorrection, type CorrectionForm } from './correctionModel'

const ORG = 'org-1'
const SEP = 'inv-sep'
const OCT = 'inv-oct'
const NOV = 'inv-nov'

let local: LocalRepo
let repo: OrgRepo
let lease: Lease

async function seed(opts: { start?: string; dp?: number; deposit?: number } = {}) {
  local = new LocalRepo(emptyLocalDb())
  repo = bindOrg(local, ORG)
  state.repo = repo
  state.role = 'owner'
  state.canCorrect = undefined
  state.inputOnly = undefined
  await repo.insert('properties', { id: 'P1', name: 'Kos A', address: null, notes: null, payment_info: null } as never)
  lease = await repo.insert('leases', {
    property_id: 'P1',
    room_id: 'R1',
    tenant_id: 'T1',
    period_type: 'monthly',
    price_per_period: 1_500_000,
    deposit_amount: opts.deposit ?? 0,
    start_date: opts.start ?? '2026-09-01',
    end_date: '2026-11-30',
    status: 'active',
    checkout_date: null,
    notes: null,
  })
  const months: [string, string, string, string][] = [
    [SEP, 'INV-202609-0001', '2026-09-01', '2026-09-30'],
    [OCT, 'INV-202610-0001', '2026-10-01', '2026-10-31'],
    [NOV, 'INV-202611-0001', '2026-11-01', '2026-11-30'],
  ]
  for (const [id, number, start, end] of months) {
    await repo.insert('invoices', {
      id,
      property_id: 'P1',
      lease_id: lease.id,
      invoice_number: number,
      period_type: null,
      period_start: start,
      period_end: end,
      quantity: 1,
      base_amount: 1_500_000,
      addons_amount: 0,
      extra_amount: 0,
      discount_amount: 0,
      total_amount: 1_500_000,
      due_date: start,
      status: id === OCT ? 'partial' : 'unpaid',
      notes: null,
    } as never)
  }
  await repo.insert('payments', {
    property_id: 'P1',
    invoice_id: OCT,
    lease_id: lease.id,
    amount: opts.dp ?? 500_000,
    paid_at: '2026-09-10',
    method: 'transfer',
    kind: 'rent',
    notes: 'DP',
  })
  if (opts.deposit) {
    await repo.insert('payments', {
      property_id: 'P1',
      invoice_id: null,
      lease_id: lease.id,
      amount: opts.deposit,
      paid_at: '2026-09-01',
      method: 'cash',
      kind: 'deposit',
      notes: null,
    })
  }
}

async function data() {
  return {
    invoices: await repo.list('invoices'),
    payments: await repo.list('payments'),
    expenses: await repo.list('expenses'),
    lease: (await repo.get('leases', lease.id)) as Lease,
  }
}
const byId = (rows: Invoice[], id: string) => rows.find((i) => i.id === id) as Invoice
const noSettlement = (): DepositSettlement => ({ refund: 0, rent: 0, damage: 0, damageNotes: '' })

function actions() {
  return renderHook(() => useLeaseActions()).result.current
}

beforeEach(() => invalidate.mockClear())
afterEach(cleanup)

describe('checkout with a part-paid invoice after the checkout date', () => {
  it("'refund' closes the invoice (never voids it), then records one rent_refund; revenue nets to 0", async () => {
    await seed({ deposit: 1_000_000 })
    const before = await data()
    await actions().checkout({
      lease,
      checkoutDate: '2026-09-20',
      invoices: before.invoices,
      payments: before.payments,
      settlement: { ...noSettlement(), refund: 1_000_000 },
      partialDecisions: { [OCT]: 'refund' },
    })
    const after = await data()
    expect(byId(after.invoices, NOV).status).toBe('void')
    expect(byId(after.invoices, OCT)).toMatchObject({ status: 'paid', total_amount: 500_000, discount_amount: 1_000_000, notes: 'DP dikembalikan (checkout)' })
    expect(byId(after.invoices, SEP).status).toBe('unpaid')
    const refunds = after.expenses.filter((e) => e.category === 'rent_refund')
    expect(refunds).toHaveLength(1)
    expect(refunds[0]).toMatchObject({ amount: 500_000, lease_id: lease.id, property_id: 'P1', expense_date: '2026-09-20' })
    expect(refunds[0].description).toContain('INV-202610-0001')
    expect(after.expenses.filter((e) => e.category === 'deposit_refund').map((e) => e.amount)).toEqual([1_000_000])
    // end_date = the last night, the day before checkout (SPEC 7.3)
    expect(after.lease).toMatchObject({ status: 'ended', checkout_date: '2026-09-20', end_date: '2026-09-19' })

    const range = { start: '2026-09-01', end: '2026-12-31' }
    const sum = summarizeFinance(after.payments, after.expenses, after.invoices, range)
    expect(sum.rentRevenue).toBe(500_000)
    expect(sum.rentRefunds).toBe(500_000)
    expect(sum.revenue).toBe(0)
    // only the September rent (before checkout) stays receivable
    expect(outstandingInvoices(after.invoices, after.payments, '2026-12-31').map((o) => o.invoice.id)).toEqual([SEP])
    expect(invalidate).toHaveBeenCalledWith('leases', 'invoices', 'payments', 'expenses')
  })

  it("'forfeit' still keeps the DP as revenue with no expense", async () => {
    await seed()
    const before = await data()
    await actions().checkout({
      lease,
      checkoutDate: '2026-09-20',
      invoices: before.invoices,
      payments: before.payments,
      settlement: noSettlement(),
      partialDecisions: { [OCT]: 'forfeit' },
    })
    const after = await data()
    expect(byId(after.invoices, OCT)).toMatchObject({ status: 'paid', total_amount: 500_000, notes: 'Sisa dianggap hangus (checkout)' })
    expect(after.expenses).toEqual([])
    expect(summarizeFinance(after.payments, after.expenses, after.invoices, { start: '2026-09-01', end: '2026-12-31' }).revenue).toBe(500_000)
  })

  it('a refused close comes first: nothing is voided, no expense or payment is left behind', async () => {
    await seed({ deposit: 1_000_000 })
    const before = await data()
    const updates: string[] = []
    const failing: OrgRepo = {
      ...repo,
      update: (async (table: string, id: string, patch: never) => {
        updates.push(`${table}:${id}`)
        if (table === 'invoices' && id === OCT) throw new Error('Total tagihan tidak boleh lebih kecil dari jumlah yang sudah dibayar.')
        return repo.update(table as 'invoices', id, patch)
      }) as OrgRepo['update'],
    }
    state.repo = failing
    await expect(
      actions().checkout({
        lease,
        checkoutDate: '2026-09-20',
        invoices: before.invoices,
        payments: before.payments,
        settlement: { ...noSettlement(), rent: 500_000, refund: 500_000 },
        partialDecisions: { [OCT]: 'refund' },
      }),
    ).rejects.toThrow('Total tagihan')
    expect(updates).toEqual([`invoices:${OCT}`])
    const after = await data()
    expect(after.invoices).toEqual(before.invoices)
    expect(after.expenses).toEqual([])
    expect(after.payments).toHaveLength(before.payments.length)
    expect(after.lease.status).toBe('active')
    // the screen is refreshed after a failure too
    expect(invalidate).toHaveBeenCalledWith('leases', 'invoices', 'payments', 'expenses')
  })

  it('a later invoice issued on another device after the screen loaded: refused before any write', async () => {
    await seed()
    const before = await data()
    await repo.insert('invoices', { ...byId(before.invoices, NOV), id: 'inv-dec', invoice_number: 'INV-202612-0001', period_start: '2026-12-01', period_end: '2026-12-31', due_date: '2026-12-01' } as never)
    const mid = await data()
    await expect(
      actions().checkout({ lease, checkoutDate: '2026-09-20', invoices: before.invoices, payments: before.payments, settlement: noSettlement(), partialDecisions: { [OCT]: 'forfeit' } }),
    ).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect(await data()).toEqual(mid)
    expect(invalidate).toHaveBeenCalledWith('leases', 'invoices', 'payments', 'expenses')
  })

  it('staff without invoices to close still checks out (the fresh read is only a read)', async () => {
    await seed({ deposit: 1_000_000 })
    state.role = 'staff'
    const before = await data()
    await actions().checkout({ lease, checkoutDate: '2026-11-20', invoices: before.invoices, payments: before.payments, settlement: { ...noSettlement(), rent: 1_000_000 }, partialDecisions: {} })
    const after = await data()
    expect(after.lease).toMatchObject({ status: 'ended', checkout_date: '2026-11-20' })
    expect(after.payments.filter((p) => p.method === 'deposit').map((p) => [p.invoice_id, p.amount])).toEqual([[SEP, 1_000_000]])
  })

  it('a checkout on the first day of an unpaid period voids that period (the tenant is gone that night)', async () => {
    await seed()
    const before = await data()
    // checkout 1 Nov: the October bill (to the night of 31 Okt) stays receivable, November is voided
    await actions().checkout({ lease, checkoutDate: '2026-11-01', invoices: before.invoices, payments: before.payments, settlement: noSettlement(), partialDecisions: {} })
    const after = await data()
    expect(byId(after.invoices, NOV).status).toBe('void')
    expect(byId(after.invoices, OCT).status).toBe('partial')
    expect(byId(after.invoices, SEP).status).toBe('unpaid')
    expect(after.lease).toMatchObject({ status: 'ended', checkout_date: '2026-11-01', end_date: '2026-10-31' })
  })

  it('a checkout on the start day keeps end_date = start_date (no night stayed, DB check end_date >= start_date)', async () => {
    await seed()
    const before = await data()
    await actions().checkout({ lease, checkoutDate: '2026-09-01', invoices: before.invoices, payments: before.payments, settlement: noSettlement(), partialDecisions: { [OCT]: 'forfeit' } })
    const after = await data()
    expect(after.lease).toMatchObject({ status: 'ended', checkout_date: '2026-09-01', end_date: '2026-09-01' })
    expect(byId(after.invoices, SEP).status).toBe('void')
  })

  it('staff is refused before any write', async () => {
    await seed()
    state.role = 'staff'
    const before = await data()
    await expect(
      actions().checkout({ lease, checkoutDate: '2026-09-20', invoices: before.invoices, payments: before.payments, settlement: noSettlement(), partialDecisions: { [OCT]: 'refund' } }),
    ).rejects.toThrow('Hanya pemilik/admin')
    expect((await data()).invoices.map((i) => i.status)).toEqual(before.invoices.map((i) => i.status))
  })
})

describe('retrying after the refund expense failed to save', () => {
  async function failFirstExpenseInsert() {
    const before = await data()
    let failed = false
    state.repo = {
      ...repo,
      insert: (async (table: string, row: never) => {
        if (table === 'expenses' && !failed) {
          failed = true
          throw new Error('Tidak dapat terhubung ke server. Periksa koneksi internet.')
        }
        return repo.insert(table as 'expenses', row)
      }) as OrgRepo['insert'],
    }
    await expect(
      actions().cancelLease({ lease, invoices: before.invoices, payments: before.payments, partialDecisions: { [OCT]: 'refund' }, settlement: noSettlement(), dateISO: '2026-09-15' }),
    ).rejects.toThrow('koneksi')
    state.repo = repo
    const mid = await data()
    // the invoice is already closed, nothing was refunded yet, the lease is still active
    expect(byId(mid.invoices, OCT)).toMatchObject({ status: 'paid', total_amount: 500_000 })
    expect(mid.expenses).toEqual([])
    expect(mid.lease.status).toBe('active')
    return before
  }

  it('with the screen data from before the failure: one refund, invoice unchanged', async () => {
    await seed()
    const stale = await failFirstExpenseInsert()
    await actions().cancelLease({ lease, invoices: stale.invoices, payments: stale.payments, partialDecisions: { [OCT]: 'refund' }, settlement: noSettlement(), dateISO: '2026-09-15' })
    const after = await data()
    expect(after.expenses.filter((e) => e.category === 'rent_refund').map((e) => e.amount)).toEqual([500_000])
    expect(byId(after.invoices, OCT)).toMatchObject({ status: 'paid', total_amount: 500_000, discount_amount: 1_000_000, notes: 'DP dikembalikan (sewa dibatalkan)' })
    expect(after.lease.status).toBe('cancelled')
  })

  it('with refreshed data (the invoice already shows as paid): the missing refund is still recorded once', async () => {
    await seed()
    await failFirstExpenseInsert()
    const fresh = await data()
    await actions().cancelLease({ lease, invoices: fresh.invoices, payments: fresh.payments, partialDecisions: {}, settlement: noSettlement(), dateISO: '2026-09-15' })
    await actions().cancelLease({ lease, invoices: fresh.invoices, payments: fresh.payments, partialDecisions: {}, settlement: noSettlement(), dateISO: '2026-09-15' })
    const after = await data()
    expect(after.expenses.filter((e) => e.category === 'rent_refund').map((e) => e.amount)).toEqual([500_000])
    expect(summarizeFinance(after.payments, after.expenses, after.invoices, { start: '2026-09-01', end: '2026-12-31' }).revenue).toBe(0)
  })
})

describe('cancel', () => {
  it('a missing decision is refused before any invoice is voided', async () => {
    await seed()
    const before = await data()
    await expect(
      actions().cancelLease({ lease, invoices: before.invoices, payments: before.payments, partialDecisions: {}, settlement: noSettlement(), dateISO: '2026-09-15' }),
    ).rejects.toThrow('Pilih penyelesaian untuk tagihan INV-202610-0001.')
    expect((await data()).invoices.map((i) => i.status)).toEqual(before.invoices.map((i) => i.status))
  })

  it.each([
    ['recorded', async () => void (await repo.insert('payments', { property_id: 'P1', invoice_id: OCT, lease_id: lease.id, amount: 100_000, paid_at: '2026-09-12', method: 'cash', kind: 'rent', notes: null }))],
    ['deleted', async () => repo.remove('payments', ((await repo.list('payments', { where: { invoice_id: OCT } })) as Payment[])[0].id)],
  ])('a payment %s on another device after the screen loaded: refused before anything is voided or closed', async (_label, otherDevice) => {
    await seed()
    const before = await data()
    await otherDevice()
    const mid = await data()
    await expect(
      actions().cancelLease({ lease, invoices: before.invoices, payments: before.payments, partialDecisions: { [OCT]: 'refund' }, settlement: noSettlement(), dateISO: '2026-09-15' }),
    ).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    const after = await data()
    expect(after).toEqual(mid)
    expect(after.invoices.map((i) => i.status)).toEqual(before.invoices.map((i) => i.status))
    expect(invalidate).toHaveBeenCalledWith('leases', 'invoices', 'payments', 'expenses')
  })

  it('an invoice edited on another device is closed from its fresh row (its notes and extra stay, the total adds up)', async () => {
    await seed()
    const before = await data()
    await repo.update('invoices', OCT, { extra_amount: 50_000, total_amount: 1_550_000, notes: 'Listrik: 50000' })
    await actions().cancelLease({ lease, invoices: before.invoices, payments: before.payments, partialDecisions: { [OCT]: 'refund' }, settlement: noSettlement(), dateISO: '2026-09-15' })
    const oct = byId((await data()).invoices, OCT)
    expect(oct).toMatchObject({ status: 'paid', total_amount: 500_000, extra_amount: 50_000, discount_amount: 1_050_000, notes: 'Listrik: 50000\nDP dikembalikan (sewa dibatalkan)' })
    expect(oct.base_amount + oct.addons_amount + oct.extra_amount - oct.discount_amount).toBe(oct.total_amount)
  })

  it('deposit for rent on a cancel is refused before any write', async () => {
    await seed({ deposit: 1_000_000 })
    const before = await data()
    await expect(
      actions().cancelLease({ lease, invoices: before.invoices, payments: before.payments, partialDecisions: { [OCT]: 'forfeit' }, settlement: { ...noSettlement(), rent: 500_000, refund: 500_000 }, dateISO: '2026-09-15' }),
    ).rejects.toThrow('Jumlah melebihi total sisa tagihan.')
    expect(await data()).toEqual(before)
  })

  it("a DP refunded on a lease that never started: nothing owed, revenue 0", async () => {
    await seed({ start: '2026-10-15', dp: 300_000 })
    const before = await data()
    await actions().cancelLease({ lease, invoices: before.invoices, payments: before.payments, partialDecisions: { [OCT]: 'refund' }, settlement: noSettlement(), dateISO: '2026-10-05' })
    const after = await data()
    expect(byId(after.invoices, SEP).status).toBe('void')
    expect(byId(after.invoices, NOV).status).toBe('void')
    expect(byId(after.invoices, OCT)).toMatchObject({ status: 'paid', total_amount: 300_000 })
    const sum = summarizeFinance(after.payments, after.expenses, after.invoices, { start: '2026-09-01', end: '2026-12-31' })
    expect(sum.revenue).toBe(0)
    expect(sum.outstanding).toBe(0)
    expect(after.lease).toMatchObject({ status: 'cancelled', end_date: '2026-10-15' })
  })
})

describe('Mode Demo behaves like the database', () => {
  it('voiding an invoice with a rent payment is refused (invoices_void_guard)', async () => {
    await seed()
    await expect(repo.update('invoices', OCT, { status: 'void' })).rejects.toThrow(VOID_PAID_INVOICE_MESSAGE)
  })

  it('deleting a payment that is already gone reports it instead of a false success', async () => {
    await seed()
    const [payment] = (await repo.list('payments')) as Payment[]
    await repo.remove('payments', payment.id)
    await expect(actions().deletePayment(payment)).rejects.toThrow(DELETE_DENIED_MESSAGE)
    expect(invalidate).toHaveBeenCalledWith('payments')
  })
})

describe('Ubah pembayaran & harga sewa tagihan (SPEC 7.5)', () => {
  it('correcting a DP to the full amount pays the invoice; the invoice status follows', async () => {
    await seed()
    const before = await data()
    const dp = before.payments.find((p) => p.invoice_id === OCT) as Payment
    const ctx = { invoice: byId(before.invoices, OCT), payments: before.payments, lease: before.lease, expenses: before.expenses }
    await actions().updatePayment(dp, { amount: 1_500_000, paid_at: '2026-09-12', method: 'cash', notes: 'lunas' }, ctx)
    const after = await data()
    expect(after.payments.find((p) => p.id === dp.id)).toMatchObject({ amount: 1_500_000, paid_at: '2026-09-12', method: 'cash', notes: 'lunas', invoice_id: OCT, kind: 'rent' })
    expect(byId(after.invoices, OCT).status).toBe('paid')
    expect(invalidate).toHaveBeenCalledWith('payments', 'invoices')
  })

  it('more than the invoice can take, or a staff member, is refused before any write', async () => {
    await seed()
    const before = await data()
    const dp = before.payments.find((p) => p.invoice_id === OCT) as Payment
    const ctx = { invoice: byId(before.invoices, OCT), payments: before.payments, lease: before.lease, expenses: before.expenses }
    await expect(actions().updatePayment(dp, { amount: 1_600_000, paid_at: dp.paid_at, method: dp.method, notes: dp.notes }, ctx)).rejects.toThrow(
      'Jumlah melebihi sisa tagihan INV-202610-0001 (Rp 1.500.000).',
    )
    state.role = 'staff'
    await expect(actions().updatePayment(dp, { amount: 400_000, paid_at: dp.paid_at, method: dp.method, notes: dp.notes }, ctx)).rejects.toThrow('Hanya pemilik/admin')
    expect((await repo.get('payments', dp.id))?.amount).toBe(500_000)
  })

  it('a wrong rent amount on an invoice is corrected; total and status follow, the lease price stays', async () => {
    await seed()
    const before = await data()
    const oct = byId(before.invoices, OCT)
    // 500.000 paid of 1.500.000; the rent should have been 500.000 -> paid
    await actions().updateInvoice(oct, before.payments, { base_amount: 500_000, extra_amount: 0, discount_amount: 0, notes: null })
    const after = byId((await data()).invoices, OCT)
    expect(after).toMatchObject({ base_amount: 500_000, total_amount: 500_000, status: 'paid' })
    expect((await data()).lease.price_per_period).toBe(1_500_000)
    // never below what is already paid
    await expect(actions().updateInvoice(after, before.payments, { base_amount: 400_000, extra_amount: 0, discount_amount: 0, notes: null })).rejects.toThrow(
      'Total tagihan tidak boleh lebih kecil dari yang sudah dibayar (Rp 500.000).',
    )
  })

  it('an invoice changed on another device since this screen loaded is refused with the usual message, not a DB error', async () => {
    await seed()
    const before = await data()
    const stale = byId(before.invoices, OCT)
    // the other phone corrected the rent to 1.200.000
    await repo.update('invoices', OCT, { base_amount: 1_200_000, total_amount: 1_200_000 })
    await expect(actions().updateInvoice(stale, before.payments, { extra_amount: 50_000, discount_amount: 0, notes: null })).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    await expect(
      actions().recordRentPayment({ invoice: stale, lease: before.lease, payments: before.payments, amount: 100_000, paidAt: '2026-10-05', method: 'cash', notes: null, settleWithDiscount: true }),
    ).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    // nothing written; the screen is told to reload
    expect(byId((await data()).invoices, OCT)).toMatchObject({ base_amount: 1_200_000, extra_amount: 0, discount_amount: 0, total_amount: 1_200_000 })
    expect((await data()).payments.filter((p) => p.invoice_id === OCT)).toHaveLength(1)
    expect(invalidate).toHaveBeenCalledWith('invoices', 'payments')
  })
})

describe('a rent payment is never recorded twice by accident (SPEC 7.33.2)', () => {
  const pay = (over: Record<string, unknown> = {}) => ({
    amount: 500_000,
    paidAt: '2026-10-05',
    method: 'cash' as const,
    notes: null,
    ...over,
  })
  const octPayments = async () => (await repo.list('payments')).filter((p) => p.invoice_id === OCT)

  it('a payment recorded meanwhile (second phone): the stale screen copy is refused and nothing is inserted', async () => {
    await seed()
    const before = await data()
    const stale = byId(before.invoices, OCT)
    // the other phone recorded 300.000 after this screen loaded
    await repo.insert('payments', { property_id: 'P1', invoice_id: OCT, lease_id: lease.id, amount: 300_000, paid_at: '2026-10-04', method: 'cash', kind: 'rent', notes: null })
    await expect(actions().recordRentPayment({ invoice: stale, lease: before.lease, payments: before.payments, ...pay() })).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect(await octPayments()).toHaveLength(2)
    expect(invalidate).toHaveBeenCalledWith('invoices', 'payments')
  })

  it('an invoice that is gone, void or has another total is refused', async () => {
    await seed()
    const before = await data()
    const stale = byId(before.invoices, OCT)
    await repo.update('invoices', OCT, { total_amount: 1_400_000, base_amount: 1_400_000 })
    await expect(actions().recordRentPayment({ invoice: stale, lease: before.lease, payments: before.payments, ...pay() })).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    // void on the other phone: a Nov invoice without payments
    const nov = byId(before.invoices, NOV)
    await repo.update('invoices', NOV, { status: 'void' })
    await expect(actions().recordRentPayment({ invoice: nov, lease: before.lease, payments: before.payments, ...pay() })).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect((await repo.list('payments')).filter((p) => p.invoice_id === NOV)).toHaveLength(0)
    expect(await octPayments()).toHaveLength(1)
    // gone: the row no longer exists (test data in LocalRepo); a refusal, not a TypeError
    await repo.remove('invoices', NOV)
    await expect(actions().recordRentPayment({ invoice: nov, lease: before.lease, payments: before.payments, ...pay() })).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect((await repo.list('payments')).filter((p) => p.invoice_id === NOV)).toHaveLength(0)
  })

  it('a second call with the same stale screen copy after a success is refused: the money is recorded once', async () => {
    await seed()
    const before = await data()
    const stale = byId(before.invoices, OCT)
    const input = { invoice: stale, lease: before.lease, payments: before.payments, ...pay({ amount: 1_000_000 }) }
    const result = await actions().recordRentPayment(input)
    expect(result).toMatchObject({ remaining: 0, excessRecorded: 0 })
    await expect(actions().recordRentPayment(input)).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect(await octPayments()).toHaveLength(2)
    expect(byId((await data()).invoices, OCT).status).toBe('paid')
  })

  it('a failing status sync after the insert still resolves: one payment, tables invalidated', async () => {
    await seed()
    const before = await data()
    const stale = byId(before.invoices, OCT)
    state.repo = { ...repo, update: async () => { throw new Error('Tidak dapat terhubung ke server.') } } as OrgRepo
    const result = await actions().recordRentPayment({ invoice: stale, lease: before.lease, payments: before.payments, ...pay({ amount: 1_000_000 }) })
    expect(result).toMatchObject({ remaining: 0, excessRecorded: 0 })
    expect(await octPayments()).toHaveLength(2)
    expect(invalidate).toHaveBeenCalledWith('payments', 'invoices')
  })

  it('excess as other still works: rent 1.000.000 and 100.000 other, once', async () => {
    await seed()
    const before = await data()
    const result = await actions().recordRentPayment({
      invoice: byId(before.invoices, OCT),
      lease: before.lease,
      payments: before.payments,
      ...pay({ amount: 1_100_000, excessAsOther: true }),
    })
    expect(result).toMatchObject({ remaining: 0, excessRecorded: 100_000 })
    const after = await data()
    expect(after.payments.filter((p) => p.kind === 'other').map((p) => p.amount)).toEqual([100_000])
    expect(after.payments.filter((p) => p.invoice_id === OCT).map((p) => p.amount).sort((a, b) => a - b)).toEqual([500_000, 1_000_000])
  })

  it('a failing excess insert after the rent row does not report failure: success with a warning, rent once', async () => {
    await seed()
    const before = await data()
    const real = repo.insert.bind(repo)
    state.repo = {
      ...repo,
      get: repo.get.bind(repo),
      list: repo.list.bind(repo),
      update: repo.update.bind(repo),
      insert: async (table: string, row: { kind?: string }) => {
        if (row.kind === 'other') throw new Error('Tidak dapat terhubung ke server.')
        return real(table as never, row as never)
      },
    } as unknown as OrgRepo
    const result = await actions().recordRentPayment({
      invoice: byId(before.invoices, OCT),
      lease: before.lease,
      payments: before.payments,
      ...pay({ amount: 1_100_000, excessAsOther: true }),
    })
    expect(result).toMatchObject({ remaining: 0, excessRecorded: 0 })
    expect(result.excessWarning).toContain('Periksa dulu di Pemasukan Lain')
    expect(result.excessWarning).toContain('Rp 100.000')
    expect((await octPayments()).map((p) => p.amount).sort((a, b) => a - b)).toEqual([500_000, 1_000_000])
    expect(invalidate).toHaveBeenCalledWith('payments', 'invoices')
  })

  it('potong jaminan with the deposit already used on another phone is refused; nothing is written', async () => {
    await seed({ deposit: 600_000 })
    const before = await data()
    const stale = byId(before.invoices, NOV)
    // the other phone used 500.000 of the 600.000 held on the September invoice
    await repo.insert('payments', { property_id: 'P1', invoice_id: SEP, lease_id: lease.id, amount: 500_000, paid_at: '2026-10-01', method: 'deposit', kind: 'rent', notes: null })
    await expect(
      actions().recordRentPayment({ invoice: stale, lease: before.lease, payments: before.payments, ...pay({ amount: 400_000, method: 'deposit' }) }),
    ).rejects.toThrow('Jaminan yang dipegang hanya Rp 100.000.')
    expect((await repo.list('payments')).filter((p) => p.invoice_id === NOV)).toHaveLength(0)
    // within what is still held it goes through
    await actions().recordRentPayment({ invoice: stale, lease: before.lease, payments: before.payments, ...pay({ amount: 100_000, method: 'deposit' }) })
    expect((await repo.list('payments')).filter((p) => p.invoice_id === NOV).map((p) => p.amount)).toEqual([100_000])
  })

  it('potong jaminan with settle-as-discount: the deposit refusal comes before the discount is written', async () => {
    await seed({ deposit: 100_000 })
    const before = await data()
    const oct = byId(before.invoices, OCT)
    await expect(
      actions().recordRentPayment({ invoice: oct, lease: before.lease, payments: before.payments, ...pay({ amount: 400_000, method: 'deposit', settleWithDiscount: true }) }),
    ).rejects.toThrow('Jaminan yang dipegang hanya Rp 100.000.')
    expect(byId((await data()).invoices, OCT)).toMatchObject({ discount_amount: 0, total_amount: 1_500_000 })
  })
})

describe('"Boleh koreksi harga & tanggal": a flagged staff member', () => {
  async function asCorrector(opts: Parameters<typeof seed>[0] = {}) {
    await seed(opts)
    state.role = 'staff'
    state.canCorrect = true
    return data()
  }

  it('gets the update rights and the lease terms, not the removals', async () => {
    await asCorrector()
    expect(actions()).toMatchObject({ isAdmin: false, canUpdateInvoices: true, canUpdatePayments: true, canEditLeaseTerms: true, canEditInvoices: false })
    state.canCorrect = false
    expect(actions()).toMatchObject({ isAdmin: false, canUpdateInvoices: false, canUpdatePayments: false, canEditLeaseTerms: false, canEditInvoices: false })
  })

  it('corrects an invoice amount and a payment', async () => {
    const before = await asCorrector()
    await actions().updateInvoice(byId(before.invoices, SEP), before.payments, { base_amount: 1_400_000, extra_amount: 0, discount_amount: 0, notes: null })
    expect(byId((await data()).invoices, SEP)).toMatchObject({ base_amount: 1_400_000, total_amount: 1_400_000 })
    const dp = before.payments.find((p) => p.invoice_id === OCT) as Payment
    const ctx = { invoice: byId(before.invoices, OCT), payments: before.payments, lease: before.lease, expenses: before.expenses }
    await actions().updatePayment(dp, { amount: 400_000, paid_at: '2026-09-11', method: 'cash', notes: 'salah ketik' }, ctx)
    expect(await repo.get('payments', dp.id)).toMatchObject({ amount: 400_000, paid_at: '2026-09-11', method: 'cash', notes: 'salah ketik' })
  })

  it('moves the start date and sets the price of the lease', async () => {
    const before = await asCorrector()
    await actions().redateLease({ lease: before.lease, invoices: before.invoices, newStart: '2026-08-18' })
    const moved = (await data()).lease
    expect(moved.start_date).toBe('2026-08-18')
    await actions().issueInvoice({ lease: moved, addons: [], quantity: 1, pricePerPeriod: 1_600_000, makePermanent: true, notes: null, existingInvoices: (await data()).invoices, orgInvoices: (await data()).invoices })
    expect((await data()).lease.price_per_period).toBe(1_600_000)
  })

  it('may not void or delete an invoice, delete a payment, cancel the lease or mark a proof as checked', async () => {
    const before = await asCorrector()
    const nov = byId(before.invoices, NOV)
    const dp = before.payments[0]
    await expect(actions().voidInvoice(nov, before.lease, before.invoices, before.payments)).rejects.toThrow('Hanya pemilik/admin')
    await expect(actions().deleteInvoice(nov, before.lease, before.invoices, before.payments)).rejects.toThrow('Hanya pemilik/admin')
    await expect(actions().deletePayment(dp)).rejects.toThrow('Hanya pemilik/admin')
    await expect(actions().markProofChecked({ ...dp, proof_path: 'x.jpg' }, before.payments)).rejects.toThrow('Hanya pemilik/admin')
    await expect(
      actions().cancelLease({ lease: before.lease, invoices: before.invoices, payments: before.payments, partialDecisions: { [OCT]: 'refund' }, settlement: noSettlement(), dateISO: '2026-09-15' }),
    ).rejects.toThrow('Hanya pemilik/admin')
    // a check-out that would have to void later invoices still needs an owner/admin
    await expect(
      actions().checkout({ lease: before.lease, checkoutDate: '2026-09-20', invoices: before.invoices, payments: before.payments, settlement: noSettlement(), partialDecisions: { [OCT]: 'refund' } }),
    ).rejects.toThrow('Hanya pemilik/admin')
    expect(await data()).toEqual(before)
  })

  it('may not write a debt or money out of the count: total 0, a day ahead, "Lainnya"', async () => {
    const before = await asCorrector()
    const sep = byId(before.invoices, SEP)
    await expect(actions().updateInvoice(sep, before.payments, { extra_amount: 0, discount_amount: 1_500_000, notes: null })).rejects.toThrow(INVOICE_ZERO_MESSAGE)
    const dp = before.payments.find((p) => p.invoice_id === OCT) as Payment
    const ctx = { invoice: byId(before.invoices, OCT), payments: before.payments, lease: before.lease, expenses: before.expenses }
    const same = { amount: dp.amount, paid_at: dp.paid_at, method: dp.method, notes: dp.notes }
    await expect(actions().updatePayment(dp, { ...same, paid_at: '2099-01-01' }, ctx)).rejects.toThrow(PAYMENT_DATE_FUTURE_MESSAGE)
    await expect(actions().updatePayment(dp, { ...same, method: 'other' }, ctx)).rejects.toThrow(PAYMENT_METHOD_OTHER_MESSAGE)
    expect(await data()).toEqual(before)
    state.role = 'owner'
    await actions().updateInvoice(sep, before.payments, { extra_amount: 0, discount_amount: 1_500_000, notes: null })
    await actions().updatePayment(dp, { ...same, paid_at: '2099-01-01', method: 'other' }, ctx)
    expect(byId((await data()).invoices, SEP).total_amount).toBe(0)
  })

  it('may not change a payment once the tenant was checked out on another phone; the owner may', async () => {
    const before = await asCorrector()
    const dp = before.payments.find((p) => p.invoice_id === OCT) as Payment
    // the screen still shows the stay as running
    const ctx = { invoice: byId(before.invoices, OCT), payments: before.payments, lease: before.lease, expenses: before.expenses }
    const edit = { amount: dp.amount, paid_at: dp.paid_at, method: dp.method, notes: 'salah ketik' }
    await repo.update('leases', before.lease.id, { status: 'ended', checkout_date: '2026-09-20' })
    await expect(actions().updatePayment(dp, edit, ctx)).rejects.toThrow(PAYMENT_STAY_OVER_MESSAGE)
    expect((await data()).payments).toEqual(before.payments)
    state.role = 'owner'
    await actions().updatePayment(dp, edit, ctx)
    expect((await data()).payments.find((p) => p.id === dp.id)?.notes).toBe('salah ketik')
  })

  it('cancels a check-in of the last 7 days, not an old tenancy', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-09-09T10:00:00+07:00'))
      const before = await asCorrector({ start: '2026-09-01' })
      await expect(actions().cancelMistakenCheckin(before.lease)).rejects.toThrow(CANCEL_CHECKIN_TOO_OLD_MESSAGE)
      expect(await data()).toEqual(before)
      vi.setSystemTime(new Date('2026-09-08T10:00:00+07:00'))
      const fresh = await asCorrector({ start: '2026-09-01' })
      await expect(actions().cancelMistakenCheckin(fresh.lease)).resolves.toMatchObject({ payments_kept: 1, amount_kept: 500_000, invoices_voided: 2 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancelling a mistaken check-in puts the waitlist entry it came from back on the list (SPEC 7.38)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-09-02T10:00:00+07:00'))
      const before = await asCorrector({ start: '2026-09-01' })
      const entry = { property_id: 'P1', room_id: null, phone: null, notes: null, period_type: 'monthly' as const, quantity: 1, wanted_from: null }
      const mine = await repo.insert('waitlist', { ...entry, name: 'Tamu Antre', status: 'booked', lease_id: before.lease.id } as never)
      const other = await repo.insert('waitlist', { ...entry, name: 'Tamu Lain', status: 'booked', lease_id: 'sewa-lain' } as never)
      await expect(actions().cancelMistakenCheckin(before.lease)).resolves.toMatchObject({ reopened: ['Tamu Antre'] })
      expect(await repo.get('waitlist', mine.id)).toMatchObject({ status: 'waiting', lease_id: null })
      expect(await repo.get('waitlist', other.id)).toMatchObject({ status: 'booked', lease_id: 'sewa-lain' })
      expect(invalidate).toHaveBeenCalledWith('waitlist')
    } finally {
      vi.useRealTimers()
    }
  })

  describe('the answer to "Batalkan check-in" is lost on a weak signal', () => {
    const LOST = 'Tidak dapat terhubung ke server. Periksa koneksi internet.'
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-09-02T10:00:00+07:00'))
    })
    afterEach(() => vi.useRealTimers())

    async function booked() {
      const before = await asCorrector({ start: '2026-09-01' })
      const entry = await repo.insert('waitlist', { property_id: null, room_id: null, phone: null, notes: null, period_type: 'monthly', quantity: 1, wanted_from: null, name: 'Tamu Antre', status: 'booked', lease_id: before.lease.id } as never)
      return { before, entry }
    }
    /** `arrives`: the database cancels and only the answer is lost; `deaf`: reading the stay afterwards fails too */
    function drop({ arrives = true, deaf = false } = {}) {
      const real = repo
      state.repo = {
        ...real,
        cancelMistakenCheckin: async (id, start) => {
          if (arrives) await real.cancelMistakenCheckin(id, start)
          throw new Error(LOST)
        },
        get: (async (table: 'leases', id: string) => {
          if (deaf) throw new Error(LOST)
          return real.get(table, id)
        }) as OrgRepo['get'],
      }
    }

    it('the stay is looked up: cancelled, so the money is said and the entry waits again', async () => {
      const { before, entry } = await booked()
      drop()
      await expect(actions().cancelMistakenCheckin(before.lease)).resolves.toMatchObject({ amount_kept: 500_000, reopened: ['Tamu Antre'] })
      expect(await repo.get('waitlist', entry.id)).toMatchObject({ status: 'waiting', lease_id: null })
    })

    it('nothing can be read either: "mungkin sudah dibatalkan", and the second tap finishes it', async () => {
      const { before, entry } = await booked()
      drop({ deaf: true })
      const first = await actions().cancelMistakenCheckin(before.lease).catch((e: unknown) => e)
      expect(first).toBeInstanceOf(CancelUnsureError)
      expect((first as Error).message).toContain('Mungkin sudah dibatalkan')
      // signal again: the database refuses a second cancel, and the stay shows what the first one did
      state.repo = repo
      await expect(actions().cancelMistakenCheckin(before.lease)).resolves.toMatchObject({ amount_kept: 500_000, reopened: ['Tamu Antre'] })
      expect(await repo.get('waitlist', entry.id)).toMatchObject({ status: 'waiting', lease_id: null })
    })

    it('it never arrived: the entry stays booked, and it is not called done', async () => {
      const { before, entry } = await booked()
      drop({ arrives: false })
      await expect(actions().cancelMistakenCheckin(before.lease)).rejects.toThrow('Mungkin sudah dibatalkan')
      expect(await repo.get('waitlist', entry.id)).toMatchObject({ status: 'booked' })
      expect((await repo.get('leases', before.lease.id))!.status).toBe('active')
    })

    it('a stay the owner cancelled meanwhile is still refused', async () => {
      const { before } = await booked()
      await repo.update('leases', before.lease.id, { status: 'cancelled' })
      await expect(actions().cancelMistakenCheckin(before.lease)).rejects.toThrow('sudah dibatalkan')
    })
  })

  it('"Hanya input" cannot write off a rest with "Anggap lunas"', async () => {
    const before = await asCorrector()
    state.inputOnly = true
    const input = { invoice: byId(before.invoices, SEP), lease: before.lease, payments: before.payments, amount: 1_400_000, method: 'cash' as const, paidAt: '2026-09-05', notes: null, settleWithDiscount: true }
    await expect(actions().recordRentPayment(input)).rejects.toThrow(SETTLE_DISCOUNT_MESSAGE)
    expect(await data()).toEqual(before)
    state.inputOnly = false
    await expect(actions().recordRentPayment(input)).resolves.toMatchObject({ remaining: 0 })
  })

  it('"Hanya input" cannot extend a stay for nothing or with a discount; other staff can', async () => {
    const before = await asCorrector()
    state.inputOnly = true
    const input = { lease: before.lease, addons: [], quantity: 1, notes: null, existingInvoices: before.invoices, orgInvoices: before.invoices }
    await expect(actions().issueInvoice({ ...input, discountAmount: 1_500_000 })).rejects.toThrow(DISCOUNT_STAFF_MESSAGE)
    await expect(actions().issueInvoice({ ...input, discountAmount: 50_000 })).rejects.toThrow(DISCOUNT_STAFF_MESSAGE)
    await expect(actions().issueInvoice({ ...input, periodEnd: '2026-12-14', baseAmount: 0 })).rejects.toThrow(INVOICE_ZERO_MESSAGE)
    expect(await data()).toEqual(before)
    await expect(actions().issueInvoice(input)).resolves.toMatchObject({ total_amount: 1_500_000 })
    await asCorrector()
    await expect(actions().issueInvoice({ ...input, discountAmount: 1_500_000, lease: (await data()).lease })).resolves.toMatchObject({ total_amount: 0 })
  })

  it('"Hanya input" cannot record more than the bill as other income (an extra zero)', async () => {
    const before = await asCorrector()
    state.inputOnly = true
    const input = { invoice: byId(before.invoices, SEP), lease: before.lease, payments: before.payments, amount: 15_000_000, method: 'cash' as const, paidAt: '2026-09-05', notes: null, excessAsOther: true }
    await expect(actions().recordRentPayment(input)).rejects.toThrow(EXCESS_STAFF_MESSAGE)
    expect(await data()).toEqual(before)
    state.inputOnly = false
    await expect(actions().recordRentPayment(input)).resolves.toMatchObject({ excessRecorded: 13_500_000 })
  })

  it('without the flag, a staff member is refused each correction as before', async () => {
    const before = await asCorrector()
    state.canCorrect = false
    await expect(actions().updateInvoice(byId(before.invoices, SEP), before.payments, { extra_amount: 10_000, discount_amount: 0, notes: null })).rejects.toThrow('Hanya pemilik/admin')
    const dp = before.payments[0]
    const ctx = { invoice: byId(before.invoices, OCT), payments: before.payments, lease: before.lease, expenses: before.expenses }
    await expect(actions().updatePayment(dp, { amount: 400_000, paid_at: dp.paid_at, method: dp.method, notes: dp.notes }, ctx)).rejects.toThrow('Hanya pemilik/admin')
    await expect(actions().redateLease({ lease: before.lease, invoices: before.invoices, newStart: '2026-08-18' })).rejects.toThrow('Hanya pemilik/admin')
    expect(await data()).toEqual(before)
  })
})

describe("correctLease ('Koreksi harga / tanggal', SPEC 7.37)", () => {
  /** every write, in order; `fail` makes the first write of that name throw */
  function recordWrites(fail?: string): string[] {
    const writes: string[] = []
    const real = repo
    const step = (name: string) => {
      writes.push(name)
      if (name === fail) throw new Error('Sambungan terputus.')
    }
    state.repo = {
      ...real,
      update: (async (table: 'leases', id: string, patch: Record<string, unknown>) => {
        step(table === 'leases' && 'notes' in patch ? 'note' : table)
        return real.update(table, id, patch)
      }) as OrgRepo['update'],
      redateLease: async (input) => {
        step('redate')
        return real.redateLease(input)
      },
      reviseCheckout: async (id, from, to) => {
        step('checkout')
        return real.reviseCheckout(id, from, to)
      },
    }
    return writes
  }

  /** the latest invoice (NOV) with one payment of the full 1.500.000 */
  async function stay(patch: Partial<Lease> = {}) {
    await seed()
    await repo.insert('payments', { property_id: 'P1', invoice_id: NOV, lease_id: lease.id, amount: 1_500_000, paid_at: '2026-11-01', method: 'cash', kind: 'rent', notes: null })
    if (Object.keys(patch).length) await repo.update('leases', lease.id, patch)
    const d = await data()
    return correctionBase(d.lease, d.invoices, d.payments)
  }

  const correct = (base: ReturnType<typeof correctionBase>, patch: Partial<CorrectionForm>, today = '2026-11-05') =>
    actions().correctLease({ base, form: { ...initialCorrection(base), ...patch }, standardRate: 1_500_000, skipped: [], today })

  // SPEC 7.37.3: room turnover on one day is ordinary. The stay as it ends up overlaps nobody; only the moved-but-not-yet-shortened one would.
  it('a check-in moved a day later, the check-out typed back, saves beside the next guest of that day', async () => {
    const base = await stay()
    state.role = 'staff'
    state.canCorrect = true
    const next = { property_id: 'P1', room_id: 'R1', tenant_id: 'T2', period_type: 'monthly' as const, price_per_period: 1_500_000, deposit_amount: 0, start_date: '2026-12-01', end_date: '2026-12-31', status: 'active' as const, checkout_date: null, notes: null }
    await repo.insert('leases', next)
    // with the check-out left to move along, the stay would run into that guest: still refused
    await expect(correct(base, { startDate: '2026-09-02' })).rejects.toThrow('Bentrok dengan sewa')
    await expect(correct(base, { startDate: '2026-09-02', checkoutDate: '2026-12-02' })).rejects.toThrow(/Bentrok|sudah terisi/)
    const writes = recordWrites()
    await correct(base, { startDate: '2026-09-02', checkoutDate: '2026-12-01' })
    expect(writes[0]).toBe('redate')
    const after = await data()
    expect(after.lease).toMatchObject({ start_date: '2026-09-02', end_date: '2026-11-30' })
    expect(byId(after.invoices, NOV)).toMatchObject({ period_start: '2026-11-02', period_end: '2026-11-30', total_amount: 1_500_000 })
  })

  it('saves in order: check-in, price and deposit, invoice, payment, then one note line', async () => {
    const base = await stay()
    state.role = 'staff'
    state.canCorrect = true
    const writes = recordWrites()
    await correct(base, { startDate: '2026-09-02', total: 1_600_000, received: 1_600_000, deposit: 200_000, reason: 'salah ketik' })
    // the second 'invoices' is the status of the paid invoice (Mode Demo writes it; online a trigger does)
    expect(writes).toEqual(['redate', 'leases', 'invoices', 'payments', 'invoices', 'note'])
    const after = await data()
    expect(byId(after.invoices, NOV)).toMatchObject({ period_start: '2026-11-02', total_amount: 1_600_000, base_amount: 1_600_000 })
    // earlier invoices are never re-priced
    expect(byId(after.invoices, SEP).total_amount).toBe(1_500_000)
    expect(after.payments.find((p) => p.invoice_id === NOV)?.amount).toBe(1_600_000)
    expect(after.lease).toMatchObject({ start_date: '2026-09-02', price_per_period: 1_600_000, deposit_amount: 200_000 })
    expect(after.lease.notes).toContain('Koreksi 5 Nov 2026: tanggal masuk 1 Sep 2026 → 2 Sep 2026')
    expect(after.lease.notes).toContain('; alasan: salah ketik')
    expect(invalidate).toHaveBeenCalledWith('leases', 'invoices', 'payments')
  })

  it('an ended lease: the check-out day goes last, through reviseCheckout', async () => {
    const base = await stay({ status: 'ended', checkout_date: '2026-12-01' })
    const writes = recordWrites()
    await correct(base, { total: 1_450_000, received: 1_450_000, checkoutDate: '2026-11-29' }, '2026-12-05')
    // the first 'invoices' is the status of the part-paid bill
    expect(writes).toEqual(['payments', 'invoices', 'invoices', 'checkout', 'note'])
    const after = await data()
    // 1 Nov - 29 Nov is no whole month: the bill follows the day he left, the price per month stays
    expect(after.lease).toMatchObject({ checkout_date: '2026-11-29', end_date: '2026-11-28', price_per_period: 1_500_000 })
    expect(byId(after.invoices, NOV)).toMatchObject({ period_end: '2026-11-28', quantity: 1, total_amount: 1_450_000 })
  })

  it('an active stay: the end of the lease moves after the period of its bill', async () => {
    const base = await stay()
    const writes = recordWrites()
    await correct(base, { total: 3_000_000, checkoutDate: '2027-01-01' })
    expect(writes).toEqual(['invoices', 'leases', 'note'])
    expect((await data()).lease).toMatchObject({ end_date: '2026-12-31', price_per_period: 1_500_000 })
  })

  it('the one deposit payment is corrected with the agreed deposit', async () => {
    const base0 = await stay()
    await repo.insert('payments', { property_id: 'P1', invoice_id: null, lease_id: lease.id, amount: 200_000, paid_at: '2026-09-01', method: 'cash', kind: 'deposit', notes: null })
    const d = await data()
    const base = correctionBase(base0.lease, d.invoices, d.payments)
    const writes = recordWrites()
    await correct(base, { deposit: 500_000, depositReceived: 500_000 })
    expect(writes).toEqual(['leases', 'payments', 'note'])
    const after = await data()
    expect(after.lease).toMatchObject({ deposit_amount: 500_000 })
    expect(after.payments.find((p) => p.kind === 'deposit')?.amount).toBe(500_000)
    // money given back since: refused before anything is written
    await repo.insert('expenses', { property_id: 'P1', lease_id: lease.id, category: 'deposit_refund', amount: 400_000, expense_date: '2026-11-04', description: 'x', vendor: null, receipt_path: null })
    writes.length = 0
    const again = correctionBase(after.lease, after.invoices, after.payments)
    await expect(correct(again, { depositReceived: 300_000 })).rejects.toThrow('lebih besar dari jumlah ini')
    expect(writes).toEqual([])
  })

  it('lowering total and payment together writes the payment first', async () => {
    const base = await stay()
    const writes = recordWrites()
    await correct(base, { total: 1_400_000, received: 1_400_000 })
    expect(writes.slice(0, 3)).toEqual(['leases', 'payments', 'invoices'])
    expect(byId((await data()).invoices, NOV)).toMatchObject({ total_amount: 1_400_000, status: 'paid' })
  })

  it('a failure after an earlier step says what was saved and what was not', async () => {
    const base = await stay()
    recordWrites('payments')
    const error = await correct(base, { total: 1_600_000, received: 1_600_000 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CorrectionPartialError)
    expect((error as CorrectionPartialError).saved).toEqual(['harga sewa', 'total sewa'])
    expect((error as CorrectionPartialError).unsaved).toEqual(['uang sewa diterima'])
    expect((error as Error).message).toContain('BELUM tersimpan: uang sewa diterima. Sebab: Sambungan terputus.')
    const after = await data()
    expect(byId(after.invoices, NOV).total_amount).toBe(1_600_000)
    expect(after.lease).toMatchObject({ price_per_period: 1_600_000, notes: null })
    expect(invalidate).toHaveBeenCalledWith('leases', 'invoices', 'payments')
  })

  it.each(['leases', 'invoices', 'payments'])('a failure at %s: the same correction again saves all of it', async (step) => {
    const wanted = { total: 1_600_000, received: 1_600_000, checkoutDate: '2026-12-01', deposit: 300_000 }
    const base = await stay()
    recordWrites(step)
    await expect(correct(base, wanted)).rejects.toThrow('Sambungan terputus')
    state.repo = repo
    const d = await data()
    await correct(correctionBase(d.lease, d.invoices, d.payments), wanted)
    const after = await data()
    expect(after.lease).toMatchObject({ price_per_period: 1_600_000, deposit_amount: 300_000 })
    expect(byId(after.invoices, NOV)).toMatchObject({ total_amount: 1_600_000, base_amount: 1_600_000, status: 'paid' })
    expect(after.payments.find((p) => p.invoice_id === NOV)?.amount).toBe(1_600_000)
  })

  // SPEC 7.37.3, worked by hand: 17-20 Okt, 3 nights x (150.000 + extra bed 50.000) = 600.000, the next guest comes on 20 Okt.
  // Corrected to 18-20 Okt, total and received 500.000: 2 nights, extra bed 100.000, so 400.000 / 2 = 200.000 a night.
  describe('whichever write fails or loses its answer, the same correction again ends as a clean save', () => {
    const wanted = { startDate: '2026-10-18', checkoutDate: '2026-10-20', total: 500_000, received: 500_000 }
    async function daily() {
      await seed()
      const l = await repo.insert('leases', { property_id: 'P1', room_id: 'R9', tenant_id: 'T1', period_type: 'daily', price_per_period: 150_000, deposit_amount: 0, start_date: '2026-10-17', end_date: '2026-10-19', status: 'active', checkout_date: null, notes: null })
      await repo.insert('leases', { property_id: 'P1', room_id: 'R9', tenant_id: 'T2', period_type: 'daily', price_per_period: 150_000, deposit_amount: 0, start_date: '2026-10-20', end_date: '2026-10-21', status: 'active', checkout_date: null, notes: null })
      await repo.insert('lease_addons', { lease_id: l.id, name: 'Kasur tambahan', amount: 50_000, billing: 'per_period' })
      const inv = await repo.insert('invoices', { property_id: 'P1', lease_id: l.id, invoice_number: 'INV-202610-0091', invoice_type: 'rent', period_type: 'daily', period_start: '2026-10-17', period_end: '2026-10-19', quantity: 3, base_amount: 450_000, addons_amount: 150_000, extra_amount: 0, discount_amount: 0, total_amount: 600_000, due_date: '2026-10-17', status: 'paid', notes: null })
      await repo.insert('payments', { property_id: 'P1', invoice_id: inv.id, lease_id: l.id, amount: 600_000, paid_at: '2026-10-17', method: 'cash', kind: 'rent', notes: null })
      return l.id
    }
    async function baseOf(id: string) {
      const where = { lease_id: id }
      return correctionBase((await repo.get('leases', id))!, await repo.list('invoices', { where }), await repo.list('payments', { where }), [], await repo.list('lease_addons', { where }))
    }
    async function stored(id: string) {
      const b = await baseOf(id)
      const { price_per_period, start_date, end_date } = b.lease
      const { period_start, period_end, quantity, base_amount, addons_amount, total_amount, status } = b.invoice!
      return { price_per_period, start_date, end_date, period_start, period_end, quantity, base_amount, addons_amount, total_amount, status, received: b.payments.map((p) => p.amount) }
    }
    /** the n-th write fails; `lost`: it is stored, only its answer is not received */
    function breakAt(n: number, lost: boolean) {
      let count = 0
      const real = repo
      const wrap = async <T,>(run: () => Promise<T>): Promise<T> => {
        count += 1
        if (count !== n) return run()
        if (lost) await run()
        throw new TypeError('Failed to fetch')
      }
      state.repo = {
        ...real,
        update: ((table: 'leases', id: string, patch: object) => wrap(() => real.update(table, id, patch))) as OrgRepo['update'],
        redateLease: (input) => wrap(() => real.redateLease(input)),
      }
    }
    const CLEAN = { price_per_period: 200_000, start_date: '2026-10-18', end_date: '2026-10-19', period_start: '2026-10-18', period_end: '2026-10-19', quantity: 2, base_amount: 400_000, addons_amount: 100_000, total_amount: 500_000, status: 'paid', received: [500_000] }

    it('a clean save', async () => {
      const id = await daily()
      await correct(await baseOf(id), wanted, '2026-10-19')
      expect(await stored(id)).toEqual(CLEAN)
    })

    it.each([1, 2, 3, 4, 5, 6].flatMap((n) => [[n, false] as const, [n, true] as const]))('write %i, answer lost: %s', async (n, lost) => {
      const id = await daily()
      breakAt(n, lost)
      await correct(await baseOf(id), wanted, '2026-10-19').catch(() => undefined)
      state.repo = repo
      await correct(await baseOf(id), wanted, '2026-10-19').catch((e: Error) => expect(e.message).toBe(CORRECTION_NOTHING_MESSAGE))
      expect(await stored(id)).toEqual(CLEAN)
    })

    it('an add-on changed on another phone since the sheet opened: refused before anything is written', async () => {
      const id = await daily()
      const base = await baseOf(id)
      await repo.insert('lease_addons', { lease_id: id, name: 'Sarapan', amount: 20_000, billing: 'per_period' })
      const before = await stored(id)
      await expect(correct(base, wanted, '2026-10-19')).rejects.toThrow('baru saja diubah')
      expect(await stored(id)).toEqual(before)
    })
  })

  it('a failure at the first step is the plain error; a failed note is a warning', async () => {
    let base = await stay()
    recordWrites('leases')
    await expect(correct(base, { total: 1_600_000 })).rejects.toThrow(/^Sambungan terputus\.$/)

    base = await stay()
    recordWrites('note')
    const result = await correct(base, { deposit: 300_000 })
    expect(result.noteWarning).toContain('catatan koreksinya gagal ditulis')
    expect((await data()).lease.deposit_amount).toBe(300_000)
  })

  /** the server stores the first write of `table`, and the answer is lost on the way back */
  function loseAnswer(table: 'leases' | 'invoices') {
    const real = repo
    let lost = false
    state.repo = {
      ...real,
      update: (async (name: 'leases', id: string, patch: Record<string, unknown>) => {
        const row = await real.update(name, id, patch)
        if (name === table && !lost) {
          lost = true
          throw new Error('Tidak dapat terhubung ke server. Periksa koneksi internet.')
        }
        return row
      }) as OrgRepo['update'],
    }
  }

  it('the answer to the first step is lost: "mungkin sudah tersimpan", never "belum", and no second save from the sheet', async () => {
    const base = await stay()
    loseAnswer('leases')
    const error = await correct(base, { total: 1_600_000 }).catch((e: unknown) => e)
    // CorrectionPartialError: the sheet then shows the text as it is and turns saving off
    expect(error).toBeInstanceOf(CorrectionPartialError)
    expect((error as Error).message).toContain('Mungkin sudah tersimpan')
    expect((error as Error).message).toContain('periksa')
    expect((error as Error).message).not.toMatch(/Belum tersimpan/i)
    expect((await data()).lease.price_per_period).toBe(1_600_000)
  })

  it('the answer to a later step is lost: that step may be stored, only the ones after it are not', async () => {
    const base = await stay()
    loseAnswer('invoices')
    const error = await correct(base, { total: 1_600_000, received: 1_600_000 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CorrectionPartialError)
    expect((error as Error).message).toContain('Sudah tersimpan: harga sewa.')
    expect((error as Error).message).toContain('Mungkin sudah tersimpan juga: total sewa.')
    expect((error as Error).message).toContain('BELUM tersimpan: uang sewa diterima.')
  })

  it('refused before any write: no flag, a stale screen, or nothing changed', async () => {
    const base = await stay()
    const writes = recordWrites()
    state.role = 'staff'
    state.canCorrect = false
    await expect(correct(base, { total: 1_600_000 })).rejects.toThrow('izin koreksi')
    state.canCorrect = true
    await expect(correct(base, {})).rejects.toThrow('Belum ada yang diubah.')
    await expect(correct({ ...base, lease: { ...base.lease, deposit_amount: 5 } }, { total: 1_600_000 })).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect(writes).toEqual([])
  })
})

describe('a stay that ended or was cancelled on another phone', () => {
  it.each(['ended', 'cancelled'] as const)('%s: a screen that still shows it running cannot extend it', async (status) => {
    await seed()
    const before = await data()
    await repo.update('leases', lease.id, { status, checkout_date: status === 'ended' ? '2026-11-20' : null })
    const stored = await data()
    for (const role of ['owner', 'staff'] as const) {
      state.role = role
      const extend = actions().issueInvoice({ lease: before.lease, addons: [], quantity: 1, notes: null, existingInvoices: before.invoices, orgInvoices: before.invoices })
      await expect(extend).rejects.toThrow(LEASE_NOT_ACTIVE_MESSAGE)
    }
    expect(await data()).toEqual(stored)
  })

  it('cancelled: no payment is taken for it', async () => {
    await seed()
    const before = await data()
    await repo.update('leases', lease.id, { status: 'cancelled' })
    const stored = await data()
    const pay = actions().recordRentPayment({ invoice: byId(before.invoices, OCT), lease: before.lease, payments: before.payments, amount: 1_000_000, method: 'cash', paidAt: '2026-11-05', notes: null })
    await expect(pay).rejects.toThrow(PAYMENT_CANCELLED_MESSAGE)
    expect(await data()).toEqual(stored)
  })

  it('cancelled: no deposit is taken for it, and no photo is sent', async () => {
    await seed()
    const before = await data()
    await repo.update('leases', lease.id, { status: 'cancelled' })
    const stored = await data()
    const path = vi.fn(async () => 'org-1/x.jpg')
    await expect(actions().recordDeposit(before.lease, 300_000, 'cash', '2026-11-05', null, 300_000, { path })).rejects.toThrow(PAYMENT_CANCELLED_MESSAGE)
    expect(path).not.toHaveBeenCalled()
    expect(await data()).toEqual(stored)
  })

  it.each([
    ['cancelled', CHECKOUT_CANCELLED_MESSAGE],
    ['ended', CHECKOUT_ENDED_MESSAGE],
  ] as const)('%s: a screen that still shows it running cannot check it out (no second refund)', async (status, message) => {
    await seed({ deposit: 500_000 })
    const before = await data()
    await repo.update('leases', lease.id, { status, checkout_date: status === 'ended' ? '2026-11-20' : null })
    const stored = await data()
    for (const role of ['owner', 'staff'] as const) {
      state.role = role
      const out = actions().checkout({ lease: before.lease, checkoutDate: '2026-12-01', invoices: before.invoices, payments: before.payments, settlement: { ...noSettlement(), refund: 500_000 }, partialDecisions: {} })
      await expect(out).rejects.toThrow(message)
    }
    expect(await data()).toEqual(stored)
  })
})

describe('the day of a check-out (SPEC 7.37.2)', () => {
  // the stay is paid to 30 Nov; the next guest comes on 2 Des. Today is 1 Des.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T10:00:00+07:00'))
  })
  afterEach(() => void vi.useRealTimers())
  async function withNext(role: MemberRole, inputOnly = false) {
    await seed({ deposit: 500_000 })
    await repo.insert('tenants', { id: 'T2', property_id: 'P1', full_name: 'Tamu Berikut' } as never)
    await repo.insert('leases', { property_id: 'P1', room_id: 'R1', tenant_id: 'T2', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, start_date: '2026-12-02', end_date: '2026-12-04', status: 'active', checkout_date: null, notes: null })
    state.role = role
    state.inputOnly = inputOnly
  }
  const out = async (checkoutDate: string) => {
    const d = await data()
    return actions().checkout({ lease: d.lease, checkoutDate, invoices: d.invoices, payments: d.payments, settlement: { ...noSettlement(), refund: 500_000 }, partialDecisions: {} })
  }

  it('over the next booking: refused before the deposit is given back, naming the guest', async () => {
    await withNext('staff')
    const before = await data()
    await expect(out('2026-12-04')).rejects.toThrow('Kamar ini sudah dipesan Tamu Berikut mulai 2 Des 2026. Pilih tanggal check-out paling lambat 2 Des 2026.')
    expect(await data()).toEqual(before)
    await out('2026-12-02')
    expect((await data()).lease).toMatchObject({ status: 'ended', checkout_date: '2026-12-02' })
  })

  it('a "Hanya input" member: not more than seven days ahead', async () => {
    await withNext('staff', true)
    const before = await data()
    await expect(out('2026-12-09')).rejects.toThrow('Tanggal check-out paling lama 7 hari dari sekarang.')
    expect(await data()).toEqual(before)
  })

  it('the owner is not limited', async () => {
    await withNext('owner')
    await out('2026-12-04')
    expect((await data()).lease).toMatchObject({ status: 'ended', checkout_date: '2026-12-04' })
  })
})

describe('a check-out that stops half-way (SPEC 7.38)', () => {
  const settlement: DepositSettlement = { refund: 300_000, rent: 150_000, damage: 50_000, damageNotes: 'kunci hilang' }
  const out = (d: Awaited<ReturnType<typeof data>>, s: DepositSettlement) =>
    actions().checkout({ lease: d.lease, checkoutDate: '2026-12-01', invoices: d.invoices, payments: d.payments, settlement: s, partialDecisions: {} })
  /** the connection drops at the first write this matches */
  function dropAt(match: (table: string, row: Record<string, unknown>) => boolean) {
    const real = repo
    state.repo = {
      ...real,
      insert: (async (table: 'payments', row: Record<string, unknown>) => {
        if (match(table, row)) throw new Error('Tidak dapat terhubung ke server.')
        return real.insert(table, row as never)
      }) as OrgRepo['insert'],
      update: (async (table: 'leases', id: string, patch: Record<string, unknown>) => {
        if (match(table, patch)) throw new Error('Tidak dapat terhubung ke server.')
        return real.update(table, id, patch)
      }) as OrgRepo['update'],
    }
  }

  it.each([
    ['the lease', (table: string) => table === 'leases', { refund: 0, rent: 0, damage: 0 }, ['pengembalian uang jaminan Rp 300.000', 'potongan jaminan untuk tagihan Rp 150.000', 'potongan jaminan untuk kerusakan Rp 50.000']],
    ['the damage', (_: string, row: Record<string, unknown>) => row.kind === 'other', { refund: 0, rent: 0, damage: 50_000 }, ['pengembalian uang jaminan Rp 300.000', 'potongan jaminan untuk tagihan Rp 150.000']],
    ['the rent', (_: string, row: Record<string, unknown>) => row.kind === 'rent', { refund: 0, rent: 150_000, damage: 50_000 }, ['pengembalian uang jaminan Rp 300.000']],
  ] as const)('at %s: it says what is saved and what is left, and the rest is saved once', async (_name, match, rest, saved) => {
    await seed({ deposit: 500_000 })
    dropAt(match)
    const error = await out(await data(), settlement).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CheckoutPartialError)
    expect((error as CheckoutPartialError).saved).toEqual(saved)
    expect((error as CheckoutPartialError).rest).toMatchObject(rest)
    expect((error as Error).message).toContain(`Sudah tersimpan: ${saved.join(', ')}.`)
    expect((error as Error).message).not.toContain('Tidak ada yang disimpan')

    state.repo = repo
    await out(await data(), (error as CheckoutPartialError).rest)
    const after = await data()
    expect(after.lease).toMatchObject({ status: 'ended', checkout_date: '2026-12-01' })
    expect(after.expenses.map((e) => e.amount)).toEqual([300_000])
    expect(after.payments.filter((p) => p.method === 'deposit').map((p) => p.amount).sort()).toEqual([150_000, 50_000])
  })

  it('nothing saved yet: the plain error', async () => {
    await seed({ deposit: 500_000 })
    dropAt((table) => table === 'expenses')
    await expect(out(await data(), settlement)).rejects.toThrow(/^Tidak dapat terhubung ke server\.$/)
  })

  it('a screen that still shows the deposit given back a moment ago does not give it back again', async () => {
    await seed({ deposit: 500_000 })
    const before = await data()
    dropAt((table) => table === 'leases')
    await expect(out(before, { ...noSettlement(), refund: 500_000 })).rejects.toBeInstanceOf(CheckoutPartialError)
    state.repo = repo
    await expect(out(before, { ...noSettlement(), refund: 500_000 })).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    const after = await data()
    expect(after.expenses.map((e) => e.amount)).toEqual([500_000])
    expect(after.lease.status).toBe('active')
  })
})

describe('a screen that is no longer up to date, or an answer that got lost (SPEC 7.37, 7.38)', () => {
  const corrector = () => {
    state.role = 'staff'
    state.canCorrect = true
    state.inputOnly = true
  }
  /** OCT: total 1.500.000, DP 500.000 by transfer */
  const shown = async () => {
    const before = await data()
    const dp = before.payments[0]!
    return { dp, ctx: { invoice: byId(before.invoices, OCT), payments: before.payments, lease, expenses: [] } }
  }

  it('Ubah pembayaran: a payment corrected on another phone is not put back', async () => {
    await seed()
    const { dp, ctx } = await shown()
    await repo.update('payments', dp.id, { amount: 50_000 })
    corrector()
    await expect(actions().updatePayment(dp, { amount: dp.amount, paid_at: dp.paid_at, method: 'cash', notes: dp.notes }, ctx)).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect(await repo.get('payments', dp.id)).toMatchObject({ amount: 50_000, method: 'transfer' })
    expect(invalidate).toHaveBeenCalledWith('payments', 'invoices')
  })

  it('Ubah pembayaran: no more than the bill still takes, counted with a payment recorded elsewhere meanwhile', async () => {
    await seed()
    const { dp, ctx } = await shown()
    await repo.insert('payments', { property_id: 'P1', invoice_id: OCT, lease_id: lease.id, amount: 1_000_000, paid_at: '2026-09-12', method: 'cash', kind: 'rent', notes: null })
    corrector()
    await expect(actions().updatePayment(dp, { amount: 1_500_000, paid_at: dp.paid_at, method: dp.method, notes: dp.notes }, ctx)).rejects.toThrow('Jumlah melebihi sisa tagihan INV-202610-0001 (Rp 500.000).')
    expect((await repo.get('payments', dp.id))!.amount).toBe(500_000)
  })

  it('Ubah pembayaran: a deposit given back elsewhere meanwhile is counted', async () => {
    await seed({ deposit: 1_000_000 })
    const before = await data()
    const deposit = before.payments.find((p) => p.kind === 'deposit')!
    await repo.insert('expenses', { property_id: 'P1', lease_id: lease.id, expense_date: '2026-09-20', category: 'deposit_refund', amount: 1_000_000, description: 'kembali', vendor: null, receipt_path: null })
    await expect(
      actions().updatePayment(deposit, { amount: 400_000, paid_at: deposit.paid_at, method: deposit.method, notes: null }, { invoice: null, payments: before.payments, lease, expenses: [] }),
    ).rejects.toThrow('Jaminan yang sudah dipakai/dikembalikan (Rp 1.000.000)')
  })

  it('Ubah pembayaran writes only what changed', async () => {
    await seed()
    const { dp, ctx } = await shown()
    const update = vi.fn(repo.update)
    state.repo = { ...repo, update: update as never }
    await actions().updatePayment(dp, { amount: dp.amount, paid_at: dp.paid_at, method: 'cash', notes: dp.notes }, ctx)
    expect(update.mock.calls.filter(([table]) => table === 'payments')).toEqual([['payments', dp.id, { method: 'cash' }]])
  })

  it('Koreksi: a method and date changed on another phone are not put back', async () => {
    await seed()
    await repo.update('invoices', NOV, { status: 'void' })
    const before = await data()
    const base = correctionBase(before.lease, before.invoices, before.payments)
    const dp = before.payments[0]!
    await repo.update('payments', dp.id, { method: 'cash', paid_at: '2026-09-11' })
    corrector()
    const form = { ...initialCorrection(base), received: 600_000 }
    await expect(actions().correctLease({ base, form, standardRate: 1_500_000, skipped: [], tenants: [] })).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect(await repo.get('payments', dp.id)).toMatchObject({ amount: 500_000, method: 'cash', paid_at: '2026-09-11' })
  })

  /** a daily guest who becomes monthly, billed until 19 Nov; the answer to the first bill insert gets lost */
  async function daily() {
    await seed()
    for (const p of await repo.list('payments')) await repo.remove('payments', p.id)
    for (const id of [SEP, OCT, NOV]) await repo.update('invoices', id, { status: 'void' })
    lease = await repo.update('leases', lease.id, { period_type: 'daily', price_per_period: 150_000, start_date: '2026-11-17', end_date: '2026-11-19' })
    await repo.insert('invoices', { ...byId((await data()).invoices, NOV), id: 'inv-day', invoice_number: 'INV-202611-0009', period_type: 'daily', period_start: '2026-11-17', period_end: '2026-11-19', quantity: 3, base_amount: 450_000, total_amount: 450_000, status: 'unpaid' } as never)
    let lost = false
    state.repo = {
      ...repo,
      insert: (async (table: string, row: never) => {
        const saved = await repo.insert(table as 'invoices', row)
        if (table === 'invoices' && !lost) {
          lost = true
          throw new Error('Tidak dapat terhubung ke server. Periksa koneksi internet.')
        }
        return saved
      }) as OrgRepo['insert'],
    }
    corrector()
  }
  const toMonthly = async (invoiceId: string, rows?: Invoice[], price = 1_800_000) => {
    const invoices = rows ?? (await data()).invoices
    return { lease, addons: [], quantity: 1, periodType: 'monthly' as const, pricePerPeriod: price, makePermanent: true, notes: null, existingInvoices: invoices.filter((i) => i.lease_id === lease.id), orgInvoices: invoices, invoiceId }
  }
  const monthlyBills = async () => (await data()).invoices.filter((i) => i.period_type === 'monthly' && i.status !== 'void').map((i) => [i.period_start, i.total_amount])

  it.each([['the same screen', false], ['a refreshed screen', true]])('Ganti ke bulanan whose answer got lost, saved again from %s: one bill, and the lease follows', async (_label, refreshed) => {
    await daily()
    const before = (await data()).invoices
    await expect(actions().issueInvoice(await toMonthly('sheet-1', before))).rejects.toThrow('Tidak dapat terhubung')
    expect(await monthlyBills()).toEqual([['2026-11-20', 1_800_000]])
    await actions().issueInvoice(await toMonthly('sheet-1', refreshed ? undefined : before))
    expect(await monthlyBills()).toEqual([['2026-11-20', 1_800_000]])
    expect((await data()).lease).toMatchObject({ period_type: 'monthly', price_per_period: 1_800_000, end_date: '2026-12-19' })
  })

  it('… with another price typed meanwhile: the stored bill is named, no second one', async () => {
    await daily()
    const before = (await data()).invoices
    await expect(actions().issueInvoice(await toMonthly('sheet-1', before))).rejects.toThrow('Tidak dapat terhubung')
    await expect(actions().issueInvoice(await toMonthly('sheet-1', before, 1_700_000))).rejects.toThrow('sudah tersimpan waktu Simpan pertama')
    expect(await monthlyBills()).toEqual([['2026-11-20', 1_800_000]])
  })

  it('… from a sheet opened again that does not show the bill yet: refused', async () => {
    await daily()
    const before = (await data()).invoices
    await expect(actions().issueInvoice(await toMonthly('sheet-1', before))).rejects.toThrow('Tidak dapat terhubung')
    await expect(actions().issueInvoice(await toMonthly('sheet-2', before))).rejects.toThrow(LEASE_DATA_CHANGED_MESSAGE)
    expect(await monthlyBills()).toEqual([['2026-11-20', 1_800_000]])
  })
})

// SPEC 7.38.2: stored by the server, the answer lost: the screen must not say "Belum tersimpan"
describe('check-out and Ubah pembayaran whose answer got lost', () => {
  const lost = () => new Error('Tidak dapat terhubung ke server. Periksa koneksi internet.')
  function loseAnswer(method: 'insert' | 'update', table: string) {
    const real = repo
    const inner = real[method] as (...args: unknown[]) => Promise<unknown>
    state.repo = {
      ...real,
      [method]: async (name: string, ...rest: unknown[]) => {
        const row = await inner(name, ...rest)
        if (name === table) throw lost()
        return row
      },
    } as OrgRepo
  }
  const checkout = async (settlement: DepositSettlement) => {
    const d = await data()
    return actions()
      .checkout({ lease: d.lease, checkoutDate: '2026-12-01', invoices: d.invoices, payments: d.payments, settlement, partialDecisions: {} })
      .then(() => null, (e: unknown) => e as Error & { maybeSaved?: boolean })
  }

  it.each([
    ['the deposit given back', 'insert', 'expenses'],
    ['the end of the stay', 'update', 'leases'],
  ] as const)('%s: the error says it may be stored', async (_what, method, table) => {
    await seed({ deposit: 500_000, dp: 1_500_000 })
    loseAnswer(method, table)
    const error = await checkout({ ...noSettlement(), refund: 500_000 })
    expect(error?.maybeSaved).toBe(true)
  })

  it('a check-out that sends nothing for lack of signal is not "maybe"', async () => {
    await seed({ deposit: 500_000 })
    const real = repo
    state.repo = { ...real, get: (async () => Promise.reject(lost())) as OrgRepo['get'] }
    const error = await checkout({ ...noSettlement(), refund: 500_000 })
    expect(error?.message).toMatch(/Tidak dapat terhubung/)
    expect(error?.maybeSaved).toBeUndefined()
  })

  it('Ubah pembayaran: the change is stored, the answer is not', async () => {
    await seed()
    const before = await data()
    const dp = before.payments[0]!
    loseAnswer('update', 'payments')
    const error = await actions()
      .updatePayment(dp, { amount: dp.amount, paid_at: dp.paid_at, method: 'cash', notes: dp.notes }, { invoice: byId(before.invoices, OCT), payments: before.payments, lease, expenses: [] })
      .then(() => null, (e: unknown) => e as Error & { maybeSaved?: boolean })
    expect(error?.maybeSaved).toBe(true)
    expect(invalidate).toHaveBeenCalledWith('payments', 'invoices')
  })
})
