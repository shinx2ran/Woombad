import { describe, expect, it } from 'vitest'
import type { Invoice, Lease, LeaseStatus, Payment, PeriodType, Room } from '../types/db'
import { isLeaseActiveOn } from './occupancy'
import { summarizeFinance } from './finance'
import { buildPaymentsSheet } from './export'
import { addDaysISO } from './period'
import { mergedNightCount, occupiedNights, paymentPeriodType, rentIncomeByRoom, rentIncomeByType, rentPaymentsInRange } from './rentReport'

// SPEC 7.33.9: Pendapatan sewa per jenis sewa and per kamar; both add up to summarizeFinance().rentRevenue

const TS = '2026-01-01T00:00:00Z'
const NOV = { start: '2026-11-01', end: '2026-11-30' }
const TODAY = '2026-11-10'

function room(id: string, name: string, overrides: Partial<Room> = {}): Room {
  return { id, org_id: 'o', created_at: TS, updated_at: TS, property_id: 'kos-a', name, floor: null, price_daily: null, price_weekly: null, price_monthly: null, status: 'active', notes: null, ...overrides }
}

function lease(id: string, roomId: string, start: string, end: string, overrides: Partial<Lease> = {}): Lease {
  return {
    id,
    org_id: 'o',
    created_at: TS,
    updated_at: TS,
    property_id: 'kos-a',
    room_id: roomId,
    tenant_id: `t-${id}`,
    period_type: 'monthly',
    price_per_period: 1_000_000,
    deposit_amount: 0,
    start_date: start,
    end_date: end,
    status: 'active',
    checkout_date: null,
    planned_checkout_date: null,
    notes: null,
    ...overrides,
  }
}

function invoice(id: string, leaseId: string, overrides: Partial<Invoice> = {}): Invoice {
  return {
    id,
    org_id: 'o',
    created_at: TS,
    updated_at: TS,
    property_id: 'kos-a',
    lease_id: leaseId,
    invoice_number: id,
    invoice_type: 'rent',
    period_type: null,
    period_start: '2026-11-01',
    period_end: '2026-11-30',
    quantity: 1,
    base_amount: 0,
    addons_amount: 0,
    extra_amount: 0,
    discount_amount: 0,
    total_amount: 0,
    due_date: '2026-11-01',
    status: 'paid',
    notes: null,
    ...overrides,
  } as Invoice
}

let seq = 0
function pay(amount: number, overrides: Partial<Payment> = {}): Payment {
  return {
    id: `p-${++seq}`,
    org_id: 'o',
    created_at: TS,
    property_id: 'kos-a',
    invoice_id: null,
    lease_id: null,
    amount,
    paid_at: '2026-11-05',
    method: 'cash',
    kind: 'rent',
    notes: null,
    created_by: null,
    ...overrides,
  } as Payment
}

describe('paymentPeriodType', () => {
  const inv = new Map([
    ['i-w', { period_type: 'weekly' as PeriodType, lease_id: 'l-m' }],
    ['i-null', { period_type: null, lease_id: 'l-d' }],
  ])
  const leases = new Map([
    ['l-m', { period_type: 'monthly' as PeriodType }],
    ['l-d', { period_type: 'daily' as PeriodType }],
  ])
  it('invoice period_type wins over the lease type', () => {
    expect(paymentPeriodType({ invoice_id: 'i-w', lease_id: 'l-m' }, inv, leases)).toBe('weekly')
  })
  it('an invoice without a type falls back to the lease (payment lease, else invoice lease)', () => {
    expect(paymentPeriodType({ invoice_id: 'i-null', lease_id: 'l-m' }, inv, leases)).toBe('monthly')
    expect(paymentPeriodType({ invoice_id: 'i-null', lease_id: null }, inv, leases)).toBe('daily')
  })
  it('no invoice: the lease; nothing known: null', () => {
    expect(paymentPeriodType({ invoice_id: null, lease_id: 'l-d' }, inv, leases)).toBe('daily')
    expect(paymentPeriodType({ invoice_id: null, lease_id: null }, inv, leases)).toBeNull()
    expect(paymentPeriodType({ invoice_id: 'gone', lease_id: 'gone' }, inv, leases)).toBeNull()
  })
})

describe('mergedNightCount', () => {
  it('clips to the window and merges overlapping or touching intervals', () => {
    const w = { start: '2026-11-01', end: '2026-11-10' }
    expect(mergedNightCount([], w)).toBe(0)
    expect(mergedNightCount([{ from: '2026-10-20', to: '2026-11-03' }], w)).toBe(3)
    // 2-5 and 4-8 overlap (2..8 = 7); 9-9 touches 8 (2..9 = 8); 20-25 is outside
    expect(
      mergedNightCount(
        [
          { from: '2026-11-04', to: '2026-11-08' },
          { from: '2026-11-02', to: '2026-11-05' },
          { from: '2026-11-09', to: '2026-11-09' },
          { from: '2026-11-20', to: '2026-11-25' },
        ],
        w,
      ),
    ).toBe(8)
    // gap of one night between 2-3 and 5-6: 4 nights
    expect(mergedNightCount([{ from: '2026-11-02', to: '2026-11-03' }, { from: '2026-11-05', to: '2026-11-06' }], w)).toBe(4)
  })
})

describe('occupiedNights', () => {
  it('worked example: ended lease 3-6 Nov (checkout 7 Nov) + active lease from 6 Nov, today 10 Nov, range November', () => {
    const a = lease('a', 'r1', '2026-11-03', '2026-11-06', { status: 'ended', checkout_date: '2026-11-07' })
    const b = lease('b', 'r1', '2026-11-06', '2026-11-30')
    // a: 3,4,5,6 ; b: 6..10 ; union 3..10 = 8 nights (6 Nov counted once)
    expect(occupiedNights([a, b], 'r1', NOV, TODAY)).toBe(8)
  })
  it('a future range has no elapsed night; a range that ended is not capped by today', () => {
    const l = lease('a', 'r1', '2026-10-01', '2026-12-31')
    expect(occupiedNights([l], 'r1', { start: '2026-12-01', end: '2026-12-31' }, TODAY)).toBe(0)
    expect(occupiedNights([l], 'r1', { start: '2026-10-01', end: '2026-10-31' }, TODAY)).toBe(31)
  })
  it('cancelled leases and other rooms never count; an ended lease checked out on its first day has no night', () => {
    const c = lease('c', 'r1', '2026-11-01', '2026-11-30', { status: 'cancelled' })
    const other = lease('o', 'r2', '2026-11-01', '2026-11-30')
    const noNight = lease('n', 'r1', '2026-11-04', '2026-11-04', { status: 'ended', checkout_date: '2026-11-04' })
    expect(occupiedNights([c, other, noNight], 'r1', NOV, TODAY)).toBe(0)
  })

  it('equals a brute-force night-by-night count with isLeaseActiveOn (many shapes)', () => {
    const statuses: LeaseStatus[] = ['active', 'ended', 'cancelled']
    const leases: Lease[] = []
    let n = 0
    // deterministic spread of starts, lengths, statuses and checkouts, overlaps included
    for (let s = -6; s <= 14; s += 3) {
      for (const len of [0, 1, 4, 9]) {
        for (const status of statuses) {
          const start = addDaysISO('2026-11-05', s)
          const end = addDaysISO(start, len)
          const checkout = status === 'ended' ? addDaysISO(end, n % 3 === 0 ? 1 : 0) : null
          leases.push(lease(`l${n++}`, 'r1', start, end, { status, checkout_date: status === 'ended' ? (n % 2 ? checkout : null) : null }))
        }
      }
    }
    const ranges = [NOV, { start: '2026-10-25', end: '2026-11-08' }, { start: '2026-11-09', end: '2026-11-20' }, { start: '2026-11-10', end: '2026-11-10' }, { start: '2026-11-11', end: '2026-11-15' }]
    for (const range of ranges) {
      for (const today of ['2026-11-10', '2026-11-30', '2026-10-30']) {
        const end = range.end < today ? range.end : today
        let brute = 0
        for (let d = range.start; d <= end; d = addDaysISO(d, 1)) {
          if (leases.some((l) => isLeaseActiveOn(l, d))) brute++
        }
        expect(occupiedNights(leases, 'r1', range, today)).toBe(brute)
      }
    }
  })
})

describe('rent income per jenis and per room add up to rentRevenue', () => {
  const rooms = [room('r1', 'A1'), room('r2', 'A2'), room('r3', 'A10'), room('r4', 'A3', { status: 'maintenance' })]
  const leases = [
    lease('l1', 'r1', '2026-10-01', '2026-11-30', { period_type: 'monthly' }),
    lease('l2', 'r2', '2026-11-03', '2026-11-08', { period_type: 'daily', status: 'ended', checkout_date: '2026-11-09' }),
    // a weekly guest whose invoice is stored as monthly: the invoice's type wins
    lease('l3', 'r2', '2026-11-09', '2026-11-30', { period_type: 'weekly' }),
    lease('l4', 'r4', '2026-11-01', '2026-11-30', { period_type: 'monthly' }),
  ]
  const invoices = [
    invoice('i1', 'l1', { period_type: 'monthly' }),
    invoice('i2', 'l2', { period_type: 'daily' }),
    invoice('i3', 'l3', { period_type: null }),
    invoice('i4', 'l1', { invoice_type: 'charge', period_type: null }),
  ]
  const payments = [
    pay(1_700_000, { invoice_id: 'i1', lease_id: 'l1' }),
    pay(600_000, { invoice_id: 'i2', lease_id: 'l2' }),
    pay(500_000, { invoice_id: 'i3', lease_id: 'l3', method: 'deposit' }),
    pay(50_000, { invoice_id: 'i4', lease_id: 'l1' }), // biaya tambahan: not rent
    pay(300_000, { kind: 'deposit', lease_id: 'l1' }), // deposit: not rent
    pay(100_000, { kind: 'other', lease_id: 'l1' }), // other: not rent
    pay(900_000, { invoice_id: 'i1', lease_id: 'l1', paid_at: '2026-10-31' }), // outside the range
    pay(200_000, { invoice_id: null, lease_id: 'l4' }), // no invoice: the lease's type (monthly), room r4
    pay(70_000, { invoice_id: null, lease_id: null }), // no lease at all
    pay(40_000, { invoice_id: 'i1', lease_id: 'l1', property_id: 'kos-b' }), // other kos
  ]
  const RENT = 1_700_000 + 600_000 + 500_000 + 200_000 + 70_000 + 40_000

  it('the set is the one summarizeFinance sums', () => {
    expect(summarizeFinance(payments, [], invoices, NOV, undefined, TODAY).rentRevenue).toBe(RENT)
    expect(rentPaymentsInRange(payments, invoices, NOV).reduce((s, p) => s + p.amount, 0)).toBe(RENT)
  })

  it('per jenis: Harian 600.000, Mingguan 500.000, Bulanan 1.700.000 + 200.000 + 40.000, unclassified 70.000', () => {
    const r = rentIncomeByType(payments, invoices, leases, NOV)
    expect(r.rows.map((x) => [x.type, x.amount, x.payments])).toEqual([
      ['daily', 600_000, 1],
      ['weekly', 500_000, 1],
      ['monthly', 1_940_000, 3],
    ])
    expect(r.unclassified).toEqual({ amount: 70_000, payments: 1 })
    expect(r.total).toBe(RENT)
    expect(r.rows.reduce((s, x) => s + x.amount, 0) + r.unclassified.amount).toBe(RENT)
    expect(r.paymentCount).toBe(6)
    expect(r.rows[0]!.share).toBeCloseTo(600_000 / RENT, 10)
    expect(r.rows.reduce((s, x) => s + (x.share ?? 0), 0) + r.unclassified.amount / RENT).toBeCloseTo(1, 10)
  })

  it('per jenis with the kos filter matches summarizeFinance for the same filter', () => {
    const r = rentIncomeByType(payments, invoices, leases, NOV, ['kos-b'])
    expect(r.total).toBe(40_000)
    expect(r.total).toBe(summarizeFinance(payments, [], invoices, NOV, ['kos-b'], TODAY).rentRevenue)
    expect(rentIncomeByType([], [], [], NOV).rows.every((x) => x.share === null && x.amount === 0)).toBe(true)
  })

  it('per room: sorted by income, rooms without income at the bottom, nights, % hunian and average per night', () => {
    const r = rentIncomeByRoom(payments, invoices, leases, rooms, NOV, TODAY, ['kos-a'])
    // kos-a rent = RENT - 40.000 (kos-b payment, its lease l1 is in r1 but the filter drops it)
    expect(r.total).toBe(RENT - 40_000)
    expect(r.rows.map((x) => [x.room.name, x.amount])).toEqual([
      ['A1', 1_700_000],
      ['A2', 1_100_000],
      ['A3', 200_000],
      ['A10', 0],
    ])
    expect(r.unassigned).toEqual({ amount: 70_000, payments: 1 })
    expect(r.rows.reduce((s, x) => s + x.amount, 0) + r.unassigned.amount).toBe(RENT - 40_000)
    const [a1, a2, a3, a10] = r.rows
    // window 1..10 Nov = 10 nights. A1: l1 all 10. A2: l2 3..8 (checkout 9) + l3 from 9 = 3..10 = 8 nights.
    expect(a1).toMatchObject({ nights: 10, windowNights: 10, occupancy: 1, perNight: 170_000 })
    expect(a2).toMatchObject({ nights: 8, occupancy: 0.8, perNight: 137_500 })
    // A3 is in maintenance: its nights are real, but it is not rentable (like roomOccupancy), so no %
    expect(a3).toMatchObject({ nights: 10, occupancy: null, perNight: 20_000 })
    expect(a10).toMatchObject({ nights: 0, occupancy: 0, perNight: null })
  })

  it('without a kos filter both totals equal rentRevenue exactly', () => {
    const sum = summarizeFinance(payments, [], invoices, NOV, undefined, TODAY).rentRevenue
    expect(rentIncomeByType(payments, invoices, leases, NOV).total).toBe(sum)
    const r = rentIncomeByRoom(payments, invoices, leases, rooms, NOV, TODAY)
    expect(r.total).toBe(sum)
    expect(r.rows.reduce((s, x) => s + x.amount, 0) + r.unassigned.amount).toBe(sum)
  })

  it('a future range: no nights, % and average are empty, income still listed', () => {
    const r = rentIncomeByRoom([pay(500_000, { lease_id: 'l1', paid_at: '2026-12-02' })], [], leases, rooms, { start: '2026-12-01', end: '2026-12-31' }, TODAY)
    expect(r.rows[0]).toMatchObject({ amount: 500_000, nights: 0, windowNights: 0, occupancy: null, perNight: null })
  })

  it('window: a running range stops at today; a past range keeps its own end; no rooms still gives the window', () => {
    // TODAY is in Nov 2026 (see top of file): the running month counts 1..TODAY only
    const running = rentIncomeByRoom(payments, invoices, leases, rooms, NOV, TODAY)
    expect(running).toMatchObject({ untilToday: true, windowNights: 10, window: { start: NOV.start, end: TODAY } })
    const OCT = { start: '2026-10-01', end: '2026-10-31' }
    const past = rentIncomeByRoom(payments, invoices, leases, rooms, OCT, TODAY)
    expect(past).toMatchObject({ untilToday: false, windowNights: 31, window: OCT })
    // no rooms (kos without rooms) but a payment: rows is empty, yet the window is known (not "belum mulai")
    const noRooms = rentIncomeByRoom([pay(500_000, { lease_id: 'l1', paid_at: '2026-10-05' })], [], leases, [], OCT, TODAY)
    expect(noRooms.rows).toEqual([])
    expect(noRooms).toMatchObject({ window: OCT, windowNights: 31, untilToday: false })
    const future = rentIncomeByRoom([], [], leases, rooms, { start: '2026-12-01', end: '2026-12-31' }, TODAY)
    expect(future).toMatchObject({ window: null, windowNights: 0, untilToday: false })
  })

  it('Pembayaran sheet carries Jenis sewa for rent payments only', () => {
    const ctx = { properties: [], rooms, tenants: [], leases }
    const sheet = buildPaymentsSheet(payments, invoices, ctx, NOV)
    expect(sheet.columns.map((c) => c.header)).toContain('Jenis sewa')
    const byAmount = (amount: number, notes?: string) => sheet.rows.find((x) => x.amount === amount && (notes === undefined || x.kind === notes))!
    expect(byAmount(600_000).rent_type).toBe('Harian')
    expect(byAmount(500_000).rent_type).toBe('Mingguan')
    expect(byAmount(1_700_000).rent_type).toBe('Bulanan')
    expect(byAmount(200_000).rent_type).toBe('Bulanan')
    expect(byAmount(70_000).rent_type).toBe('–')
    expect(byAmount(50_000).rent_type).toBe('–') // biaya tambahan
    expect(byAmount(300_000).rent_type).toBe('–') // deposit
    expect(byAmount(100_000).rent_type).toBe('–') // other
    // the Bulanan/Harian/Mingguan amounts of the sheet equal the per jenis card
    const t = rentIncomeByType(payments, invoices, leases, NOV)
    const labels = { daily: 'Harian', weekly: 'Mingguan', monthly: 'Bulanan' } as const
    for (const row of t.rows) {
      const sum = sheet.rows.filter((x) => x.rent_type === labels[row.type]).reduce((s, x) => s + (x.amount as number), 0)
      expect(sum).toBe(row.amount)
    }
  })
})
