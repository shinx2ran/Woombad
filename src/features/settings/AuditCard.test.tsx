// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ListOptions } from '../../lib/repo'
import type { AuditLogEntry } from '../../types/db'

const calls: { table: string; opts: ListOptions<AuditLogEntry> | undefined }[] = []
let logRows: AuditLogEntry[] = []
let lookupRows: AuditLogEntry[] = []
let placeholder = false

vi.mock('../../hooks/useOrg', () => ({ useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, repo: null, role: 'owner', properties: [] }) }))
vi.mock('../../hooks/useTable', () => ({
  useInvalidate: () => async () => undefined,
  useTable: (table: string, opts?: ListOptions<AuditLogEntry>) => {
    calls.push({ table, opts })
    if (table === 'organization_members') return { data: [{ user_id: 'u1', email: 'a@kos.id' }], isPending: false }
    if (table === 'audit_log' && opts?.where?.action === 'insert') return { data: lookupRows, isPending: false, isError: false, isFetching: false, refetch: async () => undefined }
    if (table === 'audit_log') return { isPlaceholderData: placeholder, data: logRows, isPending: false, isError: false, isFetching: false, dataUpdatedAt: Date.parse('2026-11-10T03:00:00Z'), refetch: async () => undefined }
    return { data: [], isPending: false }
  },
}))
vi.mock('../../components/ui', async (orig) => ({ ...(await orig<object>()), useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('./audit/useRestoreDeleted', () => ({ useRestoreDeleted: () => ({ restore: vi.fn() }) }))

import { AuditCard } from './AuditCard'

const row = (id: string, over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id,
  org_id: 'org-1',
  table_name: 'payments',
  row_id: 'r',
  action: 'update',
  changed_by: 'gone',
  changed_by_email: 'lama@kos.id',
  changed_at: '2026-11-10T03:00:00.000Z',
  old_data: { amount: 1000 },
  new_data: { amount: 2000 },
  ...over,
})
const lastLogOpts = () => calls.filter((c) => c.table === 'audit_log' && c.opts?.orderBy).at(-1)!.opts!

afterEach(() => {
  cleanup()
  calls.length = 0
  lookupRows = []
  placeholder = false
})

describe('AuditCard filters', () => {
  it('queries the last 7 days, changes the query with the filters, and labels a removed member by the stored e-mail', () => {
    logRows = [row('1'), row('2', { old_data: { amount: 1 }, new_data: { amount: 1 } })]
    render(<AuditCard isLocalMode={false} />)
    expect(lastLogOpts().limit).toBe(101)
    expect(lastLogOpts().gte?.changed_at).toMatch(/^\d{4}-\d\d-\d\dT17:00:00\.000Z$/)
    // the automatic row is hidden and not counted
    expect(screen.getByTestId('audit-count').textContent).toBe('Menampilkan 1 perubahan')
    expect(screen.getByText(/lama@kos\.id/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Tampilkan perubahan otomatis'))
    expect(screen.getByTestId('audit-count').textContent).toBe('Menampilkan 2 perubahan')
    fireEvent.change(screen.getByLabelText('Jenis data'), { target: { value: 'tenants' } })
    fireEvent.change(screen.getByLabelText('Orang'), { target: { value: 'u1' } })
    expect(lastLogOpts().where).toEqual({ table_name: 'tenants', changed_by: 'u1' })
  })

  it('shows "Muat lebih banyak" only while the server has more, and raises the limit by 100', () => {
    logRows = Array.from({ length: 101 }, (_, i) => row(String(i)))
    render(<AuditCard isLocalMode={false} />)
    expect(screen.getByTestId('audit-count').textContent).toBe('Menampilkan 100 perubahan')
    fireEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    expect(lastLogOpts().limit).toBe(201)
  })

  it('while a bigger limit loads, the old rows keep their own limit: no probe row counted, the button stays', () => {
    logRows = Array.from({ length: 101 }, (_, i) => row(String(i)))
    const { rerender } = render(<AuditCard isLocalMode={false} />)
    placeholder = true // from the click on, the 201-row query is loading and the 101 old rows are still shown
    fireEvent.click(screen.getByRole('button', { name: 'Muat lebih banyak' }))
    expect(lastLogOpts().limit).toBe(201)
    expect(screen.getByTestId('audit-count').textContent).toBe('Menampilkan 100 perubahan')
    expect(screen.getByRole('button', { name: 'Muat lebih banyak' })).toBeTruthy()
    placeholder = false
    logRows = Array.from({ length: 150 }, (_, i) => row(String(i)))
    rerender(<AuditCard isLocalMode={false} />)
    expect(screen.getByTestId('audit-count').textContent).toBe('Menampilkan 150 perubahan')
    expect(screen.queryByRole('button', { name: 'Muat lebih banyak' })).toBeNull()
  })

  it('does not say "only automatic" when older rows may hold real changes', () => {
    const autoRow = (i: number) => row(String(i), { old_data: { amount: 1 }, new_data: { amount: 1 } })
    logRows = Array.from({ length: 101 }, (_, i) => autoRow(i))
    render(<AuditCard isLocalMode={false} />)
    expect(screen.queryByText(/^Hanya perubahan otomatis/)).toBeNull()
    expect(screen.getByText(/Belum ada perubahan nyata di 100 baris terbaru/)).toBeTruthy()
  })

  it('Pulihkan uses an unfiltered lookup: a delete restored by an insert outside the filters shows Dipulihkan', () => {
    const deleted = row('d', { action: 'delete', row_id: 'pay-1', old_data: { amount: 1000, id: 'pay-1' }, new_data: null, changed_at: '2026-11-09T03:00:00.000Z' })
    logRows = [deleted]
    render(<AuditCard isLocalMode={false} />)
    expect(screen.getAllByRole('button', { name: /^Pulihkan/ }).length).toBe(1)
    cleanup()
    lookupRows = [row('i', { action: 'insert', row_id: 'pay-1', old_data: null, new_data: { amount: 1000 }, changed_at: '2026-11-10T03:00:00.000Z' })]
    render(<AuditCard isLocalMode={false} />)
    expect(screen.queryByRole('button', { name: /^Pulihkan/ })).toBeNull()
    expect(screen.getByText('Dipulihkan')).toBeTruthy()
    const lookup = calls.filter((c) => c.opts?.where?.action === 'insert').at(-1)!.opts!
    expect(lookup.where).toEqual({ action: 'insert', row_id: ['pay-1'] })
  })

  it('Mode Demo keeps the explanation and has no filters', () => {
    render(<AuditCard isLocalMode />)
    expect(screen.getByText(/hanya dicatat di/)).toBeTruthy()
    expect(screen.queryByLabelText('Dari')).toBeNull()
  })
})
