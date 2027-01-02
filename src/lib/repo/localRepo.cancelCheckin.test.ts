import { beforeEach, describe, expect, it } from 'vitest'
import { LocalRepo, emptyLocalDb } from './localRepo'
import {
  CANCEL_CHECKIN_INCOMPLETE_MESSAGE,
  CANCEL_CHECKIN_NOT_ACTIVE_MESSAGE,
  CANCEL_CHECKIN_STALE_MESSAGE,
  REDATE_NOT_FOUND_MESSAGE,
  bindOrg,
  type OrgRepo,
} from './types'

// SPEC 7.38: Mode Demo mirrors public.cancel_mistaken_checkin (supabase/schema.sql)
let repo: OrgRepo

const lease = { id: 'L1', property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 150_000, deposit_amount: 0, status: 'active', checkout_date: null }
const bill = (id: string, start: string, end: string, status: string) => ({
  id,
  property_id: 'P1',
  lease_id: 'L1',
  invoice_number: `INV-202611-000${id.slice(1)}`,
  period_type: 'daily',
  period_start: start,
  period_end: end,
  quantity: 3,
  base_amount: 450_000,
  addons_amount: 0,
  extra_amount: 0,
  discount_amount: 0,
  total_amount: 450_000,
  due_date: start,
  status,
  notes: null,
})

async function stay(over: Record<string, unknown> = {}) {
  await repo.insert('leases', { ...lease, start_date: '2026-11-26', end_date: '2026-11-30', notes: 'Titip kunci', ...over } as never)
}

beforeEach(() => {
  repo = bindOrg(new LocalRepo(emptyLocalDb(), { today: () => '2026-11-28' }), 'org-1')
})

describe('LocalRepo.cancelMistakenCheckin', () => {
  it('voids the unpaid bills, keeps the paid one and its money, ends the stay before today', async () => {
    await stay()
    await repo.insert('invoices', bill('I1', '2026-11-26', '2026-11-28', 'paid') as never)
    await repo.insert('invoices', bill('I2', '2026-11-29', '2026-11-30', 'unpaid') as never)
    await repo.insert('payments', { id: 'PAY1', property_id: 'P1', invoice_id: 'I1', lease_id: 'L1', amount: 450_000, paid_at: '2026-11-26', method: 'cash', kind: 'rent', notes: null } as never)
    await repo.insert('payments', { id: 'PAY2', property_id: 'P1', invoice_id: null, lease_id: 'L1', amount: 100_000, paid_at: '2026-11-26', method: 'cash', kind: 'deposit', notes: null } as never)

    await expect(repo.cancelMistakenCheckin('L1', '2026-11-26')).resolves.toEqual({ payments_kept: 2, amount_kept: 550_000, invoices_voided: 1 })
    expect((await repo.list('invoices')).map((i) => [i.id, i.status]).sort()).toEqual([
      ['I1', 'paid'],
      ['I2', 'void'],
    ])
    expect(await repo.list('payments')).toHaveLength(2)
    const [after] = await repo.list('leases')
    expect(after).toMatchObject({ status: 'cancelled', end_date: '2026-11-27', notes: 'Titip kunci\nCheck-in dibatalkan karena salah input (28 Nov 2026)' })
  })

  it('the money it reports is what was received and not given back; a deposit deduction is not counted twice', async () => {
    await stay()
    await repo.insert('invoices', bill('I1', '2026-11-26', '2026-11-28', 'paid') as never)
    const pay = { property_id: 'P1', invoice_id: 'I1', lease_id: 'L1', paid_at: '2026-11-26', method: 'cash', kind: 'rent', notes: null }
    await repo.insert('payments', { ...pay, amount: 400_000 } as never)
    await repo.insert('payments', { ...pay, amount: 50_000, method: 'deposit' } as never)
    await repo.insert('payments', { ...pay, amount: 200_000, invoice_id: null, kind: 'deposit' } as never)
    const spent = { property_id: 'P1', lease_id: 'L1', expense_date: '2026-11-27', description: 'x', vendor: null, receipt_path: null }
    await repo.insert('expenses', { ...spent, category: 'deposit_refund', amount: 150_000 } as never)
    await repo.insert('expenses', { ...spent, category: 'rent_refund', amount: 100_000 } as never)
    await repo.insert('expenses', { ...spent, category: 'supplies', amount: 30_000 } as never)
    // 400.000 + 200.000 received, 250.000 given back
    await expect(repo.cancelMistakenCheckin('L1', '2026-11-26')).resolves.toEqual({ payments_kept: 3, amount_kept: 350_000, invoices_voided: 0 })
  })

  it('a stay that has not started keeps at least its first night', async () => {
    await stay({ start_date: '2026-12-05', end_date: '2026-12-07', notes: null })
    await expect(repo.cancelMistakenCheckin('L1', '2026-12-05')).resolves.toEqual({ payments_kept: 0, amount_kept: 0, invoices_voided: 0 })
    const [after] = await repo.list('leases')
    expect(after).toMatchObject({ status: 'cancelled', end_date: '2026-12-05', notes: 'Check-in dibatalkan karena salah input (28 Nov 2026)' })
  })

  it('refuses a second time, a stay that changed meanwhile, an unknown one and a missing date; nothing is written', async () => {
    await stay()
    await expect(repo.cancelMistakenCheckin('L1', '')).rejects.toThrow(CANCEL_CHECKIN_INCOMPLETE_MESSAGE)
    await expect(repo.cancelMistakenCheckin('L1', '2026-11-25')).rejects.toThrow(CANCEL_CHECKIN_STALE_MESSAGE)
    await expect(repo.cancelMistakenCheckin('LX', '2026-11-26')).rejects.toThrow(REDATE_NOT_FOUND_MESSAGE)
    expect((await repo.list('leases'))[0].status).toBe('active')
    await repo.cancelMistakenCheckin('L1', '2026-11-26')
    await expect(repo.cancelMistakenCheckin('L1', '2026-11-26')).rejects.toThrow(CANCEL_CHECKIN_NOT_ACTIVE_MESSAGE)
  })
})
