/**
 * Bukti bayar (SPEC 7.36), saving the proof photo of a payment. `withProof` is one tap that records payments with a
 * photo: everything inside is one offline action, the photo is uploaded (or queued) just before the first payment row,
 * and once the rows are saved the server is asked to read it. Several rows of the tap share the one photo.
 */
import { prepareScanImage } from '../expenses/scanNota'
import { newId } from '../../lib/ids'
import { runAsOfflineAction } from '../../lib/offline/actionGroup'
import type { OrgRepo } from '../../lib/repo/types'
import { checkProof } from './checkProof'

export { proofColumn } from './proofColumn'

export const PROOF_REQUIRED_MESSAGE = 'Foto bukti wajib diisi.'

/** A new storage name for a proof photo, inside the organisation's folder (the org repo adds it). */
export function newProofPath(): string {
  return `bukti/${newId()}.jpg`
}

const prepared = new WeakMap<File, Promise<File>>()

/**
 * The photo as it is uploaded: the JPEG of at most 2000 px that Scan nota uses; a photo over the bucket's 5 MB or of
 * another format is refused with that helper's message. Prepared once per picked file.
 */
export function prepareProofPhoto(file: File): Promise<File> {
  let work = prepared.get(file)
  if (!work) {
    work = prepareScanImage(file).then((image) => image.file)
    prepared.set(file, work)
    void work.then(
      (photo) => prepared.set(photo, Promise.resolve(photo)),
      () => undefined,
    )
  }
  return work
}

/** Uploads (offline: queues) the photo; returns what goes into payments.proof_path. */
export async function uploadProof(repo: OrgRepo, file: File, path: string): Promise<string> {
  const photo = await prepareProofPhoto(file)
  const stored = await repo.uploadFile('receipts', path, photo, photo.type || 'image/jpeg')
  // Mode Demo stores no files; the payment still says that it has a proof
  return stored ?? `${repo.orgId}/${path}`
}

/** The photo of one tap, handed to the actions that write its payments. */
export interface Proof {
  /** uploads (or queues) the photo on the first call; the value for proof_path */
  path(): Promise<string>
}

/** After the tap: the sender takes over a queued photo, a saved one is read by the server. Never throws. */
async function settleProof(repo: OrgRepo, path: string, checked: () => unknown): Promise<void> {
  try {
    if ((await repo.settleUpload(path)) === 'queued') return
    await checkProof(repo.orgId, path)
    await checked()
  } catch {
    /* the check is best-effort: the payment stays 'pending' and is asked about again later */
  }
}

/**
 * Runs `save` as one offline action named "<label> + foto bukti". `save` calls `proof.path()` right before it writes the
 * first payment (after its own checks); if that fails for a reason other than being offline, nothing is written.
 * Without a photo `save` just runs. `checked` is called after the server has read the photo (read the payments again).
 */
export async function withProof<T>(repo: OrgRepo, label: string, photo: File | null, save: (proof?: Proof) => Promise<T>, checked: () => unknown): Promise<T> {
  if (!photo) return save()
  const name = newProofPath()
  let uploading: Promise<string> | null = null
  let uploaded: string | null = null
  const proof: Proof = {
    path: () => (uploading ??= uploadProof(repo, photo, name).then((path) => (uploaded = path))),
  }
  try {
    return await runAsOfflineAction(`${label} + foto bukti`, () => save(proof))
  } finally {
    // not awaited: the save never waits for (or fails on) the check
    if (uploaded) void settleProof(repo, uploaded, checked)
  }
}
