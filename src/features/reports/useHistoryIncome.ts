import { useTable } from '../../hooks/useTable'
import type { HistoryIncome } from '../../types/db'

const NO_ROWS: HistoryIncome[] = []

/**
 * The rows of `history_income` (SPEC 7.34), oldest payment first. An older server may not have the table yet: then the
 * query fails once (no retry), `rows` is empty and `failed` is true, and every report still renders without history.
 */
export function useHistoryIncome() {
  const query = useTable('history_income', { orderBy: { column: 'paid_at', ascending: true } }, { retry: false })
  const failed = query.isError && query.data === undefined
  return { rows: query.data ?? NO_ROWS, isPending: query.isPending, failed }
}
