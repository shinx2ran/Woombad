import { describe, expect, it } from 'vitest'
import { periodEnd } from './period'
import { implausiblePrice } from './priceCheck'
import {
  chargeAmountWarning,
  entryDateWarning,
  paymentLowWarning,
  DATE_SHIFT_DAYS,
  DEPOSIT_HIGH_PERIODS,
  DEPOSIT_LOW,
  LONG_STAY_MAX,
  RATE_HIGH_MULTIPLE,
  RATE_LOW_SHARE,
  START_FUTURE_DAYS,
  START_PAST_DAYS,
  TOTAL_SHIFT_HIGH_MULTIPLE,
  TOTAL_SHIFT_LOW_SHARE,
  depositReceivedWarning,
  depositWarning,
  expenseAmountWarning,
  shiftWarning,
  stayWarnings,
  type StayCheckInput,
  type StayPrevious,
  type StayWarningCode,
} from './stayCheck'

const TODAY = '2027-01-01'

/** 1 night today at the room rate: nothing to ask. */
const checkin = (patch: Partial<StayCheckInput> = {}): StayCheckInput => ({
  mode: 'checkin',
  periodType: 'daily',
  startDate: TODAY,
  endDate: TODAY,
  pricePerPeriod: 200_000,
  total: 200_000,
  standardRate: 200_000,
  today: TODAY,
  ...patch,
})

const saved: StayPrevious = { startDate: '2026-12-01', endDate: '2026-12-31', pricePerPeriod: 1_800_000, total: 1_800_000 }

/** A correction of December's monthly stay that changes nothing. */
const correction = (patch: Partial<StayCheckInput> = {}): StayCheckInput => ({
  mode: 'correction',
  periodType: 'monthly',
  startDate: saved.startDate,
  endDate: saved.endDate,
  pricePerPeriod: 1_800_000,
  total: 1_800_000,
  standardRate: 1_800_000,
  today: TODAY,
  previous: saved,
  leaseStatus: 'active',
  ...patch,
})

const codes = (input: StayCheckInput): StayWarningCode[] => stayWarnings(input).map((w) => w.code)
const message = (input: StayCheckInput, code: StayWarningCode) => stayWarnings(input).find((w) => w.code === code)?.message

describe('ordinary cases raise nothing', () => {
  it.each<[string, StayCheckInput]>([
    ['1 night at the room rate', checkin()],
    ['1 month at 0.94x the rate', checkin({ periodType: 'monthly', endDate: '2027-01-31', pricePerPeriod: 1_700_000, total: 1_700_000, standardRate: 1_800_000 })],
    ['3 nights at 0.93x the rate', checkin({ endDate: '2027-01-03', pricePerPeriod: 280_000, total: 840_000, standardRate: 300_000 })],
    ['1 week at the rate', checkin({ periodType: 'weekly', endDate: '2027-01-07', pricePerPeriod: 900_000, total: 900_000, standardRate: 900_000 })],
    ['a total split unevenly over 3 nights', checkin({ endDate: '2027-01-03', pricePerPeriod: 116_667, total: 350_000, standardRate: 120_000 })],
    ['no room rate and no total', checkin({ standardRate: null, total: null })],
    ['a correction that changes nothing', correction()],
  ])('%s', (_name, input) => {
    expect(stayWarnings(input)).toEqual([])
  })
})

describe('price_vs_rate', () => {
  const rate = 300_000
  const at = (price: number) => checkin({ pricePerPeriod: price, total: price, standardRate: rate })

  it.each<[string, number, boolean]>([
    ['exactly 75 %', rate * RATE_LOW_SHARE, false],
    ['just above 75 %', rate * RATE_LOW_SHARE + 1, false],
    ['just below 75 %', rate * RATE_LOW_SHARE - 1, true],
    ['exactly 175 %', rate * RATE_HIGH_MULTIPLE, false],
    ['just below 175 %', rate * RATE_HIGH_MULTIPLE - 1, false],
    ['just above 175 %', rate * RATE_HIGH_MULTIPLE + 1, true],
    ['exactly 5x (still not a typo)', rate * 5, true],
  ])('%s', (_name, price, expected) => {
    expect(codes(at(price))).toEqual(expected ? ['price_vs_rate'] : [])
  })

  it('names both figures, per the period type', () => {
    expect(message(at(200_000), 'price_vs_rate')).toBe('Tarif kamar ini Rp 300.000 / malam, Anda mengisi Rp 200.000 / malam.')
    expect(message(checkin({ periodType: 'weekly', endDate: '2027-01-07', standardRate: 900_000, pricePerPeriod: 500_000, total: 500_000 }), 'price_vs_rate')).toBe(
      'Tarif kamar ini Rp 900.000 / minggu, Anda mengisi Rp 500.000 / minggu.',
    )
    expect(message(checkin({ periodType: 'monthly', endDate: '2027-01-31', standardRate: 1_800_000, pricePerPeriod: 1_000_000, total: 1_000_000 }), 'price_vs_rate')).toBe(
      'Tarif kamar ini Rp 1.800.000 / bulan, Anda mengisi Rp 1.000.000 / bulan.',
    )
  })

  it.each<[string, number, number]>([
    ['a zero too many', 2_000_000, 300_000],
    ['just above 5x', rate * 5 + 1, rate],
    ['a zero missing', 30_000, 300_000],
    ['the floor against a low rate', 50_000, 100_000],
  ])('stays silent when implausiblePrice already asks: %s', (_name, price, standardRate) => {
    expect(implausiblePrice(price, standardRate, 'malam')).not.toBeNull()
    expect(codes(checkin({ pricePerPeriod: price, total: price, standardRate }))).toEqual([])
  })

  it.each([null, 0, -1, Number.NaN])('needs a room rate (%s)', (standardRate) => {
    expect(codes(checkin({ standardRate }))).toEqual([])
  })
})

describe('total_mismatch', () => {
  const nights3 = (total: number | null, patch: Partial<StayCheckInput> = {}) =>
    checkin({ endDate: '2027-01-03', pricePerPeriod: 250_000, standardRate: 250_000, total, ...patch })

  it.each<[string, number, boolean]>([
    ['exact', 750_000, false],
    ['3 rupiah over (= quantity)', 750_003, false],
    ['3 rupiah under', 749_997, false],
    ['4 rupiah over', 750_004, true],
    ['4 rupiah under', 749_996, true],
  ])('%s', (_name, total, expected) => {
    expect(codes(nights3(total))).toEqual(expected ? ['total_mismatch'] : [])
  })

  it('shows the sum', () => {
    expect(message(nights3(500_000), 'total_mismatch')).toBe('3 malam × Rp 250.000 = Rp 750.000, Anda mengisi Rp 500.000.')
  })

  it("uses the caller's quantity over the dates (bonus periods are not paid for)", () => {
    const thirteenMonths = { periodType: 'monthly' as const, endDate: '2028-01-31', pricePerPeriod: 1_800_000, standardRate: 1_800_000, total: 21_600_000 }
    expect(codes(checkin({ ...thirteenMonths, quantity: 12 }))).toEqual([])
    expect(codes(checkin(thirteenMonths))).toEqual(['total_mismatch'])
  })

  it.each<[string, PeriodCase]>([
    ['daily over a leap day', ['daily', '2028-02-28', '2028-02-29', 2]],
    ['daily over a month end', ['daily', '2027-02-28', '2027-03-01', 2]],
    ['weekly over a month end', ['weekly', '2027-01-25', '2027-02-07', 2]],
    ['monthly from 31 Jan, common year', ['monthly', '2027-01-31', '2027-02-27', 1]],
    ['monthly from 31 Jan, leap year', ['monthly', '2028-01-31', '2028-02-28', 1]],
    ['monthly from 29 Feb', ['monthly', '2028-02-29', '2028-03-28', 1]],
  ])('counts the periods from the dates: %s', (_name, [periodType, startDate, endDate, quantity]) => {
    const input = checkin({ periodType, startDate, endDate, today: startDate, pricePerPeriod: 500_000, standardRate: 500_000, total: 500_000 * quantity })
    expect(codes(input)).toEqual([])
    expect(codes({ ...input, total: 500_000 * (quantity + 1) })).toEqual(['total_mismatch'])
  })

  it.each<[string, Partial<StayCheckInput>]>([
    ['no total', { total: null }],
    ['total 0', { total: 0 }],
    ['total not a number', { total: Number.NaN }],
    ['price not a number', { pricePerPeriod: Number.NaN }],
    ['quantity 0', { quantity: 0 }],
    ['quantity not a number', { quantity: Number.NaN }],
    ['no end date', { endDate: '' }],
    ['end before start', { endDate: '2026-12-20' }],
    ['impossible date', { endDate: '2027-02-30' }],
  ])('invalid or missing: %s', (_name, patch) => {
    expect(codes(nights3(500_000, patch))).toEqual([])
  })
})

type PeriodCase = [StayCheckInput['periodType'], string, string, number]

describe('long_stay', () => {
  const stay = (periodType: StayCheckInput['periodType'], quantity: number) =>
    checkin({ periodType, endDate: periodEnd(TODAY, periodType, quantity), total: 200_000 * quantity })

  it.each<[StayCheckInput['periodType'], number]>([
    ['daily', LONG_STAY_MAX.daily],
    ['weekly', LONG_STAY_MAX.weekly],
    ['monthly', LONG_STAY_MAX.monthly],
  ])('%s: asks above %i periods only', (periodType, max) => {
    expect(codes(stay(periodType, max - 1))).toEqual([])
    expect(codes(stay(periodType, max))).toEqual([])
    expect(codes(stay(periodType, max + 1))).toEqual(['long_stay'])
  })

  it('names the length', () => {
    expect(message(stay('daily', 20), 'long_stay')).toBe('Sewa harian 20 malam. Mungkin seharusnya mingguan atau bulanan?')
    expect(message(stay('weekly', 9), 'long_stay')).toBe('Sewa mingguan 9 minggu. Mungkin seharusnya bulanan?')
    expect(message(stay('monthly', 25), 'long_stay')).toBe('Sewa bulanan 25 bulan. Tanggalnya sudah benar?')
  })
})

describe('start_past / start_future', () => {
  const from = (startDate: string, today = TODAY) => checkin({ startDate, endDate: startDate, today })

  it.each<[string, string, string, StayWarningCode[]]>([
    [`${START_PAST_DAYS - 1} days ago`, '2026-12-30', TODAY, []],
    [`${START_PAST_DAYS} days ago`, '2026-12-29', TODAY, []],
    [`${START_PAST_DAYS + 1} days ago`, '2026-12-28', TODAY, ['start_past']],
    [`${START_FUTURE_DAYS - 1} days ahead`, '2027-01-30', TODAY, []],
    [`${START_FUTURE_DAYS} days ahead`, '2027-01-31', TODAY, []],
    [`${START_FUTURE_DAYS + 1} days ahead`, '2027-02-01', TODAY, ['start_future']],
    ['3 days ago over a leap day', '2028-02-28', '2028-03-02', []],
    ['4 days ago over a leap day', '2028-02-27', '2028-03-02', ['start_past']],
  ])('%s', (_name, startDate, today, expected) => {
    expect(codes(from(startDate, today))).toEqual(expected)
  })

  it('names the date and the distance', () => {
    expect(message(from('2026-12-26'), 'start_past')).toBe('Tanggal check-in 26 Des 2026 sudah 6 hari yang lalu. Sudah benar?')
    expect(message(from('2027-02-15'), 'start_future')).toBe('Tanggal check-in 15 Feb 2027 masih 45 hari lagi. Sudah benar?')
  })

  it('is not asked in a correction, and needs both dates', () => {
    expect(codes(correction({ startDate: '2026-06-01', endDate: '2026-06-30', previous: null }))).toEqual([])
    expect(codes(from(''))).toEqual([])
    expect(codes(checkin({ startDate: '2026-06-01', endDate: '2026-06-01', today: '' }))).toEqual([])
  })
})

describe('date_shift', () => {
  it.each<[string, Partial<StayCheckInput>, boolean]>([
    ['start 6 days later', { startDate: '2026-12-07' }, false],
    [`start ${DATE_SHIFT_DAYS} days later`, { startDate: '2026-12-08' }, false],
    ['start 8 days later', { startDate: '2026-12-09' }, true],
    ['start 8 days earlier', { startDate: '2026-11-23' }, true],
    ['end 7 days earlier', { endDate: '2026-12-24' }, false],
    ['end 8 days earlier', { endDate: '2026-12-23' }, true],
    ['end 8 days later', { endDate: '2027-01-08' }, true],
    ['no end date', { endDate: '' }, false],
  ])('%s', (_name, patch, expected) => {
    expect(codes(correction(patch)).includes('date_shift')).toBe(expected)
  })

  it('counts calendar days over a month end and a leap day', () => {
    const moved = (from: string, to: string) =>
      codes(correction({ periodType: 'daily', startDate: to, endDate: to, total: null, previous: { ...saved, startDate: from, endDate: from } }))
    expect(moved('2027-02-25', '2027-03-04')).toEqual([])
    expect(moved('2027-02-25', '2027-03-05')).toEqual(['date_shift'])
    expect(moved('2028-02-25', '2028-03-03')).toEqual([])
    expect(moved('2028-02-25', '2028-03-04')).toEqual(['date_shift'])
  })

  it('names old and new dates, the end as the check-out day', () => {
    expect(message(correction({ startDate: '2026-12-15' }), 'date_shift')).toBe('Tanggal check-in berubah dari 1 Des 2026 ke 15 Des 2026. Sudah benar?')
    expect(message(correction({ endDate: '2026-12-15' }), 'date_shift')).toBe('Tanggal check-out berubah dari 1 Jan 2027 ke 16 Des 2026. Sudah benar?')
    expect(message(correction({ startDate: '2026-11-01', endDate: '2026-11-30' }), 'date_shift')).toBe(
      'Tanggal check-in berubah dari 1 Des 2026 ke 1 Nov 2026, dan check-out berubah dari 1 Jan 2027 ke 1 Des 2026. Sudah benar?',
    )
  })

  it('needs the previous values and correction mode', () => {
    expect(codes(correction({ startDate: '2026-12-15', previous: null }))).toEqual([])
    expect(codes(correction({ mode: 'checkin', startDate: TODAY, endDate: '2027-01-31' }))).toEqual([])
  })
})

describe('checkout_future', () => {
  // a daily stay that ended: the check-out day is endDate + 1
  const ended = (endDate: string, patch: Partial<StayCheckInput> = {}) =>
    correction({
      periodType: 'daily',
      startDate: '2026-12-28',
      endDate,
      total: null,
      standardRate: null,
      leaseStatus: 'ended',
      previous: { ...saved, startDate: '2026-12-28', endDate: '2026-12-29' },
      ...patch,
    })

  it.each<[string, string, boolean]>([
    ['check-out yesterday', '2026-12-30', false],
    ['check-out today', '2026-12-31', false],
    ['check-out tomorrow', '2027-01-01', true],
  ])('%s', (_name, endDate, expected) => {
    expect(codes(ended(endDate)).includes('checkout_future')).toBe(expected)
  })

  it('names the check-out day', () => {
    expect(message(ended('2027-01-02'), 'checkout_future')).toBe('Sewa ini sudah selesai, tetapi tanggal check-out 3 Jan 2027 belum tiba. Sudah benar?')
  })

  it('only for an ended lease, and only for a check-out day this correction changes', () => {
    expect(codes(ended('2027-01-02', { leaseStatus: 'active' }))).toEqual([])
    expect(codes(ended('2027-01-02', { previous: { ...saved, startDate: '2026-12-28', endDate: '2027-01-02' } }))).toEqual([])
  })
})

describe('price_shift', () => {
  // no room rate and no quantity-based sum in the way: only the change of the total is asked about
  const to = (total: number | null, previousTotal: number | null = 1_000_000) =>
    correction({ total, pricePerPeriod: total ?? 1_000_000, standardRate: null, previous: { ...saved, total: previousTotal } })

  it.each<[string, number, boolean]>([
    ['exactly half', 1_000_000 * TOTAL_SHIFT_LOW_SHARE, false],
    ['just above half', 500_001, false],
    ['just below half', 499_999, true],
    ['exactly double', 1_000_000 * TOTAL_SHIFT_HIGH_MULTIPLE, false],
    ['just below double', 1_999_999, false],
    ['just above double', 2_000_001, true],
  ])('%s', (_name, total, expected) => {
    expect(codes(to(total))).toEqual(expected ? ['price_shift'] : [])
  })

  it('names both totals', () => {
    expect(message(to(3_000_000), 'price_shift')).toBe('Total berubah dari Rp 1.000.000 menjadi Rp 3.000.000. Sudah benar?')
  })

  it('needs both totals', () => {
    expect(codes(to(null))).toEqual([])
    expect(codes(to(3_000_000, null))).toEqual([])
    expect(codes(to(3_000_000, 0))).toEqual([])
    expect(codes(to(0))).toEqual([])
  })
})

describe('a one-off discount', () => {
  it('belongs to the sum: 3 nights x 150.000 less 50.000 is 400.000', () => {
    const stay = correction({ periodType: 'daily', quantity: 3, pricePerPeriod: 150_000, standardRate: 150_000, total: 400_000, discount: 50_000, previous: { ...saved, total: 400_000 } })
    expect(codes(stay)).toEqual([])
    expect(codes({ ...stay, discount: 0 })).toEqual(['total_mismatch'])
    expect(message({ ...stay, total: 350_000 }, 'total_mismatch')).toBe('3 malam × Rp 150.000 dikurangi diskon Rp 50.000 = Rp 400.000, Anda mengisi Rp 350.000.')
  })
})

describe('partial_period', () => {
  const partial = (patch: Partial<StayCheckInput> = {}) => correction({ endDate: '2027-01-03', quantity: 1, partial: { periods: 1, days: 3, moved: true }, ...patch })
  it('a stay that became a month and some days at the same total is asked about, without a sum that means nothing', () => {
    expect(codes(partial())).toEqual(['partial_period'])
    expect(message(partial(), 'partial_period')).toBe('Lama menginap di tagihan menjadi 1 bulan 3 hari, tetapi totalnya masih Rp 1.800.000. Sudah benar?')
    expect(message(partial({ partial: { periods: 0, days: 20, moved: true } }), 'partial_period')).toContain('menjadi 20 hari, tetapi')
  })
  it('not with a new total, nor when the dates stay', () => {
    expect(codes(partial({ total: 2_000_000 }))).toEqual([])
    expect(codes(partial({ partial: { periods: 1, days: 3, moved: false } }))).toEqual([])
    expect(codes(partial({ total: 20_000_000 }))).toEqual(['price_shift'])
  })
})

describe('deposit', () => {
  it.each(['daily', 'weekly', 'monthly'] as const)('%s: a zero too many is asked about, the edge passes', (type) => {
    const max = 1_000_000 * DEPOSIT_HIGH_PERIODS[type]
    expect(depositWarning(max, 1_000_000, type)).toBeNull()
    expect(depositWarning(max + 1, 1_000_000, type)?.code).toBe('deposit_high')
  })
  it('a zero too few; none at all is no question', () => {
    expect(depositWarning(DEPOSIT_LOW - 1, 150_000, 'daily')?.code).toBe('deposit_low')
    expect(depositWarning(DEPOSIT_LOW, 150_000, 'daily')).toBeNull()
    expect([0, null, undefined, Number.NaN].map((d) => depositWarning(d, 150_000, 'daily'))).toEqual([null, null, null, null])
  })
  it('the usual Rp 500.000 typed as Rp 50.000 is asked about for a week or a month; for one night it is ordinary', () => {
    expect(depositWarning(50_000, 1_700_000, 'monthly')?.message).toBe('Deposit Rp 50.000 sangat kecil. Kurang angka nol?')
    expect(depositWarning(50_000, 900_000, 'weekly')?.code).toBe('deposit_low')
    expect(depositWarning(50_001, 1_700_000, 'monthly')).toBeNull()
  })
  it('received: more than agreed or under half of what is missing is asked about, what was agreed is not', () => {
    const got = (amount: number, agreed = 500_000, received = 0) => depositReceivedWarning({ amount, agreed, received, pricePerPeriod: 1_700_000, periodType: 'monthly' })
    expect(got(500_000)).toBeNull()
    expect(got(250_000)).toBeNull()
    expect(got(5_000_000)).toBe('Deposit yang disepakati Rp 500.000, tetapi yang diterima menjadi Rp 5.000.000. Kelebihan angka nol?')
    expect(got(50_000)).toBe('Deposit yang belum diterima Rp 500.000, Anda mengisi Rp 50.000. Kurang angka nol?')
    // the rest of a deposit received in parts
    expect(got(200_000, 500_000, 300_000)).toBeNull()
    expect(got(500_000, 500_000, 500_000)).toBe('Deposit yang disepakati Rp 500.000, tetapi yang diterima menjadi Rp 1.000.000. Kelebihan angka nol?')
    // nothing agreed: against the rent, as at the check-in
    expect(got(500_000, 0)).toBeNull()
    expect(got(5_000_000, 0)).toContain('besar sekali dibanding harga sewa Rp 1.700.000 / bulan')
    expect(got(0)).toBeNull()
  })
  // everyday amounts with a zero too many (200.000, 450.000) or too few (20.000)
  it('an expense above Rp 1.000.000 or below Rp 5.000 is asked about; wages and refunds only above Rp 5.000.000', () => {
    for (const amount of [5_000, 150_000, 1_000_000, 0]) expect(expenseAmountWarning(amount)).toBeNull()
    expect(expenseAmountWarning(2_000_000)).toBe('Pengeluaran Rp 2.000.000 besar sekali. Kelebihan angka nol?')
    expect(expenseAmountWarning(4_500_000, 'maintenance')).toContain('Kelebihan angka nol?')
    for (const amount of [200, 2_000, 4_999]) expect(expenseAmountWarning(amount)).toContain('sangat kecil. Kurang angka nol?')
    for (const category of ['wages', 'deposit_refund', 'rent_refund'] as const) {
      expect(expenseAmountWarning(5_000_000, category)).toBeNull()
      expect(expenseAmountWarning(5_000_001, category)).toContain('Kelebihan angka nol?')
      expect(expenseAmountWarning(3_000, category)).toContain('Kurang angka nol?')
    }
  })
  it('is part of the questions of a check-in', () => {
    expect(codes(checkin({ deposit: 200_000 }))).toEqual([])
    expect(codes(checkin({ deposit: 2_000_000 }))).toEqual(['deposit_high'])
    expect(message(checkin({ deposit: 2_000_000 }), 'deposit_high')).toBe('Deposit Rp 2.000.000 besar sekali dibanding harga sewa Rp 200.000 / malam. Kelebihan angka nol?')
  })
  it('a corrected amount far from the saved one', () => {
    expect(shiftWarning('received_shift', 'Uang sewa diterima', 450_000, 45_000)?.message).toBe('Uang sewa diterima berubah dari Rp 450.000 menjadi Rp 45.000. Sudah benar?')
    expect([225_000, 900_000, 0].map((n) => shiftWarning('received_shift', 'x', 450_000, n))).toEqual([null, null, null])
    expect(shiftWarning('deposit_shift', 'Deposit', 0, 200_000)).toBeNull()
  })
})

describe('order', () => {
  it('lists the warnings of a check-in in a fixed order', () => {
    const input = checkin({ startDate: '2026-12-01', endDate: '2026-12-20', pricePerPeriod: 100_000, total: 500_000 })
    expect(codes(input)).toEqual(['price_vs_rate', 'total_mismatch', 'long_stay', 'start_past'])
  })

  it('lists the warnings of a correction in a fixed order, each once', () => {
    const input = correction({ periodType: 'daily', startDate: '2026-12-20', endDate: '2027-01-10', pricePerPeriod: 100_000, total: 500_000, standardRate: 200_000, leaseStatus: 'ended' })
    expect(codes(input)).toEqual(['price_vs_rate', 'total_mismatch', 'long_stay', 'date_shift', 'checkout_future', 'price_shift'])
  })
})

describe('entryDateWarning: a check-out, payment or expense date that looks mistyped (SPEC 7.38)', () => {
  it('nothing for today, a few days ahead or a couple of months back', () => {
    for (const date of ['2026-10-22', '2026-10-25', '2026-08-23']) expect(entryDateWarning('pengeluaran', date, '2026-10-22'), date).toBeNull()
    for (const date of ['2026-10-22', '2026-10-25', '2026-10-15']) expect(entryDateWarning('check-out', date, '2026-10-22'), date).toBeNull()
  })

  it('a check-out one month too early is asked about: the paid nights after it would be given up', () => {
    expect(entryDateWarning('check-out', '2026-12-01', '2027-01-01')).toBe('Tanggal check-out 1 Des 2026 sudah 31 hari yang lalu. Sudah benar?')
    expect(entryDateWarning('check-out', '2026-10-14', '2026-10-22')).toContain('8 hari yang lalu')
  })

  it('a charge to be paid later', () => {
    expect(entryDateWarning('biaya', '2036-10-18', '2026-10-18')).toBe('Tanggal biaya 18 Okt 2036 masih 3653 hari lagi. Sudah benar?')
    expect(entryDateWarning('biaya', '2026-10-21', '2026-10-18')).toBeNull()
  })

  it('a year typed one off is asked about, named with its year', () => {
    expect(entryDateWarning('check-out', '2027-10-22', '2026-10-22')).toBe('Tanggal check-out 22 Okt 2027 masih 365 hari lagi. Sudah benar?')
    expect(entryDateWarning('bayar', '2025-10-22', '2026-10-22')).toBe('Tanggal bayar 22 Okt 2025 sudah 365 hari yang lalu. Sudah benar?')
    expect(entryDateWarning('pengeluaran', '2026-10-26', '2026-10-22')).toContain('4 hari lagi')
    expect(entryDateWarning('pengeluaran', '2026-08-22', '2026-10-22')).toContain('61 hari yang lalu')
  })

  it('a payment one month off is asked about; a week back is not', () => {
    expect(entryDateWarning('bayar', '2026-09-22', '2026-10-22')).toBe('Tanggal bayar 22 Sep 2026 sudah 30 hari yang lalu. Sudah benar?')
    expect(entryDateWarning('bayar', '2026-10-15', '2026-10-22')).toBeNull()
    expect(entryDateWarning('bayar', '2026-10-14', '2026-10-22')).toContain('8 hari yang lalu')
  })

  it('an empty or half-typed date raises nothing', () => {
    expect(entryDateWarning('bayar', '', '2026-10-22')).toBeNull()
  })
})

describe('a slip of a zero in a charge or a payment (SPEC 7.38)', () => {
  it('a charge of Rp 50.000 typed with one zero too many is asked about', () => {
    expect(chargeAmountWarning(50_000)).toBeNull()
    expect(chargeAmountWarning(5_000)).toBe('Biaya tambahan Rp 5.000 sangat kecil. Kurang angka nol?')
    expect(chargeAmountWarning(9_999)).not.toBeNull()
    expect(chargeAmountWarning(10_000)).toBeNull()
    expect(chargeAmountWarning(0)).toBeNull()
    expect(chargeAmountWarning(499_000)).toBeNull()
    expect(chargeAmountWarning(500_000)).toBe('Biaya tambahan Rp 500.000 besar sekali. Kelebihan angka nol?')
  })

  it('a payment of a tenth of the rest of the bill, or less, is asked about', () => {
    expect(paymentLowWarning(54_000, 540_000)).toBe('Sisa tagihan Rp 540.000, Anda mengisi Rp 54.000. Kurang angka nol?')
    expect(paymentLowWarning(55_000, 540_000)).toBeNull()
    expect(paymentLowWarning(540_000, 540_000)).toBeNull()
    expect(paymentLowWarning(0, 540_000)).toBeNull()
  })
})
