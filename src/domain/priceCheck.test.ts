import { describe, expect, it } from 'vitest'
import { PRICE_FLOOR, PRICE_HIGH_MULTIPLE, PRICE_LOW_SHARE, implausiblePrice } from './priceCheck'

// SPEC 7.14 Cek harga: the forms ask for one tap when a price per period looks like a typo; nothing is refused.
describe('implausiblePrice', () => {
  it('questions the A13 case: Rp 1 a month against a Rp 1.800.000 room', () => {
    expect(implausiblePrice(1, 1_800_000, 'bulan')).toEqual({
      kind: 'low',
      message: 'Harga Rp 1 / bulan jauh di bawah tarif kamar (Rp 1.800.000). Kurang angka nol?',
    })
  })

  it('a zero too few or too many on a monthly rate is questioned; the live range of real rents is not', () => {
    expect(implausiblePrice(170_000, 1_800_000, 'bulan')?.kind).toBe('low')
    expect(implausiblePrice(17_000_000, 1_800_000, 'bulan')).toEqual({
      kind: 'high',
      message: 'Harga Rp 17.000.000 / bulan lebih dari 5× tarif kamar (Rp 1.800.000). Kelebihan angka nol?',
    })
    // the rents EG Kost actually agreed (1,5 - 2,8 jt against a 1,8 jt list price) pass without a question
    for (const rent of [1_500_000, 1_600_000, 1_700_000, 2_000_000, 2_800_000]) expect(implausiblePrice(rent, 1_800_000, 'bulan')).toBeNull()
  })

  it('exactly 10 % of the rate is questioned (one zero missing); exactly 5x passes', () => {
    expect(implausiblePrice(1_800_000 * PRICE_LOW_SHARE, 1_800_000, 'bulan')?.kind).toBe('low')
    expect(implausiblePrice(1_800_000 * PRICE_LOW_SHARE + 1, 1_800_000, 'bulan')).toBeNull()
    expect(implausiblePrice(1_800_000 * PRICE_HIGH_MULTIPLE, 1_800_000, 'bulan')).toBeNull()
    expect(implausiblePrice(1_800_000 * PRICE_HIGH_MULTIPLE + 1, 1_800_000, 'bulan')?.kind).toBe('high')
  })

  it('Rp 50.000 or less per period is questioned even when the rate is low or not set', () => {
    // daily 180.000: 10 % is 18.000, so the floor is what catches 20.000
    expect(implausiblePrice(20_000, 180_000, 'malam')).toEqual({ kind: 'low', message: 'Harga Rp 20.000 / malam sangat kecil. Kurang angka nol?' })
    expect(implausiblePrice(18_000, 180_000, 'malam')?.message).toContain('jauh di bawah tarif kamar')
    expect(implausiblePrice(PRICE_FLOOR, null, 'malam')?.kind).toBe('low')
    expect(implausiblePrice(PRICE_FLOOR + 1, null, 'malam')).toBeNull()
    // 150.000 per night saved as the total of 3 nights
    expect(implausiblePrice(150_000 / 3, 180_000, 'malam')?.kind).toBe('low')
    expect(implausiblePrice(150_000, 180_000, 'malam')).toBeNull()
  })

  it('without a room rate a zero too few or too many is still questioned, per period type', () => {
    const kind = (price: number, unit: string) => implausiblePrice(price, null, unit)?.kind ?? null
    expect([180_000, 1_800_000, 18_000_000].map((p) => kind(p, 'bulan'))).toEqual(['low', null, 'high'])
    expect([90_000, 900_000, 9_000_000].map((p) => kind(p, 'minggu'))).toEqual(['low', null, 'high'])
    expect([18_000, 180_000, 1_800_000].map((p) => kind(p, 'malam'))).toEqual(['low', null, 'high'])
    for (const standard of [null, 0, undefined]) expect(implausiblePrice(18_000_000, standard, 'bulan')?.message).toBe('Harga Rp 18.000.000 / bulan sangat besar. Kelebihan angka nol?')
    // the edges pass; with a rate the rate decides
    expect([400_000, 10_000_000].map((p) => kind(p, 'bulan'))).toEqual([null, null])
    expect(implausiblePrice(380_000, 500_000, 'bulan')).toBeNull()
  })

  it('0 or less (and not a number) is left to the forms\' own "harus lebih dari 0" check', () => {
    expect(implausiblePrice(0, 1_800_000, 'bulan')).toBeNull()
    expect(implausiblePrice(-5, 1_800_000, 'bulan')).toBeNull()
    expect(implausiblePrice(Number.NaN, 1_800_000, 'bulan')).toBeNull()
  })
})
