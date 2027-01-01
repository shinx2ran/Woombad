import { describe, expect, it } from 'vitest'
import type { Invoice, Lease, Payment } from '../../types/db'
import { simpleSheetFor, simpleStayActions, stayPayments } from './simpleActions'

// SPEC 7.38, what a "Hanya input" member may do with one stay. Today is 18 Okt 2026.
const lease = (over: Partial<Lease> = {}) => ({ id: 'L1', status: 'active', start_date: '2026-10-17', end_date: '2026-10-19', checkout_date: null, ...over }) as Lease
const bill = { id: 'I1', lease_id: 'L1', invoice_type: 'rent', status: 'unpaid', total_amount: 450_000, period_start: '2026-10-17', due_date: '2026-10-17', created_at: '' } as Invoice
const paid = (id: string, over: Partial<Payment> = {}) => ({ id, invoice_id: 'I1', lease_id: 'L1', amount: 450_000, kind: 'rent', paid_at: '2026-10-17', created_at: '2026-10-17T03:00:00Z', ...over }) as Payment
const may = (over: Partial<Lease>, payments: Payment[], canCorrect = true) => {
  const actions = simpleStayActions(lease(over), [bill], payments, canCorrect, '2026-10-18')
  return Object.entries(actions).flatMap(([name, allowed]) => (allowed ? [name] : []))
}

describe('simpleStayActions', () => {
  it('"Ubah pembayaran" only with the flag and while the stay runs', () => {
    expect(may({}, [paid('P1')])).toEqual(['payNext', 'charge', 'checkout', 'correct', 'editPayments'])
    expect(may({}, [paid('P1')], false)).toEqual(['payNext', 'charge', 'checkout'])
    expect(may({ status: 'ended', checkout_date: '2026-10-18' }, [paid('P1')])).toEqual(['charge', 'correct'])
    expect(may({ status: 'cancelled' }, [paid('P1')])).toEqual([])
  })

  it('money that is still owed is taken, also after the check-out; not of a cancelled stay', () => {
    expect(may({}, [])).toContain('pay')
    expect(may({}, [])).not.toContain('payNext')
    expect(may({ status: 'ended', checkout_date: '2026-10-18' }, [])).toEqual(['pay', 'charge', 'correct'])
    expect(may({ status: 'cancelled' }, [])).toEqual([])
  })

  it('the uang jaminan agreed and not yet received, while the stay runs (a booking too)', () => {
    const deposit = (amount: number) => paid('D1', { invoice_id: null, kind: 'deposit', amount })
    expect(may({ deposit_amount: 500_000 }, [paid('P1')])).toContain('deposit')
    expect(may({ deposit_amount: 500_000 }, [paid('P1'), deposit(200_000)], false)).toContain('deposit')
    expect(may({ deposit_amount: 500_000, start_date: '2026-10-25', end_date: '2026-10-27' }, [])).toContain('deposit')
    expect(may({ deposit_amount: 500_000 }, [deposit(500_000)])).not.toContain('deposit')
    expect(may({ deposit_amount: 0 }, [])).not.toContain('deposit')
    expect(may({ deposit_amount: 500_000, status: 'ended', checkout_date: '2026-10-18' }, [])).not.toContain('deposit')
    expect(may({ deposit_amount: 500_000, status: 'cancelled' }, [])).not.toContain('deposit')
  })

  it('nobody is checked out before the first day of a booking', () => {
    expect(may({ start_date: '2026-10-25', end_date: '2026-10-27' }, [paid('P1')])).not.toContain('checkout')
  })
})

describe('simpleSheetFor', () => {
  const all = { pay: true, payNext: true, deposit: true, charge: true, checkout: true, correct: true, editPayments: true }
  const nothing = { pay: false, payNext: false, deposit: false, charge: false, checkout: false, correct: false, editPayments: false }

  it('opens a sheet only when its button is there, and none of the closed ones', () => {
    expect(['bayar', 'bayar-perpanjang', 'checkout', 'koreksi', 'biaya'].map((a) => simpleSheetFor(a, all))).toEqual(['pay', 'invoice', 'checkout', 'correct', 'charge'])
    for (const a of ['bayar', 'bayar-perpanjang', 'checkout', 'koreksi', 'biaya']) expect(simpleSheetFor(a, nothing), a).toBeNull()
    for (const a of ['tagih', 'pindah', 'addon', 'redate', 'edit', 'cancel', '', 'toString']) expect(simpleSheetFor(a, all), a).toBeNull()
  })
})

describe('stayPayments', () => {
  it('the money of this stay, newest first, also what names only the bill', () => {
    const list = [
      paid('old', { paid_at: '2026-10-17' }),
      paid('bill-only', { lease_id: null, paid_at: '2026-10-18' }),
      paid('deposit', { invoice_id: null, kind: 'deposit', paid_at: '2026-10-17', created_at: '2026-10-17T04:00:00Z' }),
      paid('other', { lease_id: 'L2', invoice_id: 'I2' }),
      paid('loose', { lease_id: null, invoice_id: null }),
    ]
    expect(stayPayments(lease(), [bill], list).map((p) => p.id)).toEqual(['bill-only', 'deposit', 'old'])
  })
})
