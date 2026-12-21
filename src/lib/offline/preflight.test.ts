/**
 * The action preflight, the deposit check and the "keep my change" path of the sender (SPEC 7.35.4): what is checked
 * BEFORE the first entry of an action is sent, so no half of an action reaches the server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAsOfflineAction } from './actionGroup'
import { deliveredPartsOf } from './outbox'
import { ORG, advance, makeDevice, payment, sent, setOnline } from './outbox.testkit'
import { HOLD_CHANGED_MESSAGE, HOLD_ROOM_MESSAGE, holdDepositMessage } from './sync'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const invoiceRow = (number: string, over: Record<string, unknown> = {}) =>
  ({
    org_id: ORG, property_id: 'P1', lease_id: 'L1', invoice_number: number, invoice_type: 'rent', period_type: 'monthly', period_start: '2027-01-01', period_end: '2027-01-31',
    quantity: 1, base_amount: 300_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 300_000, due_date: '2027-01-01', status: 'unpaid',
    notes: null, ...over,
  }) as never

/** Another device's booking of room A1 in January (valid on the server: L1 itself ends 31 Dec). */
const januaryBooking = (over: Record<string, unknown> = {}) =>
  ({
    id: 'L9', org_id: ORG, property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'monthly', price_per_period: 1_000_000, deposit_amount: 0,
    start_date: '2027-01-10', end_date: '2027-01-31', status: 'active', checkout_date: null, planned_checkout_date: null, vehicle_plate: null, notes: null, ...over,
  }) as never

type Device = Awaited<ReturnType<typeof makeDevice>>

/** "Tagihan berikutnya" made offline: the invoice for January, then the lease end date it moves (one tap = one action). */
async function extendOffline(dev: Device, withPayment = false) {
  setOnline(false)
  const ids = { invoice: '', payment: '' }
  await runAsOfflineAction('Tagihan berikutnya', async () => {
    const invoice = await dev.repo.insert('invoices', invoiceRow('INV-202701-0001'))
    ids.invoice = invoice.id
    if (withPayment) ids.payment = (await dev.repo.insert('payments', payment(invoice.id, 300_000))).id
    await dev.repo.update('leases', 'L1', { end_date: '2027-01-31' })
  })
  setOnline(true)
  return ids
}

describe('action preflight (finding B)', () => {
  it('another device booked the room for the extension: nothing of the action is sent, the first entry is held with the room message', async () => {
    const dev = await makeDevice()
    await extendOffline(dev)
    await dev.server.insert('leases', januaryBooking())
    dev.ctl.log.length = 0

    expect(await dev.sync.run()).toMatchObject({ outcome: 'held', sent: 0, heldReason: HOLD_ROOM_MESSAGE })
    // nothing was written: no invoice without the extension on the server
    expect(sent(dev.ctl, 'insert:')).toEqual([])
    expect(sent(dev.ctl, 'update:')).toEqual([])
    expect(await dev.server.list('invoices')).toHaveLength(2)
    const [first, second] = await dev.outbox.entries()
    expect(first).toMatchObject({ table: 'invoices', state: 'held', holdReason: HOLD_ROOM_MESSAGE, holdCode: 'room', holdEntryId: second.id })
    expect(second).toMatchObject({ table: 'leases', state: 'pending' })

    // the booking goes away; "Kirim ulang" checks the action again and then delivers all of it
    advance()
    await dev.server.update('leases', 'L9', { status: 'cancelled' } as never)
    await dev.outbox.retry(first.id)
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done', sent: 2 })
    expect(await dev.server.get('leases', 'L1')).toMatchObject({ end_date: '2027-01-31' })
  })

  it('the lease was changed elsewhere: nothing of the action is sent', async () => {
    const dev = await makeDevice()
    await extendOffline(dev)
    advance()
    await dev.server.update('leases', 'L1', { end_date: '2027-01-15' })
    dev.ctl.log.length = 0

    expect(await dev.sync.run()).toMatchObject({ outcome: 'held', sent: 0, heldReason: HOLD_CHANGED_MESSAGE })
    expect(sent(dev.ctl, 'insert:')).toEqual([])
    expect(await dev.server.list('invoices')).toHaveLength(2)
    const [first, second] = await dev.outbox.entries()
    expect(first).toMatchObject({ state: 'held', holdCode: 'changed', holdEntryId: second.id })
  })

  it('a lease that is gone from the server holds the action too', async () => {
    const dev = await makeDevice()
    await extendOffline(dev)
    await dev.server.remove('invoices', 'I1')
    await dev.server.remove('invoices', 'I2')
    await dev.server.remove('leases', 'L1')
    expect(await dev.sync.run()).toMatchObject({ outcome: 'held', sent: 0 })
    expect(sent(dev.ctl, 'insert:')).toEqual([])
    expect((await dev.outbox.entries())[0]).toMatchObject({ holdCode: 'missing' })
  })

  it('happy path: the action is delivered in order, once each', async () => {
    const dev = await makeDevice()
    await extendOffline(dev, true)
    dev.ctl.log.length = 0
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done', sent: 3 })
    expect(dev.ctl.log.filter((l) => /^(insert|update):/.test(l)).map((l) => l.split(':').slice(0, 2).join(':'))).toEqual(['insert:invoices', 'insert:payments', 'update:leases'])
    expect(await dev.server.get('leases', 'L1')).toMatchObject({ end_date: '2027-01-31' })
    expect(await dev.server.get('invoices', (await dev.server.list('invoices')).find((i) => i.invoice_number === 'INV-202701-0001')!.id)).toMatchObject({ status: 'paid' })
    expect(await dev.outbox.entries()).toEqual([])
  })

  it('a payment of the action on an invoice the same action inserts is checked against that invoice (overpayment)', async () => {
    const dev = await makeDevice()
    setOnline(false)
    await runAsOfflineAction('Tagihan berikutnya', async () => {
      const invoice = await dev.repo.insert('invoices', invoiceRow('INV-202701-0001'))
      await dev.repo.insert('payments', payment(invoice.id, 200_000))
      await dev.repo.insert('payments', payment(invoice.id, 200_000))
    })
    setOnline(true)
    const result = await dev.sync.run()
    expect(result).toMatchObject({ outcome: 'held', sent: 0 })
    expect(result.heldReason).toMatch(/Sisa di server: Rp\s?100\.000/)
    expect(sent(dev.ctl, 'insert:')).toEqual([])
    expect((await dev.outbox.entries())[0]).toMatchObject({ holdCode: 'overpaid' })
  })

  it('a group that fails after a partial delivery tells which parts are on the server already', async () => {
    const dev = await makeDevice()
    await extendOffline(dev, true)
    // the server refuses the lease update only after the invoice and the payment went through
    dev.ctl.errors.push({ key: 'update:leases', error: new Error('Ditolak server.') })
    expect(await dev.sync.run()).toMatchObject({ outcome: 'held', sent: 2, heldReason: 'Ditolak server.' })
    const [held] = await dev.outbox.entries()
    expect(held).toMatchObject({ table: 'leases', state: 'held' })
    expect(held.deliveredParts).toHaveLength(2)
    expect(held.deliveredParts![0]).toContain('Tambah tagihan INV-202701-0001')
    expect(held.deliveredParts![1]).toContain('Tambah pembayaran')
    const preview = await dev.outbox.previewDiscard(held.id)
    expect(deliveredPartsOf(preview)).toEqual(held.deliveredParts)
    // a plain retry (the refusal is gone) finishes the action; the preflight does not trip over the delivered parts
    dev.ctl.errors.length = 0
    await dev.outbox.retry(held.id)
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(await dev.server.get('leases', 'L1')).toMatchObject({ end_date: '2027-01-31' })
  })
})

describe('payments from the deposit (finding D)', () => {
  /** The deposit the lease holds on the server: 500.000 received. */
  async function withDeposit(dev: Device) {
    await dev.server.insert('payments', payment('', 500_000, { invoice_id: null, kind: 'deposit' }))
  }

  it('another device used the deposit meanwhile: held with what is left, nothing sent', async () => {
    const dev = await makeDevice()
    await withDeposit(dev)
    // the other device paid 400.000 of invoice I2 from the deposit
    await dev.server.insert('payments', payment('I2', 400_000, { method: 'deposit' }))
    setOnline(false)
    await dev.repo.insert('payments', payment('I1', 200_000, { method: 'deposit' }))
    setOnline(true)
    dev.ctl.log.length = 0
    expect(await dev.sync.run()).toMatchObject({ outcome: 'held', sent: 0, heldReason: holdDepositMessage(100_000) })
    expect(sent(dev.ctl, 'insert:')).toEqual([])
    expect((await dev.outbox.entries())[0]).toMatchObject({ state: 'held', holdCode: 'deposit' })
    expect(await dev.server.list('payments')).toHaveLength(2)
  })

  it('enough deposit on the server: delivered', async () => {
    const dev = await makeDevice()
    await withDeposit(dev)
    setOnline(false)
    await dev.repo.insert('payments', payment('I1', 200_000, { method: 'deposit' }))
    setOnline(true)
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(await dev.server.list('payments')).toHaveLength(2)
  })

  it('a send whose answer was lost is not counted against itself when it is repeated', async () => {
    const dev = await makeDevice()
    await withDeposit(dev)
    dev.ctl.lose = 'insert:payments'
    await dev.repo.insert('payments', payment('I1', 500_000, { method: 'deposit' }))
    expect(await dev.server.list('payments')).toHaveLength(2)
    expect(await dev.outbox.entries()).toHaveLength(1)
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(await dev.server.list('payments')).toHaveLength(2)
  })

  it('counts a deposit received by the same action before the payment from it, and holds the payment alone', async () => {
    const dev = await makeDevice()
    setOnline(false)
    await runAsOfflineAction('Uang jaminan', async () => {
      await dev.repo.insert('payments', payment('', 300_000, { invoice_id: null, kind: 'deposit' }))
      await dev.repo.insert('payments', payment('I1', 200_000, { method: 'deposit' }))
    })
    setOnline(true)
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done', sent: 2 })

    const other = await makeDevice()
    setOnline(false)
    await other.repo.insert('payments', payment('I1', 200_000, { method: 'deposit' }))
    setOnline(true)
    expect(await other.sync.run()).toMatchObject({ outcome: 'held', heldReason: holdDepositMessage(0) })
  })
})

describe('"Tetap kirim perubahan saya" (finding C)', () => {
  it('a plain retry of a change held as "changed elsewhere" is held again; keeping the user\'s change writes only their fields over the server', async () => {
    const dev = await makeDevice()
    setOnline(false)
    await dev.repo.update('expenses', 'E1', { description: 'Lampu LED' })
    setOnline(true)
    advance()
    await dev.server.update('expenses', 'E1', { description: 'Lampu halogen', vendor: 'Toko B' })

    expect(await dev.sync.run()).toMatchObject({ outcome: 'held', heldReason: HOLD_CHANGED_MESSAGE })
    const [held] = await dev.outbox.entries()
    expect(held.holdCode).toBe('changed')

    // the old base is kept by a plain retry: it can never succeed
    await dev.outbox.retry(held.id)
    expect(await dev.sync.run()).toMatchObject({ outcome: 'held', heldReason: HOLD_CHANGED_MESSAGE })

    await dev.outbox.retry(held.id, { overwrite: true })
    const [pending] = await dev.outbox.entries()
    expect(pending).toMatchObject({ state: 'pending', baseUpdatedAt: null, holdCode: null })
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    // the user's field is written, the server's other field stays
    expect(await dev.server.get('expenses', 'E1')).toMatchObject({ description: 'Lampu LED', vendor: 'Toko B' })
  })

  it('keeping the change of an action held at its first entry drops the base of the row the hold is about', async () => {
    const dev = await makeDevice()
    await extendOffline(dev)
    advance()
    await dev.server.update('leases', 'L1', { end_date: '2027-01-15' })
    await dev.sync.run()
    const [first] = await dev.outbox.entries()
    expect(first.holdCode).toBe('changed')
    await dev.outbox.retry(first.id, { overwrite: true })
    expect((await dev.outbox.entries()).map((e) => e.baseUpdatedAt)).toEqual([null, null])
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done', sent: 2 })
    expect(await dev.server.get('leases', 'L1')).toMatchObject({ end_date: '2027-01-31' })
  })

  it('every other hold keeps "Kirim ulang" as it was: the entry goes back to pending with its base', async () => {
    const dev = await makeDevice()
    setOnline(false)
    await dev.repo.update('expenses', 'E1', { description: 'Lampu LED' })
    setOnline(true)
    dev.ctl.errors.push({ key: 'update:expenses', error: new Error('Ditolak server.'), once: true })
    await dev.sync.run()
    const [held] = await dev.outbox.entries()
    expect(held).toMatchObject({ state: 'held', holdCode: 'other' })
    await dev.outbox.retry(held.id)
    expect((await dev.outbox.entries())[0].baseUpdatedAt).toBe(held.baseUpdatedAt)
    expect(await dev.sync.run()).toMatchObject({ outcome: 'done' })
  })
})
