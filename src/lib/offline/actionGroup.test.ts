import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentAction, runAsOfflineAction } from './actionGroup'
import { discardCascade, OfflineRefusedError, type OutboxEntry } from './outbox'
import { ORG, expense, makeDevice, payment, setOnline } from './outbox.testkit'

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
    org_id: ORG, property_id: 'P1', lease_id: 'L1', invoice_number: number, period_type: 'monthly', period_start: '2027-01-01', period_end: '2027-01-31',
    quantity: 1, base_amount: 300_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 300_000, due_date: '2027-01-01', status: 'unpaid',
    notes: null, ...over,
  }) as never

const entry = (seq: number, over: Partial<OutboxEntry>): OutboxEntry => ({
  id: `e${seq}`, seq, groupId: null, createdAt: 'x', kind: 'insert', table: 'expenses', rowId: `r${seq}`, orgId: ORG, row: { id: `r${seq}` }, shown: null,
  patch: null, baseUpdatedAt: null, state: 'pending', holdReason: null, attempts: 0, ...over,
})

describe('runAsOfflineAction', () => {
  it('marks every entry queued inside it with one id and the label; a write outside any action is refused, nothing is queued', async () => {
    const { repo, rawRepo, outbox } = await makeDevice()
    setOnline(false)
    expect(currentAction()).toBeNull()
    await runAsOfflineAction('Pengeluaran', async () => {
      await repo.insert('expenses', expense(1))
      await repo.insert('expenses', expense(2))
    })
    // default deny (SPEC 7.35.4): without an action the write is not queued
    await expect(rawRepo.insert('expenses', expense(3))).rejects.toBeInstanceOf(OfflineRefusedError)
    const [a, b, ...rest] = await outbox.entries()
    expect(rest).toEqual([])
    expect(a.actionId).toBeTruthy()
    expect(a.actionId).toBe(b.actionId)
    expect(a.actionLabel).toBe('Pengeluaran')
    expect(currentAction()).toBeNull()
  })

  it('an action started inside another joins it, and the action ends even when its function throws', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await runAsOfflineAction('Tagihan berikutnya', async () => {
      await runAsOfflineAction('Pembayaran sewa', () => repo.insert('expenses', expense(1)))
      await repo.insert('expenses', expense(2))
    })
    const [a, b] = await outbox.entries()
    expect(a.actionId).toBe(b.actionId)
    expect(a.actionLabel).toBe('Tagihan berikutnya')
    await expect(runAsOfflineAction('x', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(currentAction()).toBeNull()
  })

  it('is a no-op for a write that goes straight to the server', async () => {
    const { repo, outbox, server } = await makeDevice()
    await runAsOfflineAction('Pengeluaran', () => repo.insert('expenses', expense(1)))
    expect(await outbox.entries()).toEqual([])
    expect(await server.list('expenses')).toHaveLength(2)
  })
})

describe('discard takes the whole action and what depends on it (SPEC 7.35.4)', () => {
  it('the excess payment (an "other" payment that only quotes the invoice number) goes with its discarded invoice, and unrelated actions stay', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const invoice = await runAsOfflineAction('Tagihan berikutnya', () => repo.insert('invoices', invoiceRow('INV-202701-0001')))
    await runAsOfflineAction('Pembayaran sewa', async () => {
      await repo.insert('payments', payment(invoice.id, 300_000))
      await repo.insert('payments', payment('', 50_000, { invoice_id: null, kind: 'other', notes: 'Kelebihan pembayaran INV-202701-0001' }))
    })
    const keep = await runAsOfflineAction('Pengeluaran', () => repo.insert('expenses', expense(9_000)))
    const [first] = await outbox.entries()
    const preview = await outbox.previewDiscard(first.id)
    expect(preview.map((e) => e.table)).toEqual(['invoices', 'payments', 'payments'])
    expect(await outbox.entries()).toHaveLength(4)

    const gone = await outbox.discard(first.id)
    expect(gone).toHaveLength(3)
    expect((await outbox.entries()).map((e) => e.rowId)).toEqual([keep.id])
    expect((await mirror.read('payments'))!.rows).toHaveLength(0)
  })

  it('the excess payment goes by the invoice number alone (no shared action)', () => {
    const entries = [
      entry(1, { table: 'invoices', rowId: 'I9', row: { id: 'I9', invoice_number: 'INV-202701-0001' } }),
      entry(2, { table: 'payments', rowId: 'P1', row: { id: 'P1', invoice_id: null, notes: 'Kelebihan pembayaran INV-202701-0001 – DP' } }),
      entry(3, { table: 'payments', rowId: 'P2', row: { id: 'P2', invoice_id: null, notes: 'Kelebihan pembayaran INV-202701-0002' } }),
    ]
    expect(discardCascade(entries, 'e1').map((e) => e.id)).toEqual(['e1', 'e2'])
    // an earlier entry never depends on a later one
    expect(discardCascade(entries, 'e2').map((e) => e.id)).toEqual(['e2'])
  })

  it('the lease end_date update goes with its discarded extension invoice, and the lease is as before in the copy', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const invoice = await runAsOfflineAction('Tagihan berikutnya', async () => {
      const created = await repo.insert('invoices', invoiceRow('INV-202701-0001'))
      await repo.update('leases', 'L1', { end_date: '2027-01-31' })
      return created
    })
    expect((await repo.get('leases', 'L1'))!.end_date).toBe('2027-01-31')
    const entries = await outbox.entries()
    const gone = await outbox.discard(entries[0].id)
    expect(gone.map((e) => e.table)).toEqual(['invoices', 'leases'])
    expect((await repo.get('leases', 'L1'))!.end_date).toBe('2026-12-31')
    expect((await mirror.read('invoices'))!.rows.some((r) => r.id === invoice.id)).toBe(false)
  })

  it('discarding a held payment also discards the other entries of its action; the dependants of those go too', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await runAsOfflineAction('Sewa baru', async () => {
      await repo.insert('tenants', { org_id: ORG, property_id: 'P1', full_name: 'Sari' } as never)
    })
    const lease = await runAsOfflineAction('Check-in cepat', async () => {
      const t = await repo.insert('tenants', { org_id: ORG, property_id: 'P1', full_name: 'Tia' } as never)
      const l = await repo.insert('leases', {
        org_id: ORG, property_id: 'P1', room_id: 'R2', tenant_id: t.id, period_type: 'monthly', price_per_period: 900_000, deposit_amount: 0,
        start_date: '2026-12-20', end_date: '2027-01-19', status: 'active', checkout_date: null, notes: null,
      } as never)
      const inv = await repo.insert('invoices', invoiceRow('INV-202612-0003', { lease_id: l.id }))
      await repo.insert('payments', payment(inv.id, 300_000, { lease_id: l.id }))
      return l
    })
    // a later action on the same lease depends on it through the foreign key
    await runAsOfflineAction('Uang jaminan', () => repo.insert('payments', payment('', 100_000, { invoice_id: null, lease_id: lease.id, kind: 'deposit' })))
    await runAsOfflineAction('Pengeluaran', () => repo.insert('expenses', expense(1_000)))
    const all = await outbox.entries()
    const held = all.find((e) => e.table === 'payments' && e.actionLabel === 'Check-in cepat')!
    await outbox.hold(held.id, 'ditolak', 0)
    const gone = await outbox.discard(held.id)
    // the tenant, lease, invoice and payment of the action, and the deposit of the other action that points at the lease
    expect(gone.map((e) => e.actionLabel)).toEqual(['Check-in cepat', 'Check-in cepat', 'Check-in cepat', 'Check-in cepat', 'Uang jaminan'])
    expect((await outbox.entries()).map((e) => e.actionLabel)).toEqual(['Sewa baru', 'Pengeluaran'])
  })
})

describe('a discarded update puts the row back (SPEC 7.35.4)', () => {
  it('the copy shows the old value again, with the server updated_at, so the next edit is not held', async () => {
    const { repo, outbox, mirror, sync, server } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'nooit' })
    expect((await repo.get('expenses', 'E1'))!.description).toBe('nooit')
    const [u] = await outbox.entries()
    await outbox.discard(u.id)
    const row = (await mirror.read('expenses'))!.rows.find((r) => r.id === 'E1')!
    expect(row).toMatchObject({ description: 'Lampu', updated_at: '2026-12-01T00:00:00.000Z' })

    await repo.update('expenses', 'E1', { description: 'baru' })
    expect((await outbox.entries())[0].baseUpdatedAt).toBe('2026-12-01T00:00:00.000Z')
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect((await server.get('expenses', 'E1'))!.description).toBe('baru')
  })

  it('updates that stay are applied again on top of the restored row', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await runAsOfflineAction('Pengeluaran', () => repo.update('expenses', 'E1', { description: 'satu' }))
    const second = await runAsOfflineAction('Pengeluaran', () => repo.update('expenses', 'E1', { amount: 77 }))
    expect(second).toMatchObject({ description: 'satu', amount: 77 })
    const [, u2] = await outbox.entries()
    await outbox.discard(u2.id)
    expect(await repo.get('expenses', 'E1')).toMatchObject({ description: 'satu', amount: 25_000 })
  })

  it('online, the rows of a discarded update are read from the server again at once', async () => {
    const { repo, outbox, mirror, server, sync } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'lokal' })
    // another device changed the same row meanwhile
    await server.update('expenses', 'E1', { description: 'server' })
    setOnline(true)
    const stop = sync.start()
    try {
      await vi.waitFor(async () => expect((await outbox.entries())[0]?.state).toBe('held'))
      const [held] = await outbox.entries()
      await outbox.discard(held.id)
      await vi.waitFor(async () => expect((await mirror.read('expenses'))!.rows.find((r) => r.id === 'E1')!.description).toBe('server'))
    } finally {
      stop()
    }
  })

  it('a discarded insert leaves the copy at once, and an invoice whose pending payment was discarded is unpaid again', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const kept = await repo.insert('expenses', expense(5))
    await repo.insert('payments', payment('I1', 1_000_000))
    expect((await repo.get('invoices', 'I1'))!.status).toBe('paid')
    const [, pay] = await outbox.entries()
    await outbox.discard(pay.id)
    expect((await mirror.read('payments'))!.rows).toHaveLength(0)
    expect((await mirror.read('invoices'))!.rows.find((r) => r.id === 'I1')!.status).toBe('unpaid')
    expect((await mirror.read('expenses'))!.rows.some((r) => r.id === kept.id)).toBe(true)
  })
})

describe('a renumbered invoice changes the number inside later entries (SPEC 7.35.4)', () => {
  it('replaces the old number in text fields of later entries and of their rows in the copy', async () => {
    const { repo, outbox, mirror, generationOf } = await deviceWithTakenNumber()
    const [inv] = await outbox.entries()
    const result = await outbox.renumber(inv.id, 'INV-202701-0009', generationOf())
    expect(result!.row).toMatchObject({ invoice_number: 'INV-202701-0009' })
    const later = (await outbox.entries()).slice(1)
    expect(later[0].row).toMatchObject({ notes: 'Kelebihan pembayaran INV-202701-0009 – DP' })
    expect(later[0].shown).toMatchObject({ notes: 'Kelebihan pembayaran INV-202701-0009 – DP' })
    expect(later[1].patch).toEqual({ notes: 'lihat INV-202701-0009' })
    const payments = (await mirror.read('payments'))!.rows
    expect(payments.find((p) => p.id === later[0].rowId)!.notes).toBe('Kelebihan pembayaran INV-202701-0009 – DP')
    expect((await repo.get('invoices', inv.rowId))!.notes).toBe('lihat INV-202701-0009')
  })

  it('sent for real: the server holds the new number in the text of the later records', async () => {
    const { repo, outbox, server, sync } = await deviceWithTakenNumber()
    // another device issued the number first
    await server.insert('invoices', invoiceRow('INV-202701-0001', { id: 'IX' }))
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done' })
    expect(await outbox.entries()).toEqual([])
    const [otherPayment] = (await server.list('payments')).filter((p) => p.kind === 'other')
    expect(otherPayment.notes).toMatch(/^Kelebihan pembayaran INV-202701-\d{4} – DP$/)
    expect(otherPayment.notes).not.toContain('INV-202701-0001')
    expect(await repo.get('payments', otherPayment.id)).toMatchObject({ notes: otherPayment.notes })
  })
})

async function deviceWithTakenNumber() {
  const device = await makeDevice()
  setOnline(false)
  const { repo } = device
  const invoice = await runAsOfflineAction('Tagihan berikutnya', () => repo.insert('invoices', invoiceRow('INV-202701-0001')))
  await runAsOfflineAction('Pembayaran sewa', () => repo.insert('payments', payment('', 50_000, { invoice_id: null, kind: 'other', notes: 'Kelebihan pembayaran INV-202701-0001 – DP' })))
  await repo.update('invoices', invoice.id, { notes: 'lihat INV-202701-0001' })
  return { ...device, generationOf: () => device.mirror.generation }
}

describe('an invoice number inside a text matches whole numbers only (finding E)', () => {
  it('discardCascade: INV-202701-1000 does not take what quotes INV-202701-10000, but takes what quotes it followed by a non-digit', () => {
    const entries = [
      entry(1, { table: 'invoices', rowId: 'i1', row: { id: 'i1', invoice_number: 'INV-202701-1000' } }),
      entry(2, { table: 'payments', rowId: 'p2', row: { id: 'p2', notes: 'Kelebihan pembayaran INV-202701-10000' } }),
      entry(3, { table: 'payments', rowId: 'p3', row: { id: 'p3', notes: 'Kelebihan pembayaran INV-202701-1000 – DP' } }),
      entry(4, { table: 'payments', rowId: 'p4', row: { id: 'p4', notes: 'lihat INV-202701-1000.' } }),
      entry(5, { table: 'payments', rowId: 'p5', row: { id: 'p5', notes: 'INV-202701-1000' } }),
    ]
    expect(discardCascade(entries, 'e1').map((e) => e.id)).toEqual(['e1', 'e3', 'e4', 'e5'])
  })

  it('renumber replaces INV-202701-1000 but leaves INV-202701-10000 alone, in the entries and in the copy', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const invoice = await runAsOfflineAction('Tagihan berikutnya', () => repo.insert('invoices', invoiceRow('INV-202701-1000')))
    const other = await runAsOfflineAction('Pembayaran sewa', () =>
      repo.insert('payments', payment('', 50_000, { invoice_id: null, kind: 'other', notes: 'Kelebihan pembayaran INV-202701-10000 dan INV-202701-1000' })),
    )
    const [inv] = await outbox.entries()
    await outbox.renumber(inv.id, 'INV-202701-1001', mirror.generation)
    const later = (await outbox.entries())[1]
    const text = 'Kelebihan pembayaran INV-202701-10000 dan INV-202701-1001'
    expect(later.row).toMatchObject({ notes: text })
    expect(later.shown).toMatchObject({ notes: text })
    expect((await mirror.read('payments'))!.rows.find((p) => p.id === other.id)!.notes).toBe(text)
    expect((await repo.get('invoices', invoice.id))!.invoice_number).toBe('INV-202701-1001')
  })
})
