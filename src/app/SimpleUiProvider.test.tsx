// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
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
