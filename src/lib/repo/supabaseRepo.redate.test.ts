import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { SupabaseRepo } from './supabaseRepo'
import { REDATE_NOT_DEPLOYED_MESSAGE, StaleWriteError, type RedateLeaseInput } from './types'

type RpcError = { message: string; code?: string; details?: string } | null

/** Stand-in for supabase.rpc: records the call, answers with `error`. */
function fakeRpc(error: RpcError) {
  const calls: unknown[][] = []
  const sb = { rpc: (name: string, args: unknown) => (calls.push([name, args]), Promise.resolve({ data: null, error })) }
  return { repo: new SupabaseRepo(sb as unknown as SupabaseClient), calls }
}

const input: RedateLeaseInput = {
  leaseId: 'L1',
  expectedStart: '2026-09-01',
  newStart: '2026-08-18',
  newEnd: '2026-11-17',
  invoices: [{ id: 'SEP', period_start: '2026-08-18', period_end: '2026-09-17', due_date: '2026-08-18' }],
  note: 'Tanggal mulai dikoreksi dari 1 Sep 2026 ke 18 Agt 2026 (23 Okt 2026)',
}

describe('SupabaseRepo.redateLease', () => {
  it('is one redate_lease call with every invoice and the note', async () => {
    const { repo, calls } = fakeRpc(null)
    await expect(repo.redateLease(input)).resolves.toBeUndefined()
    expect(calls).toEqual([
      [
        'redate_lease',
        {
          p_lease_id: 'L1',
          p_expected_start: '2026-09-01',
          p_new_start: '2026-08-18',
          p_new_end: '2026-11-17',
          p_invoices: [{ id: 'SEP', period_start: '2026-08-18', period_end: '2026-09-17', due_date: '2026-08-18' }],
          p_note: input.note,
        },
      ],
    ])
  })

  it('WB002 (changed since the screen read it) is a StaleWriteError; other refusals keep their Indonesian text', async () => {
    await expect(fakeRpc({ code: 'WB002', message: 'Tagihan atau pembayaran sewa ini baru saja diubah dari perangkat lain.' }).repo.redateLease(input)).rejects.toBeInstanceOf(StaleWriteError)
    await expect(fakeRpc({ code: 'P0001', message: 'Hanya pemilik/admin yang dapat mengubah tanggal mulai sewa.' }).repo.redateLease(input)).rejects.toThrow(
      'Hanya pemilik/admin yang dapat mengubah tanggal mulai sewa.',
    )
    await expect(fakeRpc({ code: '42501', message: 'permission denied for function redate_lease' }).repo.redateLease(input)).rejects.toThrow('Anda tidak memiliki izin untuk tindakan ini.')
    await expect(fakeRpc({ message: 'TypeError: Failed to fetch' }).repo.redateLease(input)).rejects.toThrow('Tidak dapat terhubung ke server. Periksa koneksi internet.')
  })

  it('PGRST202 (schema.sql not re-run on the project yet) reads in Indonesian, not as the PostgREST text', async () => {
    const missing = {
      code: 'PGRST202',
      message:
        'Could not find the function public.redate_lease(p_expected_start, p_invoices, p_lease_id, p_new_end, p_new_start, p_note) in the schema cache',
    }
    await expect(fakeRpc(missing).repo.redateLease(input)).rejects.toThrow(REDATE_NOT_DEPLOYED_MESSAGE)
    expect(REDATE_NOT_DEPLOYED_MESSAGE).toBe('Fitur ini belum aktif di server. Minta operator memperbarui database.')
  })
})

describe('SupabaseRepo: corrections by a flagged staff member', () => {
  it('reviseCheckout and setMemberCanCorrect are one RPC each', async () => {
    const { repo, calls } = fakeRpc(null)
    await repo.reviseCheckout('L1', '2026-09-20', '2026-09-18')
    await repo.setMemberCanCorrect('org-1', 'u2', true)
    expect(calls).toEqual([
      ['revise_checkout', { p_lease_id: 'L1', p_expected_checkout: '2026-09-20', p_new_checkout: '2026-09-18' }],
      ['set_member_can_correct', { p_org_id: 'org-1', p_user_id: 'u2', p_can_correct: true }],
    ])
  })

  it('WB002 is a StaleWriteError, WB003 a taken room, a missing function reads in Indonesian', async () => {
    const revise = (error: RpcError) => fakeRpc(error).repo.reviseCheckout('L1', '2026-09-20', '2026-09-25')
    await expect(revise({ code: 'WB002', message: 'Tanggal check-out sewa ini baru saja diubah.' })).rejects.toBeInstanceOf(StaleWriteError)
    await expect(revise({ code: 'WB003', message: 'x' })).rejects.toThrow('Kamar sudah terisi atau dipesan pada tanggal itu.')
    await expect(revise({ code: 'PGRST202', message: 'Could not find the function public.revise_checkout in the schema cache' })).rejects.toThrow(REDATE_NOT_DEPLOYED_MESSAGE)
  })
})
