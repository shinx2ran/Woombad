import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryKvStore, setKvStoreForTests } from './kvStore'
import { adoptUser, cacheMembership, clearOfflineData, forgetMembership, readCachedMembership } from './userData'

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
})
