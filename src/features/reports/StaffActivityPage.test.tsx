// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { InputOnlyGuard } from '../../app/InputOnlyGuard'
import type { ListOptions } from '../../lib/repo'
import { applyListOptions } from '../../lib/repo/listOptions'

let role = 'owner'
let inputOnly = false
let isLocalMode = false
let logFails = false
let rows: Record<string, object[]> = {}
const calls: { table: string; opts: ListOptions<object> | undefined }[] = []
const refetch = vi.fn()
const properties = [{ id: 'k', name: 'Kos Contoh' }]

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ org: { id: 'org-1' }, repo: null, role, inputOnly, properties, financePropertyIds: undefined, isLocalMode }),
}))
vi.mock('../../hooks/useTable', () => ({
  useTable: (table: string, opts?: ListOptions<object>) => {
    calls.push({ table, opts })
    if (table === 'audit_log' && logFails) return { data: undefined, error: new Error('Tidak ada koneksi'), isError: true, isPending: false, isPlaceholderData: false, refetch }
    // the real filtering of a list, so the page gets what it asked for
    return { data: applyListOptions(rows[table] ?? [], { orderBy: undefined, ...opts } as ListOptions<object>), isPending: false, isError: false, isPlaceholderData: false, refetch }
  },
}))

import { StaffActivityPage } from './StaffActivityPage'

const NOW = new Date('2027-01-05T12:00:00+07:00')
const open = (url = '/laporan/riwayat-staf') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route element={<InputOnlyGuard />}>
          <Route path="/laporan/riwayat-staf" element={<StaffActivityPage />} />
          <Route path="/catat" element={<p>Layar Catat</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )

const entry = (id: string, time: string, table: string, action: string, rowId: string, oldData: object | null, newData: object | null, by = 's1') => ({
  id, table_name: table, row_id: rowId, action, changed_by: by, changed_by_email: `${by}@contoh.id`, changed_at: time, old_data: oldData, new_data: newData,
})
const stay = { property_id: 'k', room_id: 'r1', tenant_id: 't1', price_per_period: 250_000, status: 'active' }
const payment = (id: string, time: string, by = 's1', over: object = {}) =>
  entry(id, time, 'payments', 'insert', id, null, { lease_id: 'l1', invoice_id: id, amount: 500_000, paid_at: '2027-01-05', method: 'cash', kind: 'rent', ...over }, by)

const lines = () => screen.queryAllByTestId('staff-action').map((li) => li.textContent ?? '')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  role = 'owner'
  inputOnly = false
  isLocalMode = false
  logFails = false
  calls.length = 0
  refetch.mockClear()
  rows = {
    organization_members: [
      { id: 'm0', user_id: 'boss', email: 'boss@contoh.id', role: 'owner' },
      { id: 'm1', user_id: 's1', email: 's1@contoh.id', role: 'staff' },
      { id: 'm2', user_id: 's2', email: 's2@contoh.id', role: 'staff' },
    ],
    rooms: [{ id: 'r1', name: 'A1' }],
    tenants: [{ id: 't1', full_name: 'Tamu Contoh' }],
    leases: [{ id: 'l1', room_id: 'r1', tenant_id: 't1', property_id: 'k' }],
    audit_log: [
      payment('p1', '2027-01-05T02:05:00.000Z'),
      entry('u1', '2027-01-04T03:00:00.000Z', 'leases', 'update', 'l1', stay, { ...stay, price_per_period: 300_000 }, 's2'),
      payment('boss1', '2027-01-05T04:00:00.000Z', 'boss', { amount: 999 }),
      payment('old1', '2026-12-20T04:00:00.000Z', 's1', { amount: 111 }),
      entry('x1', '2027-01-03T03:00:00.000Z', 'expenses', 'insert', 'e1', null, { lease_id: null, property_id: 'k', category: 'supplies', amount: 25_000, expense_date: '2027-01-03', description: 'Sabun' }, 'gone'),
      entry('g1', '2026-11-01T03:00:00.000Z', 'organization_members', 'delete', 'm9', { user_id: 'gone', email: 'gone@contoh.id', role: 'staff' }, null, 'boss'),
    ],
  }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('StaffActivityPage', () => {
  it('lists the last 7 days of staff and removed staff, newest first, under day headings', () => {
    open()
    expect(screen.getAllByTestId('staff-day').map((h) => h.textContent)).toEqual(['Hari ini · Selasa, 5 Januari 2027', 'Kemarin · Senin, 4 Januari 2027', 'Minggu, 3 Januari 2027'])
    const [pay, change, expense] = lines()
    expect(lines()).toHaveLength(3)
    expect(pay).toBe('09.05 · s1@contoh.idTerima pembayaranKamar A1 · Tamu ContohDibayar Rp 500.000 tunai')
    expect(change).toContain('10.00 · s2@contoh.id')
    expect(change).toContain('Harga sewa: Rp 250.000 → Rp 300.000')
    expect(expense).toContain('gone@contoh.id')
    expect(expense).toContain('Rp 25.000 · Sabun')
    expect(screen.queryByText(/Rp 999/)).toBeNull()
    const asked = calls.find((c) => c.table === 'audit_log' && c.opts?.gte)!.opts!
    expect(asked.where).toEqual({ changed_by: ['s1', 's2', 'gone'] })
    expect(asked.limit).toBe(101)
  })

  it('opens the stay from a line that has one', () => {
    open()
    const links = screen.getAllByTestId('staff-action').map((li) => li.querySelector('a')?.getAttribute('href') ?? null)
    expect(links).toEqual(['/sewa/l1', '/sewa/l1', null])
  })

  it('narrows to one member, one day and each toggle', () => {
    open()
    fireEvent.change(screen.getByLabelText('Staf'), { target: { value: 's2' } })
    expect(lines()).toHaveLength(1)
    expect(lines()[0]).toContain('s2@contoh.id')
    fireEvent.change(screen.getByLabelText('Staf'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Hari ini' }))
    expect(lines()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Kemarin' }))
    expect(lines()[0]).toContain('Harga sewa')
    fireEvent.click(screen.getByRole('button', { name: '30 hari' }))
    expect(lines()).toHaveLength(4)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hanya perubahan & pembatalan' }))
    expect(lines()).toHaveLength(1)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hanya perubahan & pembatalan' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hanya uang' }))
    expect(lines()).toHaveLength(4)
  })

  it('loads 100 rows and more on request', () => {
    rows.audit_log = Array.from({ length: 130 }, (_, i) => payment(`p${i}`, new Date(NOW.getTime() - (i + 1) * 60_000).toISOString()))
    open()
    // the action of the oldest loaded row may continue further back: it waits for the next page
    expect(lines()).toHaveLength(99)
    fireEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    expect(lines()).toHaveLength(130)
    expect(screen.queryByRole('button', { name: 'Muat lebih banyak' })).toBeNull()
  })

  it('says when there is nothing, and that Mode Demo records nothing', () => {
    rows.audit_log = []
    open()
    expect(screen.getByText('Belum ada catatan staf')).toBeTruthy()
    cleanup()
    rows.organization_members = rows.organization_members.slice(0, 1)
    open()
    expect(screen.getByText('Belum ada staf')).toBeTruthy()
    cleanup()
    isLocalMode = true
    open()
    expect(screen.getByText('Mode Demo tidak mencatat riwayat perubahan.')).toBeTruthy()
  })

  it('says when the history cannot be read, and tries again', () => {
    logFails = true
    open()
    expect(screen.getByText(/Tidak ada koneksi/)).toBeTruthy()
    expect(screen.getByText('Riwayat hanya bisa dibaca saat ada internet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    expect(refetch).toHaveBeenCalled()
  })

  it('is open to an admin', () => {
    role = 'admin'
    open()
    expect(lines()).toHaveLength(3)
  })

  it('keeps ordinary staff out without loading anything', () => {
    role = 'staff'
    open()
    expect(screen.getByText('Tidak memiliki akses')).toBeTruthy()
    expect(calls).toEqual([])
  })

  it('sends a "Hanya input" member to Catat without loading anything', () => {
    role = 'staff'
    inputOnly = true
    open()
    expect(screen.getByText('Layar Catat')).toBeTruthy()
    expect(calls).toEqual([])
  })

  const minutesAgo = (count: number) => Array.from({ length: count }, (_, i) => payment(`p${i}`, new Date(NOW.getTime() - (i + 1) * 60_000).toISOString()))

  it('names the room a stay had then, also when the owner moved it since', () => {
    rows.rooms.push({ id: 'r2', name: 'A2' })
    rows.leases = [{ id: 'l1', room_id: 'r2', tenant_id: 't1', property_id: 'k' }]
    rows.audit_log = [payment('p1', '2027-01-05T02:00:00.000Z'), entry('mv', '2027-01-05T03:00:00.000Z', 'leases', 'update', 'l1', stay, { ...stay, room_id: 'r2' }, 'boss')]
    open()
    expect(lines()).toHaveLength(1)
    expect(lines()[0]).toContain('Kamar A1 · Tamu Contoh')
  })

  it('holds back the possibly cut action at the row cap too', () => {
    rows.audit_log = minutesAgo(1001)
    open('/laporan/riwayat-staf?baris=1000')
    expect(lines()).toHaveLength(999)
  })

  it('counts the days from the new today when the app is brought back after midnight', () => {
    open('/laporan/riwayat-staf?hari=today')
    expect(lines()).toHaveLength(1)
    vi.setSystemTime(new Date('2027-01-06T08:00:00+07:00'))
    rows.audit_log.push(payment('new1', '2027-01-06T00:30:00.000Z', 's1', { paid_at: '2027-01-06' }))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(screen.getAllByTestId('staff-day').map((h) => h.textContent)).toEqual(['Hari ini · Rabu, 6 Januari 2027'])
    expect(lines()).toHaveLength(1)
    expect(lines()[0]).toContain('07.30')
  })

  it('keeps the loaded pages when a checkbox is ticked', () => {
    rows.audit_log = minutesAgo(130)
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    expect(lines()).toHaveLength(130)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hanya uang' }))
    expect(lines()).toHaveLength(130)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hanya uang' }))
    expect(lines()).toHaveLength(130)
  })

  it('at the row cap advises neither fewer days nor a button that is not there', () => {
    rows.audit_log = Array.from({ length: 1001 }, (_, i) => entry(`t${i}`, new Date(NOW.getTime() - (i + 1) * 60_000).toISOString(), 'tenants', 'update', 't1', { phone: '1' }, { phone: '2' }))
    open('/laporan/riwayat-staf?baris=1000&uang=1')
    expect(screen.getByText('Tidak ada yang cocok')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Muat lebih banyak' })).toBeNull()
    expect(screen.queryByText(/Muat lebih banyak/)).toBeNull()
    expect(screen.queryByText(/hari yang lebih sedikit/)).toBeNull()
    expect(screen.getByText(/Masih ada yang lebih lama/).textContent).toContain('Pengaturan → Riwayat perubahan')
  })
})
