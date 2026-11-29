/**
 * Filters of the "Riwayat perubahan" card (SPEC 6.3): the date range, the kind of data and the person become
 * repo list options (the server does the filtering), plus the rules for the row limit and the hidden automatic rows.
 * Pure: no React, no I/O.
 */
import { addDaysISO } from '../../../domain/period'
import { isISODate } from '../../reports/reportRange'
import type { ListOptions } from '../../../lib/repo'
import type { AuditLogEntry } from '../../../types/db'
import { AUDIT_TABLE_LABEL, summarizeAuditEntry } from './auditSummary'
import { isRestorableTable } from './restore'

/** First page, and how many rows "Muat lebih banyak" adds. */
export const AUDIT_PAGE = 100
/** The most rows one query asks for. */
export const AUDIT_MAX = 1000
/** Default window: today and the six days before it. */
export const AUDIT_DEFAULT_DAYS = 7
/** WIB (Asia/Jakarta) has no daylight saving: a fixed offset. */
const WIB_OFFSET = '+07:00'

export interface AuditFilters {
  /** 'YYYY-MM-DD' (a WIB day) or '' for no lower bound */
  from: string
  /** 'YYYY-MM-DD' (a WIB day) or '' for no upper bound */
  to: string
  /** audit_log.table_name or '' for all */
  table: string
  /** a member's user_id or '' for all */
  actor: string
  /** show rows that changed nothing visible (written by triggers) */
  showAuto: boolean
}

/** Today as a WIB 'YYYY-MM-DD', whatever the device's own time zone or clock offset is. */
export function wibTodayISO(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10)
}

/** Last 7 days (today included), everything, everyone, automatic rows hidden. `today` is 'YYYY-MM-DD'. */
export function defaultAuditFilters(today: string): AuditFilters {
  return { from: addDaysISO(today, -(AUDIT_DEFAULT_DAYS - 1)), to: today, table: '', actor: '', showAuto: false }
}

/** Instants of the first and last millisecond of WIB days, as UTC ISO strings (how audit_log.changed_at is stored). */
export function wibDayBounds(from: string, to: string): { gte: string | null; lte: string | null } {
  return {
    gte: isISODate(from) ? new Date(`${from}T00:00:00.000${WIB_OFFSET}`).toISOString() : null,
    lte: isISODate(to) ? new Date(`${to}T23:59:59.999${WIB_OFFSET}`).toISOString() : null,
  }
}

/** Message when the range cannot be queried (both dates set and "Dari" after "Sampai"), else null. */
export function auditFilterError(f: AuditFilters): string | null {
  return isISODate(f.from) && isISODate(f.to) && f.from > f.to ? '"Dari" tidak boleh sesudah "Sampai".' : null
}

/** Newest first; asks for one row more than `limit` so the card knows whether more exist. */
export function auditListOptions(f: AuditFilters, limit: number): ListOptions<AuditLogEntry> {
  const { gte, lte } = wibDayBounds(f.from, f.to)
  const where: NonNullable<ListOptions<AuditLogEntry>['where']> = {}
  if (f.table) where.table_name = f.table
  if (f.actor) where.changed_by = f.actor
  const opts: ListOptions<AuditLogEntry> = {
    orderBy: { column: 'changed_at', ascending: false },
    limit: Math.min(Math.max(limit, 1), AUDIT_MAX) + 1,
  }
  if (Object.keys(where).length > 0) opts.where = where
  if (gte) opts.gte = { changed_at: gte }
  if (lte) opts.lte = { changed_at: lte }
  return opts
}

/** The next limit after "Muat lebih banyak": +100, never above 1000. */
export function nextAuditLimit(limit: number): number {
  return Math.min(limit + AUDIT_PAGE, AUDIT_MAX)
}

/** Rows to use (at most `limit`) and whether the server had more. */
export function splitFetched<T>(rows: T[], limit: number): { rows: T[]; hasMore: boolean } {
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit }
}

/** How many deleted rows one "already restored?" lookup covers (keeps the request URL short). */
const RESTORE_CHECK_IDS = 50

/**
 * Pulihkan must know whether a later insert of the same row exists, also when the card's filters hid that insert
 * (another person, another table, a date range ending earlier). This asks the server for the inserts of the rows
 * of the shown deletes, regardless of the filters; null when no shown row is a candidate. Newest deletes first.
 */
export function restoreCheckOptions(shown: Pick<AuditLogEntry, 'action' | 'row_id' | 'old_data' | 'table_name' | 'changed_at'>[]): ListOptions<AuditLogEntry> | null {
  const deletes = shown.filter((e) => e.action === 'delete' && e.old_data && e.row_id && isRestorableTable(e.table_name)).slice(0, RESTORE_CHECK_IDS)
  if (deletes.length === 0) return null
  const oldest = deletes.reduce((min, e) => (e.changed_at < min ? e.changed_at : min), deletes[0].changed_at)
  return {
    where: { action: 'insert', row_id: [...new Set(deletes.map((e) => e.row_id as string))] },
    gte: { changed_at: oldest },
    limit: AUDIT_PAGE * 5,
  }
}

/** Text of an empty list: says whether real changes may still exist further back (`fetched` = rows loaded, all kinds). */
export function auditEmptyText(fetched: number, hasMore: boolean, limit: number): string {
  if (fetched === 0) return 'Tidak ada perubahan tercatat pada pilihan ini.'
  if (!hasMore) return 'Hanya perubahan otomatis pada pilihan ini. Nyalakan "Tampilkan perubahan otomatis" untuk melihatnya.'
  return limit < AUDIT_MAX
    ? `Belum ada perubahan nyata di ${fetched} baris terbaru. Muat lebih banyak atau nyalakan "Tampilkan perubahan otomatis".`
    : `Belum ada perubahan nyata di ${fetched} baris terbaru. Persempit tanggalnya atau nyalakan "Tampilkan perubahan otomatis".`
}

/** An update that changed nothing visible ("Tanpa perubahan isi"), written by a trigger. */
export function isAutoEntry(entry: Pick<AuditLogEntry, 'table_name' | 'action' | 'old_data' | 'new_data'>): boolean {
  return entry.action === 'update' && summarizeAuditEntry(entry).changes.length === 0
}

/** Rows to show: all, or without the automatic ones. */
export function visibleEntries<T extends Pick<AuditLogEntry, 'table_name' | 'action' | 'old_data' | 'new_data'>>(entries: T[], showAuto: boolean): T[] {
  return showAuto ? entries : entries.filter((e) => !isAutoEntry(e))
}

/** "Menampilkan 12 perubahan", with a hint when the cap is reached. Only shown rows are counted. */
export function auditCountText(shown: number, hasMore: boolean, limit: number): string {
  const base = `Menampilkan ${shown} perubahan`
  return hasMore && limit >= AUDIT_MAX ? `${base}. Masih ada yang lebih lama: persempit tanggalnya.` : base
}

/** "Jenis data" choices: the common ones first, then the rest of the audited tables. */
const TABLE_ORDER = ['payments', 'invoices', 'leases', 'tenants', 'expenses', 'rooms']
export const AUDIT_TABLE_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'Semua' },
  ...[...TABLE_ORDER, ...Object.keys(AUDIT_TABLE_LABEL).filter((t) => !TABLE_ORDER.includes(t))].map((t) => ({ value: t, label: AUDIT_TABLE_LABEL[t] })),
]
