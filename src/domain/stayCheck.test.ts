import { describe, expect, it } from 'vitest'
import { periodEnd } from './period'
import { implausiblePrice } from './priceCheck'
import {
  DATE_SHIFT_DAYS,
  LONG_STAY_MAX,
  RATE_HIGH_MULTIPLE,
  RATE_LOW_SHARE,
  START_FUTURE_DAYS,
  START_PAST_DAYS,
  TOTAL_SHIFT_HIGH_MULTIPLE,
  TOTAL_SHIFT_LOW_SHARE,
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
