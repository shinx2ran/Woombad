// @vitest-environment jsdom
/**
 * SPEC 7.38: the kos picker sits beside "Keluar akun" and its choice survives a restart. With one kos picked, the
 * screens of a "Hanya input" member say which one, and offer all kos: "no empty room" must not turn a guest away.
 * Invented names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { useSyncExternalStore } from 'react'
import { SimpleUiProvider } from '../../app/SimpleUiProvider'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import { saveDraft } from '../../lib/formDraft'
import { sheetNoteKey } from '../quick/checkinRecovery'
import { SimpleRoomPicker } from '../rencana/SimpleRoomPicker'
import { IntakePage } from './IntakePage'

const ORG = 'org-1'
let repo: OrgRepo
const kos = { selected: 'P1', listeners: new Set<() => void>() }
const setSelected = (id: string) => {
  kos.selected = id
  kos.listeners.forEach((l) => l())
}
const properties = [
  { id: 'P1', org_id: ORG, name: 'Kos Anggrek' },
  { id: 'P2', org_id: ORG, name: 'Kos Melati' },
]

vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: null } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => {
    const selected = useSyncExternalStore(
      (l) => (kos.listeners.add(l), () => void kos.listeners.delete(l)),
      () => kos.selected,
    )
    return {
      repo,
      org: { id: ORG, name: 'Kos' },
      role: 'staff',
      inputOnly: true,
      canCorrect: true,
      isLocalMode: true,
      properties,
      selectedPropertyId: selected,
      setSelectedPropertyId: setSelected,
      propertyFilterIds: selected === 'all' ? ['P1', 'P2'] : [selected],
      financePropertyIds: [],
    }
  },
}))

beforeEach(async () => {
  localStorage.clear()
  kos.selected = 'P1'
  repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  for (const p of properties) await repo.insert('properties', { ...p, address: null, notes: null, payment_info: null } as never)
  const room = { floor: null, price_daily: 100_000, price_weekly: null, price_monthly: null, notes: null }
  // the only room of the picked kos is under repair
  await repo.insert('rooms', { ...room, id: 'R1', property_id: 'P1', name: 'A1', status: 'maintenance' } as never)
  await repo.insert('rooms', { ...room, id: 'R2', property_id: 'P2', name: 'B3', status: 'active' } as never)
})
afterEach(cleanup)

const app = (entry = '/catat') =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <ToastProvider>
          <SimpleUiProvider simple>
            <IntakePage />
          </SimpleUiProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
const ready = () => waitFor(() => expect((screen.getByRole('button', { name: 'Check-in baru' }) as HTMLButtonElement).disabled).toBe(false))

describe('one kos picked', () => {
  it('"Check-in baru" names it when it has no empty room, and shows all kos on one tap', async () => {
    app()
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Check-in baru' }))
    expect(screen.getByText('Tidak ada kamar kosong di Kos Anggrek.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Lihat semua kos' }))
    expect(await screen.findByRole('button', { name: /B3/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Lihat semua kos' })).toBeNull()
  })

  it.each(['keluar', 'bayar', 'ubah'])('the list "%s" says which kos it shows', async (layar) => {
    app(`/catat?layar=${layar}`)
    expect(await screen.findByText('Hanya Kos Anggrek yang ditampilkan.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Lihat semua kos' }))
    await waitFor(() => expect(screen.queryByText('Hanya Kos Anggrek yang ditampilkan.')).toBeNull())
  })

  // a note about money must not be thrown away because the picker stood on the other kos
  it('a sheet left unsaved in a room of the other kos is still said, and its note is kept', async () => {
    await repo.insert('tenants', { id: 'T1', property_id: 'P2', full_name: 'Tamu Contoh', phone: null } as never)
    await repo.insert('leases', { id: 'L1', property_id: 'P2', room_id: 'R2', tenant_id: 'T1', period_type: 'daily', price_per_period: 100_000, deposit_amount: 50_000, start_date: '2026-10-17', end_date: '2027-12-31', status: 'active', checkout_date: null, notes: null } as never)
    saveDraft(sheetNoteKey(ORG, 'L1'), { kind: 'jaminan', bills: [], payments: [] })
    app()
    await ready()
    expect((await screen.findByTestId('checkin-notice')).textContent).toContain('Terima uang jaminan kamar B3 · Kos Melati')
    expect(Object.keys(localStorage).filter((k) => k.includes('lembar'))).toHaveLength(1)
  })

  it('the waitlist\'s room picker names the kos it searches', async () => {
    const entry = { id: 'W1', name: 'Tamu Antre', property_id: null, wanted_from: null, period_type: 'daily', quantity: 2 } as never
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SimpleRoomPicker entry={entry} onBack={() => {}} onEdit={() => {}} onPick={() => {}} />
      </QueryClientProvider>,
    )
    expect(screen.getByText('Hanya kamar Kos Anggrek yang dicari.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Lihat semua kos' }))
    expect(await screen.findByRole('button', { name: /Pilih kamar B3/ })).toBeTruthy()
  })

  it('all kos shown: nothing about it', async () => {
    kos.selected = 'all'
    app('/catat?layar=keluar')
    await screen.findByTestId('simple-list-keluar')
    expect(screen.queryByRole('button', { name: 'Lihat semua kos' })).toBeNull()
  })
})
