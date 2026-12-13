/**
 * Pure helpers of the history page (SPEC 7.34.3): filter, order and page the rows. Kept apart from the components so
 * they can be tested without a screen.
 */
import type { HistoryIncome, HistoryIncomeStatus } from '../../../types/db'

export const HISTORY_PAGE_SIZE = 50

export type StatusFilter = 'all' | HistoryIncomeStatus

export interface HistoryFilter {
  status: StatusFilter
  /** 'YYYY-MM' of paid_at, or null for every month */
  month: string | null
  /** matched case-insensitively against tenant_name, room_label, note and remark */
  search: string
}

/** Oldest payment first, then the row number of the source file (numerically when both are numbers). */
export function compareHistory(a: HistoryIncome, b: HistoryIncome): number {
  if (a.paid_at !== b.paid_at) return a.paid_at < b.paid_at ? -1 : 1
  return a.source_ref.localeCompare(b.source_ref, 'id', { numeric: true })
}

export function filterHistory(rows: readonly HistoryIncome[], filter: HistoryFilter): HistoryIncome[] {
  const needle = filter.search.trim().toLowerCase()
  return rows
    .filter((h) => {
      if (filter.status !== 'all' && h.status !== filter.status) return false
      if (filter.month !== null && h.paid_at.slice(0, 7) !== filter.month) return false
      if (needle === '') return true
      return [h.tenant_name, h.room_label, h.note, h.remark].some((text) => text.toLowerCase().includes(needle))
    })
    .sort(compareHistory)
}

export interface HistoryPage<T> {
  rows: T[]
  /** zero-based page actually shown (the requested one, kept inside the last page) */
  page: number
  pages: number
  /** 1-based position of the first and last row shown; 0 and 0 when there are no rows */
  from: number
  to: number
  total: number
}

export function pageOf<T>(rows: readonly T[], page: number, size = HISTORY_PAGE_SIZE): HistoryPage<T> {
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const current = Math.min(Math.max(0, page), pages - 1)
  const start = current * size
  const slice = rows.slice(start, start + size)
  return { rows: slice, page: current, pages, from: slice.length === 0 ? 0 : start + 1, to: start + slice.length, total: rows.length }
}
