import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryKvStore, setKvStoreForTests } from './kvStore'
import { DEVICE_COPY_WAIT_MS, adoptUser, cacheMembership, clearOfflineData, deviceGeneration, forgetMembership, readCachedMembership } from './userData'

const membership = { org: { id: 'o1', name: 'Kos', created_by: 'u1', created_at: 'x' }, role: 'admin' as const }

describe('offline user data', () => {
  beforeEach(() => setKvStoreForTests(new MemoryKvStore()))

  it('keeps the membership per user id and never hands it to another user', async () => {
    await cacheMembership('u1', membership)
    expect(await readCachedMembership('u1')).toEqual(membership)
    expect(await readCachedMembership('u2')).toBeUndefined()
  })

  it('a different user id clears everything kept for the previous one', async () => {
    await adoptUser('u1')
    await cacheMembership('u1', membership)
    await adoptUser('u1')
    expect(await readCachedMembership('u1')).toEqual(membership)
    await adoptUser('u2')
    expect(await readCachedMembership('u1')).toBeUndefined()
  })

  it('sign-out clears the membership and forgetMembership drops one user', async () => {
    await cacheMembership('u1', membership)
    await forgetMembership('u1')
    expect(await readCachedMembership('u1')).toBeUndefined()
    await cacheMembership('u1', membership)
    await clearOfflineData()
    expect(await readCachedMembership('u1')).toBeUndefined()
  })

  it('a membership that was requested before a clear is dropped when it arrives late', async () => {
    const generation = deviceGeneration()
    await clearOfflineData()
    await cacheMembership('u1', membership, generation)
    expect(await readCachedMembership('u1')).toBeUndefined()
    // one requested after the clear is kept
    await cacheMembership('u1', membership, deviceGeneration())
    expect(await readCachedMembership('u1')).toEqual(membership)
  })

  it('a membership requested before another user was adopted does not survive for the new user', async () => {
    await adoptUser('u1')
    const generation = deviceGeneration()
    await adoptUser('u2')
    await cacheMembership('u1', membership, generation)
    expect(await readCachedMembership('u1')).toBeUndefined()
  })
})

describe('offline user data with a store that never answers (finding 6a)', () => {
  afterEach(() => {
    vi.useRealTimers()
    setKvStoreForTests(null)
  })

  it('adoptUser and readCachedMembership give up after the bounded wait instead of hanging the start', async () => {
    vi.useFakeTimers()
    const hang = () => new Promise<never>(() => undefined)
    setKvStoreForTests({ get: hang, set: hang, del: hang, clear: hang })
    let done = 0
    void adoptUser('u1').then(() => done++)
    void readCachedMembership('u1').then((v) => {
      expect(v).toBeUndefined()
      done++
    })
    await vi.advanceTimersByTimeAsync(DEVICE_COPY_WAIT_MS - 100)
    expect(done).toBe(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(done).toBe(2)
  })
})
