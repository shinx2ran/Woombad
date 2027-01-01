/**
 * "Riwayat staf" (SPEC 7.39): turns the audit_log rows written by people who are not owner/admin into one line per
 * ACTION. The wording of a single row (before → after, the row's own name) is auditSummary's; this file only decides
 * which rows belong together, what the action is called and which rows say money, a change or a cancellation.
 * Pure: no React, no I/O.
 *
 * audit_log has no action id, so rows are grouped by: same person, at most ACTION_GAP_MS between one row and the next,
 * and the same stay (or, until the stay exists, the same tenant). Rows that can only be a second action (a second rent
 * payment of the same bill, a second change of the same amount, a second check-in / check-out / bill) start a new line.
 */
import { addDaysISO } from '../../domain/period'
import { wibDay } from '../../domain/cashCheck'
import { formatDate, formatRupiah, formatStay } from '../../lib/format'
import type { ListOptions } from '../../lib/repo'
import {
  EXPENSE_CATEGORY_LABEL,
  PERIOD_UNIT_LABEL,
  type AuditLogEntry,
  type ExpenseCategory,
  type Lease,
  type OrganizationMember,
  type PeriodType,
  type Property,
  type Room,
  type Tenant,
} from '../../types/db'
import { AUDIT_DEFAULT_DAYS, auditListOptions } from '../settings/audit/auditFilter'
import { AUDIT_TABLE_LABEL, auditSubject, changedColumns, memberEmails, summarizeAuditEntry, type RefResolver } from '../settings/audit/auditSummary'

/**
 * The most time between two rows of one action. The steps of one save are separate requests a second or a few apart; a
 * second action needs a screen opened, filled in and confirmed.
 */
export const ACTION_GAP_MS = 20_000

// ---------- filters ----------

export const STAFF_RANGES = [
  { value: 'today', label: 'Hari ini' },
  { value: 'yesterday', label: 'Kemarin' },
  { value: '7', label: '7 hari' },
  { value: '30', label: '30 hari' },
] as const
export type StaffRange = (typeof STAFF_RANGES)[number]['value']
export const DEFAULT_STAFF_RANGE: StaffRange = '7'

export function parseStaffRange(value: string | null): StaffRange {
  return STAFF_RANGES.find((r) => r.value === value)?.value ?? DEFAULT_STAFF_RANGE
}

/** First and last WIB day of a shortcut; `today` is the WIB 'YYYY-MM-DD'. */
export function staffRangeDays(range: StaffRange, today: string): { from: string; to: string } {
  if (range === 'today') return { from: today, to: today }
  if (range === 'yesterday') {
    const yesterday = addDaysISO(today, -1)
    return { from: yesterday, to: yesterday }
  }
  const days = range === '30' ? 30 : AUDIT_DEFAULT_DAYS
  return { from: addDaysISO(today, -(days - 1)), to: today }
}

/** The rows of these people in the shortcut's days, newest first, one more than `limit` (see splitFetched). */
export function staffLogOptions(userIds: string[], range: StaffRange, today: string, limit: number): ListOptions<AuditLogEntry> {
  const opts = auditListOptions({ ...staffRangeDays(range, today), table: '', actor: '', showAuto: true }, limit)
  return { ...opts, where: { changed_by: userIds } }
}

/** Members who were removed leave only their deleted organization_members row behind. */
export const REMOVED_MEMBERS_OPTIONS: ListOptions<AuditLogEntry> = {
  where: { action: 'delete', table_name: 'organization_members' },
  orderBy: { column: 'changed_at', ascending: false },
  limit: 200,
}

/** Deleted stays, tenants and rooms: their names are only in the history now. */
export const DELETED_NAMES_OPTIONS: ListOptions<AuditLogEntry> = {
  where: { action: 'delete', table_name: ['leases', 'tenants', 'rooms'] },
  orderBy: { column: 'changed_at', ascending: false },
  limit: 200,
}

export interface StaffPerson {
  userId: string
  label: string
  removed: boolean
}

const isBoss = (role: unknown) => role === 'owner' || role === 'admin'

/**
 * Whose actions the page lists: every member who is not owner/admin now, and everyone removed since who was not one
 * when removed (the same rule as "Koreksi oleh staf", SPEC 7.37.5).
 */
export function staffPeople(members: Pick<OrganizationMember, 'user_id' | 'email' | 'role'>[], removedRows: AuditLogEntry[]): StaffPerson[] {
  const emails = memberEmails(members, removedRows)
  const label = (userId: string) => emails.get(userId) ?? 'Anggota tanpa e-mail'
  const current = new Set(members.map((m) => m.user_id))
  const people: StaffPerson[] = members.filter((m) => !isBoss(m.role)).map((m) => ({ userId: m.user_id, label: label(m.user_id), removed: false }))
  const seen = new Set<string>()
  for (const row of removedRows) {
    const userId = row.old_data?.user_id
    if (typeof userId !== 'string' || current.has(userId) || seen.has(userId)) continue
    seen.add(userId)
    // newest removal first: the role they had when they last left decides
    if (!isBoss(row.old_data?.role)) people.push({ userId, label: label(userId), removed: true })
  }
  return people
}

// ---------- reading a row ----------

type Data = Record<string, unknown>

const dataOf = (e: AuditLogEntry): Data => e.new_data ?? e.old_data ?? {}
const text = (d: Data | null | undefined, key: string): string | null => {
  const v = d?.[key]
  return typeof v === 'string' && v.trim() ? v : null
}
const num = (d: Data | null | undefined, key: string): number | null => {
  const v = d?.[key]
  if (typeof v === 'number') return v
  return typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : null
}
const rupiah = (d: Data | null | undefined, key: string): string | null => {
  const n = num(d, key)
  return n === null ? null : formatRupiah(n)
}
const differs = (a: unknown, b: unknown) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)

function leaseIds(e: AuditLogEntry): string[] {
  if (e.table_name === 'leases') return e.row_id ? [e.row_id] : []
  // both sides: a waitlist entry that waits again loses its lease_id in the new row
  const ids = [text(e.new_data, 'lease_id'), text(e.old_data, 'lease_id')].filter((v): v is string => v !== null)
  return [...new Set(ids)]
}

function tenantIds(e: AuditLogEntry): string[] {
  if (e.table_name === 'tenants') return e.row_id ? [e.row_id] : []
  if (e.table_name !== 'leases') return []
  const id = text(dataOf(e), 'tenant_id')
  return id ? [id] : []
}

const updated = (e: AuditLogEntry, column: string) => e.action === 'update' && differs(e.old_data?.[column], e.new_data?.[column])
const becomes = (e: AuditLogEntry, column: string, value: string) => updated(e, column) && e.new_data?.[column] === value

const isLeaseInsert = (e: AuditLogEntry) => e.table_name === 'leases' && e.action === 'insert'
const isLeaseEnd = (e: AuditLogEntry) => e.table_name === 'leases' && becomes(e, 'status', 'ended')
const isLeaseCancel = (e: AuditLogEntry) => e.table_name === 'leases' && becomes(e, 'status', 'cancelled')
const isBill = (e: AuditLogEntry) => e.table_name === 'invoices' && e.action === 'insert'
const isCharge = (e: AuditLogEntry) => isBill(e) && e.new_data?.invoice_type === 'charge'
const isRentBill = (e: AuditLogEntry) => isBill(e) && !isCharge(e)
const isVoid = (e: AuditLogEntry) => e.table_name === 'invoices' && becomes(e, 'status', 'void')
const isHeadline = (e: AuditLogEntry) => isLeaseInsert(e) || isLeaseEnd(e) || isLeaseCancel(e) || isBill(e)

/** Amounts a second change of which is a second action. */
const AMOUNT_COLUMNS = ['amount', 'total_amount', 'price_per_period', 'deposit_amount']

/** What one save still writes on a row it has just created: a bill's status, the photo uploaded after the record. */
const FOLLOW_UP_COLUMNS: Record<string, string> = { invoices: 'status', tenants: 'ktp_image_path', properties: 'logo_path' }

// ---------- grouping ----------

interface Group {
  entries: AuditLogEntry[]
  actor: string | null
  lastMs: number
  leases: Set<string>
  tenants: Set<string>
}

/** Can `e` only be the start of another action, not one more step of this one? */
function startsAnother(group: Group, e: AuditLogEntry): boolean {
  const rows = group.entries
  const sameRow = rows.filter((r) => r.table_name === e.table_name && r.row_id === e.row_id)
  // anything else done to a row that was just entered is a correction of it: it must not vanish into the entry
  if (sameRow.some((r) => r.action === 'insert')) {
    if (e.action === 'delete' || isVoid(e)) return true
    if (e.action === 'update' && changedColumns(e.old_data, e.new_data).some((c) => c !== FOLLOW_UP_COLUMNS[e.table_name])) return true
  }
  // one save sets an amount once: the same one again is a second correction
  if (AMOUNT_COLUMNS.some((c) => updated(e, c) && sameRow.some((r) => updated(r, c)))) return true
  if (e.table_name === 'payments' && e.action === 'insert') {
    return rows.some(
      (r) => r.table_name === 'payments' && r.action === 'insert' && text(r.new_data, 'invoice_id') === text(e.new_data, 'invoice_id') && r.new_data?.kind === e.new_data?.kind,
    )
  }
  if (isHeadline(e)) {
    // the first bill of a check-in belongs to it
    if (isRentBill(e) && rows.some(isLeaseInsert)) return rows.some(isBill)
    return rows.some(isHeadline)
  }
  return false
}

function belongs(group: Group, e: AuditLogEntry): boolean {
  const leases = leaseIds(e)
  if (leases.some((id) => group.leases.has(id))) return true
  // two stays of one tenant are two actions
  if (leases.length > 0 && group.leases.size > 0) return false
  return tenantIds(e).some((id) => group.tenants.has(id))
}

/**
 * The rows of one action together, oldest row first; the newest action first. Rows without a stay or tenant (a general
 * expense, a waitlist entry) stand alone.
 */
export function groupActions(entries: readonly AuditLogEntry[]): AuditLogEntry[][] {
  // the fetched order is newest first: reversed, rows with the very same time keep the order they were written in
  const ascending = [...entries].reverse().sort((a, b) => Date.parse(a.changed_at) - Date.parse(b.changed_at))
  const groups: Group[] = []
  for (const e of ascending) {
    const at = Date.parse(e.changed_at)
    // only the latest action it could belong to: a row never skips back over a newer one
    let recent: Group | undefined
    for (let i = groups.length - 1; i >= 0 && !recent; i--) {
      const g = groups[i]
      if (g.actor === e.changed_by && at - g.lastMs <= ACTION_GAP_MS && belongs(g, e)) recent = g
    }
    let group = recent && !startsAnother(recent, e) ? recent : undefined
    if (!group) {
      group = { entries: [], actor: e.changed_by, lastMs: at, leases: new Set(), tenants: new Set() }
      groups.push(group)
    }
    group.entries.push(e)
    group.lastMs = at
    for (const id of leaseIds(e)) group.leases.add(id)
    for (const id of tenantIds(e)) group.tenants.add(id)
  }
  return groups.map((g) => g.entries).reverse()
}

/**
 * While older rows are not loaded yet, an action that starts right after the oldest loaded row may still miss rows: it
 * is held back until "Muat lebih banyak". When that would leave nothing, everything is shown.
 */
export function completeGroups(groups: AuditLogEntry[][], rows: readonly AuditLogEntry[], hasMore: boolean): AuditLogEntry[][] {
  if (!hasMore || rows.length === 0) return groups
  const oldest = Math.min(...rows.map((r) => Date.parse(r.changed_at)))
  const complete = groups.filter((g) => Date.parse(g[0].changed_at) - oldest > ACTION_GAP_MS)
  return complete.length > 0 ? complete : groups
}

// ---------- names ----------

export interface ActivityLookups {
  rooms: Map<string, string>
  tenants: Map<string, string>
  properties: Map<string, string>
  leases: Map<string, { room_id: string | null; tenant_id: string | null; property_id: string | null }>
  /** stays that still exist: only these get a link */
  liveLeases: Set<string>
}

/** Current names, and from the history rows the names of what has been deleted since. */
export function buildLookups(input: {
  leases: Pick<Lease, 'id' | 'room_id' | 'tenant_id' | 'property_id'>[]
  rooms: Pick<Room, 'id' | 'name'>[]
  tenants: Pick<Tenant, 'id' | 'full_name'>[]
  properties: Pick<Property, 'id' | 'name'>[]
  history: readonly AuditLogEntry[]
}): ActivityLookups {
  const lookups: ActivityLookups = { rooms: new Map(), tenants: new Map(), properties: new Map(), leases: new Map(), liveLeases: new Set() }
  // oldest first, so the latest name of a deleted stay, room or tenant wins
  for (const e of [...input.history].sort((a, b) => a.changed_at.localeCompare(b.changed_at))) {
    if (!e.row_id) continue
    const d = dataOf(e)
    if (e.table_name === 'leases') {
      lookups.leases.set(e.row_id, { room_id: text(d, 'room_id'), tenant_id: text(d, 'tenant_id'), property_id: text(d, 'property_id') })
    } else if (e.table_name === 'rooms') {
      const name = text(d, 'name')
      if (name) lookups.rooms.set(e.row_id, name)
    } else if (e.table_name === 'tenants') {
      const name = text(d, 'full_name')
      if (name) lookups.tenants.set(e.row_id, name)
    }
  }
  for (const r of input.rooms) lookups.rooms.set(r.id, r.name)
  for (const t of input.tenants) lookups.tenants.set(t.id, t.full_name)
  for (const p of input.properties) lookups.properties.set(p.id, p.name)
  for (const l of input.leases) {
    lookups.leases.set(l.id, { room_id: l.room_id, tenant_id: l.tenant_id, property_id: l.property_id })
    lookups.liveLeases.add(l.id)
  }
  return lookups
}

function resolver(lookups: ActivityLookups): RefResolver {
  return (column, id) => {
    if (column === 'room_id') return lookups.rooms.get(id) ?? null
    if (column === 'tenant_id') return lookups.tenants.get(id) ?? null
    if (column === 'property_id') return lookups.properties.get(id) ?? null
    return null
  }
}

// ---------- one action ----------

export interface StaffAction {
  /** id of the first row */
  id: string
  /** when the first row reached the server */
  at: string
  actorId: string | null
  actorEmail: string | null
  title: string
  /** 'Kamar A1 · Budi', or what else the action is about */
  place: string | null
  /** what was recorded: amounts, how they were paid, dates */
  details: string[]
  /** 'Harga sewa: Rp 250.000 → Rp 300.000' */
  changes: string[]
  /** 'Dibatalkan', 'Tagihan dibatalkan', 'Dihapus' */
  marks: string[]
  /** the stay to open; null when unknown or deleted */
  leaseId: string | null
  money: boolean
  /** saved data was changed, cancelled, voided or deleted */
  changed: boolean
}

const METHOD_WORD: Record<string, string> = { cash: 'tunai', transfer: 'transfer', qris: 'QRIS', deposit: 'potong jaminan', other: 'cara lain' }
const methodWord = (d: Data) => {
  const method = text(d, 'method')
  return method ? (METHOD_WORD[method] ?? method) : ''
}
const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ')

/** ' (bertanggal 3 Jan 2027)' when the money is dated another day than the one it was typed in. */
function datedOtherDay(e: AuditLogEntry, column: 'paid_at' | 'expense_date'): string {
  const date = text(e.new_data, column)?.slice(0, 10)
  return date && date !== wibDay(e.changed_at) ? ` (bertanggal ${formatDate(date)})` : ''
}

function paymentDetail(e: AuditLogEntry): string {
  const d = dataOf(e)
  const amount = rupiah(d, 'amount') ?? 'Uang'
  const dated = datedOtherDay(e, 'paid_at')
  if (d.method === 'deposit') return `${amount} dipotong dari uang jaminan${d.kind === 'other' ? ' (potongan lain)' : ''}${dated}`
  const what = d.kind === 'deposit' ? 'Uang jaminan diterima' : d.kind === 'other' ? 'Pemasukan lain' : 'Dibayar'
  return `${what} ${amount} ${methodWord(d)}`.trim() + dated
}

function expenseDetail(e: AuditLogEntry): string {
  const d = dataOf(e)
  const amount = rupiah(d, 'amount') ?? 'Uang'
  const dated = datedOtherDay(e, 'expense_date')
  if (d.category === 'deposit_refund') return `Uang jaminan dikembalikan ${amount}${dated}`
  if (d.category === 'rent_refund') return `Uang sewa dikembalikan ${amount}${dated}`
  const category = text(d, 'category')
  return join(amount, text(d, 'description'), category ? (EXPENSE_CATEGORY_LABEL[category as ExpenseCategory] ?? category) : null) + dated
}

/** A row's changes over the whole action: its first old value and its last new one. */
interface NetUpdate {
  table: string
  rowId: string | null
  before: Data
  after: Data
}

function netUpdates(entries: readonly AuditLogEntry[]): NetUpdate[] {
  const inserted = new Set(entries.filter((e) => e.action === 'insert').map((e) => `${e.table_name}:${e.row_id}`))
  const net = new Map<string, NetUpdate>()
  for (const e of entries) {
    if (e.action !== 'update' || !e.old_data || !e.new_data) continue
    const key = `${e.table_name}:${e.row_id}`
    // a later step on a row the action created itself is part of creating it
    if (inserted.has(key)) continue
    const row = net.get(key)
    if (row) row.after = e.new_data
    else net.set(key, { table: e.table_name, rowId: e.row_id, before: e.old_data, after: e.new_data })
  }
  return [...net.values()]
}

interface Shape {
  checkIn: boolean
  checkOut: boolean
  cancel: boolean
  rentBill: boolean
  waitlistBooked: boolean
}

/** The changed columns worth saying: not what the action's name already says, nor what follows from it by itself. */
function saidColumns(row: NetUpdate, shape: Shape, onlyNotes: boolean): string[] {
  const columns = changedColumns(row.before, row.after)
  return columns.filter((c) => {
    if (c === 'notes' && row.table === 'leases') return onlyNotes
    if (row.table === 'invoices') {
      if (c === 'status') return row.after.status === 'void' || row.before.status === 'void'
      return c !== 'period_type' || row.before.period_type != null
    }
    if (row.table === 'leases') {
      if (c === 'status') return row.after.status !== 'ended' && row.after.status !== 'cancelled'
      if (c === 'end_date') return !(shape.checkIn || shape.checkOut || shape.cancel || shape.rentBill)
      if (c === 'checkout_date' || c === 'planned_checkout_date') return !shape.checkOut && !shape.cancel
    }
    if (row.table === 'waitlist' && shape.waitlistBooked) return c !== 'status' && c !== 'lease_id'
    return true
  })
}

/** Did the update replace something that was there (a correction), rather than fill in something new? */
function overwrites(row: NetUpdate, column: string, depositReceived: boolean): boolean {
  const old = row.before[column]
  // receiving a deposit from a stay without one agreed writes the amount down: not a correction
  if (column === 'deposit_amount' && depositReceived && Number(old) === 0) return false
  return old !== null && old !== undefined && old !== ''
}

const MONEY_UPDATE_COLUMNS: Record<string, readonly string[]> = {
  leases: ['price_per_period', 'deposit_amount'],
  invoices: ['total_amount', 'base_amount', 'addons_amount', 'extra_amount', 'discount_amount'],
  lease_addons: ['amount'],
}

function saysMoney(entries: readonly AuditLogEntry[], updates: { row: NetUpdate; columns: string[] }[]): boolean {
  return (
    entries.some(
      (e) =>
        e.table_name === 'payments' ||
        e.table_name === 'expenses' ||
        isLeaseInsert(e) ||
        (e.table_name === 'leases' && e.action === 'delete') ||
        ((e.table_name === 'invoices' || e.table_name === 'lease_addons') && e.action !== 'update'),
    ) ||
    updates.some(({ row, columns }) => columns.some((c) => MONEY_UPDATE_COLUMNS[row.table]?.includes(c) || (row.table === 'invoices' && c === 'status')))
  )
}

const DELETE_TITLE: Record<string, string> = { payments: 'Hapus pembayaran', expenses: 'Hapus pengeluaran', waitlist: 'Hapus daftar tunggu' }

function titleOf(entries: readonly AuditLogEntry[], updates: { row: NetUpdate; columns: string[] }[], shape: Shape, corrected: boolean): string {
  const at = entries[0].changed_at
  const insertsOf = (table: string) => entries.filter((e) => e.table_name === table && e.action === 'insert')

  const stay = entries.find(isLeaseInsert)
  if (stay) {
    const start = text(stay.new_data, 'start_date')
    return start && start > wibDay(at) ? `Pesan kamar (masuk ${formatDate(start)})` : 'Check-in'
  }
  const cancel = entries.find(isLeaseCancel)
  if (cancel) return text(cancel.new_data, 'notes')?.includes('Check-in dibatalkan karena salah input') ? 'Batalkan check-in' : 'Batalkan sewa'
  if (shape.checkOut) return 'Check-out'
  if (shape.rentBill) return updates.some(({ row }) => row.table === 'leases' && differs(row.before.end_date, row.after.end_date)) ? 'Perpanjang sewa' : 'Buat tagihan sewa'
  if (entries.some(isCharge)) return 'Biaya tambahan'

  const deleted = entries.filter((e) => e.action === 'delete')
  if (deleted.length > 0) {
    const table = deleted[0].table_name
    return DELETE_TITLE[table] ?? `Hapus ${(AUDIT_TABLE_LABEL[table] ?? table).toLowerCase()}`
  }

  const changedTables = new Set(updates.filter((u) => u.columns.length > 0).map((u) => u.row.table))
  const leaseColumns = updates.filter((u) => u.row.table === 'leases').flatMap((u) => u.columns)
  if (leaseColumns.length > 0 && changedTables.size === 1) {
    const only = (...columns: string[]) => leaseColumns.every((c) => columns.includes(c))
    if (leaseColumns.includes('room_id') && only('room_id', 'notes')) return 'Pindah kamar'
    if (only('planned_checkout_date')) return 'Rencana keluar'
    if (only('vehicle_plate')) return 'Nomor kendaraan'
    if (only('notes')) return 'Catatan sewa'
  }
  const onWaitlist = updates.find((u) => u.row.table === 'waitlist')
  if (onWaitlist && !corrected) return 'Ubah daftar tunggu'

  const payments = insertsOf('payments')
  if (corrected) {
    if (changedTables.has('waitlist')) {
      if (onWaitlist && onWaitlist.row.after.status === 'cancelled') return 'Batalkan daftar tunggu'
      if (onWaitlist && onWaitlist.row.after.status === 'waiting' && onWaitlist.row.before.status !== 'waiting') return 'Kembalikan ke daftar tunggu'
      return 'Ubah daftar tunggu'
    }
    if (changedTables.has('tenants') && changedTables.size === 1) return 'Ubah data penyewa'
    if (changedTables.has('expenses') && changedTables.size === 1) return 'Ubah pengeluaran'
    if (changedTables.has('payments') && !changedTables.has('leases')) {
      const total = updates.some((u) => u.row.table === 'invoices' && u.columns.includes('total_amount'))
      if (!total) return 'Ubah pembayaran'
    }
    return 'Koreksi'
  }
  if (payments.length > 0) {
    const all = (test: (d: Data) => boolean) => payments.every((p) => test(dataOf(p)))
    if (all((d) => d.method === 'deposit')) return 'Potong uang jaminan'
    if (all((d) => d.kind === 'deposit')) return 'Terima uang jaminan'
    if (all((d) => d.kind === 'other')) return 'Pemasukan lain'
    return 'Terima pembayaran'
  }
  const expenses = insertsOf('expenses')
  if (expenses.length > 0) {
    const category = dataOf(expenses[0]).category
    if (category === 'deposit_refund') return 'Kembalikan uang jaminan'
    if (category === 'rent_refund') return 'Kembalikan uang sewa'
    return 'Catat pengeluaran'
  }
  if (insertsOf('waitlist').length > 0) return 'Daftar tunggu baru'
  if (insertsOf('tenants').length > 0) return 'Penyewa baru'
  if (insertsOf('lease_addons').length > 0) return 'Tambah add-on'
  if (changedTables.has('tenants')) {
    const columns = updates.flatMap((u) => u.columns)
    return columns.every((c) => c === 'ktp_image_path') ? 'Foto KTP ditambahkan' : 'Ubah data penyewa'
  }
  // anything else: said as the plain history says it, never left out
  const first = summarizeAuditEntry(entries[0])
  const generic = `${first.actionLabel} ${first.tableLabel.toLowerCase()}`
  return entries.every((e) => e.action === 'update' && summarizeAuditEntry(e).changes.length === 0) ? `${generic} tanpa perubahan isi` : generic
}

export function describeAction(entries: readonly AuditLogEntry[], lookups: ActivityLookups): StaffAction {
  const resolve = resolver(lookups)
  const first = entries[0]
  const shape: Shape = {
    checkIn: entries.some(isLeaseInsert),
    checkOut: entries.some(isLeaseEnd),
    cancel: entries.some(isLeaseCancel),
    rentBill: entries.some(isRentBill) && !entries.some(isLeaseInsert),
    waitlistBooked: entries.some((e) => e.table_name === 'waitlist' && becomes(e, 'status', 'booked')),
  }

  const net = netUpdates(entries)
  // lease notes are said only when nothing else happened: every check-out and correction writes a line there
  const onlyNotes = entries.every((e) => e.table_name === 'leases' && e.action === 'update') && net.every((row) => changedColumns(row.before, row.after).every((c) => c === 'notes'))
  const updates = net.map((row) => ({ row, columns: saidColumns(row, shape, onlyNotes) }))

  const marks: string[] = []
  if (shape.cancel) marks.push('Dibatalkan')
  if (updates.some((u) => u.row.table === 'waitlist' && u.columns.includes('status') && u.row.after.status === 'cancelled')) marks.push('Dibatalkan')
  if (entries.some(isVoid)) marks.push('Tagihan dibatalkan')
  if (entries.some((e) => e.action === 'delete')) marks.push('Dihapus')

  const depositReceived = entries.some((e) => e.table_name === 'payments' && e.action === 'insert' && e.new_data?.kind === 'deposit')
  const corrected = updates.some(({ row, columns }) => columns.some((c) => overwrites(row, c, depositReceived)))
  const title = titleOf(entries, updates, shape, corrected)

  // ----- what was recorded -----
  const details: string[] = []
  const stay = entries.find(isLeaseInsert)
  for (const e of entries) {
    const d = dataOf(e)
    if (e.action === 'delete') {
      const summary = summarizeAuditEntry(e, resolve)
      details.push(`Dihapus: ${join(summary.tableLabel.toLowerCase(), summary.subject)}`)
      continue
    }
    if (e.action !== 'insert') continue
    if (e.table_name === 'invoices') {
      const total = rupiah(d, 'total_amount')
      const discount = num(d, 'discount_amount') ?? 0
      if (isCharge(e)) details.push(`Biaya ${total}${text(d, 'notes') ? `: ${text(d, 'notes')}` : ''}`)
      else {
        const period = formatStay(text(d, 'period_start'), text(d, 'period_end'))
        details.push(join(`${stay ? 'Total' : 'Tagihan'} ${total}${discount > 0 ? ` (sudah dipotong diskon ${formatRupiah(discount)})` : ''}`, period === '-' ? null : period))
      }
    } else if (e.table_name === 'payments') details.push(paymentDetail(e))
    else if (e.table_name === 'expenses') details.push(expenseDetail(e))
    else if (e.table_name === 'lease_addons') details.push(join(`Add-on ${text(d, 'name') ?? ''}`.trim(), rupiah(d, 'amount')))
    else if (e.table_name === 'waitlist') {
      const from = text(d, 'wanted_from')
      details.push(from ? `Mau masuk ${formatDate(from)}` : 'Mau masuk secepatnya')
    }
  }
  if (stay) {
    const d = dataOf(stay)
    const price = rupiah(d, 'price_per_period')
    if (!entries.some(isBill) && price) details.unshift(`Harga ${price} per ${PERIOD_UNIT_LABEL[d.period_type as PeriodType] ?? 'periode'}`)
    const deposit = num(d, 'deposit_amount') ?? 0
    if (deposit > 0 && !entries.some((e) => e.table_name === 'payments' && e.new_data?.kind === 'deposit')) details.push(`Uang jaminan disepakati ${formatRupiah(deposit)}`)
  }
  if (shape.checkOut) {
    const day = text(dataOf(entries.find(isLeaseEnd)!), 'checkout_date')
    if (day) details.unshift(`Keluar ${formatDate(day)}`)
  }
  if (shape.waitlistBooked) details.push('Dari daftar tunggu')

  // ----- what was changed -----
  const changes: string[] = []
  const changedTables = new Set(updates.filter((u) => u.columns.length > 0).map((u) => u.row.table))
  for (const { row, columns } of updates) {
    if (columns.length === 0) continue
    if (row.table === 'invoices' && columns.includes('status') && row.after.status === 'void') {
      changes.push(`Tagihan ${join(text(row.after, 'invoice_number'), rupiah(row.after, 'total_amount'))} dibatalkan`)
    }
    const shown = columns.filter((c) => !(row.table === 'invoices' && c === 'status' && row.after.status === 'void'))
    if (shown.length === 0) continue
    // which payment, bill or expense this is about
    if (row.table === 'payments' || row.table === 'expenses' || row.table === 'invoices') {
      const subject = auditSubject(row.table, row.after, resolve)
      if (subject) details.push(`${AUDIT_TABLE_LABEL[row.table]}: ${subject}`)
    }
    const narrowed = { ...row.before, ...Object.fromEntries(shown.map((c) => [c, row.after[c]])) }
    const lines = summarizeAuditEntry({ table_name: row.table, action: 'update', old_data: row.before, new_data: narrowed }, resolve).changes
    // with several kinds of row, say which one a line belongs to
    const prefix = changedTables.size > 1 && row.table !== 'leases' ? `${AUDIT_TABLE_LABEL[row.table] ?? row.table} · ` : ''
    changes.push(...lines.map((line) => prefix + line))
  }

  // an action that would otherwise say nothing (a status or a note on its own) says what the row says
  if (details.length === 0 && changes.length === 0 && marks.length === 0) {
    for (const row of net) changes.push(...summarizeAuditEntry({ table_name: row.table, action: 'update', old_data: row.before, new_data: row.after }, resolve).changes)
  }

  // ----- where -----
  const leaseId = entries.flatMap(leaseIds)[0] ?? null
  const lease = leaseId ? lookups.leases.get(leaseId) : undefined
  const tenantId = lease?.tenant_id ?? entries.flatMap(tenantIds)[0] ?? null
  const room = lease?.room_id ? lookups.rooms.get(lease.room_id) : undefined
  const propertyId = lease?.property_id ?? text(dataOf(first), 'property_id')
  const property = lookups.properties.size > 1 && propertyId ? lookups.properties.get(propertyId) : undefined
  let place: string | null = join(room ? `Kamar ${room}` : null, tenantId ? lookups.tenants.get(tenantId) : null) || null
  if (!place) place = auditSubject(first.table_name, dataOf(first), resolve)
  // a new expense says its amount and description once, below
  if (!lease && first.table_name === 'expenses' && first.action !== 'update') place = null
  if (property) place = join(place, property)

  return {
    id: first.id,
    at: first.changed_at,
    actorId: first.changed_by,
    actorEmail: first.changed_by_email ?? null,
    title,
    place: place || null,
    details,
    changes,
    marks: [...new Set(marks)],
    leaseId: leaseId && lookups.liveLeases.has(leaseId) ? leaseId : null,
    money: saysMoney(entries, updates),
    changed: corrected || marks.length > 0,
  }
}

// ---------- the list ----------

export function filterActions(actions: StaffAction[], filter: { moneyOnly: boolean; changesOnly: boolean }): StaffAction[] {
  return actions.filter((a) => (!filter.moneyOnly || a.money) && (!filter.changesOnly || a.changed))
}

/** 'HH.mm' in WIB, whatever the device's time zone is. */
export function wibTime(timestamp: string): string {
  const ms = Date.parse(timestamp)
  return Number.isNaN(ms) ? '-' : new Date(ms + 7 * 3600_000).toISOString().slice(11, 16).replace(':', '.')
}

/** 'Hari ini · Jumat, 1 Januari 2027' */
export function dayHeading(day: string, today: string): string {
  const full = formatDate(day, 'EEEE, d MMMM yyyy')
  if (day === today) return `Hari ini · ${full}`
  return day === addDaysISO(today, -1) ? `Kemarin · ${full}` : full
}

/** The actions (newest first) under their WIB day. */
export function byDay(actions: StaffAction[]): { day: string; actions: StaffAction[] }[] {
  const days: { day: string; actions: StaffAction[] }[] = []
  for (const action of actions) {
    const day = wibDay(action.at)
    const last = days[days.length - 1]
    if (last?.day === day) last.actions.push(action)
    else days.push({ day, actions: [action] })
  }
  return days
}
