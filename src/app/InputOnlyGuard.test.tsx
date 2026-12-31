// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'

const ctx = { inputOnly: true }
vi.mock('../hooks/useOrg', () => ({ useOrg: () => ({ inputOnly: ctx.inputOnly }) }))

import { InputOnlyGuard } from './InputOnlyGuard'

function mount(path: string) {
  const router = createMemoryRouter(
    [
      {
        element: <InputOnlyGuard />,
        children: [
          { path: '/catat', element: <p>Halaman Catat</p> },
          { path: '/sewa/:id', element: <p>Halaman Sewa</p> },
          { path: '/laporan', element: <p>Halaman Laporan</p> },
          { path: '*', element: <p>Halaman lain</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  )
  render(<RouterProvider router={router} />)
  return router
}

afterEach(() => {
  cleanup()
  ctx.inputOnly = true
})

describe('InputOnlyGuard', () => {
  it.each(['/', '/laporan', '/penyewa', '/tidak-ada'])('sends an input-only member from %s to /catat', async (path) => {
    const router = mount(path)
    expect(await screen.findByText('Halaman Catat')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/catat')
  })

  it('leaves an allowed page alone, and guards a later navigation too', async () => {
    const router = mount('/sewa/1')
    expect(screen.getByText('Halaman Sewa')).toBeTruthy()
    await act(() => router.navigate('/laporan'))
    expect(await screen.findByText('Halaman Catat')).toBeTruthy()
    expect(screen.queryByText('Halaman Laporan')).toBeNull()
  })

  it('does nothing for everyone else', () => {
    ctx.inputOnly = false
    const router = mount('/laporan')
    expect(screen.getByText('Halaman Laporan')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/laporan')
  })
})
