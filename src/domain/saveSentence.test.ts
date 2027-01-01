import { describe, expect, it } from 'vitest'
import { checkInSentence, checkoutSentence, correctionSentence, expenseSentence, moneySentence } from './saveSentence'

// 2026-01-10 is a Saturday
describe('the sentence before a save (SPEC 7.38)', () => {
  it('a paid check-in, the total also in words', () => {
    expect(
      checkInSentence({ room: 'D1', tenant: 'Tamu Contoh', duration: '3 malam', startDate: '2026-01-10', checkoutDate: '2026-01-13', total: 750_000, paid: 750_000, method: 'cash', deposit: null }),
    ).toBe('Kamar D1, atas nama Tamu Contoh, 3 malam, Sabtu 10 Jan sampai Selasa 13 Jan. Total Rp 750.000 (tujuh ratus lima puluh ribu rupiah), diterima tunai Rp 750.000, deposit Rp 0.')
  })

  it('nothing paid yet, a deposit still to come', () => {
    const text = checkInSentence({ room: 'D1', tenant: 'Tamu Contoh', duration: '1 bulan', startDate: '2026-01-10', checkoutDate: '2026-02-10', total: 900_000, paid: 0, method: 'transfer', deposit: { amount: 200_000, paidNow: false } })
    expect(text).toContain('uang sewa belum dibayar, deposit Rp 200.000 (belum diterima).')
    expect(text).not.toContain('transfer')
  })

  it('a check-out with its deposit settlement and what is still owed', () => {
    expect(checkoutSentence({ room: 'A2', tenant: 'Tamu Contoh', checkoutDate: '2026-01-13', held: 300_000, refund: 250_000, rent: 0, damage: 50_000, owed: 100_000 })).toBe(
      'Check-out kamar A2, atas nama Tamu Contoh, keluar Selasa 13 Jan. Uang jaminan Rp 300.000: dikembalikan Rp 250.000 (dua ratus lima puluh ribu rupiah), dipotong kerusakan Rp 50.000. Tagihan yang belum dibayar Rp 100.000 (seratus ribu rupiah).',
    )
    expect(checkoutSentence({ room: 'A2', tenant: null, checkoutDate: '2026-01-13', held: 0, refund: 0, rent: 0, damage: 0, owed: 0 })).toBe('Check-out kamar A2, keluar Selasa 13 Jan. Tidak ada uang jaminan yang dipegang.')
  })

  it('a correction, money in words', () => {
    expect(correctionSentence({ room: 'A2', tenant: 'Tamu Contoh', changes: [{ label: 'Total sewa', from: 'Rp 450.000', to: 'Rp 600.000', amount: 600_000 }], money: 'Kurang bayar Rp 150.000: tagih ke penyewa' })).toBe(
      'Koreksi kamar A2, atas nama Tamu Contoh: total sewa dari Rp 450.000 menjadi Rp 600.000 (enam ratus ribu rupiah). Kurang bayar Rp 150.000: tagih ke penyewa.',
    )
  })

  it('an expense and a payment', () => {
    expect(expenseSentence({ amount: 12_500, description: 'sabun', category: 'Kebersihan', property: 'Kos Contoh', date: '2026-01-10' })).toBe(
      'Pengeluaran Rp 12.500 (dua belas ribu lima ratus rupiah) untuk "sabun" (Kebersihan), Kos Contoh, tanggal Sabtu 10 Jan.',
    )
    expect(moneySentence({ action: 'Terima pembayaran', room: 'A2', tenant: 'Tamu Contoh', amount: 1_250_000, method: 'cash', date: '2026-01-10' })).toBe(
      'Terima pembayaran kamar A2, atas nama Tamu Contoh: Rp 1.250.000 (satu juta dua ratus lima puluh ribu rupiah), tunai, tanggal Sabtu 10 Jan.',
    )
  })
})
