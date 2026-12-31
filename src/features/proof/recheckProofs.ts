/**
 * Bukti bayar (SPEC 7.36): a photo that could not be checked when its payment was saved (no connection, the function not
 * set up yet) stays 'pending'. With the app's periodic refresh a few of them are asked about again. A photo that gave no
 * verdict is not asked about again until the app is opened anew, so that it cannot keep the others from their turn.
 */
import type { Payment } from '../../types/db'
import type { OfflineRepo } from '../../lib/repo/offlineRepo'
import { checkProof } from './checkProof'

export const RECHECK_LIMIT = 5

/** photos asked about in this app session that failed or stayed pending */
const unanswered = new Set<string>()

/** for tests: a new app session */
export function forgetUnansweredProofs(): void {
  unanswered.clear()
}

/** The photos of at most `limit` pending payments, newest first; the `skipped` ones (waiting on the device) are left out. */
export function pendingProofPaths(payments: readonly Payment[], skipped: ReadonlySet<string>, limit = RECHECK_LIMIT): string[] {
  const waiting = payments
    .filter((p) => p.proof_status === 'pending' && p.proof_path && !skipped.has(p.proof_path))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit)
  return [...new Set(waiting.map((p) => p.proof_path as string))]
}

/** Never throws (checkProof never does; the caller's refresh ignores a failed read). Calls `changed` after a verdict. */
export async function recheckPendingProofs(repo: Pick<OfflineRepo, 'list' | 'queuedProofPaths'>, orgId: string, changed: () => void): Promise<void> {
  const payments = await repo.list('payments', { where: { org_id: orgId, proof_status: 'pending' } })
  let answered = false
  const skipped = new Set([...(await repo.queuedProofPaths()), ...unanswered])
  for (const path of pendingProofPaths(payments, skipped)) {
    // without a connection nothing is asked, so nothing counts as unanswered
    if (typeof navigator !== 'undefined' && navigator.onLine === false) break
    if ((await checkProof(orgId, path)).status === 'pending') unanswered.add(path)
    else answered = true
  }
  if (answered) changed()
}
