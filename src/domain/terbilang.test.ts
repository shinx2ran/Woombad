import { describe, expect, it } from 'vitest'
import { terbilangRupiah } from './terbilang'

describe('terbilangRupiah', () => {
  it.each([
    [0, 'nol rupiah'],
    [11, 'sebelas rupiah'],
    [17, 'tujuh belas rupiah'],
    [100, 'seratus rupiah'],
    [1_000, 'seribu rupiah'],
    [2_000, 'dua ribu rupiah'],
    [11_000, 'sebelas ribu rupiah'],
    [101_000, 'seratus satu ribu rupiah'],
    [150_000, 'seratus lima puluh ribu rupiah'],
    [750_000, 'tujuh ratus lima puluh ribu rupiah'],
    [1_001_000, 'satu juta seribu rupiah'],
    [1_950_000, 'satu juta sembilan ratus lima puluh ribu rupiah'],
    [2_000_000_000, 'dua miliar rupiah'],
    [-5_000, 'minus lima ribu rupiah'],
    [12, 'dua belas rupiah'],
    [111, 'seratus sebelas rupiah'],
    [1_100, 'seribu seratus rupiah'],
    [12_500, 'dua belas ribu lima ratus rupiah'],
    [100_000, 'seratus ribu rupiah'],
    [1_000_000, 'satu juta rupiah'],
    [1_250_000, 'satu juta dua ratus lima puluh ribu rupiah'],
    [1_000_000_000, 'satu miliar rupiah'],
    [999_999_999_999, 'sembilan ratus sembilan puluh sembilan miliar sembilan ratus sembilan puluh sembilan juta sembilan ratus sembilan puluh sembilan ribu sembilan ratus sembilan puluh sembilan rupiah'],
  ])('%d', (n, words) => {
    expect(terbilangRupiah(n)).toBe(words)
  })

  it('says nothing for a value that is no number', () => {
    expect(terbilangRupiah(Number.NaN)).toBe('')
  })
})
