/**
 * Queueing is default-deny (SPEC 7.35.4, finding A): a write is queued only inside an offline action and never inside an
 * online-only scope. Anywhere else it is refused (no connection, records waiting) or the network error is thrown, nothing
 * queued: exactly what happened before phase 2.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAsOfflineAction, runOnlineOnly, queueingAllowed } from './actionGroup'
import { OfflineRefusedError } from './outbox'
import { expense, makeDevice, setOnline } from './outbox.testkit'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const fetchFailure = () => new TypeError('Failed to fetch')

describe('queueingAllowed', () => {
  it('is true only inside an action and not inside an online-only scope', async () => {
    expect(queueingAllowed()).toBe(false)
    await runAsOfflineAction('x', async () => {
      expect(queueingAllowed()).toBe(true)
      await runOnlineOnly(async () => {
        expect(queueingAllowed()).toBe(false)
      })
      expect(queueingAllowed()).toBe(true)
    })
    await runOnlineOnly(async () => expect(queueingAllowed()).toBe(false))
    expect(queueingAllowed()).toBe(false)
  })

  it('an online-only scope ends when its function throws', async () => {
    await runAsOfflineAction('x', async () => {
      await expect(runOnlineOnly(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
      expect(queueingAllowed()).toBe(true)
    })
  })
})

describe('a write outside any offline action', () => {
  it('is refused offline, and nothing is queued', async () => {
    const { rawRepo, outbox } = await makeDevice()
    setOnline(false)
    await expect(rawRepo.insert('expenses', expense(1))).rejects.toMatchObject({ reason: 'offline' })
    await expect(rawRepo.update('expenses', 'E1', { amount: 2 })).rejects.toBeInstanceOf(OfflineRefusedError)
    expect(await outbox.entries()).toEqual([])
  })

  it('is refused while records wait, and nothing is queued behind them', async () => {
    const { repo, rawRepo, outbox } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(1))
    setOnline(true)
    await expect(rawRepo.insert('expenses', expense(2))).rejects.toMatchObject({ reason: 'outbox' })
    expect(await outbox.entries()).toHaveLength(1)
  })

  it('throws the network error of a failed fetch as it is and queues nothing, though the browser says online', async () => {
    const { rawRepo, outbox, ctl, server } = await makeDevice()
    ctl.errors.push({ key: 'insert:expenses', error: fetchFailure(), once: true })
    await expect(rawRepo.insert('expenses', expense(1))).rejects.toThrow('Failed to fetch')
    expect(await outbox.entries()).toEqual([])
    expect(await server.list('expenses')).toHaveLength(1)
  })

  it('still goes straight to the server while online and nothing waits', async () => {
    const { rawRepo, outbox, server } = await makeDevice()
    await rawRepo.insert('expenses', expense(1))
    expect(await outbox.entries()).toEqual([])
    expect(await server.list('expenses')).toHaveLength(2)
  })

  it('a fire-and-forget scan_usage write is dropped offline without an error (nothing is stored or queued)', async () => {
    const { rawRepo, outbox } = await makeDevice()
    setOnline(false)
    await expect(rawRepo.insert('scan_usage', { org_id: 'org-1', kind: 'ktp' } as never)).resolves.toBeTruthy()
    expect(await outbox.entries()).toEqual([])
  })
})

describe('inside an online-only scope of an action', () => {
  it('a failed fetch is thrown, nothing is queued, although the action would queue it otherwise', async () => {
    const { repo, outbox, ctl } = await makeDevice()
    ctl.errors.push({ key: 'insert:expenses', error: fetchFailure(), once: true })
    await runAsOfflineAction('Pengeluaran', async () => {
      await expect(runOnlineOnly(() => repo.insert('expenses', expense(1)))).rejects.toThrow('Failed to fetch')
    })
    expect(await outbox.entries()).toEqual([])
    // the same failure outside the online-only scope but inside the action IS queued (what the action is for)
    ctl.errors.push({ key: 'insert:expenses', error: fetchFailure(), once: true })
    await runAsOfflineAction('Pengeluaran', () => repo.insert('expenses', expense(2)))
    expect(await outbox.entries()).toHaveLength(1)
  })

  it('offline it is refused', async () => {
    const { repo, outbox } = await makeDevice()
    setOnline(false)
    await runAsOfflineAction('Pengeluaran', async () => {
      await expect(runOnlineOnly(() => repo.insert('expenses', expense(1)))).rejects.toBeInstanceOf(OfflineRefusedError)
    })
    expect(await outbox.entries()).toEqual([])
  })
})
