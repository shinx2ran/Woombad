import { describe, expect, it } from 'vitest'
import type { AuditLogEntry, Expense, OrganizationMember, Payment } from '../types/db'
import { dayCashCheck, recordedLate, staffCorrections, UNKNOWN_AUTHOR_LABEL, UNNAMED_MEMBER_LABEL, wibDay } from './cashCheck'

const DAY = '2027-01-05'
const members = [
  { user_id: 'boss', email: 'pemilik@kos.id', role: 'owner' },
  { user_id: 'adm', email: 'admin@kos.id', role: 'admin' },
  { user_id: 's1', email: 'staf1@kos.id', role: 'staff' },
  { user_id: 's2', email: null, role: 'staff' },
] as Pick<OrganizationMember, 'user_id' | 'email' | 'role'>[]

let seq = 0
const pay = (over: Partial<Payment> = {}): Payment => ({
  id: `p${++seq}`,
  org_id: 'o',
  property_id: 'kos-a',
  invoice_id: null,
  lease_id: 'l1',
  amount: 100_000,
  paid_at: DAY,
  method: 'cash',
  kind: 'rent',
  notes: null,
  created_by: 's1',
  created_at: `${DAY}T03:00:00.000Z`,
  ...over,
})
const exp = (over: Partial<Expense> = {}): Expense => ({
  id: `e${++seq}`,
  org_id: 'o',
  property_id: 'kos-a',
  lease_id: null,
  category: 'supplies',
  amount: 10_000,
  expense_date: DAY,
  description: 'Sabun',
  vendor: null,
  receipt_path: null,
  created_by: 's1',
  created_at: `${DAY}T04:00:00.000Z`,
  updated_at: `${DAY}T04:00:00.000Z`,
  ...over,
})
const run = (payments: Payment[], expenses: Expense[] = [], propertyIds?: string[]) =>
  dayCashCheck({ day: DAY, payments, expenses, members, propertyIds })

describe('dayCashCheck', () => {
  /*
   * Worked by hand. staf1 on 5 Jan:
   *   cash     rent 1.500.000 + deposit 500.000 + other 50.000 = 2.050.000
   *   transfer 750.000      qris 300.000
   *   deposit (potong jaminan) 200.000   'other' method 25.000      -> neither is cash
   *   money out: refund of a deposit 500.000 + soap 35.000 = 535.000
   *   cash to hand over = 2.050.000 - 535.000 = 1.515.000
   */
  it('splits the methods, counts every kind as money received and nets the expenses against cash only', () => {
    const { sections, totals } = run(
      [
        pay({ amount: 1_500_000, kind: 'rent' }),
        pay({ amount: 500_000, kind: 'deposit' }),
        pay({ amount: 50_000, kind: 'other' }),
        pay({ amount: 750_000, method: 'transfer' }),
        pay({ amount: 300_000, method: 'qris', kind: 'deposit' }),
        pay({ amount: 200_000, method: 'deposit' }),
        pay({ amount: 25_000, method: 'other' }),
      ],
      [exp({ amount: 35_000 }), exp({ amount: 500_000, category: 'deposit_refund', created_at: `${DAY}T09:00:00.000Z` })],
    )
    expect(sections).toHaveLength(1)
    const s = sections[0]
    expect(s.label).toBe('staf1@kos.id')
    expect(s.cash.total).toBe(2_050_000)
    expect(s.cash.lines).toHaveLength(3)
    expect(s.transfer.total).toBe(750_000)
    expect(s.qris.total).toBe(300_000)
    expect(s.depositUsed.total).toBe(200_000)
    expect(s.other.total).toBe(25_000)
    expect(s.expenseTotal).toBe(535_000)
    expect(s.cashToHandOver).toBe(1_515_000)
    // refunds come first although recorded later
    expect(s.expenses.map((e) => e.category)).toEqual(['deposit_refund', 'supplies'])
    expect(totals).toEqual({ cash: 2_050_000, transfer: 750_000, qris: 300_000 })
  })

  it('groups by author in the order of the member list, the unknown author last', () => {
    const { sections, totals } = run([
      pay({ created_by: null, amount: 1 }),
      pay({ created_by: 'gone', amount: 2 }),
      pay({ created_by: 's2', amount: 4 }),
      pay({ created_by: 'boss', amount: 8 }),
      pay({ created_by: 's1', amount: 16 }),
    ])
    expect(sections.map((s) => [s.userId, s.label, s.cash.total])).toEqual([
      ['boss', 'pemilik@kos.id', 8],
      ['s1', 'staf1@kos.id', 16],
      ['s2', UNNAMED_MEMBER_LABEL, 4],
      [null, UNKNOWN_AUTHOR_LABEL, 3],
    ])
    expect(totals.cash).toBe(31)
  })

  it('leaves out payments and expenses of another day', () => {
    const { sections, totals } = run(
      [pay({ paid_at: '2027-01-04' }), pay({ paid_at: '2027-01-06' })],
      [exp({ expense_date: '2027-01-04' })],
    )
    expect(sections).toEqual([])
    expect(totals).toEqual({ cash: 0, transfer: 0, qris: 0 })
  })

  it('shows a member who only recorded an expense: nothing received, a negative amount to hand over', () => {
    const [s] = run([], [exp({ created_by: 's2', amount: 40_000 })]).sections
    expect(s.cash).toEqual({ total: 0, lines: [] })
    expect(s.cashToHandOver).toBe(-40_000)
  })

  it('with a kos filter keeps that kos only and reports the shared expenses it left out', () => {
    const result = run(
      [pay({ amount: 100 }), pay({ property_id: 'kos-b', amount: 900 })],
      [exp({ amount: 10 }), exp({ property_id: null, amount: 20 }), exp({ property_id: 'kos-b', amount: 40 })],
      ['kos-a'],
    )
    expect(result.totals.cash).toBe(100)
    expect(result.sections[0].expenseTotal).toBe(10)
    expect(result.sharedExpensesExcluded).toBe(20)
    const all = run([], [exp({ property_id: null, amount: 20 })])
    expect(all.sections[0].expenseTotal).toBe(20)
    expect(all.sharedExpensesExcluded).toBe(0)
  })

  it('marks a line recorded on a later WIB day than its paid_at', () => {
    // 16:59 UTC is still 23:59 WIB of the 5th; 17:00 UTC is the 6th
    expect(recordedLate(pay({ created_at: '2027-01-05T16:59:59.000Z' }))).toBe(false)
    expect(recordedLate(pay({ created_at: '2027-01-05T17:00:00.000Z' }))).toBe(true)
    // recorded ahead of its date is not "late"
    expect(recordedLate(pay({ created_at: '2027-01-01T03:00:00.000Z' }))).toBe(false)
    const [s] = run([pay({ created_at: '2027-01-07T03:00:00.000Z' })]).sections
    expect(s.cash.lines[0].late).toBe(true)
    expect(wibDay('bukan tanggal')).toBe('')
  })
})

const audit = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: `a${++seq}`,
  org_id: 'o',
  table_name: 'payments',
  row_id: 'r',
  action: 'update',
  changed_by: 's1',
  changed_at: `${DAY}T03:00:00.000Z`,
  old_data: { property_id: 'kos-a', amount: 100, notes: 'a' },
  new_data: { property_id: 'kos-a', amount: 200, notes: 'b' },
  ...over,
})

describe('staffCorrections', () => {
  const ids = (entries: AuditLogEntry[], propertyIds?: string[]) => staffCorrections(entries, members, DAY, propertyIds).map((e) => e.id)

  it('keeps updates and deletes by staff (or a removed member), newest first, not owner, admin or system', () => {
    const entries = [
      audit({ id: 'update', changed_at: `${DAY}T01:00:00.000Z` }),
      audit({ id: 'delete', action: 'delete', new_data: null, changed_at: `${DAY}T02:00:00.000Z` }),
      audit({ id: 'removed', changed_by: 'gone', changed_at: `${DAY}T00:00:00.000Z` }),
      audit({ id: 'owner', changed_by: 'boss' }),
      audit({ id: 'admin', changed_by: 'adm' }),
      audit({ id: 'system', changed_by: null }),
      audit({ id: 'insert', action: 'insert', old_data: null }),
      audit({ id: 'other-table', table_name: 'tenants' }),
      audit({ id: 'other-day', changed_at: `${DAY}T17:00:00.000Z` }),
    ]
    expect(ids(entries)).toEqual(['delete', 'update', 'removed'])
  })

  it('drops updates without a money, date or method change and reduces the rest to those columns', () => {
    const noteOnly = audit({ id: 'note', new_data: { property_id: 'kos-a', amount: 100, notes: 'b' } })
    // the database marks an invoice paid after a payment: not a correction
    const paid = audit({ id: 'paid', table_name: 'invoices', old_data: { status: 'unpaid', total_amount: 5 }, new_data: { status: 'paid', total_amount: 5 } })
    const voided = audit({ id: 'void', table_name: 'invoices', old_data: { status: 'unpaid', total_amount: 5 }, new_data: { status: 'void', total_amount: 5 } })
    const method = audit({ id: 'method', old_data: { method: 'cash', notes: 'a' }, new_data: { method: 'transfer', notes: 'b' } })
    const result = staffCorrections([noteOnly, paid, voided, method], members, DAY)
    expect(result.map((e) => e.id).sort()).toEqual(['method', 'void'])
    expect(result.find((e) => e.id === 'method')!.new_data).toEqual({ method: 'transfer', notes: 'a' })
  })

  it('the price of an add-on, changed or removed, under every kos filter (the row names only its stay)', () => {
    const addon = (after: object | null, id: string) =>
      audit({ id, table_name: 'lease_addons', action: after ? 'update' : 'delete', old_data: { lease_id: 'l1', name: 'Parkir', amount: 50_000, billing: 'per_period' }, new_data: after as never })
    const cheaper = addon({ lease_id: 'l1', name: 'Parkir', amount: 1, billing: 'per_period' }, 'cheaper')
    expect(ids([cheaper, addon(null, 'removed')], ['kos-a']).sort()).toEqual(['cheaper', 'removed'])
  })

  it('follows the kos filter', () => {
    const b = audit({ id: 'b', old_data: { property_id: 'kos-b', amount: 1 }, new_data: { property_id: 'kos-b', amount: 2 } })
    expect(ids([audit({ id: 'a' }), b], ['kos-a'])).toEqual(['a'])
    expect(ids([b])).toEqual(['b'])
  })
})
