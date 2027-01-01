// @vitest-environment jsdom
/**
 * SPEC 7.38, what every sheet of a "Hanya input" member does: a tap just after it changed does nothing, typed values
 * are not thrown away without a question, the failure of a save stays beside "Simpan", the sheet scrolls as one with
 * the keyboard up, and the safe answer of a dangerous question is the big one.
 */
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Button } from './Button'
import { CancelButton } from './CancelButton'
import { ConfirmBody, ConfirmFooter } from './ConfirmSave'
import { ConfirmDialog, Modal } from './Modal'
import { SimpleUiContext } from './simpleUi'
import { SETTLE_MS } from './useSettled'

const simple = (ui: ReactNode) => <SimpleUiContext.Provider value={{ simple: true, showSaved: () => {} }}>{ui}</SimpleUiContext.Provider>
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const settle = () => act(() => void vi.advanceTimersByTime(SETTLE_MS + 10))

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('a sheet of a "Hanya input" member', () => {
  it('the body takes no tap until the sheet has settled, like the buttons under it', () => {
    render(
      simple(
        <Modal open onClose={() => {}} title="Judul" footer={<Button>Simpan</Button>}>
          <button type="button">Hari ini</button>
        </Modal>,
      ),
    )
    expect(screen.getByRole('button', { name: 'Hari ini' }).closest('[data-settling]')).not.toBeNull()
    expect(button('Simpan').closest('[inert]')).not.toBeNull()
    settle()
    expect(screen.getByRole('button', { name: 'Hari ini' }).closest('[data-settling]')).toBeNull()
  })

  it('"Kembali" with nothing typed closes at once; with something typed it asks first, and "Tetap mengisi" keeps it', () => {
    const onClose = vi.fn()
    render(
      simple(
        <Modal open onClose={onClose} title="Judul">
          <input aria-label="Nama" />
        </Modal>,
      ),
    )
    settle()
    fireEvent.click(button('Kembali'))
    expect(onClose).toHaveBeenCalledTimes(1)
    onClose.mockClear()

    fireEvent.change(screen.getByLabelText('Nama'), { target: { value: 'Tamu Contoh' } })
    fireEvent.click(button('Kembali'))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText('Buang isian?')).toBeTruthy()
    settle()
    // the safe answer is the last button: the big one at the bottom
    const answers = [button('Buang isian'), button('Tetap mengisi')]
    expect(answers[0].compareDocumentPosition(answers[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(answers[1])
    expect(screen.queryByText('Buang isian?')).toBeNull()
    expect((screen.getByLabelText('Nama') as HTMLInputElement).value).toBe('Tamu Contoh')
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getAllByRole('button', { name: 'Kembali' })[0])
    settle()
    fireEvent.click(button('Buang isian'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('"Kembali" under the sentence before a save goes back to the form without a question', () => {
    const onClose = vi.fn()
    const sheet = (confirming: boolean) =>
      simple(
        <Modal open onClose={onClose} title={confirming ? 'Sudah benar?' : 'Judul'}>
          {confirming ? <ConfirmBody sentence="Kalimat." /> : <input aria-label="Nama" />}
        </Modal>,
      )
    const { rerender } = render(sheet(false))
    fireEvent.change(screen.getByLabelText('Nama'), { target: { value: 'a' } })
    rerender(sheet(true))
    fireEvent.click(button('Kembali'))
    expect(screen.queryByText('Buang isian?')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('what could not be saved stands beside the buttons, outside the scrolling body', () => {
    render(
      simple(
        <Modal open onClose={() => {}} title="Judul" alert="Belum tersimpan: tidak ada sinyal." footer={<Button>Simpan</Button>}>
          isi
        </Modal>,
      ),
    )
    const box = screen.getByRole('alert')
    expect(box.textContent).toBe('Belum tersimpan: tidak ada sinyal.')
    expect(box.nextElementSibling?.classList.contains('modal-footer')).toBe(true)
  })

  it('a footer "Batal" is not drawn (the way out is "Kembali"); everyone else keeps it', () => {
    const footer = <CancelButton onClick={() => {}}>Batal</CancelButton>
    const { unmount } = render(
      simple(
        <Modal open onClose={() => {}} title="Judul" footer={footer}>
          isi
        </Modal>,
      ),
    )
    expect(screen.queryByRole('button', { name: 'Batal' })).toBeNull()
    unmount()
    render(
      <Modal open onClose={() => {}} title="Judul" footer={footer}>
        isi
      </Modal>,
    )
    expect(button('Batal')).toBeTruthy()
  })

  it('a dangerous question ends on the safe answer; for everyone else the order is as before', () => {
    const ask = <ConfirmDialog open title="Hapus?" message="pesan" confirmLabel="Hapus" onClose={() => {}} onConfirm={() => {}} />
    const order = () => [...document.querySelectorAll('.modal-footer button')].map((b) => b.textContent)
    const { unmount } = render(simple(ask))
    expect(order()).toEqual(['Hapus', 'Batal'])
    unmount()
    render(ask)
    expect(order()).toEqual(['Batal', 'Hapus'])
  })

  it('"Simpan" under the sentence looks ready at once and only ignores the tap for a moment', () => {
    const onSave = vi.fn()
    render(simple(<ConfirmFooter onEdit={() => {}} onSave={onSave} saving={false} />))
    // not greyed out: a grey button reads as "something is still missing"
    expect(button('Simpan').disabled).toBe(false)
    expect(button('Simpan').getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button('Simpan'))
    expect(onSave).not.toHaveBeenCalled()
    settle()
    expect(button('Simpan').getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(button('Simpan'))
    fireEvent.click(button('Simpan'))
    expect(onSave).toHaveBeenCalledTimes(1)
  })
})

describe('the sheet with the keyboard up', () => {
  function viewport(height: number) {
    const vv = new EventTarget() as EventTarget & { height: number; offsetTop: number; scale: number }
    Object.assign(vv, { height, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', vv)
    return () => vi.unstubAllGlobals()
  }
  const overlay = () => screen.getByRole('dialog')

  it('scrolls as one below 600px for a "Hanya input" member (the fixed rows left 33-58px for the fields), at 320px for others', () => {
    const restore = viewport(420)
    const ui = (
      <Modal open onClose={() => {}} title="Judul">
        isi
      </Modal>
    )
    const { unmount } = render(simple(ui))
    expect(overlay().hasAttribute('data-compact')).toBe(true)
    unmount()
    render(ui)
    expect(overlay().hasAttribute('data-compact')).toBe(false)
    restore()
  })
})

describe('a warning that appears while a field is being typed in', () => {
  // jsdom lays nothing out: the sheet body is 500px, 140px less once the message stands, the field near its foot
  const rect = (top: number, bottom: number) => ({ top, bottom }) as DOMRect

  it('takes its room from the fields, so the focused one is scrolled back into view; not again while it stays', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('modal-alert') ? 140 : 0
    })
    const sheet = (alert?: string) =>
      simple(
        <Modal open onClose={() => {}} title="Judul" alert={alert}>
          <input aria-label="Jumlah" />
        </Modal>,
      )
    const view = render(sheet())
    const field = screen.getByLabelText('Jumlah')
    const body = field.parentElement as HTMLElement
    body.style.overflowY = 'auto'
    body.getBoundingClientRect = () => rect(0, screen.queryByRole('alert') ? 360 : 500)
    field.getBoundingClientRect = () => rect(420 - body.scrollTop, 460 - body.scrollTop)
    field.focus()

    view.rerender(sheet('Belum bisa diselesaikan.'))
    expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(360)

    // she scrolls up to read something else: the same message, drawn again, does not pull the sheet back
    body.scrollTop = 0
    view.rerender(sheet('Belum bisa diselesaikan. Periksa jumlahnya.'))
    expect(body.scrollTop).toBe(0)
    height.mockRestore()
  })
})

describe('after a sheet of a "Hanya input" member closes', () => {
  const shield = () => document.querySelector('[data-tap-shield]')
  // the sheets of the tests above were closed under a clock that never ran on
  beforeEach(() => document.querySelectorAll('[data-tap-shield]').forEach((node) => node.remove()))
  const sheet = (open: boolean) => (
    <Modal open={open} onClose={() => {}} title="Judul">
      <p>Isi</p>
    </Modal>
  )

  // the second tap of a double tap on "Simpan" or "Tetap mengisi" would land on the tab underneath
  it('the page takes no tap for a moment, whether the sheet was closed or taken away', async () => {
    const closed = render(simple(sheet(true)))
    expect(shield()).toBeNull()
    closed.rerender(simple(sheet(false)))
    await act(async () => {})
    expect(shield()).not.toBeNull()
    settle()
    expect(shield()).toBeNull()

    const gone = render(simple(sheet(true)))
    gone.unmount()
    await act(async () => {})
    expect(shield()).not.toBeNull()
    settle()
    expect(shield()).toBeNull()
  })

  it('nothing of the sort for everyone else', async () => {
    const view = render(sheet(true))
    view.rerender(sheet(false))
    await act(async () => {})
    expect(shield()).toBeNull()
  })
})
