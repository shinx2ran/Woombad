/**
 * Action groups (SPEC 7.35.4): one tap of the user can queue several records (a payment and its excess, an invoice and
 * the lease end date it moves, a whole check-in). Every record queued while `runAsOfflineAction(label, fn)` runs
 * carries the same action id and a short Indonesian label, so discarding one of them can take the rest of the action
 * with it instead of leaving a half-recorded payment or lease on the device.
 *
 * It is a no-op for writes that go straight to the server: only the outbox reads `currentAction()`.
 *
 * Queueing is DEFAULT-DENY (SPEC 7.35.4): OfflineRepo queues a write only while an action is running here AND no
 * online-only scope (`runOnlineOnly`) is open. A branch that must never end half-queued (a type/price switch made
 * permanent, a payment with a discount, check-out) runs inside `runOnlineOnly`: when the connection drops after its
 * first write, the next write is not queued behind it, the network error comes back to the caller instead.
 *
 * Known limit: the browser has no async context, so "the action a write belongs to" is simply the one running now.
 * An action started while another is still running JOINS it (that is how "Bayar & perpanjang" groups the invoice, its
 * payment and the deposit under one label), and two unrelated taps that overlap in time would be grouped together too.
 * The queued writes of one tap happen within milliseconds and one person uses one screen, so this is accepted; the
 * confirm dialog of a discard lists every record that goes, so nothing disappears unseen.
 */
import { newId } from '../ids'

export interface OfflineAction {
  id: string
  label: string
}

/** The running action and how many calls of runAsOfflineAction are inside it (an inner or overlapping call joins it). */
let current: OfflineAction | null = null
let depth = 0
/** How many online-only scopes are open (runOnlineOnly); while any is, nothing is queued. */
let onlineOnlyDepth = 0

/** The action the queued writes belong to right now, or null (a write that stands alone). */
export function currentAction(): OfflineAction | null {
  return current
}

/** Runs `fn` as one action named `label` (short, Indonesian: "Pembayaran sewa"). Returns what `fn` returns. */
export async function runAsOfflineAction<T>(label: string, fn: () => Promise<T>): Promise<T> {
  current ??= { id: newId(), label }
  depth++
  try {
    return await fn()
  } finally {
    // the action ends when the last call inside it ends
    if (--depth === 0) current = null
  }
}

/**
 * Whether a write made now may go into the outbox: only inside an offline action, and never inside an online-only scope.
 * Everything else is sent straight to the server (a network failure is thrown as before phase 2, nothing is queued).
 */
export function queueingAllowed(): boolean {
  return current !== null && onlineOnlyDepth === 0
}

/**
 * Runs `fn` with queueing switched off, also inside an offline action: for the part of an action that needs the server
 * (the caller checks `requireOnline` first). Returns what `fn` returns.
 */
export async function runOnlineOnly<T>(fn: () => Promise<T>): Promise<T> {
  onlineOnlyDepth++
  try {
    return await fn()
  } finally {
    onlineOnlyDepth--
  }
}
