import type { Organization, MemberRole } from '../../types/db'
import { getKvStore } from './kvStore'

/** What loadMembership returns; kept so the app can open without the server. */
export interface CachedMembership {
  org: Organization
  role: MemberRole
}

const USER_KEY = 'meta:userId'
const membershipKey = (userId: string) => `membership:${userId}`

/** After every successful membership load: the next offline start opens with it. */
export async function cacheMembership(userId: string, value: CachedMembership): Promise<void> {
  try {
    await getKvStore().set(membershipKey(userId), value)
  } catch {
    /* the copy is a convenience */
  }
}

/** The membership last loaded for this user id; never another user's. */
export async function readCachedMembership(userId: string): Promise<CachedMembership | undefined> {
  try {
    return await getKvStore().get<CachedMembership>(membershipKey(userId))
  } catch {
    return undefined
  }
}

export async function forgetMembership(userId: string): Promise<void> {
  try {
    await getKvStore().del(membershipKey(userId))
  } catch {
    /* ignore */
  }
}

/** Sign-out, or another account: nothing of the previous member's data stays on the device. */
export async function clearOfflineData(): Promise<void> {
  try {
    await getKvStore().clear()
  } catch {
    /* nothing readable is left to keep either */
  }
}

/** Call when a user id is known: the copy of another user is cleared before anything of this user is stored. */
export async function adoptUser(userId: string): Promise<void> {
  try {
    const store = getKvStore()
    const previous = await store.get<string>(USER_KEY)
    if (previous === userId) return
    if (previous !== undefined) await store.clear()
    await store.set(USER_KEY, userId)
  } catch {
    /* ignore */
  }
}
