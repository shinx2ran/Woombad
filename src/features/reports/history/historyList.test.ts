import { describe, expect, it } from 'vitest'
import type { HistoryIncome } from '../../../types/db'
import { HISTORY_PAGE_SIZE, compareHistory, filterHistory, pageOf } from './historyList'

const row = (ref: string, over: Partial<HistoryIncome> = {}): HistoryIncome => ({
  id: `id-${ref}`, org_id: 'o', created_at: '', updated_at: '', property_id: 'p1', source: 'kelolapro', source_ref: ref, paid_at: '2024-03-10',
  period_start: null, period_end: null, property_label: 'Melati', room_label: 'A1', tenant_name: 'Budi', note: '', amount: 1_000_000, status: 'counted', remark: '', ...over,
})
const all: HistoryIncome[] = [
  row('10', { paid_at: '2024-04-01', tenant_name: 'Sari' }),
  row('9', { paid_at: '2024-03-10', note: 'Lunas via TRANSFER' }),
  row('2', { paid_at: '2024-03-10', status: 'excluded', remark: 'tercatat dua kali' }),
  row('3', { paid_at: '2024-03-02', status: 'review', remark: 'cek nama', room_label: 'B7' }),
]
const none = { status: 'all', month: null, search: '' } as const

describe('history list', () => {
  it('orders by paid_at, then source_ref numerically', () => {
    expect(filterHistory(all, none).map((h) => h.source_ref)).toEqual(['3', '2', '9', '10'])
    expect(compareHistory(row('2'), row('10'))).toBeLessThan(0)
  })

  it('filters by status, month and a case-insensitive search over tenant, room, note and remark', () => {
    expect(filterHistory(all, { ...none, status: 'excluded' }).map((h) => h.source_ref)).toEqual(['2'])
    expect(filterHistory(all, { ...none, month: '2024-03' }).map((h) => h.source_ref)).toEqual(['3', '2', '9'])
    expect(filterHistory(all, { ...none, search: 'transfer' }).map((h) => h.source_ref)).toEqual(['9'])
    expect(filterHistory(all, { ...none, search: 'DUA KALI' }).map((h) => h.source_ref)).toEqual(['2'])
    expect(filterHistory(all, { ...none, search: ' b7 ' }).map((h) => h.source_ref)).toEqual(['3'])
    expect(filterHistory(all, { ...none, search: 'sari', month: '2024-03' })).toEqual([])
  })

  it('pages by 50 and keeps the page inside the last one', () => {
    const many = Array.from({ length: 120 }, (_, i) => i)
    expect(HISTORY_PAGE_SIZE).toBe(50)
    expect(pageOf(many, 0)).toMatchObject({ from: 1, to: 50, total: 120, pages: 3 })
    expect(pageOf(many, 2)).toMatchObject({ from: 101, to: 120, page: 2 })
    expect(pageOf(many, 9)).toMatchObject({ page: 2, from: 101 })
    expect(pageOf([], 3)).toMatchObject({ from: 0, to: 0, total: 0, pages: 1, page: 0 })
  })
})
