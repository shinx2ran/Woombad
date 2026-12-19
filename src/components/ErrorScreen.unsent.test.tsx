// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const signOutThisDevice = vi.fn(async () => {})
vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/supabase')>()),
  isSupabaseConfigured: true,
  signOutThisDevice: () => signOutThisDevice(),
}))
const queue = { unsent: 0 }
vi.mock('../hooks/useOfflineQueue', () => ({
  useUnsentCount: (enabled: boolean) => (enabled ? queue.unsent : 0),
  countUnsent: async () => queue.unsent,
}))

import { ErrorScreen } from './ErrorBoundary'

describe('ErrorScreen: Keluar with records not yet sent', () => {
  beforeEach(() => {
    queue.unsent = 0
    signOutThisDevice.mockClear()
    vi.stubGlobal('location', { ...window.location, reload: vi.fn(), assign: vi.fn() })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('asks first, and signs out only on "Keluar dan hapus"', async () => {
    queue.unsent = 2
    render(<ErrorScreen error={new Error('Organisasi tidak ditemukan.')} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Ada 2 catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini.')
    expect(signOutThisDevice).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Batal' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(signOutThisDevice).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keluar dan hapus' }))
    await waitFor(() => expect(signOutThisDevice).toHaveBeenCalledTimes(1))
  })

  it('signs out at once when nothing is unsent', async () => {
    render(<ErrorScreen error={new Error('Organisasi tidak ditemukan.')} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    await waitFor(() => expect(signOutThisDevice).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
