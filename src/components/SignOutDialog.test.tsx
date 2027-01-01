// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const queue = { unsent: 0, counted: vi.fn() }
vi.mock('../hooks/useOfflineQueue', () => ({
  useUnsentCount: (enabled: boolean) => (enabled ? queue.unsent : 0),
  countUnsent: async () => {
    queue.counted()
    return queue.unsent
  },
}))

import { SimpleUiContext } from './ui/simpleUi'
import { SignOutDialog } from './SignOutDialog'
import { unsentSignOutMessage } from '../lib/offline/signOutMessage'
import { useConfirmSignOut } from '../hooks/useConfirmSignOut'

const signOut = vi.fn(async () => undefined)

function Keluar({ enabled = true }: { enabled?: boolean }) {
  const ask = useConfirmSignOut(enabled, signOut)
  return (
    <div>
      <button onClick={() => void ask.request()}>Keluar</button>
      {ask.dialog}
    </div>
  )
}

beforeEach(() => {
  queue.unsent = 0
  queue.counted.mockClear()
  signOut.mockClear()
})
afterEach(cleanup)

describe('SignOutDialog', () => {
  it('without unsent records it is the plain question', () => {
    render(<SignOutDialog open unsent={0} onClose={() => undefined} onConfirm={() => undefined} />)
    expect(screen.getByText('Anda perlu masuk lagi untuk membuka aplikasi.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Keluar' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Batal' })).toBeTruthy()
  })

  it('with unsent records it names how many and what signing out does', () => {
    render(<SignOutDialog open unsent={3} onClose={() => undefined} onConfirm={() => undefined} />)
    expect(screen.getByText('Ada 3 catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini.')).toBeTruthy()
    expect(unsentSignOutMessage(3)).toBe('Ada 3 catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini.')
    expect(screen.getByRole('button', { name: 'Keluar dan hapus' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Batal' })).toBeTruthy()
  })
})

describe('SignOutDialog for a "Hanya input" member (SPEC 7.38)', () => {
  const show = (unsent: number, onConfirm = vi.fn(), onClose = vi.fn()) => {
    render(
      <SimpleUiContext.Provider value={{ simple: true, showSaved: () => {} }}>
        <SignOutDialog open unsent={unsent} onClose={onClose} onConfirm={onConfirm} />
      </SimpleUiContext.Provider>,
    )
    return { onConfirm, onClose, buttons: [...document.querySelectorAll<HTMLButtonElement>('.modal-footer button')] }
  }

  it('the big button at the bottom keeps her signed in', () => {
    const { buttons } = show(0)
    expect(buttons.map((b) => b.textContent)).toEqual(['Keluar', 'Jangan keluar'])
  })

  it('with unsent records there is no button that deletes them', () => {
    const { buttons, onConfirm, onClose } = show(2)
    expect(buttons.map((b) => b.textContent)).toEqual(['Jangan keluar'])
    expect(screen.getByRole('dialog').textContent).toContain('Ada 2 catatan yang belum terkirim')
    expect(screen.getByRole('dialog').textContent).toContain('tunjukkan HP ini ke pemilik')
    fireEvent.click(buttons[0])
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })
})

describe('a "Keluar" button with the sign-out question', () => {
  it('signs out at once when nothing is unsent', async () => {
    render(<Keluar />)
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks first when records are unsent: Batal signs nothing out, "Keluar dan hapus" does', async () => {
    queue.unsent = 2
    render(<Keluar />)
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Ada 2 catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini.')
    expect(signOut).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Batal' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(signOut).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keluar dan hapus' }))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
  })

  it('Mode Demo (not enabled) never looks at the queue', async () => {
    queue.unsent = 9
    render(<Keluar enabled={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keluar' }))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
    expect(queue.counted).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
