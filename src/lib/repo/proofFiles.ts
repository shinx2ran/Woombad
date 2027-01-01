/**
 * Proof photos of payments (SPEC 7.36): files in the receipts bucket under '<org_id>/bukti/'. They are only ever added:
 * never overwritten (a "Hanya input" member may not update a stored file), and only they may wait in the offline queue.
 */
import type { StorageBucket } from './types'

export function isProofFile(bucket: StorageBucket, path: string): boolean {
  return bucket === 'receipts' && /(^|\/)bukti\/[^/]+$/.test(path)
}

/** start of the file name of a document photo that is only ever added (features/scanner/ktpPhoto.ts) */
export const NEW_ONLY_PHOTO_PREFIX = 'baru-'

/**
 * A file that is uploaded without upsert, so the upload needs INSERT rights alone: a proof photo, and the document
 * photo a "Hanya input" member adds (they have no UPDATE rights in Storage).
 */
export function isNewOnlyFile(bucket: StorageBucket, path: string): boolean {
  return isProofFile(bucket, path) || (bucket === 'ktp' && (path.split('/').pop() ?? '').startsWith(NEW_ONLY_PHOTO_PREFIX))
}

/** Storage's answer for a file that is there already: an upload repeated after its answer was lost. */
export function isAlreadyStored(message: string): boolean {
  return /already exists|duplicate/i.test(message)
}
