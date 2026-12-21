import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { crossTabLock, STORE_LOCK_NAME } from './crossTab'
import { MemoryKvStore } from './kvStore'
import { FakeServer, expense, fakeSignalHub, fakeStoreLock, makeDevice, seedDb, setOnline } from './outbox.testkit'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Two tabs of one browser: the same store, the same server, a lock (or not) in common. */
async function twoTabs(shared: boolean) {
  const store = new MemoryKvStore()
  const server = new FakeServer(seedDb())
  const lock = shared ? fakeStoreLock() : undefined
  const hub = fakeSignalHub()
  const a = await makeDevice({ store, server, storeLock: lock, signal: hub() })
  const b = await makeDevice({ store, server, storeLock: lock, signal: hub() })
  return { a, b, store, server }
}

describe('two tabs of one browser share the outbox (SPEC 7.35.4)', () => {
  it('both tabs queueing at once keep both entries, with different seq numbers', async () => {
    const { a, b } = await twoTabs(true)
    setOnline(false)
    await Promise.all([a.repo.insert('expenses', expense(1_000)), b.repo.insert('expenses', expense(2_000)), a.repo.insert('expenses', expense(3_000)), b.repo.insert('expenses', expense(4_000))])
    const entries = await a.outbox.entries()
    expect(entries.map((e) => (e.shown as { amount: number }).amount).sort()).toEqual([1_000, 2_000, 3_000, 4_000])
    expect(new Set(entries.map((e) => e.seq)).size).toBe(4)
    // and the rows are all in the copy that both tabs read
    expect((await b.mirror.read('expenses'))!.rows).toHaveLength(5)
  })

  it('without the shared lock the same race does lose an entry (the test is a real one)', async () => {
    const { a, b } = await twoTabs(false)
    setOnline(false)
    await Promise.all([a.repo.insert('expenses', expense(1_000)), b.repo.insert('expenses', expense(2_000))])
    expect((await a.outbox.entries()).length).toBeLessThan(2)
  })

  it('a sender completing an entry while the other tab appends one: the appended entry survives', async () => {
    const { a, b } = await twoTabs(true)
    setOnline(false)
    await a.repo.insert('expenses', expense(1_000))
    const [first] = await a.outbox.entries()
    await Promise.all([a.outbox.complete(first.id, null, a.mirror.generation), b.repo.insert('expenses', expense(2_000))])
    const left = await b.outbox.entries()
    expect(left).toHaveLength(1)
    expect((left[0].shown as { amount: number }).amount).toBe(2_000)
    // the next seq of a tab never reuses the one that was sent
    await a.repo.insert('expenses', expense(3_000))
    expect(new Set((await a.outbox.entries()).map((e) => e.seq)).size).toBe(2)
  })

  it('tells the other tab at once, so its count is right without waiting for the poll', async () => {
    const { a, b } = await twoTabs(true)
    setOnline(false)
    expect(b.outbox.getSnapshot().total).toBe(0)
    await a.repo.insert('expenses', expense(1_000))
    await vi.waitFor(() => expect(b.outbox.getSnapshot().total).toBe(1))
    const [entry] = await a.outbox.entries()
    await a.outbox.discard(entry.id)
    await vi.waitFor(() => expect(b.outbox.getSnapshot().total).toBe(0))
  })
})

describe('crossTabLock', () => {
  it('asks navigator.locks with one fixed name and runs the work inside it', async () => {
    const request = vi.fn(async (_name: string, callback: () => Promise<unknown>) => callback())
    vi.stubGlobal('navigator', { onLine: true, locks: { request } })
    await expect(crossTabLock(async () => 7)).resolves.toBe(7)
    await crossTabLock(async () => 8)
    expect(request.mock.calls.map((c) => c[0])).toEqual([STORE_LOCK_NAME, STORE_LOCK_NAME])
  })

  it('runs the work without a lock when the browser has none, or cannot give one', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    await expect(crossTabLock(async () => 1)).resolves.toBe(1)
    vi.stubGlobal('navigator', { onLine: true, locks: { request: async () => Promise.reject(new Error('SecurityError')) } })
    await expect(crossTabLock(async () => 2)).resolves.toBe(2)
  })

  it('an error of the work itself is thrown, not run twice', async () => {
    const work = vi.fn(async () => {
      throw new Error('boom')
    })
    vi.stubGlobal('navigator', { onLine: true, locks: { request: async (_n: string, cb: () => Promise<unknown>) => cb() } })
    await expect(crossTabLock(work)).rejects.toThrow('boom')
    expect(work).toHaveBeenCalledTimes(1)
  })
})
