// @vitest-environment jsdom
/**
 * SPEC 7.38: the list of stays appears where "Check-out" or "Ubah check-in" was just tapped, so the second tap of a
 * double tap would open a stay nobody chose. Invented names.
 */
import { act, cleanup, render, screen } from '@testing-library/react'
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
})
