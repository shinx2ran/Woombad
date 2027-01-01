// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createBrowserRouter, MemoryRouter, RouterProvider } from 'react-router'
import { BackStepGuard } from './BackStepGuard'
import { useSimpleUi } from '../components/ui/simpleUi'
import { SimpleUiProvider } from './SimpleUiProvider'

// SPEC 7.38: the one "Tersimpan" screen of a "Hanya input" member
function Save() {
  const { showSaved } = useSimpleUi()
  return <button onClick={() => showSaved('Pengeluaran sudah tersimpan.')}>Simpan</button>
}

const show = (props: { simple: boolean; unsent?: number }) =>
  render(
    <MemoryRouter>
      <SimpleUiProvider {...props}>
        <Save />
      </SimpleUiProvider>
    </MemoryRouter>,
  )

afterEach(cleanup)

describe('SimpleUiProvider', () => {
  it('names what was saved and closes with "Kembali ke awal"', () => {
    show({ simple: true })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))
    expect(screen.getByTestId('saved-message').textContent).toBe('Pengeluaran sudah tersimpan.')
    expect(screen.queryByText(/Belum terkirim/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Kembali ke awal' }))
    expect(screen.queryByTestId('saved-screen')).toBeNull()
  })

  // "Kembali ke awal" lies over the bottom tabs: the second tap of a double tap must not open "Sewa"
  it('for a moment after "Kembali ke awal" nothing under it takes a tap', () => {
    show({ simple: true })
    // one left over from a test before goes first
    document.querySelector('[data-tap-shield]')?.remove()
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))
    expect(document.querySelector('[data-tap-shield]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Kembali ke awal' }))
    expect(document.querySelector('[data-tap-shield]')).not.toBeNull()
  })

  it('says when a record still waits for signal', () => {
    show({ simple: true, unsent: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))
    expect(screen.getByText('Belum terkirim. Akan terkirim sendiri saat ada sinyal.')).toBeTruthy()
  })

  it('does nothing for everybody else', () => {
    show({ simple: false })
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))
    expect(screen.queryByTestId('saved-screen')).toBeNull()
  })
})

// the browser's own history: Back is undone by the router a moment later, and only then may the address be replaced
describe('SimpleUiProvider and the phone’s Back on "Tersimpan"', () => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const before = env.IS_REACT_ACT_ENVIRONMENT
  // React runs its effects as they come, as on the phone, not at the end of an act() scope
  beforeEach(() => void (env.IS_REACT_ACT_ENVIRONMENT = false))
  afterEach(() => {
    env.IS_REACT_ACT_ENVIRONMENT = before
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })
  const moment = () => new Promise((r) => setTimeout(r, 150))

  it('lands on the first screen with its address, so the next Back is not a dead one', async () => {
    window.history.replaceState(null, '', '/sebelumnya')
    const router = createBrowserRouter([
      {
        path: '*',
        element: (
          <SimpleUiProvider simple>
            <BackStepGuard />
            <Save />
          </SimpleUiProvider>
        ),
      },
    ])
    render(<RouterProvider router={router} />)
    await moment()
    await router.navigate('/sewa/L1')
    await moment()
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))
    await moment()
    // a slow phone: the router's undoing of the Back arrives after React has run its effects
    const go = window.history.go.bind(window.history)
    const slow = vi.spyOn(window.history, 'go').mockImplementation((delta) => void window.setTimeout(() => go(delta), 40))
    window.history.back()
    await moment()
    slow.mockRestore()
    expect(screen.queryByTestId('saved-screen')).toBeNull()
    expect(window.location.pathname).toBe('/catat')
    expect(router.state.location.pathname).toBe('/catat')
    // and one more Back goes somewhere: the page before
    window.history.back()
    await moment()
    expect(router.state.location.pathname).toBe('/sebelumnya')
    router.dispose()
  })
})
