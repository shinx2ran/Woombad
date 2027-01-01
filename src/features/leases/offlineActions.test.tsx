// @vitest-environment jsdom
/**
 * Phase 2 of the offline mode (SPEC 7.35) seen from the screens: the lease actions on top of the real OfflineRepo and
 * its outbox, over a fake server. Money: what is shown offline must be what the server holds after the sync, each
 * payment exactly once. Every action that is not on the routine list must refuse at its first line and queue NOTHING.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import type { Invoice, Lease, MemberRole, Payment } from '../../types/db'
import { OFFLINE_REFUSED_MESSAGE, OUTBOX_BUSY_MESSAGE, OfflineRefusedError } from '../../lib/offline/outbox'
import { advance, makeDevice, ORG, sent, setOnline } from '../../lib/offline/outbox.testkit'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'

const state: { repo: OrgRepo | null; role: MemberRole } = { repo: null, role: 'owner' }
const invalidate = vi.fn(async (..._tables: string[]) => undefined)

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, repo: state.repo, role: state.role }),
}))
vi.mock('../../hooks/useTable', () => ({ useInvalidate: () => invalidate }))

import { useLeaseActions } from './useLeaseActions'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
  invalidate.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  const device = await makeDevice()
  const repo = bindOrg(device.repo, ORG)
  state.repo = repo
  state.role = 'owner'
  const actions = renderHook(() => useLeaseActions()).result.current
  const read = async () => ({
    invoice: (await repo.get('invoices', 'I1')) as Invoice,
    lease: (await repo.get('leases', 'L1')) as Lease,
    payments: (await repo.list('payments', { where: { invoice_id: 'I1' } })) as Payment[],
  })
  return { ...device, repo, actions, read }
}

const paid = (payments: readonly Payment[]) => payments.filter((p) => p.kind === 'rent').reduce((sum, p) => sum + p.amount, 0)

describe('recordRentPayment offline', () => {
  it('a full payment shows the invoice as paid at once, is queued once, and the sync neither repeats it nor writes the status', async () => {
    const { actions, read, outbox, server, ctl, sync, mirror } = await setup()
    const before = await read()
    expect(before.invoice).toMatchObject({ total_amount: 1_000_000, status: 'unpaid' })

    setOnline(false)
    const result = await actions.recordRentPayment({ invoice: before.invoice, lease: before.lease, payments: before.payments, amount: 1_000_000, method: 'cash', paidAt: '2026-12-19', notes: null })
    expect(result).toMatchObject({ remaining: 0, excessRecorded: 0 })

    // on screen, offline: paid, with the payment listed
    const offline = await read()
    expect(offline.invoice.status).toBe('paid')
    expect(offline.invoice.total_amount).toBe(1_000_000)
    expect(paid(offline.payments)).toBe(1_000_000)
    // queued: the one payment, and no invoice update (the server derives the status itself)
    const queued = await outbox.entries()
    expect(queued.map((e) => `${e.kind}:${e.table}`)).toEqual(['insert:payments'])
    expect(queued[0].row).toMatchObject({ invoice_id: 'I1', amount: 1_000_000, kind: 'rent', method: 'cash' })
    // the server knows nothing yet
    expect((await server.get('invoices', 'I1'))!.status).toBe('unpaid')
    expect(await server.list('payments')).toHaveLength(0)

    setOnline(true)
    ctl.log.length = 0
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(sent(ctl, 'insert:payments')).toHaveLength(1)
    expect(sent(ctl, 'update:')).toHaveLength(0)
    const serverPayments = (await server.list('payments')) as Payment[]
    expect(serverPayments).toHaveLength(1)
    expect(serverPayments[0]).toMatchObject({ id: queued[0].rowId, amount: 1_000_000, invoice_id: 'I1' })
    expect(await server.get('invoices', 'I1')).toMatchObject({ status: 'paid', total_amount: 1_000_000 })
    // after the sync the screen reads the server's truth: the same
    const after = await read()
    expect(after.invoice).toMatchObject({ status: 'paid', total_amount: 1_000_000 })
    expect(paid(after.payments)).toBe(1_000_000)
    expect(await outbox.entries()).toEqual([])
    expect((await mirror.read('payments'))!.rows).toHaveLength(1)
    // a second run finds nothing to send: no repeat
    expect(await sync.run()).toMatchObject({ outcome: 'idle', sent: 0 })
    expect(await server.list('payments')).toHaveLength(1)
  })

  it('a partial payment leaves the invoice partial with the right balance, before and after the sync', async () => {
    const { actions, read, server, sync, outbox } = await setup()
    setOnline(false)
    const before = await read()
    const result = await actions.recordRentPayment({ invoice: before.invoice, lease: before.lease, payments: before.payments, amount: 400_000, method: 'transfer', paidAt: '2026-12-19', notes: 'DP' })
    expect(result).toMatchObject({ remaining: 600_000, excessRecorded: 0 })
    const offline = await read()
    expect(offline.invoice).toMatchObject({ status: 'partial', total_amount: 1_000_000 })
    expect(paid(offline.payments)).toBe(400_000)

    // the rest later, while the first is still queued: the second screen read sees the first payment
    const second = await actions.recordRentPayment({ invoice: offline.invoice, lease: offline.lease, payments: offline.payments, amount: 600_000, method: 'cash', paidAt: '2026-12-20', notes: null })
    expect(second).toMatchObject({ remaining: 0 })
    expect((await read()).invoice.status).toBe('paid')
    expect(await outbox.entries()).toHaveLength(2)
    // more than what is left is refused with nothing queued
    const stale = await read()
    await expect(actions.recordRentPayment({ invoice: stale.invoice, lease: stale.lease, payments: [], amount: 100, method: 'cash', paidAt: '2026-12-20', notes: null })).rejects.toThrow()
    expect(await outbox.entries()).toHaveLength(2)

    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 2 })
    const serverPayments = (await server.list('payments')) as Payment[]
    expect(serverPayments.map((p) => p.amount).sort((a, b) => a - b)).toEqual([400_000, 600_000])
    expect(paid(serverPayments)).toBe(1_000_000)
    expect(await server.get('invoices', 'I1')).toMatchObject({ status: 'paid', total_amount: 1_000_000 })
    expect((await read()).invoice.status).toBe('paid')
  })

  it('an excess is queued as its own income row: the rent never exceeds the balance, nothing is lost or doubled', async () => {
    const { actions, read, server, sync, outbox } = await setup()
    setOnline(false)
    const before = await read()
    const result = await actions.recordRentPayment({
      invoice: before.invoice, lease: before.lease, payments: before.payments, amount: 1_200_000, method: 'cash', paidAt: '2026-12-19', notes: null, excessAsOther: true,
    })
    expect(result).toMatchObject({ remaining: 0, excessRecorded: 200_000 })
    const queued = await outbox.entries()
    expect(queued.map((e) => [e.table, (e.row as Record<string, unknown>).kind, (e.row as Record<string, unknown>).amount])).toEqual([
      ['payments', 'rent', 1_000_000],
      ['payments', 'other', 200_000],
    ])
    expect((await read()).invoice.status).toBe('paid')
    setOnline(true)
    await sync.run()
    const serverPayments = (await server.list('payments')) as Payment[]
    expect(serverPayments).toHaveLength(2)
    expect(serverPayments.filter((p) => p.kind === 'rent').reduce((s, p) => s + p.amount, 0)).toBe(1_000_000)
    expect(serverPayments.filter((p) => p.kind === 'other').reduce((s, p) => s + p.amount, 0)).toBe(200_000)
    expect(await server.get('invoices', 'I1')).toMatchObject({ status: 'paid' })
  })

  it('the rent and its excess are ONE action: discarding the held rent payment takes the excess row with it, other records stay', async () => {
    const { actions, read, outbox } = await setup()
    setOnline(false)
    const before = await read()
    await actions.recordRentPayment({
      invoice: before.invoice, lease: before.lease, payments: before.payments, amount: 1_200_000, method: 'cash', paidAt: '2026-12-19', notes: null, excessAsOther: true,
    })
    await actions.recordDeposit(before.lease, 100_000, 'cash', '2026-12-19', null)
    const queued = await outbox.entries()
    expect(queued.map((e) => e.actionLabel)).toEqual(['Pembayaran sewa', 'Pembayaran sewa', 'Uang jaminan'])
    expect(queued[0].actionId).toBe(queued[1].actionId)
    expect(queued[2].actionId).not.toBe(queued[0].actionId)
    const gone = await outbox.discard(queued[0].id)
    expect(gone.map((e) => e.id)).toEqual([queued[0].id, queued[1].id])
    expect((await outbox.entries()).map((e) => e.actionLabel)).toEqual(['Uang jaminan'])
    expect((await read()).invoice.status).toBe('unpaid')
  })

  it('pays from the deposit held, counting a deposit that is still queued, and refuses more than is held', async () => {
    const { actions, read, server, sync, outbox } = await setup()
    setOnline(false)
    const { lease } = await read()
    // the deposit is received offline first, then rent is paid from it
    await actions.recordDeposit(lease, 500_000, 'cash', '2026-12-19', null)
    const before = await read()
    await expect(
      actions.recordRentPayment({ invoice: before.invoice, lease: before.lease, payments: before.payments, amount: 600_000, method: 'deposit', paidAt: '2026-12-19', notes: null }),
    ).rejects.toThrow('Jaminan yang dipegang hanya Rp 500.000')
    expect(await outbox.entries()).toHaveLength(1) // only the deposit
    const result = await actions.recordRentPayment({ invoice: before.invoice, lease: before.lease, payments: before.payments, amount: 300_000, method: 'deposit', paidAt: '2026-12-19', notes: null })
    expect(result).toMatchObject({ remaining: 700_000 })
    expect((await read()).invoice.status).toBe('partial')

    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 2 })
    const serverPayments = (await server.list('payments')) as Payment[]
    expect(serverPayments.map((p) => `${p.kind}:${p.method}:${p.amount}`).sort()).toEqual(['deposit:cash:500000', 'rent:deposit:300000'])
    expect(await server.get('invoices', 'I1')).toMatchObject({ status: 'partial', total_amount: 1_000_000 })
  })

  it('a lost answer after the server took the payment does not make a second row', async () => {
    const { actions, read, server, sync, outbox, ctl } = await setup()
    setOnline(false)
    const before = await read()
    await actions.recordRentPayment({ invoice: before.invoice, lease: before.lease, payments: before.payments, amount: 250_000, method: 'cash', paidAt: '2026-12-19', notes: null })
    setOnline(true)
    ctl.lose = `insert:payments`
    // the server applied it, the answer never came: the entry stays queued
    expect((await sync.run()).outcome).toBe('offline')
    expect(await outbox.entries()).toHaveLength(1)
    expect(await server.list('payments')).toHaveLength(1)
    // the repeat is recognised by its id
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(await server.list('payments')).toHaveLength(1)
    expect(paid((await server.list('payments')) as Payment[])).toBe(250_000)
    expect(await outbox.entries()).toEqual([])
  })

  it('online with records still waiting, a payment goes behind them (order kept) and still shows the right status', async () => {
    const { actions, read, outbox, server, sync } = await setup()
    setOnline(false)
    const before = await read()
    await actions.recordRentPayment({ invoice: before.invoice, lease: before.lease, payments: before.payments, amount: 700_000, method: 'cash', paidAt: '2026-12-19', notes: null })
    setOnline(true) // back online, nothing sent yet
    advance()
    const mid = await read()
    expect(mid.invoice.status).toBe('partial')
    await actions.recordRentPayment({ invoice: mid.invoice, lease: mid.lease, payments: mid.payments, amount: 300_000, method: 'cash', paidAt: '2026-12-19', notes: null })
    expect((await outbox.entries()).map((e) => (e.row as Record<string, unknown>).amount)).toEqual([700_000, 300_000])
    expect((await read()).invoice.status).toBe('paid')
    await sync.run()
    expect(paid((await server.list('payments')) as Payment[])).toBe(1_000_000)
    expect((await server.get('invoices', 'I1'))!.status).toBe('paid')
  })
})

describe('actions that are not on the routine list queue nothing', () => {
  async function expectNothingQueued(work: () => Promise<unknown>, reason: 'offline' | 'outbox', dev: Awaited<ReturnType<typeof setup>>, entriesBefore: number) {
    const err = await work().then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(OfflineRefusedError)
    expect((err as OfflineRefusedError).reason).toBe(reason)
    expect((err as Error).message).toBe(reason === 'offline' ? OFFLINE_REFUSED_MESSAGE : OUTBOX_BUSY_MESSAGE)
    expect(await dev.outbox.entries()).toHaveLength(entriesBefore)
    // nothing was read from or written to the server either
    expect(dev.ctl.log).toEqual([])
  }

  it('check-out, void, cancel, move room, delete and the other lease changes are refused at once offline', async () => {
    const dev = await setup()
    const { invoice, lease } = await dev.read()
    const { actions } = dev
    const invoices = [invoice]
    setOnline(false)
    dev.ctl.log.length = 0
    const settlement = { refund: 0, rent: 0, damage: 0, damageNotes: '' } as never
    const calls: [string, () => Promise<unknown>][] = [
      ['checkout', () => actions.checkout({ lease, checkoutDate: '2026-12-19', invoices, payments: [], settlement, partialDecisions: {} })],
      ['cancelLease', () => actions.cancelLease({ lease, invoices, payments: [], partialDecisions: {}, settlement, dateISO: '2026-12-19' })],
      ['voidInvoice', () => actions.voidInvoice(invoice, lease, invoices, [])],
      ['deleteInvoice', () => actions.deleteInvoice(invoice, lease, invoices, [])],
      ['updateInvoice', () => actions.updateInvoice(invoice, [], { extra_amount: 0, discount_amount: 100_000, notes: null })],
      ['deletePayment', () => actions.deletePayment({ id: 'x', invoice_id: 'I1' } as Payment)],
      ['updatePayment', () => actions.updatePayment({ id: 'x', invoice_id: 'I1' } as Payment, {} as never, {} as never)],
      ['moveRoom', () => actions.moveRoom(lease, undefined, { id: 'R2', name: 'A2' } as never, null, '2026-12-19')],
      ['addAddon', () => actions.addAddon(lease, 'Parkir', 50_000, 'monthly' as never)],
      ['removeAddon', () => actions.removeAddon({ id: 'x' } as never)],
      ['updateLeaseNotes', () => actions.updateLeaseNotes(lease, 'catatan')],
      ['setVehiclePlate', () => actions.setVehiclePlate(lease, 'B 1234 CD')],
      ['setPlannedCheckout', () => actions.setPlannedCheckout(lease, '2026-12-25')],
      ['redateLease', () => actions.redateLease({ lease, invoices, newStart: '2026-12-02' })],
    ]
    for (const [, call] of calls) await expectNothingQueued(call, 'offline', dev, 0)
    // nothing changed on the device either
    expect((await dev.read()).invoice.status).toBe('unpaid')
    expect((await dev.read()).lease.status).toBe('active')
    dev.ctl.log.length = 0
    // a payment settled with a discount changes the invoice total: online only
    await expectNothingQueued(
      () => actions.recordRentPayment({ invoice, lease, payments: [], amount: 800_000, method: 'cash', paidAt: '2026-12-19', notes: null, settleWithDiscount: true }),
      'offline',
      dev,
      0,
    )
    // making a type/price switch permanent writes lease terms: online only, no invoice is queued without it
    dev.ctl.log.length = 0
    await expectNothingQueued(
      () => actions.issueInvoice({ lease, addons: [], quantity: 1, periodType: 'weekly', pricePerPeriod: 300_000, makePermanent: true, notes: null, existingInvoices: invoices, orgInvoices: invoices }),
      'offline',
      dev,
      0,
    )
  })

  it('online but with records still waiting, a gated action waits for them (nothing queued behind them)', async () => {
    const dev = await setup()
    const { invoice, lease, payments } = await dev.read()
    setOnline(false)
    await dev.actions.recordRentPayment({ invoice, lease, payments, amount: 100_000, method: 'cash', paidAt: '2026-12-19', notes: null })
    setOnline(true)
    dev.ctl.log.length = 0
    await expectNothingQueued(() => dev.actions.voidInvoice(invoice, lease, [invoice], []), 'outbox', dev, 1)
    await expectNothingQueued(
      () => dev.actions.checkout({ lease, checkoutDate: '2026-12-19', invoices: [invoice], payments: [], settlement: { refund: 0, rent: 0, damage: 0, damageNotes: '' } as never, partialDecisions: {} }),
      'outbox',
      dev,
      1,
    )
    // and once they are delivered the action runs again
    await dev.sync.run()
    expect(await dev.outbox.entries()).toEqual([])
    await dev.actions.updateLeaseNotes(lease, 'sesudah sinkron')
    expect((await dev.server.get('leases', 'L1'))!.notes).toBe('sesudah sinkron')
  })

  it('when the last request to the server got no answer, a gated action is refused although the browser says online', async () => {
    const { watchedFetch } = await import('../../lib/supabase')
    const dev = await setup()
    const { invoice, lease } = await dev.read()
    await watchedFetch('https://x.supabase.co/rest/v1/', undefined, async () => {
      throw new TypeError('Failed to fetch')
    }).catch(() => undefined)
    dev.ctl.log.length = 0
    try {
      await expectNothingQueued(() => dev.actions.voidInvoice(invoice, lease, [invoice], []), 'offline', dev, 0)
    } finally {
      await watchedFetch('https://x.supabase.co/rest/v1/', undefined, async () => new Response('[]'))
    }
  })

  // finding A (SPEC 7.35.4): the gate passed while online, then the connection drops half-way through the action
  describe('a gated action whose connection drops after its first write is never half-queued', () => {
    const drop = (ctl: { errors: { key: string; error: Error; once?: boolean }[] }, key: string) => ctl.errors.push({ key, error: new TypeError('Failed to fetch'), once: true })

    it('check-out: the refund expense that fails its fetch is not queued; the network error comes back', async () => {
      const dev = await setup()
      const { lease, invoice } = await dev.read()
      const future = (await dev.server.get('invoices', 'I2')) as Invoice
      // a check-out only gives back a deposit that is held
      await dev.server.insert('payments', { org_id: ORG, property_id: 'P1', invoice_id: null, lease_id: 'L1', amount: 100_000, paid_at: '2026-12-01', method: 'cash', kind: 'deposit', notes: null } as never)
      // the future invoice is voided first (reaches the server), then the refund is the next queueable write
      drop(dev.ctl, 'insert:expenses')
      await expect(
        dev.actions.checkout({ lease, checkoutDate: '2026-12-20', invoices: [invoice, future], payments: [], settlement: { refund: 100_000, rent: 0, damage: 0, damageNotes: '' } as never, partialDecisions: {} }),
      ).rejects.toThrow('Failed to fetch')
      expect(sent(dev.ctl, 'update:invoices:I2')).toHaveLength(1)
      expect(await dev.outbox.entries()).toEqual([])
      expect((await dev.server.get('leases', 'L1'))!.status).toBe('active')
    })

    it('Bayar & perpanjang with a permanent type switch: the invoice that fails its fetch is not queued', async () => {
      const dev = await setup()
      const { lease, invoice } = await dev.read()
      const future = (await dev.server.get('invoices', 'I2')) as Invoice
      drop(dev.ctl, 'insert:invoices')
      await expect(
        dev.actions.issueInvoice({ lease, addons: [], quantity: 1, periodType: 'weekly', pricePerPeriod: 300_000, makePermanent: true, notes: null, existingInvoices: [invoice, future], orgInvoices: [invoice, future] }),
      ).rejects.toThrow('Failed to fetch')
      expect(await dev.outbox.entries()).toEqual([])
      expect(await dev.server.list('invoices')).toHaveLength(2)
    })

    it('paying with a discount: the payment that fails its fetch is not queued behind the discount', async () => {
      const dev = await setup()
      const { lease, invoice } = await dev.read()
      drop(dev.ctl, 'insert:payments')
      await expect(
        dev.actions.recordRentPayment({ invoice, lease, payments: [], amount: 800_000, method: 'cash', paidAt: '2026-12-19', notes: null, settleWithDiscount: true }),
      ).rejects.toThrow('Failed to fetch')
      expect(await dev.outbox.entries()).toEqual([])
      expect(await dev.server.list('payments')).toHaveLength(0)
    })

    it('a routine action still queues the same failure (the payment is queued, once)', async () => {
      const dev = await setup()
      const { lease, invoice } = await dev.read()
      drop(dev.ctl, 'insert:payments')
      await dev.actions.recordRentPayment({ invoice, lease, payments: [], amount: 400_000, method: 'cash', paidAt: '2026-12-19', notes: null })
      expect((await dev.outbox.entries()).map((e) => e.table)).toEqual(['payments'])
    })
  })

  it('a routine action stays allowed: check-in style writes (tenant, lease, expense) queue offline', async () => {
    const dev = await setup()
    setOnline(false)
    const tenant = await dev.repo.insert('tenants', { property_id: 'P1', full_name: 'Sari' } as never)
    expect(tenant.full_name).toBe('Sari')
    await dev.repo.insert('expenses', { property_id: null, lease_id: null, category: 'other', amount: 12_000, expense_date: '2026-12-19', description: 'Sapu', vendor: null, receipt_path: null } as never)
    expect((await dev.outbox.entries()).map((e) => e.table)).toEqual(['tenants', 'expenses'])
  })
})
