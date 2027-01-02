// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { ListOptions } from '../../lib/repo'

const DAY = '2027-01-05'
let role = 'owner'
let rows: Record<string, unknown[]> = {}
const calls: { table: string; opts: ListOptions<object> | undefined }[] = []
const markProofChecked = vi.fn(async (...args: unknown[]) => void args)

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ org: { id: 'org-1' }, repo: null, role, properties: [{ id: 'kos-a', name: 'Kos A' }], financePropertyIds: undefined, isLocalMode: false }),
}))
vi.mock('../../hooks/useTable', () => ({
  useTable: (table: string, opts?: ListOptions<object>) => {
    calls.push({ table, opts })
    return { data: rows[table] ?? [], isPending: false, isError: false }
  },
}))
vi.mock('../leases/useLeaseActions', () => ({ useLeaseActions: () => ({ markProofChecked }) }))
vi.mock('../../components/ui', async (orig) => ({ ...(await orig<object>()), useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { CashCheckPage } from './CashCheckPage'

const open = (url = `/laporan/cek-uang?tanggal=${DAY}`) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <CashCheckPage />
    </MemoryRouter>,
  )

const payment = (id: string, over: object = {}) => ({
  id, property_id: 'kos-a', invoice_id: null, lease_id: 'l1', amount: 1_500_000, paid_at: DAY, method: 'cash', kind: 'rent',
  notes: null, created_by: 's1', created_at: `${DAY}T03:00:00.000Z`, ...over,
})

beforeEach(() => {
  role = 'owner'
  calls.length = 0
  markProofChecked.mockClear()
  rows = {
    organization_members: [
      { user_id: 'boss', email: 'pemilik@kos.id', role: 'owner' },
      { user_id: 's1', email: 'staf@kos.id', role: 'staff' },
    ],
    rooms: [{ id: 'r1', name: 'A1' }],
    tenants: [{ id: 't1', full_name: 'Penyewa Contoh' }],
    leases: [{ id: 'l1', room_id: 'r1', tenant_id: 't1' }],
    payments: [
      payment('p1'),
      payment('p2', { method: 'transfer', amount: 700_000, proof_path: 'o/bukti/x.jpg', proof_status: 'mismatch', created_at: `2027-01-08T03:00:00.000Z` }),
      // shares the photo but belongs to another day: not listed, still handed to the mark action
      payment('p3', { paid_at: '2027-01-04', method: 'transfer', amount: 9, proof_path: 'o/bukti/x.jpg', proof_status: 'mismatch' }),
    ],
    expenses: [{ id: 'e1', property_id: 'kos-a', lease_id: 'l1', category: 'deposit_refund', amount: 500_000, expense_date: DAY, description: 'Kembali deposit', created_by: 's1', created_at: `${DAY}T05:00:00.000Z` }],
    audit_log: [
      {
        id: 'a1', table_name: 'leases', row_id: 'l1', action: 'update', changed_by: 's1', changed_by_email: 'staf@kos.id', changed_at: `${DAY}T04:00:00.000Z`,
        old_data: { property_id: 'kos-a', room_id: 'r1', tenant_id: 't1', price_per_period: 1_000_000 },
        new_data: { property_id: 'kos-a', room_id: 'r1', tenant_id: 't1', price_per_period: 900_000 },
      },
      {
        id: 'a2', table_name: 'payments', row_id: 'p1', action: 'update', changed_by: 'boss', changed_at: `${DAY}T04:00:00.000Z`,
        old_data: { amount: 1 }, new_data: { amount: 2 },
      },
    ],
  }
})
afterEach(cleanup)

describe('CashCheckPage', () => {
  it('shows per member the cash, the transfers, the money out and what has to be handed over', () => {
    open()
    const member = within(screen.getByRole('region', { name: 'staf@kos.id' }))
    expect(member.getAllByTestId('cash-line')).toHaveLength(2)
    expect(member.getAllByText('Kamar A1 · Penyewa Contoh')).toHaveLength(2)
    expect(member.getByText(/dicatat belakangan/)).toBeTruthy()
    expect(member.getByTestId('cash-expense').textContent).toContain('Rp 500.000')
    expect(member.getByTestId('cash-hand-over').textContent).toContain('Rp 1.000.000')
    const totals = screen.getByTestId('cash-totals').textContent
    expect(totals).toContain('TunaiRp 1.500.000')
    expect(totals).toContain('TransferRp 700.000')
    expect(totals).toContain('QRISRp 0')
  })

  it('lists the corrections of staff only, old value to new value, asked for the chosen WIB day', () => {
    open()
    const corrections = screen.getAllByTestId('staff-correction')
    expect(corrections).toHaveLength(1)
    expect(corrections[0].textContent).toContain('staf@kos.id')
    expect(corrections[0].textContent).toContain('Harga sewa: Rp 1.000.000 → Rp 900.000')
    const opts = calls.find((c) => c.table === 'audit_log')!.opts!
    expect(opts.gte).toEqual({ changed_at: '2027-01-04T17:00:00.000Z' })
    expect(opts.lte).toEqual({ changed_at: '2027-01-05T16:59:59.999Z' })
  })

  it('lists money entered that day for another day (SPEC 7.38)', () => {
    open()
    const list = within(screen.getByRole('region', { name: 'Dicatat hari ini untuk tanggal lain' }))
    const lines = list.getAllByTestId('other-day-payment')
    expect(lines).toHaveLength(1)
    expect(lines[0].textContent).toContain('Kamar A1 · Penyewa Contoh')
    expect(lines[0].textContent).toContain('Transfer, bertanggal 4 Jan 2027')
    expect(lines[0].textContent).toContain('staf@kos.id')
    expect(screen.queryByText(/masih tercatat/)).toBeNull()
  })

  it('lists money out typed in that day for an older day, and marks it on that day', () => {
    const late = { id: 'e2', property_id: 'kos-a', lease_id: null, category: 'supplies', amount: 250_000, expense_date: '2027-01-04', description: 'Cat tembok', created_by: 's1', created_at: `${DAY}T05:00:00.000Z` }
    rows.expenses = [...rows.expenses, late]
    open()
    const line = screen.getByTestId('other-day-expense').textContent
    expect(line).toContain('Cat tembok')
    expect(line).toContain('Rp 250.000')
    expect(line).toContain('Bertanggal 4 Jan 2027')
    expect(line).toContain('staf@kos.id')
    cleanup()
    open('/laporan/cek-uang?tanggal=2027-01-04')
    expect(screen.getByTestId('cash-expense').textContent).toContain('dicatat belakangan (5 Jan)')
  })

  it('shows a cancellation and an expense change by staff, and flags the money a cancelled stay still has', () => {
    rows.leases = [{ id: 'l1', room_id: 'r1', tenant_id: 't1', status: 'cancelled' }]
    rows.audit_log = [
      {
        id: 'a3', table_name: 'leases', row_id: 'l1', action: 'update', changed_by: 's1', changed_at: `${DAY}T04:00:00.000Z`,
        old_data: { property_id: 'kos-a', room_id: 'r1', tenant_id: 't1', status: 'active' },
        new_data: { property_id: 'kos-a', room_id: 'r1', tenant_id: 't1', status: 'cancelled' },
      },
      {
        id: 'a4', table_name: 'expenses', row_id: 'e9', action: 'delete', changed_by: 's1', changed_at: `${DAY}T03:00:00.000Z`,
        old_data: { property_id: 'kos-a', category: 'supplies', amount: 25_000, description: 'Sabun' }, new_data: null,
      },
    ]
    open()
    const corrections = screen.getAllByTestId('staff-correction')
    expect(corrections).toHaveLength(2)
    // 1.500.000 + 700.000 + 9 received (three payments), 500.000 of the deposit recorded as returned
    expect(corrections[0].textContent).toContain('dibatalkan, uang Rp 1.700.009 masih tercatat')
    expect(corrections[1].textContent).toContain('Sabun')
    const opts = calls.find((c) => c.table === 'audit_log')!.opts!
    expect(opts.where).toMatchObject({ table_name: ['leases', 'invoices', 'payments', 'expenses', 'lease_addons'] })
  })

  it('"Tandai sudah dicek" uses the owner action with every payment, so a shared photo is marked too', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Tandai sudah dicek' }))
    expect(markProofChecked).toHaveBeenCalledTimes(1)
    const [marked, all] = markProofChecked.mock.calls[0] as [{ id: string }, { id: string }[]]
    expect(marked.id).toBe('p2')
    expect(all.map((p) => p.id)).toEqual(['p1', 'p2', 'p3'])
  })

  it('moves a day back and shows the empty states', () => {
    rows.audit_log = []
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Hari sebelumnya' }))
    expect(screen.getByTestId('cash-day').textContent).toBe('Senin, 4 Januari 2027')
    fireEvent.click(screen.getByRole('button', { name: 'Hari sebelumnya' }))
    expect(screen.getByText('Belum ada catatan uang')).toBeTruthy()
    expect(screen.getByText('Tidak ada koreksi hari ini.')).toBeTruthy()
  })

  it('keeps staff out without loading anything', () => {
    role = 'staff'
    open()
    expect(screen.getByText('Tidak memiliki akses')).toBeTruthy()
    expect(calls).toEqual([])
  })
})
