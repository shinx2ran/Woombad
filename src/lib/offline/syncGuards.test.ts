import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Invoice } from '../../types/db'
import { formatRupiah } from '../format'
import { runAsOfflineAction } from './actionGroup'
import { advance, expense, makeDevice, payment, setOnline, sent } from './outbox.testkit'
import { HOLD_CHANGED_MESSAGE, HOLD_INVOICE_GONE_MESSAGE, HOLD_LEASE_CANCELLED_BILL_MESSAGE, HOLD_LEASE_CANCELLED_MESSAGE, HOLD_LEASE_CANCELLED_RENT_MESSAGE, holdOverpaidMessage } from './sync'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A payment made on another device: straight on the server. */
async function otherDevicePays(server: { insertMany: (t: 'payments', rows: never[]) => Promise<unknown> }, invoiceId: string, amount: number) {
  await server.insertMany('payments', [{ ...payment(invoiceId, amount), id: `other-${invoiceId}-${amount}`, created_by: 'someone' }] as never[])
}

describe('minimal patch (SPEC 7.35.4)', () => {
  it('queues only the fields whose value differs from the row in the copy', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    const row = await repo.update('expenses', 'E1', { description: 'Lampu', amount: 30_000, vendor: null })
    expect(row).toMatchObject({ amount: 30_000, description: 'Lampu' })
    const [entry] = await outbox.entries()
    expect(entry.patch).toEqual({ amount: 30_000 })
  })

  it('a patch that changes nothing queues nothing and returns the current row', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const events: string[] = []
    outbox.onEvent((e) => events.push(e))
    const row = await repo.update('expenses', 'E1', { description: 'Lampu', amount: 25_000 })
    expect(row).toMatchObject({ id: 'E1', description: 'Lampu', amount: 25_000 })
    expect(await outbox.entries()).toEqual([])
    expect(events).toEqual([])
    expect((await mirror.read('expenses'))!.rows.find((r) => r.id === 'E1')!.updated_at).toBe('2026-12-01T00:00:00.000Z')
  })

  it('compares with the row as the pending entries leave it', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { amount: 1 })
    await repo.update('expenses', 'E1', { amount: 1, description: 'x' })
    expect((await outbox.entries()).map((e) => e.patch)).toEqual([{ amount: 1 }, { description: 'x' }])
  })

  it('an update whose answer was lost is delivered even if another device changed a field this one left alone', async () => {
    const { repo, server, ctl, sync, outbox } = await makeDevice()
    ctl.lose = 'update:expenses'
    // online: the server applies it, the answer is lost, so it is queued (with only the field that changed)
    await repo.update('expenses', 'E1', { description: 'Lampu', amount: 30_000 })
    expect((await outbox.entries())[0].patch).toEqual({ amount: 30_000 })
    advance()
    await server.update('expenses', 'E1', { description: 'Lampu LED' })
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(await server.get('expenses', 'E1')).toMatchObject({ amount: 30_000, description: 'Lampu LED' })
  })
})

describe('an invoice moved by our own payment does not hold the next update (SPEC 7.35.4)', () => {
  it('reads the invoice back after delivering a payment and uses its updated_at as the base of later updates', async () => {
    const { repo, outbox, server, sync, ctl } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 400_000))
    await repo.update('invoices', 'I1', { notes: 'sudah DP' })
    expect((await outbox.entries())[1].baseUpdatedAt).toBe('2026-12-01T00:00:00.000Z')
    advance()
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 2 })
    expect(sent(ctl, 'update:invoices')).toHaveLength(1)
    expect(await server.get('invoices', 'I1')).toMatchObject({ notes: 'sudah DP', status: 'partial' })
  })

  it('puts the server invoice in the copy with the pending patches on top', async () => {
    const { repo, outbox, mirror, server } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 400_000))
    await repo.update('invoices', 'I1', { notes: 'sudah DP' })
    advance()
    setOnline(true)
    // the sender's two steps, by hand: the payment is delivered, then the invoice is read back
    const [pay] = await outbox.entries()
    const adopted = (await server.get('invoices', 'I1')) as unknown as Record<string, unknown>
    await outbox.complete(pay.id, null, mirror.generation)
    await outbox.adoptServerRow('invoices', { ...adopted, updated_at: '2026-12-19T03:00:05.000Z' }, mirror.generation)
    expect((await outbox.entries())[0].baseUpdatedAt).toBe('2026-12-19T03:00:05.000Z')
    const row = (await mirror.read('invoices'))!.rows.find((r) => r.id === 'I1')!
    expect(row).toMatchObject({ notes: 'sudah DP', updated_at: '2026-12-19T03:00:05.000Z' })
  })

  it('a change of the invoice by someone else with a different value is still held', async () => {
    const { repo, server, sync, outbox } = await makeDevice()
    setOnline(false)
    await repo.update('invoices', 'I1', { notes: 'dari HP ini' })
    advance()
    await server.update('invoices', 'I1', { notes: 'dari HP lain' })
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'held', heldReason: HOLD_CHANGED_MESSAGE })
    expect(await outbox.entries()).toHaveLength(1)
  })
})

describe('a rent payment is not delivered on top of payments from another device (the owner: hold and ask)', () => {
  it('other device paid in full: held with the remaining sum, nothing sent, later entries wait', async () => {
    const { repo, server, sync, outbox, ctl } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 1_000_000))
    await repo.insert('expenses', expense(7_000))
    await otherDevicePays(server, 'I1', 1_000_000)
    setOnline(true)
    const result = await sync.run()
    expect(result).toMatchObject({ outcome: 'held', sent: 0, heldReason: holdOverpaidMessage(0) })
    expect(result.heldReason).toBe(`Tagihan ini sudah dibayar dari perangkat lain. Sisa di server: ${formatRupiah(0)}.`)
    expect(sent(ctl, 'insert:')).toEqual([])
    const [held, later] = await outbox.entries()
    expect(held).toMatchObject({ state: 'held', table: 'payments' })
    expect(later).toMatchObject({ state: 'pending', table: 'expenses' })
    expect(await server.list('expenses')).toHaveLength(1)
    expect((await server.list('payments')).filter((p) => p.created_by !== 'someone')).toHaveLength(0)
  })

  it('other device paid part and ours still fits: delivered', async () => {
    const { repo, server, sync, ctl } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 600_000))
    await otherDevicePays(server, 'I1', 400_000)
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(sent(ctl, 'insert:payments')).toHaveLength(1)
    expect(await server.get('invoices', 'I1')).toMatchObject({ status: 'paid' })
  })

  it('other device paid part and ours would exceed: held, and the remainder is named', async () => {
    const { repo, server, sync } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 700_000))
    await otherDevicePays(server, 'I1', 400_000)
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'held', heldReason: holdOverpaidMessage(600_000) })
  })

  it('ours alone exactly equal to the total: delivered', async () => {
    const { repo, sync, server } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 1_000_000))
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect((await server.list('payments')).filter((p) => p.invoice_id === 'I1')).toHaveLength(1)
  })

  it('an invoice with a discount: the total on the server (already net of the discount) is what counts', async () => {
    const { repo, server, sync } = await makeDevice()
    advance()
    await server.update('invoices', 'I1', { discount_amount: 100_000, total_amount: 900_000 })
    setOnline(false)
    await repo.insert('payments', payment('I1', 950_000))
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'held', heldReason: holdOverpaidMessage(900_000) })
  })

  it('a void or missing invoice holds it', async () => {
    const { repo, server, sync } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 100_000))
    setOnline(true)
    advance()
    await server.update('invoices', 'I1', { status: 'void' })
    expect(await sync.run()).toMatchObject({ outcome: 'held', heldReason: HOLD_INVOICE_GONE_MESSAGE })
    expect(((await server.get('invoices', 'I1')) as Invoice).status).toBe('void')
  })

  it('a deposit or other income is not checked (no rent)', async () => {
    const { repo, server, sync, ctl } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 5_000_000, { kind: 'other', invoice_id: null }))
    await otherDevicePays(server, 'I1', 1_000_000)
    ctl.log.length = 0
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(ctl.log.filter((l) => l.startsWith('get:invoices')).length).toBe(0)
  })

  it('a deposit for a stay cancelled on another phone is held, not recorded as received', async () => {
    const { repo, server, sync, outbox, ctl } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 300_000, { kind: 'deposit', invoice_id: null }))
    await server.update('leases', 'L1', { status: 'cancelled' })
    setOnline(true)
    await sync.run()
    expect((await outbox.entries())[0]).toMatchObject({ state: 'held', holdCode: 'gone', holdReason: HOLD_LEASE_CANCELLED_MESSAGE })
    expect(sent(ctl, 'insert:payments')).toEqual([])
  })

  it('rent for the part-paid bill of a stay cancelled on another phone is held too (that bill is not void)', async () => {
    const { repo, server, sync, outbox, ctl } = await makeDevice()
    await server.insert('payments', payment('I1', 100_000))
    setOnline(false)
    await repo.insert('payments', payment('I1', 500_000))
    await server.update('leases', 'L1', { status: 'cancelled' })
    setOnline(true)
    await sync.run()
    expect((await outbox.entries())[0]).toMatchObject({ state: 'held', holdCode: 'gone', holdReason: HOLD_LEASE_CANCELLED_RENT_MESSAGE })
    expect(sent(ctl, 'insert:payments')).toEqual([])
  })

  it('also when the payment names no stay of its own: the stay is found through its bill', async () => {
    const { repo, server, sync, outbox, ctl } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 500_000, { lease_id: null }))
    await server.update('leases', 'L1', { status: 'cancelled' })
    setOnline(true)
    await sync.run()
    expect((await outbox.entries())[0]).toMatchObject({ state: 'held', holdReason: HOLD_LEASE_CANCELLED_RENT_MESSAGE })
    expect(sent(ctl, 'insert:payments')).toEqual([])
  })

  describe('a charge for a stay cancelled on another phone', () => {
    const charge = { id: 'C1', org_id: 'org-1', property_id: 'P1', lease_id: 'L1', invoice_number: 'INV-202612-0009', invoice_type: 'charge', period_type: null, period_start: '2026-12-19', period_end: '2026-12-19', quantity: 1, base_amount: 0, addons_amount: 0, extra_amount: 50_000, discount_amount: 0, total_amount: 50_000, due_date: '2026-12-19', status: 'unpaid', notes: 'Kunci hilang' } as never

    it('is held and not billed', async () => {
      const { repo, server, sync, outbox, ctl } = await makeDevice()
      setOnline(false)
      await repo.insert('invoices', charge)
      await server.update('leases', 'L1', { status: 'cancelled' })
      setOnline(true)
      expect(await sync.run()).toMatchObject({ outcome: 'held', sent: 0 })
      expect((await outbox.entries())[0]).toMatchObject({ state: 'held', holdCode: 'gone', holdReason: HOLD_LEASE_CANCELLED_BILL_MESSAGE })
      expect(sent(ctl, 'insert:invoices')).toEqual([])
    })

    it('is held before the other entries of its action are sent', async () => {
      const { rawRepo, server, sync, outbox, ctl } = await makeDevice()
      setOnline(false)
      await runAsOfflineAction('Biaya tambahan', async () => {
        await rawRepo.update('expenses', 'E1', { description: 'Lampu teras' })
        await rawRepo.insert('invoices', charge)
      })
      await server.update('leases', 'L1', { status: 'cancelled' })
      setOnline(true)
      await sync.run()
      expect((await outbox.entries())[0]).toMatchObject({ state: 'held', holdReason: HOLD_LEASE_CANCELLED_BILL_MESSAGE })
      expect(sent(ctl, 'update:')).toEqual([])
    })

    it('counts as delivered when it had arrived before the cancellation (the answer was lost)', async () => {
      const { repo, server, sync, outbox, ctl } = await makeDevice()
      ctl.lose = 'insert:invoices'
      await repo.insert('invoices', charge)
      await server.update('leases', 'L1', { status: 'cancelled' })
      expect(await sync.run()).toMatchObject({ outcome: 'done' })
      expect(await outbox.entries()).toEqual([])
    })

    it('an ended stay is still billed (damage found after the check-out)', async () => {
      const { repo, server, sync } = await makeDevice()
      setOnline(false)
      await repo.insert('invoices', charge)
      await server.update('leases', 'L1', { status: 'ended', checkout_date: '2026-12-19' })
      setOnline(true)
      expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    })
  })

  it('a failed fetch during the check stops the run quietly: nothing held, nothing sent, tried again later', async () => {
    const { repo, sync, outbox, ctl } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 100_000))
    setOnline(true)
    ctl.errors.push({ key: 'get:invoices', error: new TypeError('Failed to fetch'), once: true })
    expect(await sync.run()).toMatchObject({ outcome: 'offline', sent: 0 })
    expect(await outbox.entries()).toHaveLength(1)
    expect((await outbox.entries())[0]).toMatchObject({ state: 'pending', attempts: 0 })
    expect(sent(ctl, 'insert:payments')).toEqual([])
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
  })

  it('a send whose answer was lost is not mistaken for an overpayment when it is repeated', async () => {
    const { repo, sync, ctl, server, outbox } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 1_000_000))
    setOnline(true)
    ctl.lose = 'insert:payments'
    expect(await sync.run()).toMatchObject({ outcome: 'offline' })
    // the server has it now; the repeat leaves this payment out of the sum and finds it there
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect((await server.list('payments')).filter((p) => p.invoice_id === 'I1')).toHaveLength(1)
    expect(await outbox.entries()).toEqual([])
  })
})
