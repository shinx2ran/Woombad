import { beforeEach, describe, expect, it } from 'vitest'
import type { MemberRole } from '../../types/db'
import { LocalRepo, emptyLocalDb } from './localRepo'
import { LEASE_CANCEL_STAFF_MESSAGE, LEASE_CANCELLED_STAFF_MESSAGE, LEASE_ENTRY_DAY_STAFF_MESSAGE, LEASE_OVERLAP_MESSAGE, PAYMENT_DATE_FUTURE_MESSAGE, PAYMENT_DATE_TOO_OLD_MESSAGE, bindOrg, type OrgRepo } from './types'

// SPEC 7.37.2: Mode Demo mirrors leases_terms_guard, payments_correction_guard and payments_proof_guard (supabase/schema.sql)
let local: LocalRepo
let repo: OrgRepo

async function open(role: MemberRole) {
  const db = emptyLocalDb()
  const stamp = { org_id: 'org-1', property_id: 'P1', created_at: '2026-10-20T03:00:00Z', updated_at: '2026-10-20T03:00:00Z' }
  db.organization_members.push({ id: 'M1', org_id: 'org-1', user_id: 'u1', email: null, role, created_at: stamp.created_at } as never)
  db.leases.push({ ...stamp, id: 'L1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, start_date: '2026-10-20', end_date: '2026-10-21', status: 'cancelled', checkout_date: null, notes: null } as never)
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
    await expect(repo.update('payments', 'PAY1', { paid_at: '2016-10-20' })).rejects.toThrow(PAYMENT_DATE_TOO_OLD_MESSAGE)
    await expect(repo.update('payments', 'PAY1', { paid_at: '2026-04-23' })).resolves.toBeTruthy()
  })

  it('a match is checked again after any change; an alert stays until the amount changes', async () => {
    expect(await proof({ notes: 'x' })).toEqual(['match', 'cocok'])
    expect(await proof({ method: 'cash' })).toEqual(['pending', null])
    for (const status of ['mismatch', 'unreadable'] as const) {
      await open('staff')
      await repo.update('payments', 'PAY1', { proof_status: status, proof_note: 'transfer gagal' })
      expect(await proof({ paid_at: '2026-10-19', method: 'cash' })).toEqual([status, 'transfer gagal'])
      expect(await proof({ amount: 90_000 })).toEqual(['pending', null])
    }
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

  it('an ended stay reopened, or a start and end moved together, into another stay', async () => {
    await open('staff')
    await busyRoom()
    await expect(repo.update('leases', 'OLD', { status: 'active', checkout_date: null, end_date: '2026-10-30' })).rejects.toThrow(LEASE_OVERLAP_MESSAGE)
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

  it('an expense is entered when it is typed, whatever the client says', async () => {
    const row = { property_id: 'P1', lease_id: null, category: 'supplies', amount: 10_000, expense_date: '2026-10-10', description: 'Sabun', vendor: null, receipt_path: null, created_at: '2020-01-01T00:00:00Z' } as never
    await open('staff')
    expect((await repo.insert('expenses', row)).created_at > '2026').toBe(true)
    await open('owner')
    expect((await repo.insert('expenses', row)).created_at).toBe('2020-01-01T00:00:00Z')
  })
})
