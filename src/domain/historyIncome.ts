/**
 * Data historis (SPEC 7.34): income recorded in a previous app, kept as text rows in `history_income`.
 *
 * A row with status 'counted' or 'review' is revenue on its `paid_at` date; 'excluded' is not. This file has no import
 * from finance.ts (finance.ts imports it).
 */
import type { HistoryIncome } from '../types/db'

type HistoryRow = Pick<HistoryIncome, 'amount' | 'status'>

/** Revenue counts every row that is not excluded: 'counted' and 'review' (flagged for the owner, still counted). */
export function isHistoryCounted(h: Pick<HistoryIncome, 'status'>): boolean {
  return h.status !== 'excluded'
}

export interface HistoryTotal {
  amount: number
  count: number
}

export interface HistorySummary {
  /** status counted plus review: what the revenue figures include */
  counted: HistoryTotal
  /** status review only (a subset of `counted`) */
  review: HistoryTotal
  /** status excluded */
  excluded: HistoryTotal
  /** every row, whatever its status ("Total di sumber") */
  total: HistoryTotal
}

/** Amounts and row counts by status. Negative amounts (money returned) subtract. */
export function summarizeHistory(rows: readonly HistoryRow[]): HistorySummary {
  const summary: HistorySummary = {
    counted: { amount: 0, count: 0 },
    review: { amount: 0, count: 0 },
    excluded: { amount: 0, count: 0 },
    total: { amount: 0, count: 0 },
  }
  const add = (t: HistoryTotal, amount: number) => {
    t.amount += amount
    t.count += 1
  }
  for (const h of rows) {
    add(summary.total, h.amount)
    if (isHistoryCounted(h)) add(summary.counted, h.amount)
    else add(summary.excluded, h.amount)
    if (h.status === 'review') add(summary.review, h.amount)
  }
  return summary
}

export interface HistoryMonth {
  /** 'YYYY-MM' of paid_at */
  key: string
  /** all rows of the month */
  count: number
  /** amount of counted + review rows */
  countedAmount: number
  /** amount of excluded rows */
  excludedAmount: number
  countedCount: number
  excludedCount: number
}

/** One row per calendar month (by paid_at) that has rows, ascending. */
export function historyByMonth(rows: readonly (HistoryRow & Pick<HistoryIncome, 'paid_at'>)[]): HistoryMonth[] {
  const months = new Map<string, HistoryMonth>()
  for (const h of rows) {
    const key = h.paid_at.slice(0, 7)
    const month = months.get(key) ?? { key, count: 0, countedAmount: 0, excludedAmount: 0, countedCount: 0, excludedCount: 0 }
    month.count += 1
    if (isHistoryCounted(h)) {
      month.countedAmount += h.amount
      month.countedCount += 1
    } else {
      month.excludedAmount += h.amount
      month.excludedCount += 1
    }
    months.set(key, month)
  }
  return [...months.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** The calendar years (by paid_at) that have rows, ascending. */
export function historyYears(rows: readonly Pick<HistoryIncome, 'paid_at'>[]): number[] {
  return [...new Set(rows.map((h) => Number(h.paid_at.slice(0, 4))))].sort((a, b) => a - b)
}
