// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ToastProvider } from '../components/ui'
import { setRepoForTests, type Repo } from '../lib/repo'
import type { MemberRole } from '../types/db'
import { MemoryKvStore, setKvStoreForTests } from '../lib/offline/kvStore'
import { PropertySwitcher } from '../app/PropertySwitcher'

vi.mock('./useAuth', () => ({
  useAuth: () => ({ auth: { signOut: vi.fn() }, session: { user: { id: 'u1', email: 'bibi@contoh.id' } }, loading: false }),
}))

import { OrgProvider, useOrg } from './useOrg'
import { mayChangeTenant } from './kosLimit'
import { useRow, useTable } from './useTable'

// SPEC 7.41 "Staf untuk satu kos": what a member tied to one kos is given by useOrg, useTable and useRow.
const org = { id: 'org-1', name: 'Dua Kos', created_by: 'owner', created_at: '2026-01-01T00:00:00Z' }
const row = (id: string, property_id: string | null) => ({ id, org_id: org.id, property_id })
const TABLES: Record<string, object[]> = {
  properties: [
    { id: 'k1', org_id: org.id, name: 'Kos Melati' },
    { id: 'k2', org_id: org.id, name: 'Kos Anggrek' },
  ],
  rooms: [row('r1', 'k1'), row('r2', 'k2')],
  invoices: [row('i1', 'k1'), row('i2', 'k2')],
  expenses: [row('e1', 'k1'), row('e2', 'k2'), row('e-bersama', null)],
  waitlist: [row('w1', 'k1'), row('w2', 'k2'), row('w-mana-saja', null)],
  addon_catalog: [row('a1', 'k1'), row('a2', 'k2'), row('a-semua', null)],
  tenants: [row('t1', 'k1'), row('t2', 'k2')],
}

function fakeRepo(state: { role: MemberRole; propertyId: string | null }) {
  return {
    mode: 'supabase' as const,
    ensureMembership: vi.fn(async () => org.id),
    get: vi.fn(async (table: string, id: string) => (table === 'organizations' ? org : ((TABLES[table] ?? []).find((r) => (r as { id: string }).id === id) ?? null))),
    list: vi.fn(async (table: string) =>
      table === 'organization_members' ? [{ id: 'm1', org_id: org.id, user_id: 'u1', email: null, role: state.role, property_id: state.propertyId }] : (TABLES[table] ?? []),
    ),
  }
}

const ids = (rows: { id: string }[] | undefined) => (rows ?? []).map((r) => r.id).join(' ')

function Probe() {
  const { memberPropertyId, properties, selectedPropertyId, setSelectedPropertyId, propertyFilterIds, financePropertyIds } = useOrg()
  const rooms = useTable('rooms')
  const invoices = useTable('invoices')
  const everyInvoice = useTable('invoices', undefined, { everyKos: true })
  const expenses = useTable('expenses')
  const waitlist = useTable('waitlist')
  const addons = useTable('addon_catalog')
  const tenants = useTable('tenants')
  const otherRoom = useRow('rooms', 'r2')
  return (
    <div>
      <PropertySwitcher />
      <p>batas: {memberPropertyId ?? 'tidak ada'}</p>
      <p>kos: {properties.map((p) => p.name).join(', ')}</p>
      <p>pilihan: {selectedPropertyId}</p>
      <p>saringan: {propertyFilterIds.join(' ')}</p>
      <p>keuangan: {financePropertyIds?.join(' ') ?? 'semua'}</p>
      <p>kamar: {ids(rooms.data)}</p>
      <p>tagihan: {ids(invoices.data)}</p>
      <p>nomor: {ids(everyInvoice.data)}</p>
      <p>pengeluaran: {ids(expenses.data)}</p>
      <p>tunggu: {ids(waitlist.data)}</p>
      <p>addon: {ids(addons.data)}</p>
      <p>penyewa: {ids(tenants.data)}</p>
      <p>satu kamar: {otherRoom.data?.id ?? 'tidak ada'}</p>
      <button onClick={() => setSelectedPropertyId('all')}>Semua</button>
    </div>
  )
}

function setup(repo: ReturnType<typeof fakeRepo>) {
  setRepoForTests(repo as unknown as Repo)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <OrgProvider fallback={<p>Memuat…</p>}>
          <Probe />
        </OrgProvider>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return client
}

const shows = async (line: string) => expect(await screen.findByText(line, { normalizer: (t) => t.trim() })).toBeTruthy()

describe('a staff member tied to one kos', () => {
  beforeEach(() => {
    setKvStoreForTests(new MemoryKvStore())
    // the phone still holds the other kos as its choice
    localStorage.setItem('woombad.selectedProperty', 'k2')
  })
  afterEach(() => {
    cleanup()
    setKvStoreForTests(null)
    localStorage.clear()
    setRepoForTests(null)
  })

  it('has her kos forced, ignores the stored choice and gets no row of another kos', async () => {
    setup(fakeRepo({ role: 'staff', propertyId: 'k1' }))
    await shows('kamar: r1')
    await shows('batas: k1')
    await shows('kos: Kos Melati')
    await shows('pilihan: k1')
    await shows('saringan: k1')
    await shows('keuangan: k1')
    await shows('tagihan: i1')
    await shows('pengeluaran: e1')
    await shows('tunggu: w1')
    await shows('addon: a1 a-semua')
    // tenants are shared, and invoice numbers count every invoice of the organisation
    await shows('penyewa: t1 t2')
    await shows('nomor: i1 i2')
    await shows('satu kamar: tidak ada')
    expect(screen.queryByRole('combobox', { name: 'Pilih kos' })).toBeNull()

    // asking for "Semua kos" changes nothing, and the stored choice is not rewritten by the limit
    act(() => screen.getByRole('button', { name: 'Semua' }).click())
    await shows('pilihan: k1')
    await shows('saringan: k1')
  })

  it('leaves the stored choice of the phone alone', async () => {
    setup(fakeRepo({ role: 'staff', propertyId: 'k1' }))
    await shows('pilihan: k1')
    expect(localStorage.getItem('woombad.selectedProperty')).toBe('k2')
  })

  it.each([
    ['staff', null],
    // only staff can be limited (the database has the same check)
    ['admin', 'k1'],
    ['owner', 'k1'],
  ] as const)('%s with property_id %s sees all kos', async (role, propertyId) => {
    setup(fakeRepo({ role, propertyId }))
    await shows('kamar: r1 r2')
    await shows('batas: tidak ada')
    await shows('pilihan: k2')
    await shows('pengeluaran: e1 e2 e-bersama')
    await shows('satu kamar: r2')
    expect(screen.getByRole('combobox', { name: 'Pilih kos' })).toBeTruthy()
  })

  it('follows a limit set or lifted on another phone, and reads the data again', async () => {
    const state: { role: MemberRole; propertyId: string | null } = { role: 'staff', propertyId: null }
    const repo = fakeRepo(state)
    const client = setup(repo)
    await shows('kamar: r1 r2')

    state.propertyId = 'k1'
    await act(() => client.refetchQueries({ queryKey: ['membership'] }))
    await shows('kamar: r1')
    await shows('pilihan: k1')

    const reads = () => repo.list.mock.calls.filter(([t]) => t === 'rooms').length
    const before = reads()
    state.propertyId = null
    await act(() => client.refetchQueries({ queryKey: ['membership'] }))
    await shows('kamar: r1 r2')
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
  })
})

describe('mayChangeTenant (tenants are shared, but a limited member writes only her kos)', () => {
  it('allows her kos and a tenant without one, and everything for a member without a limit', () => {
    expect(mayChangeTenant({ property_id: 'k1' }, 'k1')).toBe(true)
    expect(mayChangeTenant({ property_id: null }, 'k1')).toBe(true)
    expect(mayChangeTenant({ property_id: 'k2' }, 'k1')).toBe(false)
    expect(mayChangeTenant({ property_id: 'k2' }, null)).toBe(true)
  })
})
