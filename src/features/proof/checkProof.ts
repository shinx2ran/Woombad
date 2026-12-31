/**
 * Bukti bayar (SPEC 7.36), the app side of the "check-proof" Edge Function: ask the server to read a payment's proof
 * photo. A payment never depends on the answer, so this never throws: when the check cannot be done (Mode Demo, no
 * connection, function not deployed or not set up) the answer is 'pending', which is what the row says in the database.
 */
import { getSupabase, isSupabaseConfigured } from '../../lib/supabase'
import { PROOF_STATUSES, type ProofStatus } from '../../types/db'

export interface ProofCheck {
  status: ProofStatus
  /** one Indonesian sentence, or '' */
  note: string
}

const NOT_CHECKED: ProofCheck = { status: 'pending', note: '' }

/**
 * `proofPath` as stored in payments.proof_path. Call it after every payment that shares the photo is saved on the
 * server: the photo has to show their sum.
 */
export async function checkProof(orgId: string, proofPath: string): Promise<ProofCheck> {
  if (!isSupabaseConfigured) return NOT_CHECKED
  try {
    const res = await getSupabase().functions.invoke('check-proof', { body: { orgId, proofPath } })
    if (res.error) return NOT_CHECKED
    const data = res.data as { status?: unknown; note?: unknown } | null
    const status = PROOF_STATUSES.find((s) => s === data?.status)
    if (!status) return NOT_CHECKED
    return { status, note: typeof data?.note === 'string' ? data.note : '' }
  } catch {
    return NOT_CHECKED
  }
}
