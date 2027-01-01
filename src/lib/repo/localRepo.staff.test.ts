import { beforeEach, describe, expect, it } from 'vitest'
import type { Lease, MemberRole } from '../../types/db'
import { LocalRepo, emptyLocalDb } from './localRepo'
import {
  CHECKOUT_DATE_REQUIRED_MESSAGE,
  CHECKOUT_TOO_FAR_MESSAGE,
  DEDUCTION_TOO_HIGH_MESSAGE,
  DEPOSIT_BELOW_USED_MESSAGE,
  DEPOSIT_REFUND_TOO_HIGH_MESSAGE,
  EXPENSE_DATE_FUTURE_MESSAGE,
  EXPENSE_DATE_TOO_OLD_MESSAGE,
  INVOICE_CANCELLED_STAY_MESSAGE,
  INVOICE_ZERO_MESSAGE,
  LEASE_CANCEL_STAFF_MESSAGE,
  LEASE_CANCELLED_STAFF_MESSAGE,
  LEASE_END_AFTER_CHECKOUT_MESSAGE,
  LEASE_ENTRY_DAY_STAFF_MESSAGE,
  LEASE_OVERLAP_MESSAGE,
  LEASE_REOPEN_STAFF_MESSAGE,
  PAYMENT_DATE_FUTURE_MESSAGE,
  PAYMENT_DATE_TOO_OLD_MESSAGE,
  PAYMENT_METHOD_OTHER_NEW_MESSAGE,
  PAYMENT_OTHER_STAY_MESSAGE,
  PAYMENT_STAY_OVER_MESSAGE,
  REDATE_INACTIVE_MESSAGE,
  REFUND_TOO_FAR_MESSAGE,
  RENT_REFUND_TOO_HIGH_MESSAGE,
  REVISE_CHECKOUT_BEFORE_START_MESSAGE,
  REVISE_CHECKOUT_FUTURE_MESSAGE,
  REVISE_CHECKOUT_INCOMPLETE_MESSAGE,
  bindOrg,
  type OrgRepo,
} from './types'

// SPEC 7.37.2: Mode Demo mirrors leases_terms_guard, payments_correction_guard and payments_proof_guard (supabase/schema.sql)
let local: LocalRepo
let repo: OrgRepo

async function open(role: MemberRole, status: Lease['status'] = 'cancelled') {
  const db = emptyLocalDb()
  const stamp = { org_id: 'org-1', property_id: 'P1', created_at: '2026-10-20T03:00:00Z', updated_at: '2026-10-20T03:00:00Z' }
  db.organization_members.push({ id: 'M1', org_id: 'org-1', user_id: 'u1', email: null, role, created_at: stamp.created_at } as never)
  db.leases.push({ ...stamp, id: 'L1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, start_date: '2026-10-20', end_date: '2026-10-21', status, checkout_date: null, notes: null } as never)
  db.invoices.push({ ...stamp, id: 'I1', lease_id: 'L1', invoice_number: 'INV-1', status: 'paid', total_amount: 100_000 } as never)
  db.payments.push({ ...stamp, id: 'PAY1', invoice_id: null, lease_id: 'L1', amount: 100_000, paid_at: '2026-10-20', method: 'transfer', kind: 'rent', notes: null, proof_path: 'org-1/a.jpg', proof_status: 'match', proof_note: 'cocok', proof_checked_at: stamp.created_at } as never)
  local = new LocalRepo(db, { today: () => '2026-10-22', persist: false })
  repo = bindOrg(local, 'org-1')
}
const proof = async (patch: object) => {
  const row = await repo.update('payments', 'PAY1', patch as never)
  return [row.proof_status, row.proof_note ?? null]
}

describe('staff', () => {
  beforeEach(() => open('staff'))

  it('a cancelled stay stays cancelled; its note may change', async () => {
    for (const patch of [{ status: 'ended', checkout_date: '2026-10-22' }, { status: 'active' }, { end_date: '2026-10-30' }, { checkout_date: '2026-10-22' }] as const) {
      await expect(repo.update('leases', 'L1', patch)).rejects.toThrow(LEASE_CANCELLED_STAFF_MESSAGE)
    }
    await expect(repo.update('leases', 'L1', { notes: 'x', status: 'cancelled', end_date: '2026-10-21' })).resolves.toMatchObject({ notes: 'x' })
  })

  it('the day a stay was entered stays', async () => {
    // bindOrg already drops the column from what the app sends
    await expect(local.update('leases', 'L1', { created_at: '2026-10-22T03:00:00Z' } as never)).rejects.toThrow(LEASE_ENTRY_DAY_STAFF_MESSAGE)
  })

  it('a payment is not dated long before it was entered', async () => {
    await open('staff', 'active')
    await expect(repo.update('payments', 'PAY1', { paid_at: '2016-10-20' })).rejects.toThrow(PAYMENT_DATE_TOO_OLD_MESSAGE)
    await expect(repo.update('payments', 'PAY1', { paid_at: '2026-04-23' })).resolves.toBeTruthy()
  })

  it('a match is checked again after any change; an alert stays until the amount changes', async () => {
    await open('staff', 'active')
    expect(await proof({ notes: 'x' })).toEqual(['match', 'cocok'])
    expect(await proof({ method: 'cash' })).toEqual(['pending', null])
    for (const status of ['mismatch', 'unreadable'] as const) {
      await open('staff', 'active')
      await repo.update('payments', 'PAY1', { proof_status: status, proof_note: 'transfer gagal' })
      expect(await proof({ paid_at: '2026-10-19', method: 'cash' })).toEqual([status, 'transfer gagal'])
      expect(await proof({ amount: 90_000 })).toEqual(['pending', null])
    }
  })

  it.each(['ended', 'cancelled'] as const)('no payment of a stay that is %s is changed, also one that names only its bill; money is still recorded', async (status) => {
    await open('staff', status)
    const ofBill = { property_id: 'P1', invoice_id: 'I1', lease_id: null, amount: 50_000, paid_at: '2026-10-20', method: 'cash', kind: 'rent', notes: null }
    await expect(repo.insert('payments', { ...ofBill, id: 'PAY2' } as never)).resolves.toBeTruthy()
    for (const patch of [{ amount: 90_000 }, { paid_at: '2026-10-19' }, { method: 'cash' }, { notes: 'x' }]) {
      for (const id of ['PAY1', 'PAY2']) await expect(repo.update('payments', id, patch as never)).rejects.toThrow(PAYMENT_STAY_OVER_MESSAGE)
    }
    await open('admin', status)
    await expect(repo.update('payments', 'PAY1', { amount: 90_000 })).resolves.toMatchObject({ amount: 90_000 })
  })
})

it('owner/admin: none of these limits; another amount is still to check again', async () => {
  await open('owner')
  expect(await proof({ paid_at: '2016-10-20', method: 'cash' })).toEqual(['match', 'cocok'])
  expect(await proof({ amount: 90_000 })).toEqual(['pending', null])
  await expect(local.update('leases', 'L1', { end_date: '2026-10-30', created_at: '2026-10-22T03:00:00Z' } as never)).resolves.toBeTruthy()
})

/** room R2: an ended stay 1–3 Okt, a running one 10–25 Okt and a booking 1–5 Nov */
async function busyRoom() {
  const row = { property_id: 'P1', room_id: 'R2', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, checkout_date: null, notes: null }
  await repo.insert('leases', { ...row, id: 'OLD', tenant_id: 'T2', start_date: '2026-10-01', end_date: '2026-10-03', status: 'ended', checkout_date: '2026-10-04' } as never)
  await repo.insert('leases', { ...row, id: 'NOW', tenant_id: 'T3', start_date: '2026-10-10', end_date: '2026-10-25', status: 'active' } as never)
  await repo.insert('leases', { ...row, id: 'NEXT', tenant_id: 'T4', start_date: '2026-11-01', end_date: '2026-11-05', status: 'active' } as never)
}
const newPayment = (paid_at: string) => ({ property_id: 'P1', invoice_id: null, lease_id: 'L1', amount: 50_000, paid_at, method: 'cash', kind: 'deposit', notes: null }) as never

describe('SPEC 7.37.3: what the forms do not offer is refused for staff, and only for them', () => {
  it('a stay is not cancelled by a plain write; a mistaken check-in still is, through its own action', async () => {
    await open('staff')
    await busyRoom()
    await expect(repo.update('leases', 'NOW', { status: 'cancelled' })).rejects.toThrow(LEASE_CANCEL_STAFF_MESSAGE)
    expect((await repo.get('leases', 'NOW'))!.status).toBe('active')
    await open('owner')
    await busyRoom()
    await expect(repo.update('leases', 'NOW', { status: 'cancelled' })).resolves.toMatchObject({ status: 'cancelled' })
  })

  it('an ended stay is not reopened, so its payments stay as they are; its dates follow reviseCheckout', async () => {
    await open('staff', 'ended')
    await expect(repo.update('leases', 'L1', { status: 'active' })).rejects.toThrow(LEASE_REOPEN_STAFF_MESSAGE)
    await expect(repo.update('payments', 'PAY1', { amount: 30_000 })).rejects.toThrow(PAYMENT_STAY_OVER_MESSAGE)
    await busyRoom()
    const old = (patch: object) => repo.update('leases', 'OLD', patch as never)
    await expect(old({ status: 'cancelled' })).rejects.toThrow(LEASE_REOPEN_STAFF_MESSAGE)
    await expect(old({ start_date: '2026-09-30' })).rejects.toThrow(REDATE_INACTIVE_MESSAGE)
    await expect(old({ checkout_date: '1900-01-01' })).rejects.toThrow(REVISE_CHECKOUT_BEFORE_START_MESSAGE)
    await expect(old({ checkout_date: '2026-10-23' })).rejects.toThrow(REVISE_CHECKOUT_FUTURE_MESSAGE)
    await expect(old({ checkout_date: null })).rejects.toThrow(REVISE_CHECKOUT_INCOMPLETE_MESSAGE)
    await expect(old({ checkout_date: '2026-10-11' })).rejects.toThrow(LEASE_OVERLAP_MESSAGE)
    await expect(old({ end_date: '2026-10-04' })).rejects.toThrow(LEASE_END_AFTER_CHECKOUT_MESSAGE)
    // the same check-out sent twice, and a day later up to the next stay
    await expect(old({ status: 'ended', checkout_date: '2026-10-04', end_date: '2026-10-03' })).resolves.toBeTruthy()
    await expect(old({ checkout_date: '2026-10-10', end_date: '2026-10-09' })).resolves.toMatchObject({ checkout_date: '2026-10-10' })
    await open('owner', 'ended')
    await expect(repo.update('leases', 'L1', { status: 'active' })).resolves.toMatchObject({ status: 'active' })
  })

  it('a start and end moved together into another stay', async () => {
    await open('staff')
    await busyRoom()
    await expect(repo.update('leases', 'NOW', { start_date: '2026-10-22', end_date: '2026-11-03' })).rejects.toThrow(LEASE_OVERLAP_MESSAGE)
    // free nights: as before
    await expect(repo.update('leases', 'NOW', { start_date: '2026-10-12', end_date: '2026-10-31' })).resolves.toMatchObject({ end_date: '2026-10-31' })
  })

  it('money is not received on a later day; tomorrow passes (a clock a little ahead), and so does a deduction at a planned check-out', async () => {
    await open('staff')
    await expect(repo.insert('payments', newPayment('2026-10-24'))).rejects.toThrow(PAYMENT_DATE_FUTURE_MESSAGE)
    await expect(repo.insert('payments', newPayment('2026-10-23'))).resolves.toBeTruthy()
    await expect(repo.insert('payments', { ...(newPayment('2026-10-30') as object), method: 'deposit', kind: 'other' } as never)).resolves.toBeTruthy()
    await open('owner')
    await expect(repo.insert('payments', newPayment('2026-12-24'))).resolves.toBeTruthy()
  })

  it('a "Hanya input" member does not enter money for a day long ago; other staff do, and a deduction from the deposit may be old', async () => {
    await open('staff')
    await expect(repo.insert('payments', newPayment('2016-10-10'))).resolves.toBeTruthy()
    await repo.raw.setMemberInputOnly('org-1', 'u1', true)
    await expect(repo.insert('payments', newPayment('2016-10-10'))).rejects.toThrow(PAYMENT_DATE_TOO_OLD_MESSAGE)
    await expect(repo.insert('payments', newPayment('2026-04-24'))).rejects.toThrow(PAYMENT_DATE_TOO_OLD_MESSAGE)
    await expect(repo.insert('payments', newPayment('2026-04-25'))).resolves.toBeTruthy()
    await expect(repo.insert('payments', { ...(newPayment('2025-10-10') as object), method: 'deposit', kind: 'other' } as never)).resolves.toBeTruthy()
  })

  it('an expense is entered when it is typed, whatever the client says', async () => {
    const row = { property_id: 'P1', lease_id: null, category: 'supplies', amount: 10_000, expense_date: '2026-10-10', description: 'Sabun', vendor: null, receipt_path: null, created_at: '2020-01-01T00:00:00Z' } as never
    await open('staff')
    expect((await repo.insert('expenses', row)).created_at > '2026').toBe(true)
    await open('owner')
    expect((await repo.insert('expenses', row)).created_at).toBe('2020-01-01T00:00:00Z')
  })
})

describe('what a wrong tap or a stale phone could still do (the same rules as supabase/schema.sql)', () => {
  const inputOnly = () => repo.raw.setMemberInputOnly('org-1', 'u1', true)
  const bill = { property_id: 'P1', lease_id: 'L1', invoice_number: 'INV-9', invoice_type: 'charge', period_type: null, period_start: '2026-10-22', period_end: '2026-10-22', quantity: 1, base_amount: 0, addons_amount: 0, extra_amount: 50_000, discount_amount: 0, total_amount: 50_000, due_date: '2026-10-22', status: 'unpaid', notes: null } as never
  const out = (checkout_date: string) => ({ status: 'ended' as const, checkout_date, end_date: '2026-10-25' })

  it('a check-out does not run over the next booking of the room; an owner may', async () => {
    await open('staff')
    await busyRoom()
    await expect(repo.update('leases', 'NOW', out('2026-11-02'))).rejects.toThrow(LEASE_OVERLAP_MESSAGE)
    await expect(repo.update('leases', 'NOW', out('2026-11-01'))).resolves.toMatchObject({ status: 'ended' })
    await open('owner')
    await busyRoom()
    await expect(repo.update('leases', 'NOW', out('2026-11-02'))).resolves.toMatchObject({ status: 'ended' })
  })

  it('today\'s check-out of a guest who stayed too long passes, also when the next guest is booked from today', async () => {
    await open('staff')
    const row = { property_id: 'P1', room_id: 'R3', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, checkout_date: null, notes: null, status: 'active' }
    await repo.insert('leases', { ...row, id: 'LATE', tenant_id: 'T2', start_date: '2026-10-10', end_date: '2026-10-19' } as never)
    await repo.insert('leases', { ...row, id: 'NEW', tenant_id: 'T3', start_date: '2026-10-22', end_date: '2026-10-24' } as never)
    const late = (checkout_date: string) => repo.update('leases', 'LATE', { status: 'ended', checkout_date, end_date: '2026-10-19' })
    await expect(late('2026-10-23')).rejects.toThrow(LEASE_OVERLAP_MESSAGE)
    await expect(late('2026-10-22')).resolves.toMatchObject({ status: 'ended' })
  })

  it('a "Hanya input" member checks out at most seven days ahead; other staff as before', async () => {
    await open('staff')
    await busyRoom()
    await inputOnly()
    await expect(repo.update('leases', 'NOW', out('2026-10-30'))).rejects.toThrow(CHECKOUT_TOO_FAR_MESSAGE)
    await expect(repo.update('leases', 'NOW', out('2026-10-29'))).resolves.toMatchObject({ status: 'ended' })
    await open('staff')
    await busyRoom()
    await expect(repo.update('leases', 'NOW', out('2026-10-30'))).resolves.toMatchObject({ status: 'ended' })
  })

  it('a first check-out day of an ended stay that has none is checked from its last night', async () => {
    await open('staff')
    await busyRoom()
    await repo.insert('leases', { property_id: 'P1', room_id: 'R2', tenant_id: 'T5', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, notes: null, id: 'NODAY', start_date: '2026-09-01', end_date: '2026-09-05', status: 'ended', checkout_date: null } as never)
    await expect(repo.update('leases', 'NODAY', { checkout_date: '2026-10-05' })).rejects.toThrow(LEASE_OVERLAP_MESSAGE)
    await expect(repo.update('leases', 'NODAY', { checkout_date: '2026-10-01' })).resolves.toMatchObject({ checkout_date: '2026-10-01' })
  })

  it('a cancelled stay gets no new bill, no other figures and no other terms; the owner may', async () => {
    await open('staff')
    await expect(repo.insert('invoices', bill)).rejects.toThrow(INVOICE_CANCELLED_STAY_MESSAGE)
    for (const patch of [{ total_amount: 90_000 }, { period_end: '2026-10-23' }, { due_date: '2026-10-23' }]) await expect(repo.update('invoices', 'I1', patch as never)).rejects.toThrow(LEASE_CANCELLED_STAFF_MESSAGE)
    for (const patch of [{ price_per_period: 90_000 }, { deposit_amount: 90_000 }, { period_type: 'weekly' }, { start_date: '2026-10-19' }]) await expect(repo.update('leases', 'L1', patch as never)).rejects.toThrow(LEASE_CANCELLED_STAFF_MESSAGE)
    await expect(repo.update('invoices', 'I1', { status: 'partial', notes: 'x' })).resolves.toMatchObject({ status: 'partial' })
    await open('staff', 'ended')
    await expect(repo.insert('invoices', bill)).resolves.toBeTruthy()
    await open('owner')
    await expect(repo.insert('invoices', bill)).resolves.toBeTruthy()
    await expect(repo.update('leases', 'L1', { price_per_period: 90_000 })).resolves.toBeTruthy()
  })

  it('a stay is entered when it is saved, whatever the phone sends', async () => {
    const row = { property_id: 'P1', room_id: 'R9', tenant_id: 'T2', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, checkout_date: null, notes: null, start_date: '2026-11-10', end_date: '2026-11-11', status: 'active', created_at: '2050-01-01T00:00:00Z' } as never
    await open('staff')
    expect((await local.insert('leases', { ...(row as object), org_id: 'org-1' } as never)).created_at < '2050').toBe(true)
    await open('owner')
    expect((await local.insert('leases', { ...(row as object), org_id: 'org-1' } as never)).created_at).toBe('2050-01-01T00:00:00Z')
  })

  it('"Hanya input": no payment by another way, no deduction above the deposit held; the same deduction sent again is not counted twice', async () => {
    await open('staff', 'ended')
    const cut = (over: object) => repo.insert('payments', { property_id: 'P1', invoice_id: null, lease_id: 'L1', amount: 50_000, paid_at: '2026-10-22', method: 'deposit', kind: 'other', notes: null, ...over } as never)
    await expect(cut({ method: 'other' })).resolves.toBeTruthy()
    await repo.insert('payments', { ...(newPayment('2026-10-20') as object), amount: 100_000 } as never)
    await inputOnly()
    await expect(cut({ method: 'other' })).rejects.toThrow(PAYMENT_METHOD_OTHER_NEW_MESSAGE)
    await expect(cut({ amount: 100_001 })).rejects.toThrow(DEDUCTION_TOO_HIGH_MESSAGE)
    await expect(cut({ kind: 'deposit' })).rejects.toThrow(DEDUCTION_TOO_HIGH_MESSAGE)
    await repo.insert('expenses', { property_id: 'P1', lease_id: 'L1', category: 'deposit_refund', amount: 40_000, expense_date: '2026-10-25', description: 'x', vendor: null, receipt_path: null } as never)
    await expect(repo.insertMany('payments', [{ amount: 40_000 }, { amount: 30_000 }].map((a) => ({ property_id: 'P1', invoice_id: 'I1', lease_id: null, paid_at: '2026-10-22', method: 'deposit', kind: 'rent', notes: null, ...a })) as never)).rejects.toThrow(DEDUCTION_TOO_HIGH_MESSAGE)
    await expect(cut({ id: 'CUT', amount: 60_000 })).resolves.toBeTruthy()
    await expect(cut({ id: 'CUT', amount: 60_000 })).resolves.toBeTruthy()
    await expect(cut({ amount: 1 })).rejects.toThrow(DEDUCTION_TOO_HIGH_MESSAGE)
  })

  it('"Hanya input": an expense has the limits of a payment; money given back at a check-out is dated as that check-out', async () => {
    const row = (expense_date: string, category = 'supplies') => repo.insert('expenses', { property_id: 'P1', lease_id: null, category, amount: 10_000, expense_date, description: 'Sabun', vendor: null, receipt_path: null } as never)
    await open('staff')
    await expect(row('2007-10-20')).resolves.toBeTruthy()
    await inputOnly()
    await expect(row('2007-10-20')).rejects.toThrow(EXPENSE_DATE_TOO_OLD_MESSAGE)
    await expect(row('2099-10-20')).rejects.toThrow(EXPENSE_DATE_FUTURE_MESSAGE)
    await expect(row('2026-04-25')).resolves.toBeTruthy()
    await expect(row('2026-10-23')).resolves.toBeTruthy()
  })

  // the same cases as section 11 of supabase/tests/38-bibi.sql
  const pay = (over: object) => repo.insert('payments', { property_id: 'P1', invoice_id: null, lease_id: 'L1', amount: 50_000, paid_at: '2026-10-22', method: 'cash', kind: 'rent', notes: null, ...over } as never)
  const giveBack = (category: string, amount: number, over: object = {}) =>
    repo.insert('expenses', { property_id: 'P1', lease_id: 'L1', category, amount, expense_date: '2026-10-22', description: 'x', vendor: null, receipt_path: null, ...over } as never)

  it('a payment belongs to the stay whose bill it pays: no deduction from the deposit of another tenant', async () => {
    await open('staff', 'active')
    await busyRoom()
    await pay({ lease_id: 'NOW', kind: 'deposit', amount: 250_000 })
    for (const method of ['cash', 'deposit']) await expect(pay({ invoice_id: 'I1', lease_id: 'NOW', method })).rejects.toThrow(PAYMENT_OTHER_STAY_MESSAGE)
    await inputOnly()
    await expect(pay({ invoice_id: 'I1', lease_id: 'NOW', method: 'deposit' })).rejects.toThrow(PAYMENT_OTHER_STAY_MESSAGE)
    await expect(pay({ invoice_id: 'I1' })).resolves.toBeTruthy()
    await expect(pay({ invoice_id: 'I1', lease_id: null })).resolves.toBeTruthy()
  })

  it('a deposit received is not lowered below what was deducted and given back; the owner may', async () => {
    for (const role of ['staff', 'owner'] as const) {
      await open(role, 'active')
      await pay({ id: 'DEP', kind: 'deposit', amount: 250_000 })
      await pay({ kind: 'other', method: 'deposit', amount: 200_000 })
      await giveBack('deposit_refund', 30_000)
      const lower = (amount: number) => repo.update('payments', 'DEP', { amount })
      if (role === 'owner') await expect(lower(1)).resolves.toBeTruthy()
      else {
        await expect(lower(229_999)).rejects.toThrow(DEPOSIT_BELOW_USED_MESSAGE)
        await expect(lower(230_000)).resolves.toBeTruthy()
        await expect(lower(300_000)).resolves.toBeTruthy()
      }
    }
  })

  it('"Hanya input": money given back is at most what was received, at most seven days ahead, also of an ended stay', async () => {
    await open('staff', 'ended')
    await expect(giveBack('rent_refund', 5_000_000, { expense_date: '2099-01-01' })).resolves.toBeTruthy()
    await open('staff', 'ended')
    await pay({ kind: 'deposit', amount: 250_000 })
    await inputOnly()
    await expect(giveBack('deposit_refund', 250_001)).rejects.toThrow(DEPOSIT_REFUND_TOO_HIGH_MESSAGE)
    await expect(giveBack('deposit_refund', 1, { lease_id: null })).rejects.toThrow(DEPOSIT_REFUND_TOO_HIGH_MESSAGE)
    await expect(giveBack('deposit_refund', 250_000, { expense_date: '2026-10-30' })).rejects.toThrow(REFUND_TOO_FAR_MESSAGE)
    await expect(giveBack('deposit_refund', 250_000, { expense_date: '2026-10-29' })).resolves.toBeTruthy()
    await expect(giveBack('rent_refund', 100_001)).rejects.toThrow(RENT_REFUND_TOO_HIGH_MESSAGE)
    await expect(giveBack('rent_refund', 100_000, { lease_id: null })).rejects.toThrow(RENT_REFUND_TOO_HIGH_MESSAGE)
    await expect(giveBack('rent_refund', 60_000)).resolves.toBeTruthy()
    await expect(giveBack('rent_refund', 40_001)).rejects.toThrow(RENT_REFUND_TOO_HIGH_MESSAGE)
  })

  it('"Hanya input": no new bill of Rp 0', async () => {
    const free = { ...(bill as object), invoice_type: 'rent', base_amount: 1_000_000, extra_amount: 0, discount_amount: 1_000_000, total_amount: 0 } as never
    await open('staff', 'active')
    await expect(repo.insert('invoices', free)).resolves.toBeTruthy()
    await inputOnly()
    await expect(repo.insert('invoices', free)).rejects.toThrow(INVOICE_ZERO_MESSAGE)
    await expect(repo.insert('invoices', bill)).resolves.toBeTruthy()
  })

  it('a check-out has a day, not before the check-in; the owner is not limited', async () => {
    await open('staff', 'active')
    await expect(repo.update('leases', 'L1', { status: 'ended' })).rejects.toThrow(CHECKOUT_DATE_REQUIRED_MESSAGE)
    await expect(repo.update('leases', 'L1', { status: 'ended', checkout_date: '2026-10-19' })).rejects.toThrow(REVISE_CHECKOUT_BEFORE_START_MESSAGE)
    await expect(repo.update('leases', 'L1', { status: 'ended', checkout_date: '2026-10-20' })).resolves.toMatchObject({ status: 'ended' })
    await open('owner', 'active')
    await expect(repo.update('leases', 'L1', { status: 'ended' })).resolves.toMatchObject({ status: 'ended' })
  })
})
