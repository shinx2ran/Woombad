import { describe, expect, it } from 'vitest'
import { buildDemoDb } from '../lib/repo/demoSeed'
import type { HistoryIncome } from '../types/db'
import { historyByMonth, historyYears, isHistoryCounted, summarizeHistory } from './historyIncome'

// today 13 Des 2026: the demo rows are in 2024
const demoRows = (): HistoryIncome[] => buildDemoDb(new Date(2026, 11, 13)).history_income

describe('isHistoryCounted', () => {
  it('counted and review count, excluded does not', () => {
    expect(isHistoryCounted({ status: 'counted' })).toBe(true)
    expect(isHistoryCounted({ status: 'review' })).toBe(true)
    expect(isHistoryCounted({ status: 'excluded' })).toBe(false)
  })
})

describe('demo history rows (SPEC 7.34.3)', () => {
  it('are eight rows two years before the current year, d1 to d8, of the first demo property', () => {
    const db = buildDemoDb(new Date(2026, 11, 13))
    const rows = db.history_income
    expect(rows.map((h) => h.source_ref)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8'])
    expect(rows.every((h) => h.source === 'demo' && h.paid_at.startsWith('2024-'))).toBe(true)
    expect(rows.every((h) => h.property_id === db.properties[0].id && h.property_label === db.properties[0].name)).toBe(true)
    expect(rows.every((h) => h.org_id === db.organizations[0].id)).toBe(true)
    // period: paid_at to one month later minus one day
    expect(rows[0]).toMatchObject({ paid_at: '2024-03-05', period_start: '2024-03-05', period_end: '2024-04-04' })
    expect(rows[1]).toMatchObject({ paid_at: '2024-03-20', period_start: '2024-03-20', period_end: '2024-04-19' })
    expect(rows[3]).toMatchObject({ status: 'excluded', room_label: rows[2].room_label, tenant_name: rows[2].tenant_name })
    expect(rows[6]).toMatchObject({ status: 'review', remark: 'Perlu dicek: penghuni yang sama tercatat di dua kamar' })
    // every non-counted row has a reason
    expect(rows.filter((h) => h.status !== 'counted').every((h) => h.remark.trim() !== '')).toBe(true)
  })

  it('follow the current year: today in 2027 puts them in 2025', () => {
    expect(buildDemoDb(new Date(2027, 0, 15)).history_income.every((h) => h.paid_at.startsWith('2025-'))).toBe(true)
  })
})

describe('summarizeHistory', () => {
  it('totals the eight demo rows', () => {
    expect(summarizeHistory(demoRows())).toEqual({
      counted: { amount: 10_800_000, count: 7 },
      review: { amount: 1_600_000, count: 1 },
      excluded: { amount: 1_500_000, count: 1 },
      total: { amount: 12_300_000, count: 8 },
    })
  })
  it('is all zeros for no rows, and a negative amount subtracts', () => {
    expect(summarizeHistory([]).total).toEqual({ amount: 0, count: 0 })
    expect(summarizeHistory([{ amount: 100, status: 'counted' }, { amount: -30, status: 'counted' }]).counted).toEqual({ amount: 70, count: 2 })
  })
})

describe('historyByMonth', () => {
  it('gives one ascending row per month with rows', () => {
    expect(historyByMonth(demoRows())).toEqual([
      { key: '2024-03', count: 2, countedAmount: 3_100_000, excludedAmount: 0, countedCount: 2, excludedCount: 0 },
      { key: '2024-04', count: 2, countedAmount: 1_500_000, excludedAmount: 1_500_000, countedCount: 1, excludedCount: 1 },
      { key: '2024-05', count: 2, countedAmount: 3_100_000, excludedAmount: 0, countedCount: 2, excludedCount: 0 },
      { key: '2024-06', count: 2, countedAmount: 3_100_000, excludedAmount: 0, countedCount: 2, excludedCount: 0 },
    ])
  })
  it('sorts months across years and skips months without rows', () => {
    const rows = [
      { paid_at: '2025-01-02', amount: 1, status: 'counted' as const },
      { paid_at: '2024-12-31', amount: 2, status: 'counted' as const },
    ]
    expect(historyByMonth(rows).map((m) => m.key)).toEqual(['2024-12', '2025-01'])
    expect(historyByMonth([])).toEqual([])
  })
  it('month rows add up to the summary', () => {
    const months = historyByMonth(demoRows())
    expect(months.reduce((t, m) => t + m.countedAmount, 0)).toBe(10_800_000)
    expect(months.reduce((t, m) => t + m.excludedAmount, 0)).toBe(1_500_000)
    expect(months.reduce((t, m) => t + m.count, 0)).toBe(8)
  })
})

describe('historyYears', () => {
  it('lists each year once, ascending', () => {
    expect(historyYears(demoRows())).toEqual([2024])
    expect(historyYears([{ paid_at: '2026-01-01' }, { paid_at: '2024-05-05' }, { paid_at: '2026-02-02' }])).toEqual([2024, 2026])
    expect(historyYears([])).toEqual([])
  })
})
