// @vitest-environment jsdom
/** SPEC 7.38: grey buttons always come with words, and a way to try again. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SLOW_LOAD_MS, SimpleHome } from './SimpleHome'

const none = () => {}
const show = (props: { ready: boolean; failed?: boolean; onRetry?: () => void; canCorrect?: boolean; onMoney?: () => void }) =>
  render(
    <MemoryRouter>
      <SimpleHome canCorrect waiting={null} onCheckIn={none} onCheckOut={none} onCorrect={none} onMoney={none} onWaitlist={none} onExpense={none} {...props} />
    </MemoryRouter>,
  )
const note = () => screen.queryByTestId('home-loading')?.textContent ?? null

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the first screen while the data is not there', () => {
  it('says it is loading, and after a while offers "Coba lagi"', () => {
    const onRetry = vi.fn()
    show({ ready: false, onRetry })
    expect(note()).toBe('Memuat data…')
    act(() => void vi.advanceTimersByTime(SLOW_LOAD_MS + 10))
    expect(note()).toMatch(/Sinyal lambat/)
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('says that reading failed, at once; nothing once the data is there', () => {
    show({ ready: false, failed: true })
    expect(note()).toMatch(/Data belum bisa dimuat/)
    expect(screen.getByRole('button', { name: 'Coba lagi' })).toBeTruthy()
    cleanup()
    show({ ready: true })
    expect(note()).toBeNull()
  })
})

describe('the buttons of the first screen', () => {
  const names = () => screen.getAllByRole('button').map((b) => b.textContent?.trim())

  it('six, in this order; without the correction flag "Ubah check-in" is not there', () => {
    const onMoney = vi.fn()
    show({ ready: true, onMoney })
    expect(names()).toEqual(['Check-in baru', 'Check-out', 'Ubah check-in', 'Pembayaran & biaya', 'Daftar tunggu', 'Catat pengeluaran'])
    fireEvent.click(screen.getByRole('button', { name: 'Pembayaran & biaya' }))
    expect(onMoney).toHaveBeenCalledTimes(1)
    cleanup()
    show({ ready: true, canCorrect: false })
    expect(names()).toEqual(['Check-in baru', 'Check-out', 'Pembayaran & biaya', 'Daftar tunggu', 'Catat pengeluaran'])
  })
})
