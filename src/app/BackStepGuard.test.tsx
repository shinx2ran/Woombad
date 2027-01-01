// @vitest-environment jsdom
/**
 * SPEC 7.38, the phone's back button on a "Hanya input" screen: one press closes one step (a sheet, its question)
 * and stays on the page; typed values are not thrown away without a question.
 */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useNavigate } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { Modal } from '../components/ui/Modal'
import { SimpleUiContext } from '../components/ui/simpleUi'
import { passNextBack, useLeaveGuard } from '../components/ui/backSteps'
import { BackStepGuard } from './BackStepGuard'

function Page() {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  return (
    <>
      <h1>Halaman catat</h1>
      <button type="button" onClick={() => setOpen(true)}>
        Buka
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Formulir">
        <input aria-label="Nama" />
        <button
          type="button"
          onClick={() => {
            passNextBack()
            void navigate(-1)
          }}
        >
          Ke daftar
        </button>
      </Modal>
    </>
  )
}

function setup() {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <SimpleUiContext.Provider value={{ simple: true, showSaved: () => {} }}>
            <BackStepGuard />
            <Page />
          </SimpleUiContext.Provider>
        ),
      },
    ],
    { initialEntries: ['/sebelumnya', '/catat'], initialIndex: 1 },
  )
  render(<RouterProvider router={router} />)
  return router
}
const path = (router: ReturnType<typeof setup>) => router.state.location.pathname
const back = async (router: ReturnType<typeof setup>) => {
  await act(async () => {
    await router.navigate(-1)
  })
  await act(() => new Promise((r) => setTimeout(r, 10)))
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '')
})

describe('BackStepGuard', () => {
  it('Back closes the open sheet and stays on the page; the next Back leaves', async () => {
    const router = setup()
    press('Buka')
    await back(router)
    expect(screen.queryByText('Formulir')).toBeNull()
    expect(path(router)).toBe('/catat')
    await back(router)
    expect(path(router)).toBe('/sebelumnya')
  })

  it('with something typed, Back asks; Back again is "Tetap mengisi"', async () => {
    const router = setup()
    press('Buka')
    fireEvent.change(screen.getByLabelText('Nama'), { target: { value: 'Tamu Contoh' } })
    await back(router)
    expect(screen.getByText('Buang isian?')).toBeTruthy()
    await back(router)
    expect(screen.queryByText('Buang isian?')).toBeNull()
    expect((screen.getByLabelText('Nama') as HTMLInputElement).value).toBe('Tamu Contoh')
    expect(path(router)).toBe('/catat')
  })

  it('the app’s own step back (to the list after a save) is let through', async () => {
    const router = setup()
    press('Buka')
    press('Ke daftar')
    await act(() => new Promise((r) => setTimeout(r, 10)))
    expect(path(router)).toBe('/sebelumnya')
  })

  it('opened as the first page of the app, a sheet gets an entry to go back to, so Back does not close the app', async () => {
    window.history.replaceState({ idx: 0 }, '')
    const router = setup()
    press('Buka')
    await act(() => new Promise((r) => setTimeout(r, 10)))
    expect(router.state.historyAction).toBe('PUSH')
    expect(path(router)).toBe('/catat')
    expect(router.state.location.state).toMatchObject({ backStep: true })
    expect(screen.getByText('Formulir')).toBeTruthy()
  })
})

// a tab tapped by mistake must not throw a filled-in form away
describe('BackStepGuard and a form that asks before the page is left', () => {
  function Form() {
    const [question, setQuestion] = useState<{ proceed: () => void; stay: () => void } | null>(null)
    const navigate = useNavigate()
    useLeaveGuard(true, (proceed, stay) => setQuestion({ proceed, stay }))
    return (
      <>
        <button type="button" onClick={() => void navigate('/sewa')}>
          Tab Sewa
        </button>
        {question && (
          <>
            <button
              type="button"
              onClick={() => {
                question.stay()
                setQuestion(null)
              }}
            >
              Tetap mengisi
            </button>
            <button type="button" onClick={question.proceed}>
              Buang isian
            </button>
          </>
        )}
      </>
    )
  }

  const open = () => {
    const router = createMemoryRouter(
      [
        {
          path: '*',
          element: (
            <>
              <BackStepGuard />
              <Form />
            </>
          ),
        },
      ],
      { initialEntries: ['/daftar-tunggu'] },
    )
    render(<RouterProvider router={router} />)
    return router
  }
  const moment = () => act(() => new Promise((r) => setTimeout(r, 10)))

  it('holds the tab until the question is answered: stay keeps the page, discard goes there', async () => {
    const router = open()
    press('Tab Sewa')
    await moment()
    expect(path(router)).toBe('/daftar-tunggu')
    press('Tetap mengisi')
    await moment()
    expect(path(router)).toBe('/daftar-tunggu')
    press('Tab Sewa')
    await moment()
    press('Buang isian')
    await moment()
    expect(path(router)).toBe('/sewa')
  })
})
