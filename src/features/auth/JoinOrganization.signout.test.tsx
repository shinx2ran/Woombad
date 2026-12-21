// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const signOut = vi.fn(async () => undefined)
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ auth: { signOut }, session: { user: { id: 'u1', email: 'istri@contoh.id' } }, loading: false }) }))
vi.mock('../../lib/supabase', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/supabase')>()), isSupabaseConfigured: true }))
const queue = { unsent: 0 }
vi.mock('../../hooks/useOfflineQueue', () => ({ useUnsentCount: (enabled: boolean) => (enabled ? queue.unsent : 0), countUnsent: async () => queue.unsent }))

import { JoinOrganization } from './JoinOrganization'

afterEach(() => {
  cleanup()
  signOut.mockClear()
  queue.unsent = 0
})

describe('JoinOrganization: Keluar', () => {
  it('signs out at once when nothing is unsent', async () => {
    render(<JoinOrganization onJoined={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: /Keluar/ }))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
  })

  it('asks first when records made offline are unsent', async () => {
    queue.unsent = 2
    render(<JoinOrganization onJoined={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: /Keluar/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Ada 2 catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini.')
    expect(signOut).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keluar dan hapus' }))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
  })
})
