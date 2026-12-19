import { describe, expect, it } from 'vitest'
import { FallbackKvStore, MemoryKvStore, type KvStore } from './kvStore'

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
