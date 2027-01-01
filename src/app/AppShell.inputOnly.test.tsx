// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'

const ctx = { inputOnly: true }
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ auth: { signOut: vi.fn() }, session: { user: { id: 'u1', email: 'a@b.c' } } }) }))
vi.mock('../hooks/useOrg', () => ({ useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, role: 'staff', inputOnly: ctx.inputOnly, isLocalMode: false }) }))
vi.mock('../hooks/useOfflineQueue', () => ({ useUnsentCount: () => 0 }))
vi.mock('./PropertySwitcher', () => ({ PropertySwitcher: () => null }))
vi.mock('./BackupReminderBanner', () => ({ BackupReminderBanner: () => null }))
vi.mock('./OfflineBanner', () => ({ OfflineBanner: () => null }))
vi.mock('./appUpdate', () => ({ appUpdater: { applyIfIdle: () => undefined } }))
vi.mock('./pageTransitions', () => ({ reportRenderedLocation: () => undefined }))

import { AppShell } from './AppShell'

/** every navigation link on the page: sidebar, top bar and bottom tabs */
function linked(): string[] {
  const router = createMemoryRouter([{ element: <AppShell />, children: [{ path: '/sewa', element: <p>Sewa</p> }] }], { initialEntries: ['/sewa'] })
  render(<RouterProvider router={router} />)
  return [...new Set(screen.getAllByRole('link').map((a) => a.getAttribute('href') ?? ''))].sort()
}

afterEach(() => {
  cleanup()
  ctx.inputOnly = true
})

describe('AppShell: "Hanya input"', () => {
  it('shows only Catat, Sewa, Daftar tunggu and Pengaturan', () => {
    expect(linked()).toEqual(['/catat', '/daftar-tunggu', '/pengaturan', '/sewa'])
    expect(document.querySelector('[data-input-only="true"]')).toBeTruthy()
  })

  it('keeps the staff menu for a normal staff member', () => {
    ctx.inputOnly = false
    expect(linked()).toEqual(['/catat', '/dashboard', '/kos', '/pengaturan', '/pengeluaran', '/penyewa', '/sewa'])
  })
})
