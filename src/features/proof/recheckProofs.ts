/**
 * Bukti bayar (SPEC 7.36): a photo that could not be checked when its payment was saved (no connection, the function not
 * set up yet) stays 'pending'. With the app's periodic refresh a few of them are asked about again.
 */
import type { Payment } from '../../types/db'
import type { OfflineRepo } from '../../lib/repo/offlineRepo'
import { checkProof } from './checkProof'

export const RECHECK_LIMIT = 5

/** The photos of at most `limit` pending payments, newest first; a photo still waiting on the device is left out. */
export function pendingProofPaths(payments: readonly Payment[], queued: ReadonlySet<string>, limit = RECHECK_LIMIT): string[] {
  const waiting = payments
    .filter((p) => p.proof_status === 'pending' && p.proof_path && !queued.has(p.proof_path))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit)
  return [...new Set(waiting.map((p) => p.proof_path as string))]
}

/** Never throws (checkProof never does; the caller's refresh ignores a failed read). Calls `changed` after a verdict. */
export async function recheckPendingProofs(repo: Pick<OfflineRepo, 'list' | 'queuedProofPaths'>, orgId: string, changed: () => void): Promise<void> {
  const payments = await repo.list('payments', { where: { org_id: orgId, proof_status: 'pending' } })
  let answered = false
  for (const path of pendingProofPaths(payments, await repo.queuedProofPaths())) {
    if ((await checkProof(orgId, path)).status !== 'pending') answered = true
  }
  if (answered) changed()
}
