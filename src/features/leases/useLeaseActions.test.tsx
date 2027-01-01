// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import type { Invoice, Lease, MemberRole, Payment } from '../../types/db'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { DELETE_DENIED_MESSAGE, VOID_PAID_INVOICE_MESSAGE, bindOrg, type OrgRepo } from '../../lib/repo/types'
import { outstandingInvoices, summarizeFinance } from '../../domain/finance'
import { LEASE_DATA_CHANGED_MESSAGE, type DepositSettlement } from './leaseUtils'

const state: { repo: OrgRepo | null; role: MemberRole; canCorrect?: boolean } = { repo: null, role: 'owner' }
const invalidate = vi.fn(async (..._tables: string[]) => undefined)

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, repo: state.repo, role: state.role, canCorrect: state.canCorrect }),
}))
vi.mock('../../hooks/useTable', () => ({ useInvalidate: () => invalidate }))

import { CorrectionPartialError, useLeaseActions } from './useLeaseActions'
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

  const correct = (base: ReturnType<typeof correctionBase>, patch: Partial<CorrectionForm>) =>
    actions().correctLease({ base, form: { ...initialCorrection(base), ...patch }, standardRate: 1_500_000, skipped: [], today: '2026-11-05' })

  it('saves in order: check-in, invoice, payment, price and deposit, then one note line', async () => {
    const base = await stay()
    state.role = 'staff'
    state.canCorrect = true
    const writes = recordWrites()
    await correct(base, { startDate: '2026-09-02', total: 1_600_000, received: 1_600_000, deposit: 200_000, reason: 'salah ketik' })
    // the second 'invoices' is the status of the paid invoice (Mode Demo writes it; online a trigger does)
    expect(writes).toEqual(['redate', 'invoices', 'payments', 'invoices', 'leases', 'note'])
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
    await correct(base, { total: 1_550_000, checkoutDate: '2026-12-02' })
    expect(writes).toEqual(['invoices', 'leases', 'checkout', 'note'])
    expect((await data()).lease).toMatchObject({ checkout_date: '2026-12-02', price_per_period: 1_550_000 })
  })

  it('lowering total and payment together writes the payment first', async () => {
    const base = await stay()
    const writes = recordWrites()
    await correct(base, { total: 1_400_000, received: 1_400_000 })
    expect(writes.slice(0, 2)).toEqual(['payments', 'invoices'])
    expect(byId((await data()).invoices, NOV)).toMatchObject({ total_amount: 1_400_000, status: 'paid' })
  })

  it('a failure after an earlier step says what was saved and what was not', async () => {
    const base = await stay()
    recordWrites('payments')
    const error = await correct(base, { total: 1_600_000, received: 1_600_000 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CorrectionPartialError)
    expect((error as CorrectionPartialError).saved).toEqual(['total sewa'])
    expect((error as CorrectionPartialError).unsaved).toEqual(['uang sewa diterima', 'harga sewa'])
    expect((error as Error).message).toContain('BELUM tersimpan: uang sewa diterima, harga sewa. Sebab: Sambungan terputus.')
    const after = await data()
    expect(byId(after.invoices, NOV).total_amount).toBe(1_600_000)
    expect(after.lease).toMatchObject({ price_per_period: 1_500_000, notes: null })
    expect(invalidate).toHaveBeenCalledWith('leases', 'invoices', 'payments')
  })

  it('a failure at the first step is the plain error; a failed note is a warning', async () => {
    let base = await stay()
    recordWrites('invoices')
    await expect(correct(base, { total: 1_600_000 })).rejects.toThrow(/^Sambungan terputus\.$/)

    base = await stay()
    recordWrites('note')
    const result = await correct(base, { deposit: 300_000 })
    expect(result.noteWarning).toContain('catatan koreksinya gagal ditulis')
    expect((await data()).lease.deposit_amount).toBe(300_000)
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
