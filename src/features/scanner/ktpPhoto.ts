/**
 * The storage name of a tenant's document photo (ktp bucket, inside the organisation's folder).
 *
 * A "Hanya input" member may only add files (restrictive storage policies against UPDATE and DELETE), and an upload
 * that may overwrite (upsert) needs UPDATE rights. So each photo of theirs gets a new name that is uploaded without
 * upsert (lib/repo/proofFiles.ts, isNewOnlyFile). Everyone else keeps one file per tenant.
 */
import { newId } from '../../lib/ids'
import { NEW_ONLY_PHOTO_PREFIX } from '../../lib/repo/proofFiles'

export function ktpPhotoName(tenantId: string, inputOnly: boolean): string {
  return inputOnly ? `${NEW_ONLY_PHOTO_PREFIX}${tenantId}-${newId().slice(0, 8)}.jpg` : `${tenantId}.jpg`
}
