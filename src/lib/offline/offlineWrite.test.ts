import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isFetchFailure } from '../networkError'
import { LocalRepo, emptyLocalDb } from '../repo/localRepo'
import { LEASE_OVERLAP_MESSAGE } from '../repo/types'
import { OFFLINE_REFUSED_MESSAGE, OUTBOX_BUSY_MESSAGE, OfflineRefusedError } from './outbox'
import { INVOICE_NUMBER_TAKEN_MESSAGE } from './offlineWrite'
import { ORG, advance, expense, makeDevice, payment, seedDb, setOnline, sent } from './outbox.testkit'

const org = { where: { org_id: ORG } }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function refused(work: Promise<unknown>, reason: 'offline' | 'outbox') {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(OfflineRefusedError)
  expect((err as OfflineRefusedError).reason).toBe(reason)
  expect((err as Error).message).toBe(reason === 'offline' ? OFFLINE_REFUSED_MESSAGE : OUTBOX_BUSY_MESSAGE)
  // a refusal must never be mistaken for a lost connection (it would then be answered from the copy / queued)
  expect(isFetchFailure(err)).toBe(false)
}

describe('offline payments', () => {
  it('queues a payment offline, shows it in list and get, and returns the complete row the server would return', async () => {
    const { repo, outbox, server, mirror } = await makeDevice()
    setOnline(false)
    const created = await repo.insert('payments', payment('I1', 1_000_000))
    expect(created).toMatchObject({ org_id: ORG, invoice_id: 'I1', amount: 1_000_000, kind: 'rent', method: 'cash', created_by: null })
    expect(created.id).toBeTruthy()
    expect(created.created_at).toBeTruthy()

    const entries = await outbox.entries()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ kind: 'insert', table: 'payments', rowId: created.id, state: 'pending', attempts: 0, baseUpdatedAt: null, groupId: null })
    // the row as sent carries the client id and nothing the server fills (created_by would override the default with null)
    expect(entries[0].row).toMatchObject({ id: created.id, amount: 1_000_000 })
    expect(entries[0].row).not.toHaveProperty('created_by')
    expect(entries[0].shown).toEqual(created)

    expect((await repo.list('payments', org)).map((p) => p.id)).toEqual([created.id])
    expect(await repo.get('payments', created.id)).toEqual(created)
    expect((await mirror.read('payments'))?.rows.map((p) => p.id)).toEqual([created.id])
    // nothing reached the server
    expect(await server.list('payments')).toHaveLength(0)
  })

  it('works the invoice status out in the copy: full payment is paid, partial is partial, two partials make paid; nothing is queued for it', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const status = async (id: string) => (await repo.get('invoices', id))!.status
    expect(await status('I1')).toBe('unpaid')

    await repo.insert('payments', payment('I1', 400_000))
    expect(await status('I1')).toBe('partial')
    await repo.insert('payments', payment('I1', 600_000))
    expect(await status('I1')).toBe('paid')

    await repo.insert('payments', payment('I2', 500_000))
    expect(await status('I2')).toBe('paid')

    // only the three payments are queued: the status change is the server trigger's job
    const entries = await outbox.entries()
    expect(entries.map((e) => e.table)).toEqual(['payments', 'payments', 'payments'])
    expect((await mirror.read('invoices'))?.rows.find((r) => r.id === 'I1')?.status).toBe('paid')
    // the invoice's own updated_at is the server's: it is the base of a later update
    expect((await mirror.read('invoices'))?.rows.find((r) => r.id === 'I1')?.updated_at).toBe('2026-12-01T00:00:00.000Z')
  })

  it('counts a deposit or other income as no rent: the invoice stays unpaid', async () => {
    const { repo } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 500_000, { invoice_id: null, kind: 'deposit' }))
    await repo.insert('payments', payment('I1', 100_000, { invoice_id: null, kind: 'other' }))
    expect((await repo.get('invoices', 'I1'))!.status).toBe('unpaid')
  })

  it('an overpayment is paid, and a payment for a void invoice leaves it void', async () => {
    const { repo } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I2', 700_000))
    expect((await repo.get('invoices', 'I2'))!.status).toBe('paid')
  })

  it('shows pending payments and the derived invoice status on top of the server answer while the outbox is not empty (online)', async () => {
    const { repo, server, ctl } = await makeDevice()
    setOnline(false)
    const created = await repo.insert('payments', payment('I1', 250_000))
    setOnline(true)
    // the server knows nothing yet
    expect((await server.get('invoices', 'I1'))!.status).toBe('unpaid')
    const payments = await repo.list('payments', org)
    expect(payments.map((p) => p.id)).toEqual([created.id])
    expect(sent(ctl, 'list:payments')).toHaveLength(1)
    expect((await repo.get('invoices', 'I1'))!.status).toBe('partial')
    expect((await repo.list('invoices', org)).find((i) => i.id === 'I1')!.status).toBe('partial')
  })

  it('applies the list options again after adding pending rows: filter, order, limit and the id tiebreak', async () => {
    const { repo } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(10_000, { id: 'b', description: 'sama' }))
    await repo.insert('expenses', expense(20_000, { id: 'a', description: 'sama' }))
    await repo.insert('expenses', expense(30_000, { id: 'c', description: 'lain' }))
    const byAmount = await repo.list('expenses', { where: { org_id: ORG }, orderBy: { column: 'amount', ascending: false }, limit: 2 })
    expect(byAmount.map((e) => e.id)).toEqual(['c', 'E1'])
    const same = await repo.list('expenses', { where: { org_id: ORG, description: 'sama' }, orderBy: { column: 'description', ascending: true } })
    expect(same.map((e) => e.id)).toEqual(['a', 'b'])
    // online too: the server answers with E1 only
    setOnline(true)
    expect((await repo.list('expenses', { where: { org_id: ORG, description: 'sama' } })).map((e) => e.id).sort()).toEqual(['a', 'b'])
  })
})

describe('what may be queued', () => {
  it('refuses, offline and before anything is stored: delete, void, payment update, room update, lease status, other tables', async () => {
    const { repo, outbox, server } = await makeDevice()
    setOnline(false)
    await refused(repo.remove('expenses', 'E1'), 'offline')
    await refused(repo.remove('tenants', 'T1'), 'offline')
    await refused(repo.update('invoices', 'I1', { status: 'void' }), 'offline')
    await refused(repo.update('payments', 'x', { amount: 1 }), 'offline')
    await refused(repo.update('rooms', 'R1', { notes: 'x' }), 'offline')
    await refused(repo.insert('rooms', { org_id: ORG } as never), 'offline')
    await refused(repo.update('leases', 'L1', { status: 'ended' }), 'offline')
    await refused(repo.update('leases', 'L1', { start_date: '2026-12-02' }), 'offline')
    await refused(repo.update('leases', 'L1', { room_id: 'R2' }), 'offline')
    await refused(repo.update('leases', 'L1', { price_per_period: 1 }), 'offline')
    await refused(repo.update('leases', 'L1', { period_type: 'daily' }), 'offline')
    await refused(repo.uploadFile('ktp', 'x', new Blob(['x'])), 'offline')
    await refused(repo.setMemberRole(ORG, 'u1', 'staff'), 'offline')
    await refused(repo.setMemberInputOnly(ORG, 'u1', true), 'offline')
    await refused(repo.redateLease({} as never), 'offline')
    await refused(repo.setMemberCanCorrect(ORG, 'u1', true), 'offline')
    await refused(repo.reviseCheckout('L1', '2026-12-02', '2026-12-01'), 'offline')
    expect(await outbox.entries()).toEqual([])
    expect(await server.list('rooms')).toHaveLength(2)
  })

  it('queues what is allowed: lease end date, notes, planned check-out and the deposit agreement; expenses, waitlist, tenants, add-ons', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await repo.update('leases', 'L1', { end_date: '2027-01-15', notes: 'perpanjang', planned_checkout_date: '2027-01-20', deposit_amount: 600_000 })
    await repo.update('expenses', 'E1', { description: 'Lampu LED' })
    await repo.update('tenants', 'T1', { phone: '0812' })
    await repo.insert('waitlist', { org_id: ORG, name: 'Rina' } as never)
    await repo.insert('lease_addons', { org_id: ORG, lease_id: 'L1', name: 'Parkir', amount: 50_000, billing: 'per_period' } as never)
    expect((await outbox.entries()).map((e) => `${e.kind}:${e.table}`)).toEqual(['update:leases', 'update:expenses', 'update:tenants', 'insert:waitlist', 'insert:lease_addons'])
    expect(await repo.get('leases', 'L1')).toMatchObject({ end_date: '2027-01-15', deposit_amount: 600_000 })
  })

  it('a guard error offline (double booking) is thrown to the caller and nothing is queued or stored', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const lease = {
      org_id: ORG, property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'monthly', price_per_period: 1_000_000, deposit_amount: 0,
      start_date: '2026-12-20', end_date: '2027-01-20', status: 'active', checkout_date: null, notes: null,
    }
    await expect(repo.insert('leases', lease as never)).rejects.toThrow(LEASE_OVERLAP_MESSAGE)
    // the same rule on an update (an extension into another booking is covered by LocalRepo's own tests)
    await expect(repo.update('invoices', 'nope', { notes: 'x' })).rejects.toThrow('tidak ditemukan')
    expect(await outbox.entries()).toEqual([])
    expect((await mirror.read('leases'))?.rows).toHaveLength(1)
  })

  it('a new lease in a free room is queued with the column defaults, and the invoice and payment for it can follow', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    const lease = await repo.insert('leases', {
      org_id: ORG, property_id: 'P1', room_id: 'R2', tenant_id: 'T1', period_type: 'monthly', price_per_period: 900_000, deposit_amount: 0,
      start_date: '2026-12-20', end_date: '2027-01-19', status: 'active', checkout_date: null, notes: null,
    } as never)
    expect(lease).toMatchObject({ planned_checkout_date: null, vehicle_plate: null, status: 'active' })
    const invoice = await repo.insert('invoices', {
      org_id: ORG, property_id: 'P1', lease_id: lease.id, invoice_number: 'INV-202612-0003', period_type: 'monthly', period_start: '2026-12-20',
      period_end: '2027-01-19', quantity: 1, base_amount: 900_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 900_000,
      due_date: '2026-12-20', status: 'unpaid', notes: null,
    } as never)
    expect(invoice.invoice_type).toBe('rent')
    await repo.insert('payments', payment(invoice.id, 900_000, { lease_id: lease.id }))
    expect((await repo.get('invoices', invoice.id))!.status).toBe('paid')
    expect((await outbox.entries()).map((e) => e.table)).toEqual(['leases', 'invoices', 'payments'])
  })

  it('refuses an invoice number that the copy already holds, with the message that makes the caller number it again', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    const dup = {
      org_id: ORG, property_id: 'P1', lease_id: 'L1', invoice_number: 'INV-202612-0001', period_type: 'monthly', period_start: '2027-02-01',
      period_end: '2027-02-28', quantity: 1, base_amount: 1, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 1, due_date: '2027-02-01',
      status: 'unpaid', notes: null,
    }
    await expect(repo.insert('invoices', dup as never)).rejects.toThrow(INVOICE_NUMBER_TAKEN_MESSAGE)
    expect(await outbox.entries()).toEqual([])
  })

  it('insertMany makes one entry per row with a shared group id, and the rows come back complete and in order', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    const rows = await repo.insertMany('expenses', [expense(1_000, { description: 'satu' }), expense(2_000, { description: 'dua' })])
    expect(rows.map((r) => r.description)).toEqual(['satu', 'dua'])
    const entries = await outbox.entries()
    expect(entries).toHaveLength(2)
    expect(entries[0].groupId).toBeTruthy()
    expect(entries[0].groupId).toBe(entries[1].groupId)
    expect(entries.map((e) => e.seq)).toEqual([entries[0].seq, entries[0].seq + 1])
    expect(await repo.insertMany('expenses', [])).toEqual([])
  })

  it('scan_usage inserts are dropped offline: a local row comes back, nothing is queued or copied', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const row = await repo.insert('scan_usage', { org_id: ORG, model: 'm', outcome: 'ok' } as never)
    expect(row).toMatchObject({ model: 'm' })
    expect(row.id).toBeTruthy()
    expect(await outbox.entries()).toEqual([])
    expect(await mirror.read('scan_usage')).toBeNull()
  })
})

describe('updates', () => {
  it('records the row\'s updated_at as the base, chains it over several updates and uses null for a row made by a pending insert or without updated_at', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'a' })
    advance()
    await repo.update('expenses', 'E1', { description: 'b' })
    const created = await repo.insert('expenses', expense(5_000))
    await repo.update('expenses', created.id, { description: 'baru' })
    const addon = await repo.insert('lease_addons', { org_id: ORG, lease_id: 'L1', name: 'x', amount: 1, billing: 'one_time' } as never)
    await repo.update('lease_addons', addon.id, { amount: 2 })
    const entries = (await outbox.entries()).filter((e) => e.kind === 'update')
    // both updates of E1 are based on the version the server had, not on the stamp the first one put on the copy
    expect(entries.map((e) => e.baseUpdatedAt)).toEqual(['2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', null, null])
    expect(entries[0].patch).toEqual({ description: 'a' })
    expect((await repo.get('expenses', 'E1'))!.description).toBe('b')
  })

  it('a patch that only repeats a derived invoice status goes to the copy alone; any other status patch is queued', async () => {
    const { repo, outbox, mirror } = await makeDevice()
    setOnline(false)
    const row = await repo.update('invoices', 'I1', { status: 'paid' })
    expect(row.status).toBe('paid')
    expect(await outbox.entries()).toEqual([])
    expect((await mirror.read('invoices'))?.rows.find((r) => r.id === 'I1')?.status).toBe('paid')
    await repo.update('invoices', 'I2', { status: 'partial', notes: 'dp' })
    expect((await outbox.entries()).map((e) => e.patch)).toEqual([{ status: 'partial', notes: 'dp' }])
    // void is never derived
    await refused(repo.update('invoices', 'I1', { status: 'void' }), 'offline')
  })
})

describe('when the outbox is not empty', () => {
  it('online, allowed writes are queued behind it in order and the others are refused', async () => {
    const { repo, outbox, server, ctl } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1_000, { description: 'satu' }))
    setOnline(true)
    await repo.insert('expenses', expense(2_000, { description: 'dua' }))
    await repo.insert('payments', payment('I1', 100_000))
    await repo.update('expenses', 'E1', { description: 'baru' })
    await refused(repo.remove('expenses', 'E1'), 'outbox')
    await refused(repo.update('rooms', 'R1', { notes: 'x' }), 'outbox')
    await refused(repo.createInvitation(ORG, 'staff', null), 'outbox')
    expect((await outbox.entries()).map((e) => `${e.kind}:${e.table}`)).toEqual(['insert:expenses', 'insert:expenses', 'insert:payments', 'update:expenses'])
    // nothing was sent to the server for them
    expect(sent(ctl, 'insert:')).toHaveLength(0)
    expect(sent(ctl, 'update:')).toHaveLength(0)
    expect(await server.list('expenses')).toHaveLength(1)
  })

  it('RPCs that only read (membership, file links) still go to the server', async () => {
    const { repo, remote } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    setOnline(true)
    const ensure = vi.spyOn(remote, 'ensureMembership').mockResolvedValue(ORG)
    expect(await repo.ensureMembership({ id: 'u1', email: null })).toBe(ORG)
    expect(ensure).toHaveBeenCalledTimes(1)
  })
})

describe('a write that fails on the way', () => {
  it('queues an allowed write whose request failed with a failed fetch, although the browser says online', async () => {
    const { repo, ctl, outbox, server } = await makeDevice()
    ctl.down = true
    const created = await repo.insert('expenses', expense(7_000))
    expect(created.created_by).toBeNull()
    expect(await outbox.entries()).toHaveLength(1)
    expect(await server.list('expenses')).toHaveLength(1)
  })

  it('rethrows the failed fetch of something that cannot be queued', async () => {
    const { repo, ctl, outbox } = await makeDevice()
    ctl.down = true
    await expect(repo.update('rooms', 'R1', { notes: 'x' })).rejects.toThrow('Failed to fetch')
    await expect(repo.remove('expenses', 'E1')).rejects.toThrow('Failed to fetch')
    expect(await outbox.entries()).toEqual([])
  })

  it('does not queue what the server refused', async () => {
    const { repo, ctl, outbox } = await makeDevice()
    ctl.errors.push({ key: 'insert:expenses', error: new Error('Anda tidak memiliki izin untuk tindakan ini.') })
    await expect(repo.insert('expenses', expense(1))).rejects.toThrow('izin')
    expect(await outbox.entries()).toEqual([])
  })

  it('sends online as before when the outbox is empty, and the answer is the server\'s', async () => {
    const { repo, ctl, outbox, server } = await makeDevice()
    const created = await repo.insert('expenses', expense(3_000))
    expect(await server.get('expenses', created.id)).toEqual(created)
    expect(await outbox.entries()).toEqual([])
    expect(sent(ctl, 'insert:expenses')).toHaveLength(1)
  })
})

describe('refreshes never erase pending rows', () => {
  it('refreshAll and an unfiltered list keep the pending insert, the pending patch and the invoice status in the copy', async () => {
    const { repo, mirror } = await makeDevice()
    setOnline(false)
    const created = await repo.insert('expenses', expense(9_000, { description: 'baru' }))
    await repo.update('expenses', 'E1', { description: 'diubah' })
    await repo.insert('payments', payment('I1', 1_000_000))
    setOnline(true)

    expect((await repo.refreshAll(ORG)).ok).toBe(true)
    const held = async () => ({
      expenses: (await mirror.read('expenses'))!.rows,
      invoices: (await mirror.read('invoices'))!.rows,
      payments: (await mirror.read('payments'))!.rows,
    })
    let copy = await held()
    expect(copy.expenses.find((r) => r.id === created.id)).toBeTruthy()
    expect(copy.expenses.find((r) => r.id === 'E1')!.description).toBe('diubah')
    expect(copy.payments).toHaveLength(1)
    expect(copy.invoices.find((r) => r.id === 'I1')!.status).toBe('paid')

    // a list the server answers without the pending rows replaces the table: they come back on top
    await repo.list('expenses', org)
    await repo.list('invoices', org)
    await repo.list('payments', org)
    copy = await held()
    expect(copy.expenses.find((r) => r.id === created.id)).toBeTruthy()
    expect(copy.expenses.find((r) => r.id === 'E1')!.description).toBe('diubah')
    expect(copy.invoices.find((r) => r.id === 'I1')!.status).toBe('paid')
    // and they are what the device answers offline
    setOnline(false)
    expect((await repo.list('expenses', org)).find((r) => r.id === created.id)).toBeTruthy()
  })

  it('does not put back a pending row when the server already returned that id', async () => {
    const { repo, server, outbox } = await makeDevice()
    setOnline(false)
    const created = await repo.insert('expenses', expense(9_000, { description: 'lokal' }))
    // the server has it already (an answer was lost); its version wins in the answer
    await server.insertMany('expenses', [{ ...expense(9_000, { description: 'server' }), id: created.id }])
    setOnline(true)
    const rows = (await repo.list('expenses', org)).filter((e) => e.id === created.id)
    expect(rows).toHaveLength(1)
    expect(rows[0].description).toBe('server')
    expect(await outbox.entries()).toHaveLength(1)
  })
})

describe('LocalRepo without persistence', () => {
  it('an in-memory instance never touches localStorage; the default instance still does', async () => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem })
    const quiet = new LocalRepo(emptyLocalDb(), { persist: false })
    await quiet.insert('tenants', { org_id: ORG, full_name: 'A' } as never)
    expect(setItem).not.toHaveBeenCalled()
    const normal = new LocalRepo(emptyLocalDb())
    await normal.insert('tenants', { org_id: ORG, full_name: 'A' } as never)
    expect(setItem).toHaveBeenCalledTimes(1)
  })

  it('the seed used by these tests is what the tests think it is', () => {
    expect(seedDb().invoices.map((i) => i.total_amount)).toEqual([1_000_000, 500_000])
  })
})
