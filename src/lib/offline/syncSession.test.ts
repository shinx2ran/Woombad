// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALL_SENT_MESSAGE, renumberedMessage, startSyncSession } from './syncSession'
import { ORG, advance, expense, makeDevice, payment, setOnline } from './outbox.testkit'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const hooks = () => ({ invalidateAll: vi.fn(), notify: vi.fn() })

/** The sender runs on its own once started; wait for the queue to drain. */
async function settle(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await vi.dynamicImportSettled()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error('the sender did not settle')
}

describe('startSyncSession', () => {
  it('reads every query again and says so once, when a run delivered the records', async () => {
    const { repo, outbox, server } = await makeDevice()
    setOnline(false)
    await repo.insert('payments', payment('I1', 400_000))
    await repo.insert('expenses', expense(20_000))
    const h = hooks()
    const stop = startSyncSession(repo, ORG, h) // offline: nothing goes yet
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.invalidateAll).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()

    setOnline(true)
    window.dispatchEvent(new Event('online'))
    await settle(async () => (await outbox.entries()).length === 0 && h.invalidateAll.mock.calls.length > 0)
    expect(h.invalidateAll).toHaveBeenCalledTimes(1)
    await settle(() => h.notify.mock.calls.length > 0)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith(ALL_SENT_MESSAGE, 'success')
    expect(await server.list('payments')).toHaveLength(1)
    stop()
  })

  it('names the invoices whose number was taken, old -> new, as a second note', async () => {
    const { repo, outbox, server, ctl } = await makeDevice()
    setOnline(false)
    const invoice = await repo.insert('invoices', {
      org_id: ORG, property_id: 'P1', lease_id: 'L1', invoice_number: 'INV-202612-0003', period_type: 'monthly', period_start: '2026-12-01', period_end: '2026-12-31',
      quantity: 1, base_amount: 300_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 300_000, due_date: '2026-12-01', status: 'unpaid', notes: null,
    } as never)
    // another device issued the same number first
    advance()
    await server.insert('invoices', { ...(invoice as object), id: 'OTHER', lease_id: 'L1' } as never)
    ctl.log.length = 0
    const h = hooks()
    const stop = startSyncSession(repo, ORG, h)
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    await settle(async () => (await outbox.entries()).length === 0 && h.notify.mock.calls.length > 1)
    expect(h.notify).toHaveBeenNthCalledWith(1, ALL_SENT_MESSAGE, 'success')
    const [message, kind] = h.notify.mock.calls[1]
    expect(kind).toBe('info')
    expect(message).toBe(renumberedMessage([{ entryId: '', invoiceId: invoice.id, from: 'INV-202612-0003', to: 'INV-202612-0004' }]))
    expect(message).toContain('INV-202612-0003 → INV-202612-0004')
    expect((await server.get('invoices', invoice.id))!.invoice_number).toBe('INV-202612-0004')
    stop()
  })

  it('says nothing when there was nothing to send, and stops listening when stopped', async () => {
    const { repo } = await makeDevice()
    const h = hooks()
    const stop = startSyncSession(repo, ORG, h)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.invalidateAll).not.toHaveBeenCalled()
    stop()
    setOnline(false)
    await repo.insert('expenses', expense(1_000))
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.invalidateAll).not.toHaveBeenCalled()
  })
})
