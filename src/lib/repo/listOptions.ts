import type { ListOptions } from './types'

const rec = (r: unknown) => r as Record<string, unknown>

/** Ordering used for orderBy and the gte/lte bounds: nulls last, numbers numerically, everything else as text. */
export function compare(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b))
}

/**
 * Evaluates where / gte / lte / orderBy / limit on rows held in memory: the one list rule shared by Mode Demo
 * (LocalRepo) and the offline mirror, so a list answered offline matches what the server would have answered.
 * Returns copies, so callers cannot change the rows they read from.
 * `tiebreakById` adds the server's secondary order (id ascending, SupabaseRepo.list); Mode Demo does not pass it.
 */
export function applyListOptions<R extends object>(source: readonly R[], opts: ListOptions<R> = {}, extra: { tiebreakById?: boolean } = {}): R[] {
  const where = (opts.where ?? {}) as Record<string, unknown>
  let rows = source.filter((r) => {
    for (const [col, val] of Object.entries(where)) {
      if (val === undefined) continue
      const actual = rec(r)[col]
      if (Array.isArray(val)) {
        if (!(val as unknown[]).includes(actual)) return false
      } else if (actual !== val) return false
    }
    for (const [col, val] of Object.entries(opts.gte ?? {})) {
      if (val == null) continue
      if (compare(rec(r)[col], val) < 0) return false
    }
    for (const [col, val] of Object.entries(opts.lte ?? {})) {
      if (val == null) continue
      if (compare(rec(r)[col], val) > 0) return false
    }
    return true
  })
  const order = opts.orderBy ?? { column: 'created_at', ascending: false }
  rows = [...rows].sort((a, b) => {
    const c = compare(rec(a)[order.column], rec(b)[order.column])
    if (c !== 0 || !extra.tiebreakById) return order.ascending === false ? -c : c
    // plain code-unit order, like the database's order by id (uuids are lowercase hex)
    const [ia, ib] = [String(rec(a).id), String(rec(b).id)]
    return ia < ib ? -1 : ia > ib ? 1 : 0
  })
  if (opts.limit) rows = rows.slice(0, opts.limit)
  return rows.map((r) => ({ ...r }))
}
