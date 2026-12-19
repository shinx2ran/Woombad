import { useSyncExternalStore } from 'react'
import { getOutbox } from '../lib/offline/outbox'
import { getSyncState, subscribeSync, type SyncState } from '../lib/offline/sync'

const NONE: SyncState = { pending: 0, held: 0, running: false, lastResult: null, renumbered: [] }
const noSubscribe = () => () => undefined

/**
 * The offline queue as the screens see it (SPEC 7.35, phase 2): how many records wait or are held, whether the sender
 * runs, what its last run did. `enabled` false (Mode Demo) never touches the device's copy: the state is always empty.
 */
export function useSyncState(enabled: boolean): SyncState {
  return useSyncExternalStore(enabled ? subscribeSync : noSubscribe, enabled ? getSyncState : () => NONE, () => NONE)
}

/** Records that have not reached the server yet (waiting plus held). */
export function useUnsentCount(enabled: boolean): number {
  const state = useSyncState(enabled)
  return state.pending + state.held
}

/** The count as it is on the device right now (reads the stored queue first), for a decision that must not be stale. */
export async function countUnsent(): Promise<number> {
  const outbox = getOutbox()
  try {
    await outbox.load()
  } catch {
    /* an unreadable queue counts what is cached */
  }
  return outbox.getSnapshot().total
}
