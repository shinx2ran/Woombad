// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'

const queue = { unsent: 0 }
vi.mock('../../hooks/useOfflineQueue', () => ({
  useUnsentCount: (enabled: boolean) => (enabled ? queue.unsent : 0),
  countUnsent: async () => queue.unsent,
}))

import { SimpleUiContext } from '../../components/ui/simpleUi'
import { AboutCard } from './AboutCard'

const onSignOut = vi.fn(async () => undefined)
const view = (repoMode: 'supabase' | 'local') =>
  render(
    <MemoryRouter>
      <AboutCard onSignOut={onSignOut} email="a@b.c" repoMode={repoMode} />
    </MemoryRouter>,
  )

beforeEach(() => {
  queue.unsent = 0
  onSignOut.mockClear()
})
afterEach(cleanup)

describe('AboutCard: Keluar', () => {
  it('signs out as before when nothing is unsent', async () => {
    view('supabase')
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    await waitFor(() => expect(onSignOut).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks first when records are unsent', async () => {
    queue.unsent = 4
    view('supabase')
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Ada 4 catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini.')
    fireEvent.click(screen.getByRole('button', { name: 'Batal' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(onSignOut).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keluar dan hapus' }))
    await waitFor(() => expect(onSignOut).toHaveBeenCalledTimes(1))
  })

  it('Mode Demo never asks', async () => {
    queue.unsent = 4
    view('local')
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    await waitFor(() => expect(onSignOut).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

// SPEC 7.38: Pengaturan is one of the pages of a "Hanya input" member, who may not get back in by herself
describe('AboutCard for a "Hanya input" member', () => {
  const simple = (repoMode: 'supabase' | 'local') =>
    render(
      <MemoryRouter>
        <SimpleUiContext.Provider value={{ simple: true, showSaved: () => {} }}>
          <AboutCard onSignOut={onSignOut} email="a@b.c" repoMode={repoMode} />
        </SimpleUiContext.Provider>
      </MemoryRouter>,
    )

  it.each(['supabase', 'local'] as const)('"Keluar" asks first also with nothing unsent (%s)', async (repoMode) => {
    simple(repoMode)
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Keluar dari akun?')
    expect(onSignOut).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Jangan keluar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(onSignOut).not.toHaveBeenCalled()
  })

  it('has no way to /reset-sandi, which is not one of her pages; everyone else keeps the link', () => {
    simple('supabase')
    expect(screen.queryByRole('link')).toBeNull()
    cleanup()
    view('supabase')
    expect(screen.getByRole('link', { name: 'Ganti kata sandi' }).getAttribute('href')).toBe('/reset-sandi')
  })
})
