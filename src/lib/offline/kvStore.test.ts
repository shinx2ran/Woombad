import { describe, expect, it } from 'vitest'
import { afterEach, vi } from 'vitest'
import { FallbackKvStore, IndexedDbKvStore, MemoryKvStore, OPEN_TIMEOUT_MS, type KvStore } from './kvStore'

describe('MemoryKvStore', () => {
  it('stores copies, deletes and clears', async () => {
    const store = new MemoryKvStore()
    const value = { a: [1, 2] }
    await store.set('k', value)
    value.a.push(3)
    expect(await store.get('k')).toEqual({ a: [1, 2] })
    await store.del('k')
    expect(await store.get('k')).toBeUndefined()
    await store.set('x', 1)
    await store.clear()
    expect(await store.get('x')).toBeUndefined()
  })
})

describe('FallbackKvStore', () => {
  const broken: KvStore = {
    get: async () => {
      throw new Error('IndexedDB blocked')
    },
    set: async () => {
      throw new Error('IndexedDB blocked')
    },
    del: async () => undefined,
    clear: async () => undefined,
  }

  it('switches to memory after the first failure instead of failing the caller', async () => {
    const store = new FallbackKvStore(broken)
    await store.set('k', 1)
    expect(await store.get('k')).toBe(1)
  })

  it('works on memory alone when the browser has no IndexedDB', async () => {
    const store = new FallbackKvStore(null)
    await store.set('k', { x: 1 })
    expect(await store.get('k')).toEqual({ x: 1 })
  })
})

describe('IndexedDbKvStore open timeout', () => {
  afterEach(() => vi.useRealTimers())

  it('an open that never answers falls back to memory after the timeout instead of hanging', async () => {
    vi.useFakeTimers()
    const factory = { open: vi.fn(() => ({}) as IDBOpenDBRequest) } // no event ever fires
    const store = new FallbackKvStore(new IndexedDbKvStore(factory))
    let done = false
    const work = store.set('k', 1).then(() => store.get('k')).then((v) => {
      done = true
      return v
    })
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS - 100)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(await work).toBe(1)
    expect(factory.open).toHaveBeenCalledTimes(1)
  })

  it('closes a connection that opens only after the timeout', async () => {
    vi.useFakeTimers()
    const close = vi.fn()
    const req = {} as IDBOpenDBRequest & { onsuccess: (() => void) | null }
    Object.defineProperty(req, 'result', { value: { close, objectStoreNames: { contains: () => true } } })
    const store = new IndexedDbKvStore({ open: () => req }, 50)
    const pending = store.get('k')
    const settled = pending.catch((e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(60)
    expect(await settled).toBe('IndexedDB open timed out')
    req.onsuccess?.()
    expect(close).toHaveBeenCalledTimes(1)
  })
})
