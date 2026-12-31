/** Bukti bayar (SPEC 7.36): what a payment's proof photo says, in the owner's words, and which ones to look at. */
import type { Payment, ProofStatus } from '../../types/db'

/** A check that has not answered within this long is shown to the owner too. */
export const PENDING_TOO_LONG_MS = 24 * 60 * 60 * 1000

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

/** 'mismatch' and 'unreadable' at once, 'pending' only after a day; newest first. */
export function proofsToCheck<T extends Payment>(payments: readonly T[], now: Date): T[] {
  return payments
    .filter((p) => {
      const state = proofStateOf(p)
      if (state === 'mismatch' || state === 'unreadable') return true
      return state === 'pending' && now.getTime() - Date.parse(p.created_at) > PENDING_TOO_LONG_MS
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
}
