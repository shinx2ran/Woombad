/**
 * Action groups (SPEC 7.35.4): one tap of the user can queue several records (a payment and its excess, an invoice and
 * the lease end date it moves, a whole check-in). Every record queued while `runAsOfflineAction(label, fn)` runs
 * carries the same action id and a short Indonesian label, so discarding one of them can take the rest of the action
 * with it instead of leaving a half-recorded payment or lease on the device.
 *
 * It is a no-op for writes that go straight to the server: only the outbox reads `currentAction()`.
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
