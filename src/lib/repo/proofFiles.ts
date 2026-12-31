/**
 * Proof photos of payments (SPEC 7.36): files in the receipts bucket under '<org_id>/bukti/'. They are only ever added:
 * never overwritten (a "Hanya input" member may not update a stored file), and only they may wait in the offline queue.
 */
import type { StorageBucket } from './types'

export function isProofFile(bucket: StorageBucket, path: string): boolean {
  return bucket === 'receipts' && /(^|\/)bukti\/[^/]+$/.test(path)
}

/** Storage's answer for a file that is there already: an upload repeated after its answer was lost. */
export function isAlreadyStored(message: string): boolean {
  return /already exists|duplicate/i.test(message)
}
