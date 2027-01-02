// @vitest-environment jsdom
/**
 * SPEC 7.38: a read that fails on a screen under the first one says so in plain words, with "Coba lagi" and a way back,
 * never the raw error. Invented names.
 */
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { SimpleUiContext } from '../../components/ui/simpleUi'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import { LeaseDetailPage } from '../leases/LeaseDetailPage'
import { SimpleWaitlistPage } from '../rencana/SimpleWaitlistPage'
import { IntakePage } from './IntakePage'

const ORG = 'org-1'
const FAILED = 'Data belum bisa dimuat. Periksa sinyal, lalu tekan Coba lagi.'
let repo: OrgRepo
const signal = { lost: true }
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: null } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'staff',
    inputOnly: true,
    canCorrect: true,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'P1',
    propertyFilterIds: ['P1'],
    financePropertyIds: ['P1'],
  }),
}))

beforeEach(() => {
  signal.lost = true
  const real = bindOrg(new LocalRepo(emptyLocalDb(), { persist: false }), ORG)
  repo = {
    ...real,
    list: (async (...args: Parameters<OrgRepo['list']>) => {
      if (signal.lost) throw new Error('Failed to fetch: read timed out')
      return real.list(...args)
    }) as OrgRepo['list'],
  }
})
afterEach(cleanup)

function open(path: string, page: ReactNode) {
  const router = createMemoryRouter(
    [
      { path: '/catat', element: page },
      { path: '/sewa/:id', element: page },
      { path: '/daftar-tunggu', element: page },
    ],
    { initialEntries: ['/catat', path], initialIndex: 1 },
  )
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <SimpleUiContext.Provider value={{ simple: true, showSaved: () => {} }}>
          <RouterProvider router={router} />
        </SimpleUiContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return router
}

describe('a failed read on a "Hanya input" screen', () => {
  it.each([
    ['a stay', '/sewa/L1', <LeaseDetailPage key="p" />],
    ['a list of stays', '/catat?layar=bayar', <IntakePage key="p" />],
    ['the waitlist', '/daftar-tunggu', <SimpleWaitlistPage key="p" />],
  ])('%s: plain words, "Coba lagi" and "Kembali"', async (_name, path, page) => {
    open(path, page)
    await waitFor(() => expect(screen.getByText(FAILED)).toBeTruthy())
    expect(document.body.textContent).not.toMatch(/Failed to fetch|Terjadi kesalahan/)
    if (path !== '/daftar-tunggu') expect(screen.getByRole('button', { name: 'Kembali' })).toBeTruthy()
    signal.lost = false
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull())
  })

  it('"Kembali" on a stay goes to the first screen', async () => {
    const router = open('/sewa/L1', <LeaseDetailPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Kembali' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/catat'))
  })
})
