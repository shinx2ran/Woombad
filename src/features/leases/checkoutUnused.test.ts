import { describe, expect, it } from 'vitest'
import type { Invoice, Payment } from '../../types/db'
import { checkoutUnused } from './checkoutUnused'
import { futureInvoicesAtCheckout } from './leaseUtils'

// SPEC 7.33.10: nights already paid that an early check-out leaves unused (information only)
const inv = (id: string, start: string, end: string, total: number, over: Partial<Invoice> = {}): Invoice =>
  ({ id, lease_id: 'L1', period_start: start, period_end: end, base_amount: total, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: total, status: 'paid', ...over }) as Invoice
const pay = (invoiceId: string, amount: number): Payment => ({ id: `p-${invoiceId}`, invoice_id: invoiceId, lease_id: 'L1', amount, kind: 'rent' }) as Payment
const run = (invoices: Invoice[], payments: Payment[], date: string, refunded: string[] = []) =>
  checkoutUnused('L1', invoices, payments, date, futureInvoicesAtCheckout('L1', invoices, payments, date).paid, new Set(refunded))

describe('checkoutUnused', () => {
  // monthly Rp 1.500.000, invoice 8 Nov - 7 Dec (30 nights) paid in full
  const month = inv('m1', '2026-11-08', '2026-12-07', 1_500_000)

  it('check-out 10 Nov: nights 10 Nov - 7 Dec = 28, floor(1.500.000 x 28 / 30) = Rp 1.400.000, paid through 7 Dec', () => {
    const r = run([month], [pay('m1', 1_500_000)], '2026-11-10')
    expect(r).toMatchObject({ nights: 28, amount: 1_400_000, paidThrough: '2026-12-07' })
    expect(r.text).toBe(
      "Sudah dibayar sampai malam 7 Des: 28 malam (Rp 1.400.000) belum terpakai bila check-out 10 Nov. Aplikasi tidak mengembalikannya otomatis: bila disepakati dikembalikan, catat sebagai pengeluaran 'Pengembalian Sewa' pada sewa ini.",
    )
    // the invoice started before the check-out day: the old paid-ahead note has nothing of its own to say
    expect(r.otherPaidAhead).toEqual([])
  })

  it('check-out on the day after the last paid night, or nothing paid: no box', () => {
    expect(run([month], [pay('m1', 1_500_000)], '2026-12-08').text).toBeNull()
    expect(run([month], [pay('m1', 700_000)], '2026-11-10').text).toBeNull()
    expect(run([month], [], '2026-11-10')).toMatchObject({ nights: 0, text: null })
  })

  it('an invoice that starts ON the check-out day and runs on without a gap is counted once: in the box, not again in the paid-ahead note', () => {
    const first = inv('a', '2026-11-08', '2026-11-14', 700_000)
    const second = inv('b', '2026-11-15', '2026-11-21', 700_000)
    const r = run([first, second], [pay('a', 700_000), pay('b', 700_000)], '2026-11-15')
    // 'a' ended before the check-out; 'b' (7 nights, Rp 700.000) starts that day
    expect(r).toMatchObject({ nights: 7, amount: 700_000 })
    expect(r.otherPaidAhead).toEqual([])
    // check-out 12 Nov: 3 nights of 'a' (12-14) + all 7 of 'b' = 10 nights, 300.000 + 700.000
    const mid = run([first, second], [pay('a', 700_000), pay('b', 700_000)], '2026-11-12')
    expect(mid).toMatchObject({ nights: 10, amount: 1_000_000, paidThrough: '2026-11-21' })
    expect(mid.otherPaidAhead).toEqual([])
  })

  it('a paid invoice after a gap is not in the box: it stays in the paid-ahead note only', () => {
    const first = inv('a', '2026-11-08', '2026-11-14', 700_000)
    const later = inv('c', '2026-11-22', '2026-11-28', 700_000)
    const r = run([first, later], [pay('a', 700_000), pay('c', 700_000)], '2026-11-12')
    expect(r).toMatchObject({ nights: 3, amount: 300_000, paidThrough: '2026-11-14' })
    expect(r.otherPaidAhead.map((i) => i.id)).toEqual(['c'])
  })

  it('an invoice whose DP refund this checkout records is left out: the app returns that money itself', () => {
    const closed = inv('m1', '2026-11-08', '2026-12-07', 500_000, { notes: 'DP dikembalikan (checkout)' })
    expect(run([closed], [pay('m1', 500_000)], '2026-11-10', ['m1']).text).toBeNull()
  })

  it('names the year only when it differs from the check-out year', () => {
    const r = run([inv('y', '2026-12-20', '2027-01-18', 1_500_000)], [pay('y', 1_500_000)], '2026-12-25')
    expect(r.text).toContain('Sudah dibayar sampai malam 18 Jan 2027')
  })
})
