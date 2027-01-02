import type { Organization, MemberRole } from '../../types/db'
import { getMirror } from './mirror'
import { OUTBOX_KEY } from './outbox'
import { clearAllDrafts } from '../formDraft'

/** What loadMembership returns; kept so the app can open without the server. */
export interface CachedMembership {
  org: Organization
  role: MemberRole
  /** "Hanya input" staff member; absent in a copy stored before the flag existed (= false) */
  inputOnly?: boolean
  /** may correct saved prices and dates; absent in a copy stored before the flag existed (a staff member: false) */
  canCorrect?: boolean
  /** a staff member tied to one kos (SPEC 7.41); null or absent: all kos */
  propertyId?: string | null
}

const INPUT_ONLY_KEY = 'woombad.inputOnly'

/**
 * Whether the member signed in here is "Hanya input" (SPEC 7.38), for the screens that have no providers (the error
 * screen): they show her neither the owner's server text nor "Keluar", which would clear the copy on this phone.
 */
export function rememberInputOnly(inputOnly: boolean): void {
  try {
    if (inputOnly) localStorage.setItem(INPUT_ONLY_KEY, '1')
    else localStorage.removeItem(INPUT_ONLY_KEY)
  } catch {
    /* storage blocked: the ordinary screen is shown */
  }
}

export function isInputOnlyDevice(): boolean {
  try {
    return localStorage.getItem(INPUT_ONLY_KEY) === '1'
  } catch {
    return false
  }
}

const USER_KEY = 'meta:userId'
const membershipKey = (userId: string) => `membership:${userId}`

/**
 * How long a caller on the start-up path waits for the device's copy. The IndexedDB open gives up after about 2 s
 * (kvStore.ts) and falls back to memory; this is the outer bound for everything on top of that.
 */
export const DEVICE_COPY_WAIT_MS = 2500

/** The answer of `work`, or `fallback` when it takes longer than DEVICE_COPY_WAIT_MS (the work carries on unseen). */
async function boundedByDevice<T>(work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), DEVICE_COPY_WAIT_MS)))])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Capture this when the membership request STARTS and hand it to cacheMembership: a clear (sign-out, another user)
 * while the request was running makes the late result be dropped instead of surviving for the next user.
 */
export function deviceGeneration(): number {
  return getMirror().generation
}

/** After every successful membership load: the next offline start opens with it. */
export async function cacheMembership(userId: string, value: CachedMembership, generation: number = deviceGeneration()): Promise<void> {
  try {
    await getMirror().setMeta(membershipKey(userId), value, generation)
  } catch {
    /* the copy is a convenience */
  }
}

/** The membership last loaded for this user id; never another user's. Never waits longer than DEVICE_COPY_WAIT_MS. */
export async function readCachedMembership(userId: string): Promise<CachedMembership | undefined> {
  try {
    return await boundedByDevice(getMirror().getMeta<CachedMembership>(membershipKey(userId)), undefined)
  } catch {
    return undefined
  }
}

export async function forgetMembership(userId: string): Promise<void> {
  try {
    await getMirror().delMeta(membershipKey(userId))
  } catch {
    /* ignore */
  }
}

/** Sign-out, or another account: nothing of the previous member's data stays on the device. */
export async function clearOfflineData(): Promise<void> {
  // half-filled forms kept on the phone (SPEC 7.38) go with the session too
  clearAllDrafts()
  rememberInputOnly(false)
  try {
    await getMirror().clear()
  } catch {
    /* nothing readable is left to keep either */
  }
}

/**
 * A sign-out the app did not ask for (the server ended the session): the copy goes only when nothing is waiting to be
 * sent. With entries in the outbox the copy, the membership and the queue stay, so the same user can sign in again
 * and the queue goes on; another user signing in still clears everything (adoptUser). The check and the clear are one
 * step of the mirror's queue, so no entry can be queued in between.
 */
export async function clearOfflineDataUnlessPending(): Promise<void> {
  try {
    await getMirror().clearIf(async (step) => ((await step.getKey<{ entries: unknown[] }>(OUTBOX_KEY))?.entries.length ?? 0) === 0)
  } catch {
    /* nothing readable is left to keep either */
  }
}

/**
 * Call when a user id is known: the copy of another user is cleared before anything of this user is stored. It is
 * awaited on the online start path, so it never waits longer than DEVICE_COPY_WAIT_MS.
 */
export async function adoptUser(userId: string): Promise<void> {
  try {
    await boundedByDevice(getMirror().adoptUser(userId, USER_KEY), undefined)
  } catch {
    /* ignore */
  }
}
