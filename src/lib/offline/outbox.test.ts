import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Mirror } from './mirror'
import { MemoryKvStore, setKvStoreForTests } from './kvStore'
import { Outbox, describeEntry, discardCascade, type OutboxEntry } from './outbox'
import { ORG, expense, makeDevice, payment, setOnline } from './outbox.testkit'
import { adoptUser, clearOfflineData, clearOfflineDataUnlessPending } from './userData'
import { setMirrorForTests } from './mirror'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setMirrorForTests(null)
  setKvStoreForTests(null)
})

const entry = (seq: number, over: Partial<OutboxEntry>): OutboxEntry => ({
  id: `e${seq}`, seq, groupId: null, createdAt: 'x', kind: 'insert', table: 'expenses', rowId: `r${seq}`, orgId: ORG, row: { id: `r${seq}` }, shown: null,
  patch: null, baseUpdatedAt: null, state: 'pending', holdReason: null, attempts: 0, ...over,
})

describe('discardCascade', () => {
  it('takes the later entries on the same row, and for an insert the later entries that hold its id, down the chain', () => {
    const entries = [
      entry(1, { table: 'tenants', rowId: 'T9' }),
      entry(2, { table: 'expenses', rowId: 'X1' }),
      entry(3, { table: 'leases', rowId: 'L9', row: { id: 'L9', tenant_id: 'T9' } }),
      entry(4, { table: 'invoices', rowId: 'I9', row: { id: 'I9', lease_id: 'L9' } }),
      entry(5, { table: 'payments', rowId: 'P9', row: { id: 'P9', invoice_id: 'I9', lease_id: 'L9' } }),
      entry(6, { kind: 'update', table: 'waitlist', rowId: 'W1', row: null, patch: { status: 'booked', lease_id: 'L9' } }),
      entry(7, { kind: 'update', table: 'tenants', rowId: 'T9', row: null, patch: { phone: '1' } }),
      entry(8, { table: 'expenses', rowId: 'X2' }),
    ]
    expect(discardCascade(entries, 'e1').map((e) => e.id)).toEqual(['e1', 'e3', 'e4', 'e5', 'e6', 'e7'])
    // an entry in the middle takes only what follows it
    expect(discardCascade(entries, 'e4').map((e) => e.id)).toEqual(['e4', 'e5'])
    expect(discardCascade(entries, 'e5').map((e) => e.id)).toEqual(['e5'])
    expect(discardCascade(entries, 'missing')).toEqual([])
  })

  it('an update takes the later entries of its row, but its row id is no foreign key for the others', () => {
    const entries = [
      entry(1, { kind: 'update', table: 'leases', rowId: 'L1', row: null, patch: { notes: 'a' } }),
      entry(2, { kind: 'insert', table: 'invoices', rowId: 'I9', row: { id: 'I9', lease_id: 'L1' } }),
      entry(3, { kind: 'update', table: 'leases', rowId: 'L1', row: null, patch: { notes: 'b' } }),
    ]
    expect(discardCascade(entries, 'e1').map((e) => e.id)).toEqual(['e1', 'e3'])
  })
})

describe('Outbox', () => {
  it('discard returns what it removed (preview first), drops the rows of the discarded inserts from the copy and works the invoice status out again', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const tenant = await repo.insert('tenants', { org_id: ORG, property_id: 'P1', full_name: 'Sari' } as never)
    const lease = await repo.insert('leases', {
      org_id: ORG, property_id: 'P1', room_id: 'R2', tenant_id: tenant.id, period_type: 'monthly', price_per_period: 900_000, deposit_amount: 0,
      start_date: '2026-12-20', end_date: '2027-01-19', status: 'active', checkout_date: null, notes: null,
    } as never)
    const invoice = await repo.insert('invoices', {
      org_id: ORG, property_id: 'P1', lease_id: lease.id, invoice_number: 'INV-202612-0003', period_type: 'monthly', period_start: '2026-12-20',
      period_end: '2027-01-19', quantity: 1, base_amount: 900_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 900_000,
      due_date: '2026-12-20', status: 'unpaid', notes: null,
    } as never)
    await repo.insert('payments', payment(invoice.id, 900_000, { lease_id: lease.id }))
    await repo.insert('payments', payment('I1', 100_000))
    const keep = await repo.insert('expenses', expense(5_000))
    expect((await repo.get('invoices', invoice.id))!.status).toBe('paid')

    const [first] = await outbox.entries()
    const preview = await outbox.previewDiscard(first.id)
    expect(preview.map((e) => e.table)).toEqual(['tenants', 'leases', 'invoices', 'payments'])
    // a dry run changes nothing
    expect(await outbox.entries()).toHaveLength(6)

    const gone = await outbox.discard(first.id)
    expect(gone.map((e) => e.id)).toEqual(preview.map((e) => e.id))
    expect((await outbox.entries()).map((e) => e.table)).toEqual(['payments', 'expenses'])
    for (const [table, id] of [['tenants', tenant.id], ['leases', lease.id], ['invoices', invoice.id]] as const) {
      expect((await mirror.read(table))!.rows.some((r) => r.id === id)).toBe(false)
    }
    expect((await mirror.read('payments'))!.rows).toHaveLength(1)
    expect((await mirror.read('expenses'))!.rows.some((r) => r.id === keep.id)).toBe(true)
    // the invoice of the payment that stayed is still worked out from it
    expect((await repo.get('invoices', 'I1'))!.status).toBe('partial')
    expect(outbox.getSnapshot().total).toBe(2)
  })

  it('a discarded payment lowers the invoice status again', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 1_000_000))
    expect((await repo.get('invoices', 'I1'))!.status).toBe('paid')
    const [p] = await outbox.entries()
    await outbox.discard(p.id)
    expect((await repo.get('invoices', 'I1'))!.status).toBe('unpaid')
  })

  it('a discarded update leaves its value in the copy only until the next refresh', async () => {
    const { repo, outbox, mirror, remote } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'nooit' })
    await repo.update('expenses', 'E1', { amount: 1 })
    const [first] = await outbox.entries()
    const gone = await outbox.discard(first.id)
    expect(gone).toHaveLength(2)
    setOnline(true)
    await mirror.refreshAll(ORG, remote)
    expect((await mirror.read('expenses'))!.rows.find((r) => r.id === 'E1')).toMatchObject({ description: 'Lampu', amount: 25_000 })
  })

  it('retry puts a held entry back to pending; it knows nothing of an unknown id', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1))
    const [e] = await outbox.entries()
    await outbox.hold(e.id, 'ditolak', mirror.generation)
    expect(outbox.getSnapshot()).toMatchObject({ pending: 0, held: 1, total: 1 })
    expect(await outbox.retry(e.id)).toBe(true)
    expect((await outbox.entries())[0]).toMatchObject({ state: 'pending', holdReason: null, attempts: 1 })
    expect(await outbox.retry('nope')).toBe(false)
  })

  it('notifies subscribers, keeps the snapshot object stable between changes, and its events say what happened', async () => {
    const { repo, outbox } = await makeDevice()
    const seen: unknown[] = []
    const events: string[] = []
    outbox.subscribe(() => seen.push(outbox.getSnapshot()))
    outbox.onEvent((e) => events.push(e))
    const before = outbox.getSnapshot()
    expect(outbox.getSnapshot()).toBe(before)
    setOnline(false)
    await repo.insert('expenses', expense(1))
    const [e] = await outbox.entries()
    await outbox.retry(e.id)
    await outbox.discard(e.id)
    expect(events).toEqual(['queued', 'retried', 'discarded'])
    expect(seen.length).toBeGreaterThanOrEqual(3)
    expect(outbox.getSnapshot().total).toBe(0)
  })

  it('a clear (sign-out, another user) empties the queue together with the copy, and a second device read sees nothing', async () => {
    const { repo, outbox, mirror, store } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1))
    expect(outbox.getSnapshot().total).toBe(1)
    const listener = vi.fn()
    outbox.subscribe(listener)
    await mirror.clear()
    expect(outbox.getSnapshot().total).toBe(0)
    expect(listener).toHaveBeenCalled()
    expect(await outbox.entries()).toEqual([])
    expect(await store.get('outbox:v1')).toBeUndefined()
    // a queue read that started before the clear cannot bring the old entries back
    const fresh = new Outbox(mirror)
    await fresh.load()
    expect(fresh.getSnapshot().total).toBe(0)
  })

  it('a write that started before a clear is dropped, not queued for the next user', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const pending = repo.insert('expenses', expense(1))
    await mirror.clear()
    await expect(pending).rejects.toThrow('dikosongkan')
    expect(await outbox.entries()).toEqual([])
    expect((await mirror.read('expenses'))).toBeNull()
  })

  it('describes entries for the list', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 500_000))
    await repo.update('expenses', 'E1', { description: 'x' })
    const labels = (await outbox.entries()).map(describeEntry)
    expect(labels[0]).toMatch(/^Tambah pembayaran Rp/)
    expect(labels[1]).toMatch(/^Ubah pengeluaran/)
  })
})

describe('sessions that end by themselves', () => {
  async function deviceWithEntry() {
    const store = new MemoryKvStore()
    setKvStoreForTests(store)
    const mirror = new Mirror(store)
    setMirrorForTests(mirror)
    const device = await makeDevice({ mirror, store })
    await adoptUser('u1')
    return device
  }

  it('an involuntary sign-out with pending entries keeps the copy and the queue; with an empty queue it clears', async () => {
    const { repo, outbox, mirror } = await deviceWithEntry()
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    await clearOfflineDataUnlessPending()
    expect(await outbox.entries()).toHaveLength(1)
    expect((await mirror.read('expenses'))!.rows.length).toBe(2)

    // the same user comes back: adoptUser leaves everything, and the queue is still there
    await adoptUser('u1')
    expect(await outbox.entries()).toHaveLength(1)

    // an explicit sign-out clears everything, queue included
    await clearOfflineData()
    expect(await outbox.entries()).toEqual([])
    expect(await mirror.read('expenses')).toBeNull()
  })

  it('with nothing pending an involuntary sign-out clears the copy as before', async () => {
    const { mirror, outbox } = await deviceWithEntry()
    await clearOfflineDataUnlessPending()
    expect(await mirror.read('expenses')).toBeNull()
    expect(await outbox.entries()).toEqual([])
  })

  it('a different user signing in still clears everything, queue included', async () => {
    const { repo, outbox, mirror } = await deviceWithEntry()
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    await clearOfflineDataUnlessPending()
    await adoptUser('u2')
    expect(await outbox.entries()).toEqual([])
    expect(await mirror.read('expenses')).toBeNull()
    expect(outbox.getSnapshot().total).toBe(0)
  })
})
