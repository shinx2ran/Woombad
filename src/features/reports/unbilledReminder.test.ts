import { describe, expect, it } from 'vitest'
import { unbilledReminderText } from './unbilledReminder'

const who = { tenantName: 'Budi Santoso', phone: '0812', roomName: 'A3', propertyName: 'EG Kost', paymentInfo: 'BCA 123' }

describe('unbilledReminderText (SPEC 7.33.7)', () => {
  it('monthly, 2 periods from 27 Okt: an estimate ("perkiraan", "±"), no invoice period and no end date', () => {
    const text = unbilledReminderText({ dueDate: '2026-10-27', periods: 2, amount: 3_400_000, lease: { period_type: 'monthly' } }, who)
    expect(text).toContain('Halo Kak Budi')
    expect(text).toContain('kamar A3 sejak 27 Okt 2026')
    expect(text).toContain('2 bulan')
    expect(text).toContain('perkiraan ± *Rp 3.400.000*')
    expect(text).toContain('belum termasuk tambahan seperti listrik bila ada')
    expect(text).toContain('BCA 123')
    // never a firm "Tagihan ... periode ... s/d ..." (a Rencana keluar could not be respected by an end date)
    expect(text).not.toContain('s/d')
    expect(text).not.toContain('Tagihan')
  })

  it('daily: 3 nights from 27 Nov', () => {
    const text = unbilledReminderText({ dueDate: '2026-11-27', periods: 3, amount: 540_000, lease: { period_type: 'daily' } }, who)
    expect(text).toContain('3 malam')
    expect(text).toContain('perkiraan ± *Rp 540.000*')
  })

  it('leaves the payment line out without payment info', () => {
    const text = unbilledReminderText({ dueDate: '2026-11-27', periods: 1, amount: 850_000, lease: { period_type: 'weekly' } }, { ...who, paymentInfo: ' ' })
    expect(text).not.toContain('Pembayaran dapat dilakukan')
    expect(text).toContain('1 minggu')
  })

  it('is null without a phone number', () => {
    expect(unbilledReminderText({ dueDate: '2026-11-27', periods: 1, amount: 1, lease: { period_type: 'weekly' } }, { ...who, phone: null })).toBeNull()
  })
})
