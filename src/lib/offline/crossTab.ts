/**
 * What the offline store needs to be shared by several tabs of one browser (SPEC 7.35.4, "Dua tab"): a lock that
 * every step of the store runs under, and a signal that tells the other tabs the queue changed.
 *
 * Without navigator.locks (old browsers, tests) the lock is a no-op: the steps of one tab are still one after the
 * other (Mirror's own queue), only two tabs may then interleave. Without BroadcastChannel the other tabs learn of a
 * change at their next 30 s poll (sync.ts).
 */

/** Runs `work` while no other tab (or step) of this browser holds the store. */
export type LockRunner = <T>(work: () => Promise<T>) => Promise<T>

export const STORE_LOCK_NAME = 'woombad-offline-store'

interface WaitingLocks {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>
}

/** The browser's lock manager at call time (tests replace `navigator`), or null. */
function browserLocks(): WaitingLocks | null {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as { locks?: WaitingLocks }).locks
  return locks && typeof locks.request === 'function' ? locks : null
}

/** One fixed lock name for the whole store: the queue and the table copies change together, so they share a lock. */
export const crossTabLock: LockRunner = async (work) => {
  const locks = browserLocks()
  if (!locks) return work()
  let started = false
  try {
    return await locks.request(STORE_LOCK_NAME, () => {
      started = true
      return work()
    })
  } catch (err) {
    // the lock could not even be requested (some embedded contexts): run without it rather than not at all
    if (!started) return work()
    throw err
  }
}

/** Tells the other tabs "the outbox changed, read it again". The sender's own tab is not told. */
export interface OutboxSignal {
  notify(): void
  subscribe(listener: () => void): () => void
}

/** BroadcastChannel as an OutboxSignal; null where the browser has none. */
export function broadcastSignal(name = 'woombad-outbox'): OutboxSignal | null {
  if (typeof BroadcastChannel === 'undefined') return null
  try {
    const channel = new BroadcastChannel(name)
    return {
      notify: () => channel.postMessage('changed'),
      subscribe: (listener) => {
        const handler = () => listener()
        channel.addEventListener('message', handler)
        return () => channel.removeEventListener('message', handler)
      },
    }
  } catch {
    return null
  }
}
