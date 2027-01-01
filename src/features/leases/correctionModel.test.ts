import { describe, expect, it } from 'vitest'
import type { Invoice, Lease, Payment } from '../../types/db'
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
