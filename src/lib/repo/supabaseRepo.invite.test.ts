import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { SupabaseRepo } from './supabaseRepo'
import { REDATE_NOT_DEPLOYED_MESSAGE } from './types'

/** a client whose rpc() records the call and answers with one code, or with the given error */
function fakeRpc(error: { code: string; message: string } | null = null) {
  const calls: unknown[][] = []
  const data = error ? null : [{ code: 'ABCDEFGH', expires_at: '2099-10-19T12:00:00Z' }]
  const sb = { rpc: (name: string, args: unknown) => (calls.push([name, args]), Promise.resolve({ data, error })) }
  return { repo: new SupabaseRepo(sb as unknown as SupabaseClient), calls }
}

describe('SupabaseRepo.createInvitation (SPEC 7.40)', () => {
  it('sends the two choices of a staff code', async () => {
    const { repo, calls } = fakeRpc()
    const made = await repo.createInvitation('org-1', 'staff', '  Bibi ', { inputOnly: true, canCorrect: true })
    expect(made).toEqual({ code: 'ABCD-EFGH', expiresAt: '2099-10-19T12:00:00Z' })
    expect(calls).toEqual([
      ['create_invitation_with_access', { p_org_id: 'org-1', p_role: 'staff', p_label: 'Bibi', p_input_only: true, p_can_correct: true }],
    ])
  })

  it('sends neither for an admin code, whatever was asked, and neither when nothing was asked', async () => {
    const { repo, calls } = fakeRpc()
    await repo.createInvitation('org-1', 'admin', null, { inputOnly: true, canCorrect: true })
    await repo.createInvitation('org-1', 'staff', null)
    expect(calls.map(([, args]) => args)).toEqual([
      { p_org_id: 'org-1', p_role: 'admin', p_label: null, p_input_only: false, p_can_correct: false },
      { p_org_id: 'org-1', p_role: 'staff', p_label: null, p_input_only: false, p_can_correct: false },
    ])
  })

  it('a database without the function yet reads in Indonesian', async () => {
    const missing = { code: 'PGRST202', message: 'Could not find the function public.create_invitation_with_access(p_can_correct, p_input_only, p_label, p_org_id, p_role) in the schema cache' }
    await expect(fakeRpc(missing).repo.createInvitation('org-1', 'staff', null, { inputOnly: true, canCorrect: true })).rejects.toThrow(REDATE_NOT_DEPLOYED_MESSAGE)
  })
})
