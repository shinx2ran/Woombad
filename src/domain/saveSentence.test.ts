import { describe, expect, it } from 'vitest'
import { dayWords, checkInSentence, checkoutSentence, correctionSentence, editSentence, expenseSentence, moneySentence } from './saveSentence'

// 2026-01-10 is a Saturday
describe('the sentence before a save (SPEC 7.38)', () => {
  it('a paid check-in, the total also in words', () => {
    expect(
      checkInSentence({ room: 'D1', tenant: 'Tamu Contoh', duration: '3 malam', startDate: '2026-01-10', checkoutDate: '2026-01-13', total: 750_000, paid: 750_000, method: 'cash', deposit: null }),
    ).toBe('Kamar D1, atas nama Tamu Contoh, 3 malam, Sabtu 10 Jan 2026 sampai Selasa 13 Jan 2026. Total Rp 750.000 (tujuh ratus lima puluh ribu rupiah), diterima tunai Rp 750.000, deposit Rp 0.')
  })

  it('nothing paid yet, a deposit still to come', () => {
    const text = checkInSentence({ room: 'D1', tenant: 'Tamu Contoh', duration: '1 bulan', startDate: '2026-01-10', checkoutDate: '2026-02-10', total: 900_000, paid: 0, method: 'transfer', deposit: { amount: 200_000, paidNow: false } })
    expect(text).toContain('uang sewa belum dibayar, deposit Rp 200.000 (dua ratus ribu rupiah) (belum diterima).')
    expect(text).not.toContain('transfer')
  })

  it('part paid: in words as well, and what is still to pay', () => {
    const v = { room: 'D1', tenant: 'Tamu Contoh', duration: '1 bulan', startDate: '2026-01-10', checkoutDate: '2026-02-10', total: 1_700_000, method: 'cash' as const, deposit: null }
    expect(checkInSentence({ ...v, paid: 170_000 })).toContain('diterima tunai Rp 170.000 (seratus tujuh puluh ribu rupiah), belum dibayar Rp 1.530.000, deposit Rp 0.')
    expect(checkInSentence({ ...v, paid: 1_700_000 })).toContain('diterima tunai Rp 1.700.000, deposit Rp 0.')
  })

  it('a check-out finished after it stopped half-way names what was saved before', () => {
    expect(checkoutSentence({ room: 'A2', tenant: null, checkoutDate: '2026-01-13', held: 0, refund: 0, rent: 0, damage: 0, owed: 0, savedBefore: ['pengembalian uang jaminan Rp 500.000'] })).toBe(
      'Check-out kamar A2, keluar Selasa 13 Jan 2026. Sudah tersimpan sebelumnya: pengembalian uang jaminan Rp 500.000. Tidak ada uang jaminan lain yang dipegang.',
    )
  })

  it('a check-out with its deposit settlement and what is still owed', () => {
    expect(checkoutSentence({ room: 'A2', tenant: 'Tamu Contoh', checkoutDate: '2026-01-13', held: 300_000, refund: 250_000, rent: 0, damage: 50_000, owed: 100_000 })).toBe(
      'Check-out kamar A2, atas nama Tamu Contoh, keluar Selasa 13 Jan 2026. Uang jaminan Rp 300.000: dikembalikan Rp 250.000 (dua ratus lima puluh ribu rupiah), dipotong kerusakan Rp 50.000. Tagihan yang belum dibayar Rp 100.000 (seratus ribu rupiah).',
    )
    expect(checkoutSentence({ room: 'A2', tenant: null, checkoutDate: '2026-01-13', held: 0, refund: 0, rent: 0, damage: 0, owed: 0 })).toBe('Check-out kamar A2, keluar Selasa 13 Jan 2026. Tidak ada uang jaminan yang dipegang.')
  })

  it('a correction, money in words', () => {
    expect(correctionSentence({ room: 'A2', tenant: 'Tamu Contoh', changes: [{ label: 'Total sewa', from: 'Rp 450.000', to: 'Rp 600.000', amount: 600_000 }], money: 'Kurang bayar Rp 150.000: tagih ke penyewa' })).toBe(
      'Koreksi kamar A2, atas nama Tamu Contoh: total sewa dari Rp 450.000 menjadi Rp 600.000 (enam ratus ribu rupiah). Kurang bayar Rp 150.000: tagih ke penyewa.',
    )
  })

  it('a changed payment: what it becomes, and only what differs of what it was', () => {
    const v = { action: 'Ubah pembayaran', room: 'A2', tenant: 'Tamu Contoh', amount: 500_000, previous: 50_000 }
    expect(editSentence({ ...v, method: { from: 'transfer', to: 'cash' }, date: { from: '2026-01-10', to: '2026-01-10' } })).toBe(
      'Ubah pembayaran kamar A2, atas nama Tamu Contoh: Rp 500.000 (lima ratus ribu rupiah), tunai, tanggal Sabtu 10 Jan 2026. Sebelumnya Rp 50.000, transfer.',
    )
    expect(editSentence({ ...v, action: 'Ubah tagihan INV-1', previous: 500_000 })).toBe('Ubah tagihan INV-1 kamar A2, atas nama Tamu Contoh: Rp 500.000 (lima ratus ribu rupiah).')
  })

  it('an expense and a payment', () => {
    expect(expenseSentence({ amount: 450_000, description: 'Kembali', category: 'Pengembalian Sewa', stay: { room: 'D2', tenant: 'Tamu Contoh' }, property: 'Kos Contoh', date: '2026-01-10' }).replace(/\u00a0/g, ' ')).toBe(
      'Pengeluaran Rp 450.000 (empat ratus lima puluh ribu rupiah) untuk "Kembali" (Pengembalian Sewa), dikembalikan ke kamar D2, atas nama Tamu Contoh, Kos Contoh, tanggal Sabtu 10 Jan 2026.',
    )
    expect(expenseSentence({ amount: 12_500, description: 'sabun', category: 'Kebersihan', property: 'Kos Contoh', date: '2026-01-10' })).toBe(
      'Pengeluaran Rp 12.500 (dua belas ribu lima ratus rupiah) untuk "sabun" (Kebersihan), Kos Contoh, tanggal Sabtu 10 Jan 2026.',
    )
    expect(moneySentence({ action: 'Terima pembayaran', room: 'A2', tenant: 'Tamu Contoh', amount: 1_250_000, method: 'cash', date: '2026-01-10' })).toBe(
      'Terima pembayaran kamar A2, atas nama Tamu Contoh: Rp 1.250.000 (satu juta dua ratus lima puluh ribu rupiah), tunai, tanggal Sabtu 10 Jan 2026.',
    )
  })
})

describe('dayWords', () => {
  it('says the year: a date typed one year off reads differently', () => {
    expect(dayWords('2026-10-22')).toBe('Kamis 22 Okt 2026')
    expect(dayWords('2027-10-22')).toBe('Jumat 22 Okt 2027')
  })
})
