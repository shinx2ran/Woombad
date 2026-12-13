// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { HistoryIncome } from '../../../types/db'

let role = 'owner'
let financePropertyIds: string[] | undefined
let hook: { rows: HistoryIncome[]; isPending: boolean; failed: boolean }
const mutate = vi.fn(async (arg: { id: string; patch: Record<string, unknown> }) => arg)
const toastSuccess = vi.fn()

vi.mock('../../../hooks/useOrg', () => ({ useOrg: () => ({ role, financePropertyIds }) }))
vi.mock('../useHistoryIncome', () => ({ useHistoryIncome: () => hook }))
vi.mock('../../../hooks/useTable', () => ({ useUpdate: () => ({ mutateAsync: mutate, isPending: false }) }))
vi.mock('../../../components/ui', async (orig) => ({ ...(await orig<object>()), useToast: () => ({ success: toastSuccess, error: vi.fn() }) }))

import { HistoryIncomePage } from './HistoryIncomePage'

const row = (ref: string, over: Partial<HistoryIncome> = {}): HistoryIncome => ({
  id: `id-${ref}`, org_id: 'o', created_at: '', updated_at: '', property_id: 'p1', source: 'kelolapro', source_ref: ref, paid_at: '2024-03-10',
  period_start: null, period_end: null, property_label: 'Melati', room_label: `K${ref}`, tenant_name: `Penghuni ${ref}`, note: '', amount: 1_000_000,
  status: 'counted', remark: '', ...over,
})
const rows = [
  row('1', { paid_at: '2024-03-02', amount: 1_500_000 }),
  row('2', { paid_at: '2024-03-10', amount: 1_600_000, status: 'review', remark: 'cek nama' }),
  row('3', { paid_at: '2024-04-05', amount: 1_500_000, status: 'excluded', remark: 'dobel' }),
  row('4', { paid_at: '2024-04-06', amount: -200_000, property_id: null, property_label: '' }),
]
const renderPage = () => render(<MemoryRouter><HistoryIncomePage /></MemoryRouter>)
const stat = (id: string) => screen.getByTestId(id).textContent ?? ''

beforeEach(() => {
  role = 'owner'
  financePropertyIds = undefined
  hook = { rows, isPending: false, failed: false }
})
afterEach(() => {
  cleanup()
  mutate.mockClear()
  toastSuccess.mockClear()
})

describe('HistoryIncomePage', () => {
  it('shows the four totals with row counts (review is part of Dihitung)', () => {
    renderPage()
    expect(stat('history-total-counted')).toContain('Rp 2.900.000')
    expect(stat('history-total-counted')).toContain('3 baris')
    expect(stat('history-total-review')).toContain('Rp 1.600.000')
    expect(stat('history-total-review')).toContain('bagian dari Dihitung')
    expect(stat('history-total-excluded')).toContain('Rp 1.500.000')
    expect(stat('history-total-source')).toContain('Rp 4.400.000')
    expect(stat('history-total-source')).toContain('4 baris')
  })

  it('under one kos the rows without a kos are left out', () => {
    financePropertyIds = ['p1']
    renderPage()
    expect(stat('history-total-source')).toContain('3 baris')
    expect(screen.queryByTestId('history-row-4')).toBeNull()
  })

  it('staff see Tidak memiliki akses and no data; no rows at all gives the empty state', () => {
    role = 'staff'
    renderPage()
    expect(screen.getByText('Tidak memiliki akses')).toBeTruthy()
    expect(screen.queryByTestId('history-rows')).toBeNull()
    cleanup()
    role = 'owner'
    hook = { rows: [], isPending: false, failed: false }
    renderPage()
    expect(screen.getByText('Belum ada data historis')).toBeTruthy()
  })

  it('the month table filters the list by a tap, and a second tap or the chip clears it', () => {
    renderPage()
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 1–4 dari 4')
    fireEvent.click(screen.getByTestId('history-month-2024-04'))
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 1–2 dari 2')
    expect(screen.queryByTestId('history-row-1')).toBeNull()
    fireEvent.click(screen.getByTestId('history-month-2024-04'))
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 1–4 dari 4')
    fireEvent.click(screen.getByTestId('history-month-2024-03'))
    fireEvent.click(screen.getAllByRole('button', { name: /Hapus saringan bulan/ })[0])
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 1–4 dari 4')
  })

  it('filters by status and by search text', () => {
    renderPage()
    fireEvent.change(screen.getByLabelText('Status', { selector: 'select' }), { target: { value: 'excluded' } })
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 1–1 dari 1')
    fireEvent.change(screen.getByLabelText('Status', { selector: 'select' }), { target: { value: 'all' } })
    fireEvent.change(screen.getByLabelText('Cari'), { target: { value: 'CEK NAMA' } })
    expect(screen.getByTestId('history-row-2')).toBeTruthy()
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 1–1 dari 1')
  })

  it('pages by 50 rows', () => {
    hook = { rows: Array.from({ length: 120 }, (_, i) => row(String(i + 1), { paid_at: '2024-03-10' })), isPending: false, failed: false }
    renderPage()
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 1–50 dari 120')
    fireEvent.click(screen.getByRole('button', { name: 'Berikutnya' }))
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 51–100 dari 120')
    fireEvent.click(screen.getByRole('button', { name: 'Berikutnya' }))
    expect(screen.getByTestId('history-range').textContent).toBe('Menampilkan 101–120 dari 120')
    expect((screen.getByRole('button', { name: 'Berikutnya' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows a negative amount with a minus', () => {
    renderPage()
    expect(within(screen.getByTestId('history-row-4')).getByText('−Rp 200.000')).toBeTruthy()
  })

  it('the edit needs a reason unless the status is Dihitung, and sends only status and remark', async () => {
    renderPage()
    fireEvent.click(screen.getByTestId('history-edit-1'))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByLabelText('Tidak dihitung'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }))
    expect(within(dialog).getByText('Alasan wajib diisi.')).toBeTruthy()
    expect(mutate).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText('Alasan'), { target: { value: '  tercatat dua kali  ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Simpan' }))
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1))
    expect(mutate).toHaveBeenCalledWith({ id: 'id-1', patch: { status: 'excluded', remark: 'tercatat dua kali' } })
    expect(Object.keys(mutate.mock.calls[0][0].patch).sort()).toEqual(['remark', 'status'])
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Status diperbarui'))
  })

  it('Dihitung may be saved without a reason', async () => {
    renderPage()
    fireEvent.click(screen.getByTestId('history-edit-2'))
    fireEvent.click(within(screen.getByRole('dialog')).getByLabelText('Dihitung'))
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Alasan'), { target: { value: '' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Simpan' }))
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ id: 'id-2', patch: { status: 'counted', remark: '' } }))
  })

  it('Simpan without a change writes nothing (no empty entry in Riwayat perubahan)', async () => {
    renderPage()
    fireEvent.click(screen.getByTestId('history-edit-1'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Simpan' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mutate).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
  })
})
