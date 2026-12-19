// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Payment } from '../../types/db'
import { ORG, advance, expense, fakeLocks, makeDevice, payment, setOnline, sent } from './outbox.testkit'
import { HOLD_CHANGED_MESSAGE, HOLD_MISSING_MESSAGE, OutboxSync } from './sync'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const invoiceRow = (number: string, id?: string) =>
  ({
    org_id: ORG, property_id: 'P1', lease_id: 'L1', invoice_number: number, period_type: 'monthly', period_start: '2026-12-01', period_end: '2026-12-31',
    quantity: 1, base_amount: 300_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 300_000, due_date: '2026-12-01', status: 'unpaid',
    notes: null, ...(id ? { id } : {}),
  }) as never

describe('sync: delivery', () => {
  it('delivers an offline session in order, once each, empties the queue and refreshes the copy', async () => {
    const { repo, sync, outbox, server, ctl, mirror } = await makeDevice()
    setOnline(false)
    const tenant = await repo.insert('tenants', { org_id: ORG, property_id: 'P1', full_name: 'Sari' } as never)
    const lease = await repo.insert('leases', {
      org_id: ORG, property_id: 'P1', room_id: 'R2', tenant_id: tenant.id, period_type: 'monthly', price_per_period: 900_000, deposit_amount: 0,
      start_date: '2026-12-20', end_date: '2027-01-19', status: 'active', checkout_date: null, notes: null,
    } as never)
    const invoice = await repo.insert('invoices', { ...(invoiceRow('INV-202612-0003') as object), lease_id: lease.id, base_amount: 900_000, total_amount: 900_000 } as never)
    const p1 = await repo.insert('payments', payment(invoice.id, 300_000, { lease_id: lease.id }))
    const p2 = await repo.insert('payments', payment(invoice.id, 600_000, { lease_id: lease.id }))
    const exp = await repo.insert('expenses', expense(45_000, { description: 'Sapu' }))
    const queued = await outbox.entries()
    expect(queued).toHaveLength(6)

    setOnline(true)
    const result = await sync.run()
    expect(result).toMatchObject({ outcome: 'done', sent: 6 })
    expect(await outbox.entries()).toEqual([])
    expect(outbox.getSnapshot().total).toBe(0)

    // strictly in the order they were queued, each insert exactly once
    expect(sent(ctl, 'insert:')).toEqual([
      `insert:tenants:${tenant.id}`, `insert:leases:${lease.id}`, `insert:invoices:${invoice.id}`,
      `insert:payments:${p1.id}`, `insert:payments:${p2.id}`, `insert:expenses:${exp.id}`,
    ])
    // the server holds exactly those rows once, with the same amounts, and its trigger made the invoice paid
    expect((await server.list('tenants')).filter((t) => t.id === tenant.id)).toHaveLength(1)
    expect((await server.list('leases')).filter((l) => l.id === lease.id)).toHaveLength(1)
    const serverPayments = (await server.list('payments')) as Payment[]
    expect(serverPayments.map((p) => p.amount).sort()).toEqual([300_000, 600_000])
    expect(serverPayments.map((p) => p.id).sort()).toEqual([p1.id, p2.id].sort())
    expect((await server.get('invoices', invoice.id))).toMatchObject({ total_amount: 900_000, status: 'paid', invoice_number: 'INV-202612-0003' })
    expect(await server.list('expenses')).toHaveLength(2)
    expect((await server.get('expenses', exp.id))!.amount).toBe(45_000)
    // created_by was left to the server (the fake has no auth.uid(), so it is the column default, never a client value)
    expect(queued.every((e) => !e.row || !('created_by' in e.row))).toBe(true)
    // the copy was refreshed from the server after the queue emptied
    expect(sent(ctl, 'list:invoices').length).toBeGreaterThan(0)
    expect((await mirror.lastFullSync())?.orgId).toBe(ORG)
    expect((await repo.get('invoices', invoice.id))!.status).toBe('paid')
    expect(sync.getState()).toMatchObject({ pending: 0, held: 0, running: false })
    expect(sync.getState().lastResult?.outcome).toBe('done')
  })

  it('tells the app once the queue is empty and the copy refreshed, and only then', async () => {
    const { repo, sync } = await makeDevice()
    const synced = vi.fn()
    sync.onSynced(synced)
    await sync.run()
    expect(synced).not.toHaveBeenCalled()
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    setOnline(true)
    await sync.run()
    expect(synced).toHaveBeenCalledTimes(1)
  })

  it('a lost response (the server applied the insert, the answer never came) creates no second row', async () => {
    const { repo, sync, ctl, server, outbox, mirror } = await makeDevice()
    ctl.lose = 'insert:payments'
    const created = await repo.insert('payments', payment('I1', 400_000))
    expect(await server.list('payments')).toHaveLength(1)
    expect(await outbox.entries()).toHaveLength(1)

    const result = await sync.run()
    expect(result.outcome).toBe('done')
    expect(await server.list('payments')).toHaveLength(1)
    expect((await server.list('payments'))[0].id).toBe(created.id)
    expect(await outbox.entries()).toEqual([])
    expect((await mirror.read('payments'))?.rows).toHaveLength(1)
    // the repeat was recognised by the id and read back
    expect(sent(ctl, 'get:payments:')).toEqual([`get:payments:${created.id}`])
    expect((await server.get('invoices', 'I1'))!.status).toBe('partial')
  })

  it('two syncs at the same moment send every entry once', async () => {
    const { repo, sync, ctl, server } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    await repo.insert('expenses', expense(2_000))
    setOnline(true)
    const [a, b] = await Promise.all([sync.run(), sync.run()])
    expect(a).toBe(b)
    expect(sent(ctl, 'insert:expenses')).toHaveLength(2)
    expect(await server.list('expenses')).toHaveLength(3)
  })

  it('two senders of two tabs: the one without the lock does nothing', async () => {
    const locks = fakeLocks()
    const { repo, sync, ctl, server, remote, mirror, outbox } = await makeDevice({ locks })
    const other = new OutboxSync({ remote, mirror, outbox, orgId: ORG, locks })
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    await repo.insert('expenses', expense(2_000))
    setOnline(true)
    const results = await Promise.all([sync.run(), other.run()])
    expect(results.map((r) => r.outcome).sort()).toEqual(['busy', 'done'])
    expect(sent(ctl, 'insert:expenses')).toHaveLength(2)
    expect(await server.list('expenses')).toHaveLength(3)
  })

  it('does nothing while the browser is offline, and a failed fetch ends the run quietly: nothing is held', async () => {
    const { repo, sync, ctl, outbox } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    expect((await sync.run()).outcome).toBe('offline')
    expect(sent(ctl, 'insert:')).toHaveLength(0)
    setOnline(true)
    ctl.down = true
    expect((await sync.run()).outcome).toBe('offline')
    const [entry] = await outbox.entries()
    expect(entry).toMatchObject({ state: 'pending', holdReason: null, attempts: 0 })
    ctl.down = false
    expect((await sync.run()).outcome).toBe('done')
  })

  it('an entry the server refuses is held with its message, the run ends there and the later entries stay pending', async () => {
    const { repo, sync, ctl, outbox, server } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1_000, { description: 'satu' }))
    await repo.insert('payments', payment('I1', 100_000))
    await repo.insert('expenses', expense(3_000, { description: 'tiga' }))
    setOnline(true)
    ctl.errors.push({ key: 'insert:payments', error: new Error('Anda tidak memiliki izin untuk tindakan ini.'), once: true })
    const result = await sync.run()
    expect(result.outcome).toBe('held')
    expect(result.sent).toBe(1)
    const [held, later] = await outbox.entries()
    expect(held).toMatchObject({ table: 'payments', state: 'held', holdReason: 'Anda tidak memiliki izin untuk tindakan ini.', attempts: 1 })
    expect(later).toMatchObject({ table: 'expenses', state: 'pending' })
    expect(result.heldEntryId).toBe(held.id)
    expect(sync.getState()).toMatchObject({ pending: 1, held: 1 })
    expect(await server.list('expenses')).toHaveLength(2)

    // a held head blocks the queue without another send
    ctl.log.length = 0
    expect((await sync.run()).outcome).toBe('held')
    expect(sent(ctl, 'insert:')).toHaveLength(0)

    // retry, now the server accepts: the queue continues in order
    expect(await outbox.retry(held.id)).toBe(true)
    expect((await sync.run()).outcome).toBe('done')
    expect(await outbox.entries()).toEqual([])
    expect(sent(ctl, 'insert:').map((l) => l.split(':')[1])).toEqual(['payments', 'expenses'])
    expect(await server.list('expenses')).toHaveLength(3)
    expect((await server.get('invoices', 'I1'))!.status).toBe('partial')
  })
})

describe('sync: invoice numbers', () => {
  it('renumbers an invoice whose number another device took, in the entry, the copy and the server, and tells the screen', async () => {
    const { repo, sync, server, outbox, ctl, mirror } = await makeDevice()
    setOnline(false)
    // the copy knows 0001 and 0002, so this device takes 0003 ...
    const invoice = await repo.insert('invoices', invoiceRow('INV-202612-0003'))
    const pay = await repo.insert('payments', payment(invoice.id, 300_000))
    // ... and meanwhile another device issued 0003 and 0004
    await server.insertMany('invoices', [invoiceRow('INV-202612-0003'), invoiceRow('INV-202612-0004')])
    setOnline(true)

    const result = await sync.run()
    expect(result).toMatchObject({ outcome: 'done', sent: 2 })
    const delivered = (await server.get('invoices', invoice.id))!
    expect(delivered.invoice_number).toBe('INV-202612-0005')
    expect(delivered.status).toBe('paid')
    expect((await server.list('invoices')).map((i) => i.invoice_number).sort()).toEqual([
      'INV-202612-0001', 'INV-202612-0002', 'INV-202612-0003', 'INV-202612-0004', 'INV-202612-0005',
    ])
    // the copy and the server agree on the number
    expect((await mirror.read('invoices'))?.rows.find((r) => r.id === invoice.id)?.invoice_number).toBe('INV-202612-0005')
    expect((await repo.get('invoices', invoice.id))!.invoice_number).toBe('INV-202612-0005')
    expect(sync.getState().renumbered).toEqual([{ entryId: expect.any(String), invoiceId: invoice.id, from: 'INV-202612-0003', to: 'INV-202612-0005' }])
    expect((await server.list('payments')).map((p) => p.id)).toEqual([pay.id])
    expect(await outbox.entries()).toEqual([])
    // one number change per collision, not one per attempt
    expect(sent(ctl, 'insert:invoices')).toHaveLength(2)

    sync.dismissRenumbered()
    expect(sync.getState().renumbered).toEqual([])
  })

  it('gives up after three renumbers and holds the invoice with the number message', async () => {
    const { repo, sync, ctl, outbox } = await makeDevice()
    setOnline(false)
    await repo.insert('invoices', invoiceRow('INV-202612-0003'))
    setOnline(true)
    ctl.errors.push({ key: 'insert:invoices', error: new Error('Nomor tagihan sudah dipakai. Coba lagi.') })
    const result = await sync.run()
    expect(result.outcome).toBe('held')
    expect(sent(ctl, 'insert:invoices')).toHaveLength(4)
    expect((await outbox.entries())[0]).toMatchObject({ state: 'held', holdReason: 'Nomor tagihan sudah dipakai. Coba lagi.' })
  })

  it('an invoice that is already on the server (lost response) is delivered, not renumbered', async () => {
    const { repo, sync, ctl, server } = await makeDevice()
    ctl.lose = 'insert:invoices'
    const invoice = await repo.insert('invoices', invoiceRow('INV-202612-0003'))
    expect(await server.list('invoices')).toHaveLength(3)
    // the repeat meets the number index before the primary key (either can come first in the database)
    ctl.errors.push({ key: 'insert:invoices', error: new Error('Nomor tagihan sudah dipakai. Coba lagi.'), once: true })
    expect((await sync.run()).outcome).toBe('done')
    expect(await server.list('invoices')).toHaveLength(3)
    expect((await server.get('invoices', invoice.id))!.invoice_number).toBe('INV-202612-0003')
    expect(sync.getState().renumbered).toEqual([])
  })
})

describe('sync: updates', () => {
  it('holds an update when the row changed on another device, does not send the entries after it, and continues after the retry once the server has the value', async () => {
    const { repo, sync, ctl, server, outbox } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'dari HP' })
    await repo.insert('expenses', expense(2_000, { description: 'sesudahnya' }))
    // another device changes the same row meanwhile
    advance()
    await server.update('expenses', 'E1', { description: 'dari iPad' })
    setOnline(true)

    const result = await sync.run()
    expect(result.outcome).toBe('held')
    expect(result.heldReason).toBe(HOLD_CHANGED_MESSAGE)
    expect(sent(ctl, 'update:')).toHaveLength(0)
    expect(sent(ctl, 'insert:')).toHaveLength(0)
    expect((await server.get('expenses', 'E1'))!.description).toBe('dari iPad')
    const [held, later] = await outbox.entries()
    expect(held).toMatchObject({ state: 'held', holdReason: HOLD_CHANGED_MESSAGE })
    expect(later.state).toBe('pending')

    // resolved elsewhere: the server now holds the value this entry wanted
    advance()
    await server.update('expenses', 'E1', { description: 'dari HP' })
    await outbox.retry(held.id)
    const second = await sync.run()
    expect(second).toMatchObject({ outcome: 'done', sent: 2 })
    // already equal: delivered without sending the update again
    expect(sent(ctl, 'update:')).toHaveLength(0)
    expect(sent(ctl, 'insert:expenses')).toHaveLength(1)
    expect((await server.get('expenses', 'E1'))!.description).toBe('dari HP')
  })

  it('an update whose patched fields the server already has is delivered, not sent again and not held (lost response)', async () => {
    const { repo, sync, ctl, server, outbox } = await makeDevice()
    ctl.lose = 'update:expenses'
    await repo.update('expenses', 'E1', { description: 'Lampu LED', amount: 30_000 })
    expect((await server.get('expenses', 'E1'))!.description).toBe('Lampu LED')
    expect(await outbox.entries()).toHaveLength(1)
    ctl.log.length = 0
    expect((await sync.run()).outcome).toBe('done')
    expect(sent(ctl, 'update:')).toHaveLength(0)
    expect(sent(ctl, 'get:expenses')).toHaveLength(1)
    expect(await outbox.entries()).toEqual([])
  })

  it('sends an update whose base is current, and the server\'s new updated_at becomes the base of the next update of the row', async () => {
    const { repo, sync, ctl, server, outbox } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'satu' })
    await repo.update('expenses', 'E1', { amount: 99_000 })
    const [first, second] = await outbox.entries()
    expect(second.baseUpdatedAt).toBe(first.baseUpdatedAt)
    setOnline(true)
    advance()
    expect((await sync.run())).toMatchObject({ outcome: 'done', sent: 2 })
    expect(sent(ctl, 'update:')).toHaveLength(2)
    expect(await server.get('expenses', 'E1')).toMatchObject({ description: 'satu', amount: 99_000 })
  })

  it('persists the new base into the later entries of the row as soon as one update is delivered', async () => {
    const { repo, sync, ctl, outbox, server } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'satu' })
    await repo.update('expenses', 'E1', { amount: 1 })
    const [, before] = await outbox.entries()
    setOnline(true)
    advance()
    // the first update goes through, the second is refused: its entry stays, with the base the first one produced
    ctl.errors.push({ key: 'update:expenses', error: new Error('ditolak'), skip: 1 })
    expect((await sync.run()).outcome).toBe('held')
    const [remaining] = await outbox.entries()
    const serverRow = (await server.get('expenses', 'E1'))!
    expect(remaining.baseUpdatedAt).toBe(serverRow.updated_at)
    expect(remaining.baseUpdatedAt).not.toBe(before.baseUpdatedAt)
    expect(serverRow.description).toBe('satu')
  })

  it('holds an update of a row that is gone from the server', async () => {
    const { repo, sync, server, outbox } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'x' })
    await server.remove('expenses', 'E1')
    setOnline(true)
    const result = await sync.run()
    expect(result).toMatchObject({ outcome: 'held', heldReason: HOLD_MISSING_MESSAGE })
    expect((await outbox.entries())[0].state).toBe('held')
  })

  it('an update without a base (the row came from a pending insert) is sent straight after the insert', async () => {
    const { repo, sync, server, ctl } = await makeDevice()
    setOnline(false)
    const created = await repo.insert('expenses', expense(1_000, { description: 'awal' }))
    await repo.update('expenses', created.id, { description: 'akhir' })
    setOnline(true)
    expect((await sync.run()).outcome).toBe('done')
    expect(sent(ctl, 'get:expenses')).toHaveLength(0)
    expect((await server.get('expenses', created.id))!.description).toBe('akhir')
  })
})

describe('sync: triggers', () => {
  it('runs at start, right after a write was queued while online, on the online event and every 30 s while entries wait', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
    const { repo, sync, ctl, server } = await makeDevice()
    const stop = sync.start()
    await vi.advanceTimersByTimeAsync(10)
    expect(sent(ctl, 'insert:')).toHaveLength(0)

    // queued because the connection failed: the sender tries at once, fails quietly ...
    ctl.down = true
    await repo.insert('expenses', expense(1_000))
    await vi.advanceTimersByTimeAsync(10)
    expect(await server.list('expenses')).toHaveLength(1)
    // ... and again on the next 30 s tick, when the connection is back
    ctl.down = false
    await vi.advanceTimersByTimeAsync(31_000)
    expect(await server.list('expenses')).toHaveLength(2)
    expect(sync.getState().pending).toBe(0)

    // a write queued while the browser is offline waits for the online event
    setOnline(false)
    await repo.insert('expenses', expense(2_000))
    await vi.advanceTimersByTimeAsync(31_000)
    expect(await server.list('expenses')).toHaveLength(2)
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(10)
    expect(await server.list('expenses')).toHaveLength(3)

    stop()
    setOnline(false)
    await repo.insert('expenses', expense(3_000))
    setOnline(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await server.list('expenses')).toHaveLength(3)
  })

  it('starts with entries left from an earlier session and sends them', async () => {
    const { repo, sync, server } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    setOnline(true)
    const stop = sync.start()
    await sync.run()
    expect(await server.list('expenses')).toHaveLength(2)
    stop()
  })
})

describe('sync: discard and clear', () => {
  it('a discard that empties the queue runs a refresh, so the copy drops what was discarded', async () => {
    const { repo, sync, outbox, mirror } = await makeDevice()
    const stop = sync.start()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'nooit' })
    expect((await repo.get('expenses', 'E1'))!.description).toBe('nooit')
    const [entry] = await outbox.entries()
    setOnline(true)
    // held, then the owner discards it
    await outbox.hold(entry.id, 'ditolak', mirror.generation)
    await outbox.discard(entry.id)
    await sync.run()
    stop()
    expect((await mirror.read('expenses'))!.rows.find((r) => r.id === 'E1')!.description).toBe('Lampu')
  })
})
