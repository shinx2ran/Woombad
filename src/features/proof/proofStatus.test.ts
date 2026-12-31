import { describe, expect, it } from 'vitest'
import type { Payment, ProofStatus } from '../../types/db'
import { proofsToCheck, proofStateOf } from './proofStatus'
import { pendingProofPaths } from './recheckProofs'

const NOW = new Date('2026-12-19T12:00:00Z')

const pay = (id: string, status: ProofStatus | null, createdAt: string, path: string | null = `o/bukti/${id}.jpg`): Payment =>
  ({ id, created_at: createdAt, proof_path: path, proof_status: status, amount: 1, lease_id: 'L1' }) as Payment

describe('the dashboard list "Bukti bayar perlu dicek" (SPEC 7.36)', () => {
  it('lists mismatch and unreadable at once, pending only after a day, newest first; never a match or a payment without a photo', () => {
    const rows = [
      pay('mismatch', 'mismatch', '2026-12-19T11:00:00Z'),
      pay('unreadable', 'unreadable', '2026-12-10T11:00:00Z'),
      pay('match', 'match', '2026-12-01T11:00:00Z'),
      pay('fresh', 'pending', '2026-12-19T11:00:00Z'),
      pay('almost', 'pending', '2026-12-18T12:00:00Z'),
      pay('old', 'pending', '2026-12-18T11:59:59Z'),
      pay('nophoto', null, '2026-12-01T11:00:00Z', null),
    ]
    expect(proofsToCheck(rows, NOW).map((p) => p.id)).toEqual(['mismatch', 'old', 'unreadable'])
  })

  it('a photo without a verdict counts as pending; no photo is no state', () => {
    expect(proofStateOf({ proof_path: 'o/bukti/a.jpg', proof_status: null })).toBe('pending')
    expect(proofStateOf({ proof_path: null, proof_status: null })).toBeNull()
  })
})

describe('asking again about unread photos', () => {
  it('takes the newest five pending payments, each photo once, and leaves the queued ones to the sender', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => pay(`p${n}`, 'pending', `2026-12-0${n}T00:00:00Z`))
    rows.push(pay('same', 'pending', '2026-12-08T00:00:00Z', 'o/bukti/p7.jpg'), pay('done', 'match', '2026-12-09T00:00:00Z'))
    expect(pendingProofPaths(rows, new Set(['o/bukti/p6.jpg']), 5)).toEqual(['o/bukti/p7.jpg', 'o/bukti/p5.jpg', 'o/bukti/p4.jpg', 'o/bukti/p3.jpg'])
  })
})
