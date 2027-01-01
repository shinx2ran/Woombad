// @vitest-environment jsdom
/**
 * SPEC 7.38: the list of stays appears where "Check-out" or "Ubah check-in" was just tapped, so the second tap of a
 * double tap would open a stay nobody chose. Invented names.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SETTLE_MS } from '../../components/ui/useSettled'
import type { Lease, Room, Tenant } from '../../types/db'
import { SimpleStayList } from './SimpleHome'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('SimpleStayList', () => {
  it('its cards take no tap until the list has settled', () => {
    vi.useFakeTimers()
    const rows = [
      {
        lease: { id: 'L1', start_date: '2026-10-17', end_date: '2026-10-19', status: 'active' } as Lease,
        room: { id: 'R1', name: 'D2' } as Room,
        tenant: { id: 'T1', full_name: 'Tamu Contoh' } as Tenant,
        lastNight: '2026-10-19',
      },
    ]
    render(<SimpleStayList kind="keluar" rows={rows} invoices={[]} onBack={() => {}} onPick={() => {}} />)
    const card = () => screen.getByRole('button', { name: /Kamar D2/ })
    expect(card().closest('[inert]')).not.toBeNull()
    act(() => void vi.advanceTimersByTime(SETTLE_MS + 10))
    expect(card().closest('[inert]')).toBeNull()
  })

  // the next page is fetched on the first tap: on a weak signal seconds pass with the list still there
  it('says which room is being opened, and takes no second tap', () => {
    vi.useFakeTimers()
    const rows = [
      {
        lease: { id: 'L1', start_date: '2026-10-17', end_date: '2026-10-19', status: 'active' } as Lease,
        room: { id: 'R1', name: 'D2' } as Room,
        tenant: { id: 'T1', full_name: 'Tamu Contoh' } as Tenant,
        lastNight: '2026-10-19',
      },
    ]
    const onPick = vi.fn()
    render(<SimpleStayList kind="keluar" rows={rows} invoices={[]} onBack={() => {}} onPick={onPick} />)
    act(() => void vi.advanceTimersByTime(SETTLE_MS + 10))
    expect(screen.queryByRole('status')).toBeNull()
    const card = screen.getByRole('button', { name: /Kamar D2/ })
    fireEvent.click(card)
    expect(onPick).toHaveBeenCalledWith('L1')
    expect(screen.getByRole('status').textContent).toBe('Membuka kamar D2…')
    expect(card.closest('[inert]')).not.toBeNull()
  })
})
