import { describe, expect, it } from 'vitest'
import type { Invoice, Lease, Payment } from '../types/db'
import { sumUnbilledLate, unbilledLateRent } from './billing'
import { buildSummarySheet } from './export'
import { summarizeFinance } from './finance'

// SPEC 7.33.7: rent that is late but has no invoice yet (the owner bills when he is paid)

const TODAY = '2026-11-29'

function lease(overrides: Partial<Lease> = {}): Lease {
  return {
    id: 'lease-1',
    org_id: 'org-1',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    property_id: 'prop-1',
    room_id: 'room-1',
    tenant_id: 'tenant-1',
    period_type: 'monthly',
    price_per_period: 1_700_000,
    deposit_amount: 0,
    start_date: '2026-01-27',
    end_date: '2026-11-26',
    status: 'active',
    checkout_date: null,
    planned_checkout_date: null,
    notes: null,
    ...overrides,
  } as Lease
}

/** A paid rent invoice that covers the nights periodStart..periodEnd. */
function invoice(leaseId: string, periodStart: string, periodEnd: string, overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: `inv-${leaseId}-${periodStart}`,
    org_id: 'org-1',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    property_id: 'prop-1',
    lease_id: leaseId,
    invoice_number: `INV-${periodStart}`,
    invoice_type: 'rent',
    period_type: null,
    period_start: periodStart,
    period_end: periodEnd,
    quantity: 1,
    base_amount: 1_700_000,
    addons_amount: 0,
    extra_amount: 0,
    discount_amount: 0,
    total_amount: 1_700_000,
    due_date: periodStart,
    status: 'paid',
    notes: null,
    ...overrides,
  } as Invoice
}

const none: Payment[] = []

describe('unbilledLateRent', () => {
  it('monthly Rp 1.700.000 billed through 26 Nov, today 29 Nov: due 27 Nov, 1 period, 2 days late', () => {
    const l = lease()
    const r = unbilledLateRent([l], [invoice(l.id, '2026-10-27', '2026-11-26')], none, TODAY)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ dueDate: '2026-11-27', periods: 1, amount: 1_700_000, daysLate: 2 })
    expect(r[0]?.lease).toBe(l)
  })

  it('due 27 Oct, today 29 Nov: 2 periods (27 Oct and 27 Nov), Rp 3.400.000, 33 days late', () => {
    const l = lease()
    const r = unbilledLateRent([l], [invoice(l.id, '2026-09-27', '2026-10-26')], none, TODAY)
    expect(r[0]).toMatchObject({ dueDate: '2026-10-27', periods: 2, amount: 3_400_000, daysLate: 33 })
  })

  it('due today is not counted; due yesterday is', () => {
    const l = lease()
    expect(unbilledLateRent([l], [invoice(l.id, '2026-10-30', '2026-11-28')], none, TODAY)).toEqual([])
    expect(unbilledLateRent([l], [invoice(l.id, '2026-10-29', '2026-11-27')], none, TODAY)).toHaveLength(1)
  })

  it('weekly Rp 850.000 due 20 Nov, today 29 Nov: 2 periods (20 and 27 Nov), Rp 1.700.000', () => {
    const l = lease({ period_type: 'weekly', price_per_period: 850_000 })
    const r = unbilledLateRent([l], [invoice(l.id, '2026-11-13', '2026-11-19')], none, TODAY)
    expect(r[0]).toMatchObject({ dueDate: '2026-11-20', periods: 2, amount: 1_700_000, daysLate: 9 })
  })

  it('daily Rp 180.000 due 27 Nov, today 29 Nov: 3 nights, Rp 540.000', () => {
    const l = lease({ period_type: 'daily', price_per_period: 180_000 })
    const r = unbilledLateRent([l], [invoice(l.id, '2026-11-25', '2026-11-26')], none, TODAY)
    expect(r[0]).toMatchObject({ dueDate: '2026-11-27', periods: 3, amount: 540_000, daysLate: 2 })
  })

  it('a lease that was never billed counts from its start date', () => {
    const l = lease({ start_date: '2026-11-20', period_type: 'weekly', price_per_period: 850_000 })
    const r = unbilledLateRent([l], [], none, TODAY)
    expect(r[0]).toMatchObject({ dueDate: '2026-11-20', periods: 2, amount: 1_700_000 })
  })

  it('a Rencana keluar stops the periods: check-out 28 Nov gives 2, check-out 27 Nov gives 1 (due 27 Oct)', () => {
    const inv = (id: string) => [invoice(id, '2026-09-27', '2026-10-26')]
    const a = lease({ planned_checkout_date: '2026-11-28' })
    const b = lease({ planned_checkout_date: '2026-11-27' })
    expect(unbilledLateRent([a], inv(a.id), none, TODAY)[0]).toMatchObject({ periods: 2, amount: 3_400_000 })
    expect(unbilledLateRent([b], inv(b.id), none, TODAY)[0]).toMatchObject({ periods: 1, amount: 1_700_000 })
  })

  it('a planned check-out on the due date itself leaves nothing to bill', () => {
    const l = lease({ planned_checkout_date: '2026-11-27' })
    expect(unbilledLateRent([l], [invoice(l.id, '2026-10-27', '2026-11-26')], none, TODAY)).toEqual([])
  })

  it('an ended, a cancelled and a not yet started lease are not counted', () => {
    const inv = [invoice('x', '2026-09-27', '2026-10-26')]
    const ended = lease({ id: 'x', status: 'ended', checkout_date: '2026-11-10' })
    const cancelled = lease({ id: 'x', status: 'cancelled' })
    const future = lease({ id: 'x', start_date: '2026-12-05' })
    expect(unbilledLateRent([ended], inv, none, TODAY)).toEqual([])
    expect(unbilledLateRent([cancelled], inv, none, TODAY)).toEqual([])
    expect(unbilledLateRent([future], [], none, TODAY)).toEqual([])
  })

  it('an open invoice does not hide the lease, and its own period is not counted again', () => {
    // 27 Oct - 26 Nov invoice is still unpaid (already in the invoice receivables); 27 Nov - today has no invoice
    const l = lease()
    const open = invoice(l.id, '2026-10-27', '2026-11-26', { status: 'unpaid' })
    const r = unbilledLateRent([l], [open], none, TODAY)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ dueDate: '2026-11-27', periods: 1, amount: 1_700_000 })
  })

  it('a billed period in the future (paid ahead) means nothing is late', () => {
    const l = lease()
    expect(unbilledLateRent([l], [invoice(l.id, '2026-11-27', '2026-12-26')], none, TODAY)).toEqual([])
  })

  it('a void invoice does not cover any night', () => {
    const l = lease()
    const r = unbilledLateRent([l], [invoice(l.id, '2026-10-27', '2026-11-26', { status: 'void' })], none, TODAY)
    expect(r[0]).toMatchObject({ dueDate: '2026-01-27', periods: 11 })
  })

  it('caps the periods at 60 and sorts by due date', () => {
    const daily = lease({ id: 'a', period_type: 'daily', price_per_period: 100_000, start_date: '2026-01-01' })
    const monthly = lease({ id: 'b', period_type: 'monthly', start_date: '2026-09-27' })
    const r = unbilledLateRent([monthly, daily], [], none, TODAY)
    expect(r.map((i) => i.lease.id)).toEqual(['a', 'b'])
    expect(r[0]).toMatchObject({ periods: 60, amount: 6_000_000 })
    expect(r[1]).toMatchObject({ dueDate: '2026-09-27', periods: 3 })
  })

  it('sumUnbilledLate adds the amounts and counts the leases', () => {
    const a = lease({ id: 'a' })
    const b = lease({ id: 'b', period_type: 'daily', price_per_period: 180_000 })
    const items = unbilledLateRent([a, b], [invoice('a', '2026-10-27', '2026-11-26'), invoice('b', '2026-11-25', '2026-11-26')], none, TODAY)
    expect(sumUnbilledLate(items)).toEqual({ amount: 1_700_000 + 540_000, leases: 2 })
    expect(sumUnbilledLate([])).toEqual({ amount: 0, leases: 0 })
  })
})

describe('Ringkasan export (SPEC 7.33.7)', () => {
  const range = { start: '2026-11-01', end: '2026-11-30' }
  const summary = summarizeFinance([], [], [], range, undefined, TODAY)
  const labels = (rows: Record<string, unknown>[]) => rows.map((r) => r.label)

  it('puts "Belum ditagih (telat), perkiraan" right after "Piutang jatuh tempo", apart from the invoice figures', () => {
    const sheet = buildSummarySheet(summary, [], [], [], range, 'Laporan', { amount: 5_400_000, leases: 3 })
    const i = labels(sheet.rows).indexOf('Piutang jatuh tempo')
    expect(i).toBeGreaterThan(0)
    expect(sheet.rows[i]).toMatchObject({ value: summary.overdue })
    expect(sheet.rows[i + 1]).toMatchObject({ label: 'Belum ditagih (telat), perkiraan', value: 5_400_000 })
    expect(sheet.rows[i + 1]?.note).toContain('3 kamar')
    expect(sheet.rows[i + 2]?.label).toBe('Piutang belum jatuh tempo')
    // the KPI row "Piutang" is the invoice figure only
    expect(sheet.rows.find((r) => r.label === 'Piutang')?.value).toBe(summary.outstanding)
  })

  it('has no such row when the figure is not given (the old sheet is unchanged)', () => {
    const sheet = buildSummarySheet(summary, [], [], [], range, 'Laporan')
    expect(labels(sheet.rows)).not.toContain('Belum ditagih (telat), perkiraan')
  })
})
