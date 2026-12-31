/** Bukti bayar (SPEC 7.36): what a payment's proof photo says, in the owner's words, and which ones to look at. */
import type { Payment, ProofStatus } from '../../types/db'

/** A check that has not answered within this long is shown to the owner too. */
export const PENDING_TOO_LONG_MS = 24 * 60 * 60 * 1000
/** a device clock a little behind the server's is not a payment "from the future" */
const CLOCK_SKEW_MS = 5 * 60 * 1000

/** null = the payment has no proof photo. A photo without a verdict is 'pending'. */
export function proofStateOf(payment: Pick<Payment, 'proof_path' | 'proof_status'>): ProofStatus | null {
  return payment.proof_path ? (payment.proof_status ?? 'pending') : null
}

export const PROOF_BADGE: Record<ProofStatus, { text: string; tone: 'success' | 'danger' | 'warning' | 'neutral' }> = {
  match: { text: 'Bukti cocok', tone: 'success' },
  mismatch: { text: 'Bukti perlu dicek', tone: 'danger' },
  unreadable: { text: 'Bukti perlu dicek', tone: 'warning' },
  pending: { text: 'Bukti belum diperiksa', tone: 'neutral' },
}

/**
 * 'mismatch' and 'unreadable' at once, 'pending' only after a day; newest first. A created_at in the future is not
 * believed (only the clock of the server or of an owner's device can be trusted): that payment is due now.
 */
export function proofsToCheck<T extends Payment>(payments: readonly T[], now: Date): T[] {
  return payments
    .filter((p) => {
      const state = proofStateOf(p)
      if (state === 'mismatch' || state === 'unreadable') return true
      if (state !== 'pending') return false
      const age = now.getTime() - Date.parse(p.created_at)
      return age > PENDING_TOO_LONG_MS || age < -CLOCK_SKEW_MS
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
}
