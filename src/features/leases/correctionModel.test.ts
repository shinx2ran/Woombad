import { describe, expect, it } from 'vitest'
import type { Invoice, Lease, Payment } from '../../types/db'
import {
  belowPaidMessage,
  correctionBase,
  correctionDataChanged,
  correctionNoteLine,
  editablePayment,
  initialCorrection,
  planCorrection,
  skippedWarnings,
  type CorrectionForm,
} from './correctionModel'

const lease = (over: Partial<Lease> = {}): Lease => ({
  id: 'L1',
  org_id: 'o',
  created_at: '2026-10-17T00:00:00Z',
  updated_at: '2026-10-17T00:00:00Z',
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
  ...over,
})

const invoice = (over: Partial<Invoice> = {}): Invoice =>
  ({
    id: 'I1',
    org_id: 'o',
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
    status: 'paid',
    notes: null,
    invoice_type: 'rent',
    created_at: '2026-10-17T00:00:00Z',
    updated_at: '2026-10-17T00:00:00Z',
    ...over,
  }) as Invoice

const pay = (amount: number, over: Partial<Payment> = {}): Payment =>
  ({
    id: `P${amount}`,
    org_id: 'o',
    property_id: 'P1',
    invoice_id: 'I1',
    lease_id: 'L1',
    amount,
    paid_at: '2026-10-17',
    method: 'cash',
    kind: 'rent',
    notes: null,
    created_at: '2026-10-17T00:00:00Z',
    ...over,
  }) as Payment

const ctx = { leases: [] as Lease[], standardRate: 150_000, today: '2026-10-22' }

function run(l: Lease, invoices: Invoice[], payments: Payment[], patch: Partial<CorrectionForm>, over: Partial<typeof ctx> = {}) {
  const base = correctionBase(l, invoices, payments)
  return planCorrection(base, { ...initialCorrection(base), ...patch }, { ...ctx, ...over })
}

describe('planCorrection', () => {
  // SPEC 7.38: the bill says the new number of nights, but only when the new stay is a whole number of periods
  it('dates that stay leave the quantity alone', () => {
    expect(run(lease(), [invoice()], [pay(450_000)], { total: 600_000 }).invoicePatch).not.toHaveProperty('quantity')
  })

  it('a shorter stay lowers the quantity: 2 nights', () => {
    // 17 Okt .. leaving 19 Okt: nights 17 and 18
    expect(run(lease(), [invoice()], [], { total: 300_000, checkoutDate: '2026-10-19' }).invoicePatch).toMatchObject({ period_end: '2026-10-18', quantity: 2 })
  })

  it('a month and a few days is not a whole number of months: the quantity stays', () => {
    const monthly = lease({ period_type: 'monthly', price_per_period: 1_500_000, start_date: '2026-10-17', end_date: '2026-11-16' })
    const bill = invoice({ period_type: 'monthly', period_end: '2026-11-16', quantity: 1, base_amount: 1_500_000, total_amount: 1_500_000 })
    expect(run(monthly, [bill], [], { checkoutDate: '2026-11-20' }, { standardRate: 1_500_000 }).invoicePatch).not.toHaveProperty('quantity')
    expect(run(monthly, [bill], [], { total: 3_000_000, checkoutDate: '2026-12-17' }, { standardRate: 1_500_000 }).invoicePatch).toMatchObject({ quantity: 2 })
  })

  // Worked by hand: 3 nights 17–20 Okt, Rp 450.000, paid Rp 450.000. Really left on 21 Okt, price Rp 600.000.
  // New last night 20 Okt -> 4 nights; 600.000 / 4 = 150.000 per night; base = 600.000; 600.000 - 450.000 = 150.000 short.
  it('a night longer with a higher total: period end, price per night and selisih', () => {
    const plan = run(lease(), [invoice()], [pay(450_000)], { total: 600_000, checkoutDate: '2026-10-21' })
    expect(plan.error).toBeNull()
    expect(plan.invoicePatch).toEqual({ base_amount: 600_000, discount_amount: 0, period_end: '2026-10-20', quantity: 4 })
    expect(plan.leasePatch).toEqual({ end_date: '2026-10-20' })
    expect(plan.moneyText).toBe('Kurang bayar Rp 150.000: tagih ke penyewa')
    expect(plan.changes.map((c) => [c.key, c.from, c.to])).toEqual([
      ['checkout', '20 Okt 2026', '21 Okt 2026'],
      ['total', 'Rp 450.000', 'Rp 600.000'],
    ])
    expect(plan.warnings).toEqual([])
    expect(plan.paymentFirst).toBe(false)
  })

  it('a changed total alone re-prices per period, rounded to the rupiah', () => {
    const plan = run(lease(), [invoice()], [pay(450_000)], { total: 500_000 })
    expect(plan.leasePatch).toEqual({ price_per_period: 166_667 })
    expect(plan.invoicePatch).toEqual({ base_amount: 500_000, discount_amount: 0 })
    expect(plan.warnings).toEqual([])
  })

  it('a second correction counts the nights the invoice covers now, not its old quantity', () => {
    // corrected before to 4 nights (17–21 Okt); quantity still says 3
    const plan = run(lease({ end_date: '2026-10-20' }), [invoice({ period_end: '2026-10-20', total_amount: 600_000, base_amount: 600_000 })], [], { total: 560_000 })
    expect(plan.leasePatch).toEqual({ price_per_period: 140_000 })
  })

  it('electricity and add-ons on the invoice stay out of the price per period', () => {
    const plan = run(lease(), [invoice({ addons_amount: 30_000, extra_amount: 20_000, total_amount: 500_000 })], [], { total: 530_000 })
    expect(plan.leasePatch.price_per_period).toBe(160_000)
    expect(plan.invoicePatch?.base_amount).toBe(480_000)
  })

  it('bonus months keep their free month', () => {
    const l = lease({ period_type: 'monthly', price_per_period: 1_000_000, start_date: '2026-01-01', end_date: '2026-03-31' })
    const inv = invoice({ period_type: 'monthly', period_start: '2026-01-01', period_end: '2026-03-31', quantity: 3, base_amount: 3_000_000, discount_amount: 1_000_000, total_amount: 2_000_000 })
    const plan = run(l, [inv], [], { total: 2_400_000 }, { standardRate: 1_000_000 })
    expect(plan.leasePatch.price_per_period).toBe(1_200_000)
    expect(plan.invoicePatch).toEqual({ base_amount: 3_600_000, discount_amount: 1_200_000 })
    expect(plan.warnings).toEqual([])
  })

  it('a few extra days of a month do not count as another month', () => {
    const l = lease({ period_type: 'monthly', price_per_period: 1_500_000, start_date: '2026-10-01', end_date: '2026-10-31' })
    const inv = invoice({ period_type: 'monthly', period_start: '2026-10-01', period_end: '2026-10-31', quantity: 1, base_amount: 1_500_000, total_amount: 1_500_000 })
    const plan = run(l, [inv], [], { total: 1_650_000, checkoutDate: '2026-11-04' }, { standardRate: 1_500_000 })
    expect(plan.leasePatch).toEqual({ price_per_period: 1_650_000, end_date: '2026-11-03' })
  })

  it('a later check-out without a new total asks about the total and keeps the price', () => {
    const plan = run(lease(), [invoice()], [pay(450_000)], { checkoutDate: '2026-10-21' })
    expect(plan.leasePatch).toEqual({ end_date: '2026-10-20' })
    expect(plan.warnings.map((w) => w.code)).toEqual(['total_mismatch'])
    expect(skippedWarnings(plan)).toEqual(['total tidak cocok dengan harga dikali lama'])
  })

  it('nothing changed: no changes, no money line', () => {
    const plan = run(lease(), [invoice()], [pay(450_000)], {})
    expect(plan.changes).toEqual([])
    expect(plan.moneyText).toBeNull()
  })

  it('a total below what is recorded as paid is refused, naming both figures', () => {
    const plan = run(lease(), [invoice()], [pay(200_000), pay(250_000)], { total: 300_000 })
    expect(plan.error).toBe(belowPaidMessage(300_000, 450_000))
    expect(plan.error).toContain('Rp 300.000')
    expect(plan.error).toContain('Rp 450.000')
    expect(plan.moneyText).toBe('Lebih bayar Rp 150.000: kembalikan atau catat sebagai titipan')
  })

  it('lowering the total and the one payment together saves the payment first', () => {
    const plan = run(lease(), [invoice()], [pay(450_000)], { total: 300_000, received: 300_000 })
    expect(plan.error).toBeNull()
    expect(plan.paymentFirst).toBe(true)
    expect(plan.paymentAmount).toBe(300_000)
    expect(plan.moneyText).toBe('Tidak ada selisih uang')
  })

  it('several payments or one from the deposit: no amount to edit', () => {
    expect(editablePayment(correctionBase(lease(), [invoice()], [pay(200_000), pay(250_000)]))).toBeNull()
    expect(editablePayment(correctionBase(lease(), [invoice()], [pay(450_000, { method: 'deposit' })]))).toBeNull()
  })

  it('only the latest rent invoice is corrected', () => {
    const first = invoice({ id: 'I0', period_start: '2026-10-14', period_end: '2026-10-16' })
    const base = correctionBase(lease({ start_date: '2026-10-14' }), [invoice(), first], [pay(450_000)])
    expect(base.invoice?.id).toBe('I1')
    expect(base.rentCount).toBe(2)
    const plan = planCorrection(base, { ...initialCorrection(base), checkoutDate: '2026-10-17' }, ctx)
    expect(plan.error).toContain('Tanggal keluar lebih awal dari tagihan terakhir')
  })

  it('a moved check-in takes the check-out along until the check-out is typed', () => {
    const untouched = run(lease(), [invoice()], [], { startDate: '2026-10-18' })
    expect(untouched.checkoutDate).toBe('2026-10-21')
    expect(untouched.newStart).toBe('2026-10-18')
    expect(untouched.invoicePatch).toBeNull()
    expect(untouched.leasePatch).toEqual({})

    const kept = run(lease(), [invoice()], [], { startDate: '2026-10-18', checkoutDate: '2026-10-20' })
    expect(kept.invoicePatch?.period_end).toBe('2026-10-19')
    expect(kept.leasePatch).toEqual({ end_date: '2026-10-19' })
    expect(kept.changes.map((c) => c.key)).toEqual(['start'])
  })

  it('an ended lease: only the check-out day moves, not the invoice', () => {
    const ended = lease({ status: 'ended', checkout_date: '2026-10-20' })
    const plan = run(ended, [invoice()], [pay(450_000)], { total: 600_000, checkoutDate: '2026-10-21', startDate: '2026-10-01' })
    expect(plan.error).toBeNull()
    expect(plan.newStart).toBeNull()
    expect(plan.newCheckout).toBe('2026-10-21')
    expect(plan.invoicePatch).toEqual({ base_amount: 600_000, discount_amount: 0 })
    expect(plan.leasePatch).toEqual({})
  })

  it('a later check-out into another booking is refused', () => {
    const next = lease({ id: 'L2', start_date: '2026-10-20', end_date: '2026-10-25' })
    const ended = lease({ status: 'ended', checkout_date: '2026-10-20' })
    expect(run(ended, [invoice()], [], { checkoutDate: '2026-10-21' }, { leases: [next] }).error).toBe('Kamar sudah terisi atau dipesan pada tanggal itu.')
    expect(run(lease(), [invoice()], [], { checkoutDate: '2026-10-24' }, { leases: [next], today: '2026-10-18' }).error).toBe('Kamar sudah terisi atau dipesan pada tanggal itu.')
  })

  it('a deposit change that differs from what was received says so', () => {
    const plan = run(lease(), [invoice()], [pay(450_000), pay(100_000, { id: 'D', invoice_id: null, kind: 'deposit' })], { deposit: 200_000 })
    expect(plan.leasePatch).toEqual({ deposit_amount: 200_000 })
    expect(plan.depositText).toBe('Deposit: disepakati Rp 200.000, yang tercatat diterima Rp 100.000.')
    expect(plan.warnings).toEqual([])
  })
})

describe('correctionDataChanged', () => {
  const base = correctionBase(lease(), [invoice()], [pay(450_000)])
  it('same rows: false; a new price, total or payment: true', () => {
    expect(correctionDataChanged(base, lease(), [invoice()], [pay(450_000)])).toBe(false)
    expect(correctionDataChanged(base, lease({ price_per_period: 1 }), [invoice()], [pay(450_000)])).toBe(true)
    expect(correctionDataChanged(base, lease(), [invoice({ total_amount: 1 })], [pay(450_000)])).toBe(true)
    expect(correctionDataChanged(base, lease(), [invoice()], [pay(450_000), pay(1)])).toBe(true)
  })
})

describe('correctionNoteLine', () => {
  it('names the changes, the ticked warnings and the reason', () => {
    const changes = [{ key: 'total' as const, label: 'Total sewa', from: 'Rp 450.000', to: 'Rp 600.000' }]
    expect(correctionNoteLine(changes, [], '', '2026-10-22')).toBe('Koreksi 22 Okt 2026: total sewa Rp 450.000 → Rp 600.000')
    expect(correctionNoteLine(changes, ['total berubah jauh'], ' salah  ketik ', '2026-10-22')).toBe(
      'Koreksi 22 Okt 2026: total sewa Rp 450.000 → Rp 600.000; peringatan dilewati: total berubah jauh; alasan: salah ketik',
    )
  })
})
