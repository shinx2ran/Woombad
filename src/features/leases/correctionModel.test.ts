import { describe, expect, it } from 'vitest'
import type { Invoice, Lease, LeaseAddon, Payment } from '../../types/db'
import {
  belowPaidMessage,
  cancelledText,
  checkinTooOldToCancel,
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
    // 1.650.000 pays for a month and three days: the next month still costs 1.500.000
    expect(plan.leasePatch).toEqual({ end_date: '2026-11-03' })
    expect(plan.invoicePatch).toEqual({ base_amount: 1_650_000, discount_amount: 0, period_end: '2026-11-03' })
    expect(plan.changes.map((c) => c.key)).toEqual(['checkout', 'total'])
    expect(plan.warnings).toEqual([])
    // the same total again, or a later correction of it: still no price per month
    const later = run({ ...l, end_date: '2026-11-03' }, [{ ...inv, period_end: '2026-11-03', base_amount: 1_650_000, total_amount: 1_650_000 }], [], { total: 1_600_000 }, { standardRate: 1_500_000 })
    expect(later.leasePatch).toEqual({})
    expect(later.warnings).toEqual([])
  })

  it('dates that become a month and some days at the same total are asked about', () => {
    const l = lease({ period_type: 'monthly', price_per_period: 1_500_000, start_date: '2026-10-01', end_date: '2026-10-31' })
    const inv = invoice({ period_type: 'monthly', period_start: '2026-10-01', period_end: '2026-10-31', quantity: 1, base_amount: 1_500_000, total_amount: 1_500_000 })
    const plan = run(l, [inv], [], { checkoutDate: '2026-11-04' }, { standardRate: 1_500_000 })
    expect(plan.warnings.map((w) => w.message)).toEqual(['Lama menginap di tagihan menjadi 1 bulan 3 hari, tetapi totalnya masih Rp 1.500.000. Sudah benar?'])
    expect(skippedWarnings(plan)).toEqual(['lama menginap berubah tetapi total tetap'])
    expect(run(l, [inv], [], { checkoutDate: '2026-10-29' }, { standardRate: 1_500_000 }).warnings.map((w) => w.code)).toEqual(['partial_period'])
  })

  // Worked by hand: 3 x 150.000 - 50.000 = 400.000; the total should have been 490.000, so (490.000 + 50.000) / 3 = 180.000
  it('a one-off discount is no part of the price per night, and no reason to ask about the sum', () => {
    const inv = invoice({ discount_amount: 50_000, total_amount: 400_000 })
    const plan = run(lease(), [inv], [], { total: 490_000 })
    expect(plan.leasePatch).toEqual({ price_per_period: 180_000 })
    expect(plan.invoicePatch).toEqual({ base_amount: 540_000, discount_amount: 50_000 })
    expect(plan.warnings).toEqual([])
    // one night more at the same price, less the same discount
    const longer = run(lease(), [inv], [], { total: 550_000, checkoutDate: '2026-10-21' })
    expect(longer.leasePatch).toEqual({ end_date: '2026-10-20' })
    expect(longer.warnings).toEqual([])
  })

  // SPEC 5.4 and 7.37.3: 1 night extended at Rp 100.000 "khusus untuk tagihan ini"; the lease stays at Rp 150.000
  it('a bill with a price of its own: its correction leaves the agreed price of the stay alone', () => {
    const l = lease({ end_date: '2026-10-20' })
    const special = invoice({ id: 'I2', invoice_number: 'INV-202610-0002', period_start: '2026-10-20', period_end: '2026-10-20', quantity: 1, base_amount: 100_000, total_amount: 100_000 })
    const plan = run(l, [invoice(), special], [], { total: 120_000 })
    expect(plan.leasePatch).toEqual({})
    expect(plan.invoicePatch).toMatchObject({ base_amount: 120_000, discount_amount: 0 })
    expect(plan.changes.map((c) => c.key)).toEqual(['total'])
    expect(plan.warnings).toEqual([])
    // one night more at the bill's own price: the sum is right, the low price is still asked about
    const longer = run(l, [invoice(), special], [], { total: 200_000, checkoutDate: '2026-10-22' })
    expect(longer.leasePatch).toEqual({ end_date: '2026-10-21' })
    expect(longer.warnings.map((w) => w.code)).toEqual(['price_vs_rate'])
    // a zero too many in it is still asked about
    expect(run(l, [invoice(), special], [], { total: 1_200_000 }).priceMessage).not.toBeNull()
  })

  it('a price rounded from the total is the agreed one: it follows the corrected total', () => {
    const l = lease({ price_per_period: 166_667 })
    expect(run(l, [invoice({ base_amount: 500_000, total_amount: 500_000 })], [], { total: 480_000 }).leasePatch).toEqual({ price_per_period: 160_000 })
  })

  it('a second try after only the new price of the lease was saved finishes the bill', () => {
    const plan = run(lease({ price_per_period: 200_000 }), [invoice()], [], { total: 600_000 })
    expect(plan).toMatchObject({ leasePatch: {}, invoicePatch: { base_amount: 600_000 } })
  })

  it('bonus months are still found when an earlier try already saved the new price of the lease', () => {
    const l = lease({ period_type: 'monthly', price_per_period: 1_200_000, start_date: '2026-01-01', end_date: '2026-03-31' })
    const inv = invoice({ period_type: 'monthly', period_start: '2026-01-01', period_end: '2026-03-31', quantity: 3, base_amount: 3_000_000, discount_amount: 1_000_000, total_amount: 2_000_000 })
    const plan = run(l, [inv], [], { total: 2_400_000 }, { standardRate: 1_000_000 })
    expect(plan.leasePatch).toEqual({})
    expect(plan.invoicePatch).toEqual({ base_amount: 3_600_000, discount_amount: 1_200_000 })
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

  it('an ended lease billed up to the day he left: the invoice follows the check-out day', () => {
    const ended = lease({ status: 'ended', checkout_date: '2026-10-20' })
    const plan = run(ended, [invoice()], [pay(450_000)], { total: 600_000, checkoutDate: '2026-10-21', startDate: '2026-10-01' })
    expect(plan.error).toBeNull()
    expect(plan.newStart).toBeNull()
    expect(plan.newCheckout).toBe('2026-10-21')
    // 4 nights for 600.000: still 150.000 a night
    expect(plan.invoicePatch).toEqual({ base_amount: 600_000, discount_amount: 0, period_end: '2026-10-20', quantity: 4 })
    expect(plan.leasePatch).toEqual({})
    expect(plan.warnings).toEqual([])
  })

  it('an ended lease: a bill that runs past the check-out (he left early) keeps its nights', () => {
    const early = lease({ status: 'ended', end_date: '2026-10-17', checkout_date: '2026-10-18' })
    const plan = run(early, [invoice()], [pay(450_000)], { checkoutDate: '2026-10-19' })
    expect(plan.newCheckout).toBe('2026-10-19')
    expect(plan.invoicePatch).toBeNull()
    expect(plan.warnings).toEqual([])
    // nor is it cut to before its own first night
    const ended = lease({ status: 'ended', checkout_date: '2026-10-20' })
    expect(run(ended, [invoice()], [], { checkoutDate: '2026-10-17' }).invoicePatch).toBeNull()
  })

  it('an ended lease: a check-out day that has not come is refused', () => {
    const ended = lease({ status: 'ended', checkout_date: '2026-10-20' })
    expect(run(ended, [invoice()], [], { checkoutDate: '2026-10-23' }).error).toBe('Tanggal check-out tidak boleh setelah hari ini: penyewanya sudah keluar.')
    expect(run(ended, [invoice()], [], { checkoutDate: '2026-10-22' }).error).toBeNull()
    // one saved ahead may come closer
    expect(run(lease({ status: 'ended', checkout_date: '2026-10-25' }), [invoice()], [], { checkoutDate: '2026-10-24' }).error).toBeNull()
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
    // the rent is settled, the deposit is not: the line may not say that no money is out of place
    expect(plan.moneyText).toBe('Tidak ada selisih uang sewa')
    expect(plan.warnings).toEqual([])
  })

  it('the one deposit payment is corrected with it: then nothing is out of place', () => {
    const received = pay(100_000, { id: 'D', invoice_id: null, kind: 'deposit' })
    const plan = run(lease(), [invoice()], [pay(450_000), received], { deposit: 200_000, depositReceived: 200_000 })
    expect(plan.error).toBeNull()
    expect(plan.depositPaymentAmount).toBe(200_000)
    expect(plan.depositText).toBeNull()
    expect(plan.moneyText).toBe('Tidak ada selisih uang')
    expect(plan.changes.map((c) => c.label)).toEqual(['Deposit disepakati', 'Deposit diterima'])
    // not below what was already deducted
    const cut = pay(80_000, { id: 'C', method: 'deposit' })
    expect(run(lease(), [invoice()], [received, cut], { depositReceived: 50_000 }).error).toBe('Deposit yang sudah dipakai atau dikembalikan (Rp 80.000) lebih besar dari jumlah ini.')
    expect(run(lease(), [invoice()], [received], { depositReceived: 0 }).error).toContain('lebih dari 0')
  })

  it('a slip of a zero in the deposit or in the money received is asked about', () => {
    const codes = (patch: Partial<CorrectionForm>, payments = [pay(450_000)]) => run(lease(), [invoice()], payments, patch).warnings.map((w) => w.code)
    expect(codes({ deposit: 1_000_000 })).toEqual(['deposit_high'])
    expect(codes({ deposit: 10_000 })).toEqual(['deposit_low'])
    expect(codes({ deposit: 300_000 })).toEqual(['deposit_shift'])
    expect(codes({ received: 45_000 })).toEqual(['received_shift'])
    // 10.000 recorded for a bill of 450.000: putting it right explains itself
    expect(codes({ received: 450_000 }, [pay(10_000)])).toEqual([])
    const received = pay(300_000, { id: 'D', invoice_id: null, kind: 'deposit' })
    expect(codes({ deposit: 300_000 }, [pay(450_000), received])).toEqual([])
  })
})

describe('planCorrection: a correction in two steps, or saved by half (SPEC 7.37.3)', () => {
  it('the only bill, its check-out saved first: the later total sets the price per night', () => {
    // 3 nights x 150.000; only the check-out was saved (4 nights, still 450.000). 720.000 / 4 = 180.000
    const plan = run(lease({ end_date: '2026-10-20' }), [invoice({ period_end: '2026-10-20', quantity: 4 })], [], { total: 720_000 })
    expect(plan.leasePatch).toEqual({ price_per_period: 180_000 })
    expect(plan.priceNote).toBeNull()
  })

  it('the only bill, a wrong total that saved only the price: the next total puts the price right', () => {
    // 720.000 saved 240.000 a night and failed at the bill; the right total is 540.000 / 3 = 180.000
    expect(run(lease({ price_per_period: 240_000 }), [invoice()], [], { total: 540_000 }).leasePatch).toEqual({ price_per_period: 180_000 })
  })

  it('one of several bills at its own price: the plan says that the agreed price stays', () => {
    const special = invoice({ id: 'I2', period_start: '2026-10-20', period_end: '2026-10-20', quantity: 1, base_amount: 100_000, total_amount: 100_000 })
    const plan = run(lease({ end_date: '2026-10-20' }), [invoice(), special], [], { total: 120_000 })
    expect(plan.leasePatch).toEqual({})
    expect(plan.priceNote).toBe('Hanya tagihan ini yang berubah: harga per malam yang disepakati tetap Rp 150.000')
  })

  // 17-20 Okt at 3 x 150.000, corrected to 18-20 Okt for 400.000: the check-in step stored the dates 18-19 and failed after
  const half = { period_start: '2026-10-18', period_end: '2026-10-19', quantity: 3 }
  it('the dates stored without the number of nights: the next save puts nights and price right', () => {
    const plan = run(lease({ start_date: '2026-10-18' }), [invoice(half)], [], { total: 400_000 })
    expect(plan).toMatchObject({ leasePatch: { price_per_period: 200_000 }, invoicePatch: { base_amount: 400_000, quantity: 2 } })
    expect(plan.changes).toContainEqual({ key: 'quantity', label: 'Jumlah malam di tagihan', from: '3', to: '2' })
    // also when it is the last of several bills
    const before = invoice({ id: 'I0', period_start: '2026-10-15', period_end: '2026-10-17' })
    expect(run(lease({ start_date: '2026-10-15' }), [before, invoice(half)], [], { total: 400_000 }).leasePatch).toEqual({ price_per_period: 200_000 })
    // nothing typed: nothing to save
    expect(run(lease({ start_date: '2026-10-18' }), [invoice(half)], [], {})).toMatchObject({ changes: [], invoicePatch: null })
  })
})

// 2 nights x 180.000 = 360.000, really 3 nights for 540.000. The total is corrected first: 270.000 a night; then the check-out
describe('planCorrection: the total corrected first, the check-out day after it (SPEC 7.37.3)', () => {
  const two = (over: Partial<Lease> = {}) => lease({ price_per_period: 180_000, end_date: '2026-10-18', ...over })
  const bill = (total: number, over: Partial<Invoice> = {}) => invoice({ period_end: '2026-10-18', quantity: 2, base_amount: total, total_amount: total, ...over })
  /** the stay as the first correction leaves it, its note line included */
  const first = (total: number, standardRate: number | null) => {
    const plan = run(two(), [bill(360_000)], [], { total }, { standardRate } as never)
    return lease({ ...two(), ...plan.leasePatch, notes: `Titip kunci\n${correctionNoteLine(plan.changes, [], '', '2026-10-22')}` })
  }

  it.each([['the room rate', 180_000], ['another room rate', 250_000], ['no room rate', null]])('%s: the price per night follows the bill, and a right total is not questioned', (_, standardRate) => {
    const l = first(540_000, standardRate)
    expect(l.price_per_period).toBe(270_000)
    const plan = run(l, [bill(540_000)], [], { checkoutDate: '2026-10-20' }, { standardRate } as never)
    expect(plan.leasePatch).toEqual({ price_per_period: 180_000, end_date: '2026-10-19' })
    expect(plan.changes).toContainEqual({ key: 'price', label: 'Harga per malam', from: 'Rp 270.000', to: 'Rp 180.000' })
    expect(plan.warnings.filter((w) => w.code === 'total_mismatch')).toEqual([])
    expect(plan.invoicePatch).toMatchObject({ base_amount: 540_000, quantity: 3, period_end: '2026-10-19' })
  })

  it('without a note the room rate says it, and only when it is exactly that price', () => {
    const l = two({ price_per_period: 270_000 })
    expect(run(l, [bill(540_000)], [], { checkoutDate: '2026-10-20' }, { standardRate: 180_000 }).leasePatch.price_per_period).toBe(180_000)
    expect(run(l, [bill(540_000)], [], { checkoutDate: '2026-10-20' }, { standardRate: 200_000 }).leasePatch).not.toHaveProperty('price_per_period')
  })

  it('another price than before the first correction: the sum is held against the one before, not the one in between', () => {
    const plan = run(first(600_000, 180_000), [bill(600_000)], [], { checkoutDate: '2026-10-20' }, { standardRate: 180_000 })
    expect(plan.leasePatch.price_per_period).toBe(200_000)
    expect(plan.warnings.map((w) => w.message)).toEqual(['3 malam × Rp 180.000 = Rp 540.000, Anda mengisi Rp 600.000.'])
  })

  it('a night less with nothing given back, or a night more with the total forgotten: the agreed price stays', () => {
    // 400.000 for 2 nights was right (200.000 a night)
    const l = first(400_000, 180_000)
    const shorter = run(l, [bill(400_000)], [], { checkoutDate: '2026-10-18' }, { standardRate: 180_000 })
    expect(shorter.leasePatch).toEqual({ end_date: '2026-10-17' })
    const longer = run(l, [bill(400_000)], [], { checkoutDate: '2026-10-20' }, { standardRate: 180_000 })
    expect(longer.leasePatch).toEqual({ end_date: '2026-10-19' })
    expect(longer.warnings.map((w) => w.message)).toEqual(['3 malam × Rp 200.000 = Rp 600.000, Anda mengisi Rp 400.000.'])
  })
})

// 'Bayar & perpanjang' with "Periode khusus": 5 nights for 900.000 and an extra bed of 50.000, stored with quantity 1
describe('planCorrection: a bill of a "Periode khusus"', () => {
  const bed: LeaseAddon = { id: 'A1', org_id: 'o', created_at: '2026-10-17T00:00:00Z', lease_id: 'L1', name: 'Kasur tambahan', amount: 50_000, billing: 'per_period' }
  const l = lease({ price_per_period: 180_000, end_date: '2026-10-24' })
  const before = invoice({ base_amount: 540_000, addons_amount: 150_000, total_amount: 690_000 })
  const special = (base: number) => invoice({ id: 'I2', period_start: '2026-10-20', period_end: '2026-10-24', quantity: 1, base_amount: base, addons_amount: 50_000, total_amount: base + 50_000 })
  const plan = (bill: Invoice, patch: Partial<CorrectionForm>) => {
    const base = correctionBase(l, [before, bill], [], [], [bed])
    return planCorrection(base, { ...initialCorrection(base), ...patch }, { ...ctx, standardRate: 180_000 })
  }

  it.each([900_000, 200_000])('another deposit leaves the bill (%i) as it is', (base) => {
    const p = plan(special(base), { deposit: 150_000 })
    expect(p.error).toBeNull()
    expect(p.changes.map((c) => c.key)).toEqual(['deposit'])
    expect(p.invoicePatch).toBeNull()
  })

  it('another total or check-out day keeps its one add-on and its quantity', () => {
    expect(plan(special(900_000), { total: 1_000_000 }).invoicePatch).toEqual({ base_amount: 950_000, discount_amount: 0 })
    expect(plan(special(900_000), { total: 770_000, checkoutDate: '2026-10-24' }).invoicePatch).toEqual({ base_amount: 720_000, discount_amount: 0, period_end: '2026-10-23' })
  })
})

describe('planCorrection: a total for some whole months or weeks and a few days', () => {
  const stay = (period_type: 'monthly' | 'weekly', price: number, end: string, over: Partial<Lease> = {}) => lease({ period_type, price_per_period: price, start_date: '2026-10-01', end_date: end, ...over })
  const billed = (period_type: 'monthly' | 'weekly', price: number, end: string) => invoice({ period_type, period_start: '2026-10-01', period_end: end, quantity: 1, base_amount: price, total_amount: price })
  const asks = (l: Lease, bill: Invoice, patch: Partial<CorrectionForm>) => run(l, [bill], [], patch, { standardRate: l.price_per_period }).warnings.map((w) => w.message)

  // 1 month and 2 days: 1.800.000 + 2/30 x 1.800.000 = 1.920.000; two nights at a daily price (2.200.000) pass too
  it('one month and two days: far from the price for that time is asked about', () => {
    const l = stay('monthly', 1_800_000, '2026-10-31')
    const bill = billed('monthly', 1_800_000, '2026-10-31')
    const at = (total: number) => asks(l, bill, { checkoutDate: '2026-11-03', total })
    for (const total of [1_000_000, 1_290_000, 1_790_000, 2_910_000, 3_600_000]) expect(at(total)).toHaveLength(1)
    for (const total of [1_810_000, 1_920_000, 2_200_000]) expect(at(total)).toEqual([])
    expect(at(1_290_000)).toEqual(['1 bulan 2 hari dengan harga Rp 1.800.000 / bulan kira-kira Rp 1.920.000, Anda mengisi Rp 1.290.000. Sudah benar?'])
  })

  it('swapped digits in the total of a longer month; a week and two nights', () => {
    expect(asks(stay('monthly', 2_160_000, '2026-10-31'), billed('monthly', 2_160_000, '2026-10-31'), { checkoutDate: '2026-11-03', total: 1_260_000 })).toHaveLength(1)
    const week = (total: number) => asks(stay('weekly', 900_000, '2026-10-07'), billed('weekly', 900_000, '2026-10-07'), { checkoutDate: '2026-10-10', total })
    expect([610_000, 1_160_000, 1_400_000, 1_610_000].map((t) => week(t).length)).toEqual([1, 0, 0, 1])
  })
})

describe('planCorrection: add-ons paid per night, week or month (SPEC 7.37.3)', () => {
  const addon = (over: Partial<LeaseAddon> = {}): LeaseAddon => ({ id: 'A1', org_id: 'o', created_at: '2026-10-17T00:00:00Z', lease_id: 'L1', name: 'Kasur tambahan', amount: 50_000, billing: 'per_period', ...over })
  const withAddons = (l: Lease, inv: Invoice, addons: LeaseAddon[], patch: Partial<CorrectionForm>, standardRate = 150_000) => {
    const base = correctionBase(l, [inv], [], [], addons)
    return planCorrection(base, { ...initialCorrection(base), ...patch }, { ...ctx, standardRate })
  }
  const bill = invoice({ addons_amount: 150_000, total_amount: 600_000 })

  it('a night more: the add-on follows the nights, the price stays', () => {
    // 3 x (150.000 + 50.000) = 600.000; 4 nights = 800.000 = 4 x 150.000 + 4 x 50.000
    const plan = withAddons(lease(), bill, [addon()], { checkoutDate: '2026-10-21', total: 800_000 })
    expect(plan.leasePatch).toEqual({ end_date: '2026-10-20' })
    expect(plan.invoicePatch).toEqual({ base_amount: 600_000, addons_amount: 200_000, discount_amount: 0, period_end: '2026-10-20', quantity: 4 })
    expect(plan.changes).toContainEqual({ key: 'addons', label: 'Biaya tambahan di tagihan', from: 'Rp 150.000', to: 'Rp 200.000' })
    expect(plan.warnings).toEqual([])
  })

  it('a week less, with a one-time add-on beside it: only the weekly part shrinks', () => {
    const weekly = lease({ period_type: 'weekly', price_per_period: 700_000, start_date: '2026-10-01', end_date: '2026-10-28' })
    const inv = invoice({ period_type: 'weekly', period_start: '2026-10-01', period_end: '2026-10-28', quantity: 4, base_amount: 2_800_000, addons_amount: 425_000, total_amount: 3_225_000 })
    const plan = withAddons(weekly, inv, [addon({ amount: 100_000 }), addon({ id: 'A2', amount: 25_000, billing: 'one_time' })], { checkoutDate: '2026-10-22', total: 2_425_000 }, 700_000)
    expect(plan.leasePatch).toEqual({ end_date: '2026-10-21' })
    expect(plan.invoicePatch).toMatchObject({ base_amount: 2_100_000, addons_amount: 325_000, quantity: 3 })
  })

  it('only the check-out saved, the total later: the same as in one save', () => {
    const first = withAddons(lease(), bill, [addon()], { checkoutDate: '2026-10-21' })
    expect(first.invoicePatch).toMatchObject({ base_amount: 400_000, addons_amount: 200_000, quantity: 4 })
    expect(first.warnings.map((w) => w.code)).toEqual(['total_mismatch'])
    const then = withAddons(lease({ end_date: '2026-10-20' }), { ...bill, ...first.invoicePatch }, [addon()], { total: 800_000 })
    expect(then.leasePatch).toEqual({})
    expect(then.invoicePatch).toEqual({ base_amount: 600_000, discount_amount: 0 })
  })

  it('add-ons that are not what the bill was made with stay as they are on it', () => {
    const plan = withAddons(lease(), bill, [addon({ amount: 70_000 })], { checkoutDate: '2026-10-21', total: 750_000 })
    expect(plan.invoicePatch).not.toHaveProperty('addons_amount')
  })

  it('a total that the add-ons alone already reach is refused, also when only the dates change', () => {
    const plan = withAddons(lease(), invoice({ base_amount: 50_000, addons_amount: 150_000, total_amount: 200_000 }), [addon()], { checkoutDate: '2026-10-21' })
    expect(plan.error).toContain('Total sewa harus lebih besar dari biaya tambahan')
  })
})

describe('planCorrection: slips that used to pass', () => {
  const monthly = (over: Partial<Lease> = {}) => lease({ period_type: 'monthly', price_per_period: 1_500_000, ...over })
  const month = (over: Partial<Invoice> = {}) => invoice({ period_type: 'monthly', quantity: 1, base_amount: 1_500_000, total_amount: 1_500_000, ...over })
  const rate = { standardRate: 1_500_000 }

  // Check-in 31 Jan: the second month is 28 Feb .. 30 Mar (the next one starts 31 Mar), one whole month
  it('a month of a stay that began on the 31st is a whole month: the price follows the total', () => {
    const l = monthly({ start_date: '2026-01-31', end_date: '2026-03-30' })
    const bill = month({ period_start: '2026-02-28', period_end: '2026-03-30' })
    const plan = run(l, [bill], [], { total: 1_600_000 }, rate)
    expect(plan.leasePatch).toEqual({ price_per_period: 1_600_000 })
    expect(plan.warnings).toEqual([])
    // two months instead of one: 28 Feb .. 29 Apr (the next one starts 30 Apr)
    expect(run(l, [bill], [], { total: 3_000_000, checkoutDate: '2026-04-30' }, rate)).toMatchObject({ error: null, leasePatch: { end_date: '2026-04-29' }, invoicePatch: { quantity: 2 } })
    // three nights less is no month
    const shorter = run(l, [bill], [], { checkoutDate: '2026-03-28' }, rate)
    expect(shorter.invoicePatch).not.toHaveProperty('quantity')
    expect(shorter.warnings.map((w) => w.message)).toEqual(['Lama menginap di tagihan menjadi 28 hari, tetapi totalnya masih Rp 1.500.000. Sudah benar?'])
  })

  it('a bill off the calendar of the check-in day counts from its own first day', () => {
    const l = monthly({ start_date: '2026-10-17', end_date: '2026-12-19' })
    const bill = month({ period_start: '2026-11-20', period_end: '2026-12-19' })
    expect(run(l, [bill], [], { total: 1_600_000 }, rate).leasePatch).toEqual({ price_per_period: 1_600_000 })
  })

  it('a bill of another unit: a zero too many in its total is asked about', () => {
    const l = monthly({ end_date: '2026-10-19' })
    const plan = run(l, [invoice()], [], { total: 4_500_000 }, rate)
    expect(plan.leasePatch).toEqual({})
    expect(plan.warnings.map((w) => w.message)).toEqual(['Total sewa berubah dari Rp 450.000 menjadi Rp 4.500.000. Sudah benar?'])
    expect(run(l, [invoice()], [], { total: 500_000 }, rate).warnings).toEqual([])
  })

  // billed to the night of 20 Okt, left early on 19 Okt; really left on 23 Okt: the nights of 21 and 22 Okt are not billed
  it('an ended stay corrected past its bill says which nights nobody billed', () => {
    const l = lease({ status: 'ended', checkout_date: '2026-10-19', end_date: '2026-10-18' })
    const bill = invoice({ period_end: '2026-10-20', quantity: 4, base_amount: 600_000, total_amount: 600_000 })
    const plan = run(l, [bill], [pay(600_000)], { checkoutDate: '2026-10-23' }, { today: '2026-10-24' })
    expect(plan.error).toBeNull()
    expect(plan.invoicePatch).toBeNull()
    expect(plan.warnings.map((w) => w.message)).toEqual(['Tagihan hanya sampai 21 Okt 2026: 2 malam sesudahnya belum ditagih. Beri tahu pemilik.'])
    expect(plan.moneyText).toBe('Tidak ada selisih di tagihan, tetapi 2 malam belum ditagih')
    expect(skippedWarnings(plan)).toEqual(['ada malam yang belum ditagih'])
    expect(run(l, [bill], [pay(500_000)], { checkoutDate: '2026-10-23' }, { today: '2026-10-24' }).moneyText).toBe('Kurang bayar Rp 100.000: tagih ke penyewa; 2 malam belum ditagih')
    // within the bill: as before
    expect(run(l, [bill], [pay(600_000)], { checkoutDate: '2026-10-21' }, { today: '2026-10-24' })).toMatchObject({ warnings: [], moneyText: 'Tidak ada selisih uang' })
  })

  // 3 months paid as 2 (1 free): base 4.500.000 - 1.500.000. Shortened to one month of Rp 1.500.000: no free month is left,
  // so a later correction to Rp 1.600.000 is Rp 1.600.000 a month, not twice that
  it('a bonus stay shortened until the free month no longer fits drops the bonus', () => {
    const l = monthly({ end_date: '2027-01-16' })
    const bill = month({ period_end: '2027-01-16', quantity: 3, base_amount: 4_500_000, discount_amount: 1_500_000, total_amount: 3_000_000 })
    const one = run(l, [bill], [], { total: 1_500_000, checkoutDate: '2026-11-17' }, rate)
    expect(one.invoicePatch).toEqual({ base_amount: 1_500_000, discount_amount: 0, period_end: '2026-11-16', quantity: 1 })
    expect(one.leasePatch).toEqual({ end_date: '2026-11-16' })
    const later = { ...bill, ...one.invoicePatch, total_amount: 1_500_000 } as Invoice
    expect(run({ ...l, end_date: '2026-11-16' }, [later], [], { total: 1_600_000 }, rate)).toMatchObject({ leasePatch: { price_per_period: 1_600_000 }, invoicePatch: { base_amount: 1_600_000, discount_amount: 0 } })
    // the two paid months stay, the free one goes, the total is as it was
    const two = run(l, [bill], [], { checkoutDate: '2026-12-17' }, rate)
    expect(two.invoicePatch).toEqual({ base_amount: 3_000_000, discount_amount: 0, period_end: '2026-12-16', quantity: 2 })
    expect(two.warnings.map((w) => w.code)).toEqual(['date_shift'])
  })

  it('an agreed deposit cleared to nothing is asked about', () => {
    expect(run(lease(), [invoice()], [], { deposit: 0 }).warnings.map((w) => w.message)).toEqual(['Deposit disepakati berubah dari Rp 100.000 menjadi Rp 0. Sudah benar?'])
    expect(run(lease({ deposit_amount: 0 }), [invoice()], [], { deposit: 100_000 }).warnings).toEqual([])
  })
})

describe('planCorrection: what a question or the money line must not leave out (SPEC 7.37.2)', () => {
  const FEES = { base_amount: 540_000, extra_amount: 60_000, total_amount: 600_000 }
  const electric = () => lease({ price_per_period: 180_000 })

  // Worked by hand: 3 x 180.000 + 60.000 listrik = 600.000. Four nights: 4 x 180.000 + 60.000 = 780.000.
  it('a bill with other charges: the sum asked about includes them, and following it keeps the price', () => {
    const asked = run(electric(), [invoice(FEES)], [], { checkoutDate: '2026-10-21' }, { standardRate: 180_000 })
    expect(asked.warnings.map((w) => w.message)).toEqual(['4 malam × Rp 180.000 ditambah biaya lain Rp 60.000 = Rp 780.000, Anda mengisi Rp 600.000.'])
    const followed = run(electric(), [invoice(FEES)], [], { checkoutDate: '2026-10-21', total: 780_000 }, { standardRate: 180_000 })
    expect(followed.warnings).toEqual([])
    expect(followed.leasePatch).toEqual({ end_date: '2026-10-20' })
  })

  it('a total that changed a lot is quoted as the field shows it', () => {
    const plan = run(electric(), [invoice(FEES)], [], { total: 6_000_000 }, { standardRate: 180_000 })
    expect(plan.warnings.map((w) => w.message)).toContain('Total berubah dari Rp 600.000 menjadi Rp 6.000.000. Sudah benar?')
  })

  it('an ended stay corrected to before its last bill names that bill and its money', () => {
    const ended = lease({ status: 'ended', checkout_date: '2026-10-23', end_date: '2026-10-22', price_per_period: 180_000 })
    const first = invoice({ base_amount: 540_000, total_amount: 540_000 })
    const last = invoice({ id: 'I2', invoice_number: 'INV-202610-0002', period_start: '2026-10-20', period_end: '2026-10-22', base_amount: 540_000, total_amount: 540_000 })
    const paid = [pay(540_000), pay(540_000, { id: 'P2', invoice_id: 'I2' })]
    const plan = run(ended, [first, last], paid, { checkoutDate: '2026-10-20' }, { today: '2026-10-24', standardRate: 180_000 })
    expect(plan.error).toBeNull()
    expect(plan.warnings.map((w) => w.code)).toEqual(['billed_after_checkout'])
    expect(plan.warnings[0]!.message).toContain('Rp 540.000')
    expect(plan.moneyText).toBe('Tagihan Rp 540.000 untuk malam sesudah tanggal keluar masih ada: tanyakan pemilik')
    expect(skippedWarnings(plan)).toEqual(['ada tagihan sesudah tanggal keluar'])
  })

  it('one unpaid bill is not named twice: neither owed by the tenant nor as two debts', () => {
    const ended = lease({ status: 'ended', checkout_date: '2026-10-19', end_date: '2026-10-18', price_per_period: 180_000 })
    const only = invoice({ period_end: '2026-10-18', quantity: 2, base_amount: 360_000, total_amount: 360_000, status: 'unpaid' })
    const plan = run(ended, [only], [], { checkoutDate: '2026-10-17' }, { standardRate: 180_000 })
    expect(plan.moneyText).toBe('Tagihan Rp 360.000 untuk malam sesudah tanggal keluar masih ada: tanyakan pemilik')
  })

  it('a deposit below 0 is refused', () => {
    expect(run(lease(), [invoice()], [], { deposit: -100_000 }).error).toBe('Deposit tidak boleh negatif.')
  })
})

// the check-out sheet starts on the planned day: a correction does not move it, so it is said
describe('planCorrection: a planned check-out that stays behind', () => {
  const planned = lease({ planned_checkout_date: '2026-10-20' })

  it('a check-out day corrected away from the plan is asked about, naming the plan', () => {
    const plan = run(planned, [invoice()], [pay(450_000)], { total: 900_000, checkoutDate: '2026-10-23' })
    expect(plan.error).toBeNull()
    expect(plan.warnings.map((w) => w.message)).toEqual([
      'Rencana keluar masih 20 Okt 2026 dan tidak ikut berubah. Saat check-out, ganti tanggalnya menjadi tanggal keluar yang benar.',
    ])
    expect(skippedWarnings(plan)).toEqual(['rencana keluar tidak sama'])
  })

  it('nothing is said when the day is the plan, or when no date changes', () => {
    expect(run(lease({ planned_checkout_date: '2026-10-21' }), [invoice()], [], { total: 600_000, checkoutDate: '2026-10-21' }).warnings).toEqual([])
    expect(run(planned, [invoice()], [], { total: 480_000 }).warnings).toEqual([])
  })
})

describe('cancelledText', () => {
  it('with money recorded it says what a second check-in does; without money it does not', () => {
    expect(cancelledText(120_000)).toContain('uangnya akan tercatat dua kali')
    expect(cancelledText(0)).not.toContain('dua kali')
  })
})

describe('checkinTooOldToCancel', () => {
  it('by the day it started and the day it was entered, at most 7 days', () => {
    const entered = (start_date: string, created_at: string) => checkinTooOldToCancel({ start_date, created_at }, '2026-10-24')
    expect(entered('2026-10-17', '2026-10-17T05:00:00Z')).toBe(false)
    expect(entered('2026-10-16', '2026-10-24T05:00:00Z')).toBe(true)
    expect(entered('2026-10-30', '2026-10-16T05:00:00Z')).toBe(true)
  })
})

describe('correctionDataChanged', () => {
  const base = correctionBase(lease(), [invoice()], [pay(450_000)])
  it('same rows: false; a new price, total or payment: true', () => {
    expect(correctionDataChanged(base, lease(), [invoice()], [pay(450_000)])).toBe(false)
    expect(correctionDataChanged(base, lease({ price_per_period: 1 }), [invoice()], [pay(450_000)])).toBe(true)
    expect(correctionDataChanged(base, lease(), [invoice({ total_amount: 1 })], [pay(450_000)])).toBe(true)
    expect(correctionDataChanged(base, lease(), [invoice()], [pay(450_000), pay(1)])).toBe(true)
    expect(correctionDataChanged(base, lease(), [invoice()], [pay(450_000), pay(1, { invoice_id: null, kind: 'deposit' })])).toBe(true)
  })

  it('a payment whose method, day or note was changed elsewhere, its amount the same: true', () => {
    expect(correctionDataChanged(base, lease(), [invoice()], [pay(450_000, { method: 'transfer' })])).toBe(true)
    expect(correctionDataChanged(base, lease(), [invoice()], [pay(450_000, { paid_at: '2026-10-18' })])).toBe(true)
    expect(correctionDataChanged(base, lease(), [invoice()], [pay(450_000, { notes: 'lewat BCA' })])).toBe(true)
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
