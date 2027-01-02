/**
 * Turns raw audit_log rows (SPEC 6.3) into short Indonesian lines for the "Riwayat perubahan" card:
 * who, when, and what (table + action + the columns that changed). Pure: no React, no I/O.
 */
import { differenceInCalendarDays } from 'date-fns'
import { isCancelledWithoutStay } from '../../../domain/occupancy'
import { formatCheckout, formatDate, formatDateTime, formatNumber, formatRupiah, formatUsd, parseDate } from '../../../lib/format'
import {
  ADDON_BILLING_LABEL,
  EXPENSE_CATEGORY_LABEL,
  GENDER_LABEL,
  ID_TYPE_LABEL,
  INVOICE_STATUS_LABEL,
  LEASE_STATUS_LABEL,
  MEMBER_ROLE_LABEL,
  PAYMENT_KIND_LABEL,
  PAYMENT_METHOD_LABEL,
  PERIOD_TYPE_LABEL,
  INVOICE_TYPE_LABEL,
  PERIOD_UNIT_LABEL,
  ROOM_STATUS_LABEL,
  WAITLIST_STATUS_LABEL,
  HISTORY_INCOME_STATUS_LABEL,
  type AuditAction,
  type AuditLogEntry,
  type OrganizationMember,
} from '../../../types/db'
import { SCAN_ENGINE_LABEL } from '../../scanner/engine'

export const AUDIT_TABLE_LABEL: Record<string, string> = {
  payments: 'Pembayaran',
  invoices: 'Tagihan',
  expenses: 'Pengeluaran',
  leases: 'Sewa',
  lease_addons: 'Add-on sewa',
  properties: 'Kos',
  rooms: 'Kamar',
  addon_catalog: 'Katalog add-on',
  tenants: 'Penyewa',
  organization_members: 'Anggota',
  invitations: 'Undangan',
  organizations: 'Organisasi',
  waitlist: 'Daftar tunggu',
  history_income: 'Data historis',
}

export const AUDIT_ACTION_LABEL: Record<AuditAction, string> = {
  insert: 'Tambah',
  update: 'Ubah',
  delete: 'Hapus',
}

/** Shown when a change was not made by a signed-in member (SQL editor, maintenance). */
export const SYSTEM_ACTOR = 'Sistem/Operator'
/** A member who has since been removed and whose email is unknown. */
export const FORMER_MEMBER_ACTOR = 'Mantan anggota'

const MONEY_COLUMNS = new Set([
  'amount',
  'price_per_period',
  'deposit_amount',
  'total_amount',
  'base_amount',
  'addons_amount',
  'extra_amount',
  'discount_amount',
  'price_daily',
  'price_weekly',
  'price_monthly',
  'default_price',
  'max_price',
])

/** Bookkeeping columns that never say anything to the owner. */
const IGNORED_COLUMNS = new Set(['id', 'org_id', 'created_at', 'updated_at', 'created_by'])

/** Long free text: say that it changed instead of quoting it. */
const TEXT_COLUMNS = new Set(['notes', 'tenant_prefill'])

/**
 * Ends of a stay, stored as the LAST NIGHT: shown as the check-out day, last night + 1 (SPEC 7.3). checkout_date is
 * already the real check-out day and is shown as is.
 */
const LAST_NIGHT_COLUMNS = new Set(['end_date', 'period_end'])

/** Storage paths: added / replaced / removed. */
const FILE_COLUMNS = new Set(['ktp_image_path', 'receipt_path', 'logo_path'])

const COLUMN_LABEL: Record<string, string> = {
  amount: 'Jumlah',
  price_per_period: 'Harga sewa',
  deposit_amount: 'Deposit',
  total_amount: 'Total',
  base_amount: 'Sewa dasar',
  addons_amount: 'Add-on',
  extra_amount: 'Tambahan',
  discount_amount: 'Diskon',
  price_daily: 'Harga harian',
  price_weekly: 'Harga mingguan',
  price_monthly: 'Harga bulanan',
  default_price: 'Harga',
  max_price: 'Harga maks.',
  wanted_from: 'Mulai',
  room_note: 'Preferensi kamar',
  payment_info: 'Info rekening',
  status: 'Status',
  period_type: 'Jenis sewa',
  invoice_type: 'Jenis tagihan',
  method: 'Metode',
  kind: 'Jenis',
  category: 'Kategori',
  billing: 'Penagihan',
  role: 'Peran',
  input_only: 'Hanya input',
  can_correct: 'Boleh koreksi harga & tanggal',
  paid_at: 'Tanggal bayar',
  expense_date: 'Tanggal',
  start_date: 'Mulai',
  end_date: 'Check-out',
  checkout_date: 'Checkout',
  // SPEC 7.8: already a check-out day (the day the tenant leaves), shown as is
  planned_checkout_date: 'Rencana keluar',
  period_start: 'Awal periode',
  period_end: 'Check-out periode',
  due_date: 'Jatuh tempo',
  quantity: 'Jumlah periode',
  invoice_number: 'Nomor',
  name: 'Nama',
  full_name: 'Nama',
  description: 'Deskripsi',
  vendor: 'Vendor',
  property_id: 'Kos',
  room_id: 'Kamar',
  tenant_id: 'Penyewa',
  lease_id: 'Sewa',
  invoice_id: 'Tagihan',
  user_id: 'Pengguna',
  email: 'Email',
  label: 'Untuk',
  invited_by: 'Diundang oleh',
  accepted_by: 'Diterima oleh',
  accepted_at: 'Diterima',
  expires_at: 'Berlaku s/d',
  address: 'Alamat',
  floor: 'Lantai',
  phone: 'HP',
  nik: 'NIK',
  tenant_prefill: 'Data scan KTP',
  id_type: 'Jenis identitas',
  id_number: 'Nomor identitas',
  nationality: 'Kewarganegaraan',
  gender: 'Jenis kelamin',
  birth_place: 'Tempat lahir',
  birth_date: 'Tanggal lahir',
  religion: 'Agama',
  marital_status: 'Status kawin',
  occupation: 'Pekerjaan',
  emergency_contact_name: 'Kontak darurat',
  emergency_contact_phone: 'HP kontak darurat',
  ktp_image_path: 'Foto KTP',
  receipt_path: 'Foto struk',
  logo_path: 'Logo kos',
  // SPEC 7.11
  vehicle_plate: 'No. kendaraan',
  // SPEC 7.17
  claude_credit_monthly_usd: 'Kredit Claude per bulan',
  claude_credit_renewal_day: 'Tanggal pembaruan kredit',
  // SPEC 7.19
  ktp_scan_engine: 'Pembaca Scan KTP',
  notes: 'Catatan',
  // SPEC 7.34
  remark: 'Alasan',
}

/** Money first (what the owner checks), then terms and dates; anything else after, alphabetically. */
const COLUMN_ORDER = [
  ...MONEY_COLUMNS,
  'payment_info',
  'status',
  'period_type',
  'invoice_type',
  'method',
  'kind',
  'category',
  'role',
  'paid_at',
  'expense_date',
  'start_date',
  'wanted_from',
  'end_date',
  'checkout_date',
  'planned_checkout_date',
  // an invoice moved by 'Ubah tanggal mulai' (SPEC 7.6) reads start, check-out, due date
  'period_start',
  'period_end',
  'due_date',
  'room_id',
  'property_id',
  'tenant_id',
]

const ENUM_LABELS: Record<string, Record<string, string>> = {
  period_type: PERIOD_TYPE_LABEL,
  invoice_type: INVOICE_TYPE_LABEL,
  method: PAYMENT_METHOD_LABEL,
  kind: PAYMENT_KIND_LABEL,
  category: EXPENSE_CATEGORY_LABEL,
  billing: ADDON_BILLING_LABEL,
  role: MEMBER_ROLE_LABEL,
  gender: GENDER_LABEL,
  id_type: ID_TYPE_LABEL,
  ktp_scan_engine: SCAN_ENGINE_LABEL,
}

const STATUS_LABELS: Record<string, Record<string, string>> = {
  invoices: INVOICE_STATUS_LABEL,
  leases: LEASE_STATUS_LABEL,
  rooms: ROOM_STATUS_LABEL,
  waitlist: WAITLIST_STATUS_LABEL,
  history_income: HISTORY_INCOME_STATUS_LABEL,
}

/** Resolves a referenced id (room_id, tenant_id, user_id, ...) to a readable name; null when unknown. */
export type RefResolver = (column: string, id: string) => string | null

export interface AuditSummary {
  /** 'Pembayaran' (falls back to the raw table name) */
  tableLabel: string
  action: AuditAction
  /** 'Tambah' | 'Ubah' | 'Hapus' */
  actionLabel: string
  /** which row: 'INV-2026-0001 · Rp 1.500.000', 'Budi Santoso', 'Kamar A1' */
  subject: string | null
  /** one line per changed column (updates only): 'Jumlah: Rp 1.500.000 → Rp 1.000.000' */
  changes: string[]
}

type Data = Record<string, unknown>

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T/
const MAX_TEXT = 40

function truncate(text: string, max = MAX_TEXT): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === ''
}

function asMoney(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  return null
}

function columnLabel(column: string): string {
  return COLUMN_LABEL[column] ?? column.replace(/_/g, ' ')
}

/** One value as the owner would say it; null when it cannot be shown (an unresolved id). */
export function formatAuditValue(table: string, column: string, value: unknown, resolve?: RefResolver): string | null {
  // SPEC 7.41: a member or a code without a kos is for all of them
  if (column === 'property_id' && (table === 'organization_members' || table === 'invitations') && isEmpty(value)) return 'Semua kos'
  if (isEmpty(value)) return '–'
  if (MONEY_COLUMNS.has(column)) {
    const n = asMoney(value)
    if (n !== null) return formatRupiah(n)
  }
  // SPEC 7.17: the monthly Claude credit is in US$, not Rupiah
  if (column === 'claude_credit_monthly_usd') {
    const n = Number(value)
    if (Number.isFinite(n)) return formatUsd(n)
  }
  if (typeof value === 'string') {
    if (column === 'status') return STATUS_LABELS[table]?.[value] ?? value
    const enumLabel = ENUM_LABELS[column]?.[value]
    if (enumLabel) return enumLabel
    if (column.endsWith('_id') || column === 'invited_by' || column === 'accepted_by') return resolve?.(column, value) ?? null
    if (DATE_RE.test(value)) return LAST_NIGHT_COLUMNS.has(column) ? formatCheckout(value) : formatDate(value)
    if (TIMESTAMP_RE.test(value)) return formatDateTime(value)
    return truncate(value)
  }
  if (typeof value === 'number') return formatNumber(value)
  if (typeof value === 'boolean') return value ? 'Ya' : 'Tidak'
  return truncate(JSON.stringify(value))
}

function sameValue(a: unknown, b: unknown): boolean {
  if (isEmpty(a) && isEmpty(b)) return true
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b)
  if (asMoney(a) !== null && asMoney(b) !== null && typeof a !== typeof b) return asMoney(a) === asMoney(b)
  return a === b
}

function orderColumns(columns: string[]): string[] {
  const rank = (c: string) => {
    const i = COLUMN_ORDER.indexOf(c)
    return i === -1 ? COLUMN_ORDER.length : i
  }
  return [...columns].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

/** Changed columns of an update, most important first. */
export function changedColumns(oldData: Data | null, newData: Data | null): string[] {
  if (!oldData || !newData) return []
  const keys = new Set([...Object.keys(oldData), ...Object.keys(newData)])
  const changed = [...keys].filter((k) => !IGNORED_COLUMNS.has(k) && !sameValue(oldData[k], newData[k]))
  return orderColumns(changed)
}

function describeChange(table: string, column: string, before: unknown, after: unknown, resolve?: RefResolver): string {
  const label = columnLabel(column)
  if (FILE_COLUMNS.has(column)) {
    if (isEmpty(before)) return `${label} ditambahkan`
    if (isEmpty(after)) return `${label} dihapus`
    return `${label} diganti`
  }
  if (TEXT_COLUMNS.has(column)) return `${label} diubah`
  const from = formatAuditValue(table, column, before, resolve)
  const to = formatAuditValue(table, column, after, resolve)
  if (from === null || to === null) return `${label} diubah`
  return `${label}: ${from} → ${to}`
}

function str(data: Data, key: string): string | null {
  const v = data[key]
  return typeof v === 'string' && v.trim() ? v : null
}

function money(data: Data, key: string): string | null {
  const n = asMoney(data[key])
  return n === null ? null : formatRupiah(n)
}

function enumText(map: Record<string, string>, value: string | null): string | null {
  return value ? (map[value] ?? value) : null
}

/** "Hanya input" / "Boleh koreksi harga & tanggal" of a member or an invitation code, for those that are on */
function staffAccess(data: Data): string[] {
  return (['input_only', 'can_correct'] as const).filter((key) => data[key] === true).map((key) => COLUMN_LABEL[key])
}

function join(...parts: (string | null | undefined)[]): string | null {
  const kept = parts.filter((p): p is string => Boolean(p))
  return kept.length > 0 ? kept.join(' · ') : null
}

/** Which row the entry is about, from the row's own data (new for insert/update, old for delete). */
export function auditSubject(table: string, data: Data | null, resolve?: RefResolver): string | null {
  if (!data) return null
  const ref = (column: string) => {
    const id = str(data, column)
    return id ? (resolve?.(column, id) ?? null) : null
  }
  switch (table) {
    case 'payments':
      return join(money(data, 'amount'), enumText(PAYMENT_KIND_LABEL, str(data, 'kind')), enumText(PAYMENT_METHOD_LABEL, str(data, 'method')))
    case 'invoices':
      return join(str(data, 'invoice_number'), money(data, 'total_amount'))
    case 'expenses':
      return join(truncate(str(data, 'description') ?? ''), money(data, 'amount'))
    case 'leases': {
      const room = ref('room_id')
      const tenant = ref('tenant_id')
      const terms = [enumText(PERIOD_TYPE_LABEL, str(data, 'period_type')), money(data, 'price_per_period')].filter(Boolean).join(' ')
      return join(tenant, room ? `Kamar ${room}` : null, terms)
    }
    case 'lease_addons':
      return join(str(data, 'name'), money(data, 'amount'))
    case 'rooms': {
      const name = str(data, 'name')
      return join(name ? `Kamar ${name}` : null, ref('property_id'))
    }
    case 'addon_catalog':
      return join(str(data, 'name'), money(data, 'default_price'))
    case 'tenants':
      return str(data, 'full_name')
    // a code, and the member who joins with it, can carry "Hanya input" and "Boleh koreksi" from the start (SPEC 7.40),
    // and one kos (SPEC 7.41)
    case 'organization_members':
      return join(str(data, 'email') ?? ref('user_id'), enumText(MEMBER_ROLE_LABEL, str(data, 'role')), ...staffAccess(data), ref('property_id'))
    case 'invitations':
      return join(str(data, 'label') ?? str(data, 'email'), enumText(MEMBER_ROLE_LABEL, str(data, 'role')), ...staffAccess(data), ref('property_id'))
    case 'waitlist': {
      const qty = asMoney(data.quantity)
      const type = str(data, 'period_type')
      const unit = type ? PERIOD_UNIT_LABEL[type as keyof typeof PERIOD_UNIT_LABEL] : null
      return join(str(data, 'name'), qty !== null && unit ? `${qty} ${unit}` : null)
    }
    case 'history_income':
      return join(str(data, 'room_label'), str(data, 'tenant_name'), money(data, 'amount'))
    case 'properties':
    case 'organizations':
      return str(data, 'name')
    default:
      return str(data, 'name')
  }
}

/** True when the lease row is cancelled without a night stayed (isCancelledWithoutStay): end_date has no check-out day. */
function cancelledWithoutStay(data: Data | null): boolean {
  const status = data?.status
  const start = data?.start_date
  const end = data?.end_date
  return status === 'cancelled' && typeof start === 'string' && typeof end === 'string' && isCancelledWithoutStay({ status, start_date: start, end_date: end })
}

/**
 * Columns an update entry lists: a lease checkout sets checkout_date (the real check-out day) and cuts end_date in
 * the same write, so the end_date line is left out: it would show a second check-out day (end_date + 1), one day
 * off for rows written before end_date became checkout_date - 1, or clamped to start_date. A cancel before any night
 * was stayed only clamps end_date to start_date for the DB (SPEC 7.3), so its end_date line is left out too.
 */
function shownColumns(table: string, oldData: Data | null, newData: Data | null): string[] {
  const cols = changedColumns(oldData, newData)
  if (table !== 'leases') return cols
  return cols.includes('checkout_date') || cancelledWithoutStay(newData) ? cols.filter((c) => c !== 'end_date') : cols
}

/** Table, action, row and (for updates) the changed columns of one audit_log row. */
export function summarizeAuditEntry(entry: Pick<AuditLogEntry, 'table_name' | 'action' | 'old_data' | 'new_data'>, resolve?: RefResolver): AuditSummary {
  const table = entry.table_name
  const data = entry.action === 'delete' ? entry.old_data : (entry.new_data ?? entry.old_data)
  const changes =
    entry.action === 'update'
      ? shownColumns(table, entry.old_data, entry.new_data).map((c) => describeChange(table, c, entry.old_data?.[c], entry.new_data?.[c], resolve))
      : []
  return {
    tableLabel: AUDIT_TABLE_LABEL[table] ?? table,
    action: entry.action,
    actionLabel: AUDIT_ACTION_LABEL[entry.action] ?? entry.action,
    subject: auditSubject(table, data, resolve),
    changes,
  }
}

/**
 * user_id → email for everyone who appears in the log: current members, plus members who were removed
 * since (their organization_members rows are in the log too).
 */
export function memberEmails(members: Pick<OrganizationMember, 'user_id' | 'email'>[], entries: Pick<AuditLogEntry, 'table_name' | 'old_data' | 'new_data'>[] = []): Map<string, string> {
  const map = new Map<string, string>()
  for (const e of entries) {
    if (e.table_name !== 'organization_members') continue
    for (const d of [e.old_data, e.new_data]) {
      const userId = d && typeof d.user_id === 'string' ? d.user_id : null
      const email = d && typeof d.email === 'string' && d.email ? d.email : null
      if (userId && email && !map.has(userId)) map.set(userId, email)
    }
  }
  for (const m of members) if (m.email) map.set(m.user_id, m.email)
  return map
}

/**
 * Who made the change: the e-mail stored on the row itself (survives removing the member), else the member lookup,
 * else 'Mantan anggota'; 'Sistem/Operator' without a signed-in user.
 */
export function actorLabel(changedBy: string | null, emails: Map<string, string>, changedByEmail?: string | null): string {
  const stored = changedByEmail?.trim()
  if (stored) return stored
  if (!changedBy) return SYSTEM_ACTOR
  return emails.get(changedBy) ?? FORMER_MEMBER_ACTOR
}

/** 'baru saja', '5 menit lalu', '3 jam lalu', 'kemarin', '4 hari lalu'; null after a week (show the date only). */
export function relativeTime(iso: string, now: Date = new Date()): string | null {
  const d = parseDate(iso)
  if (!d) return null
  const seconds = Math.floor((now.getTime() - d.getTime()) / 1000)
  if (seconds < 60) return 'baru saja'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} menit lalu`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} jam lalu`
  const days = differenceInCalendarDays(now, d)
  if (days <= 1) return 'kemarin'
  if (days < 7) return `${days} hari lalu`
  return null
}

/** '3 jam lalu · 12 Okt 2026, 11.05' (just the date and time when older than a week). */
export function whenLabel(iso: string, now: Date = new Date()): string {
  const rel = relativeTime(iso, now)
  const at = formatDateTime(iso)
  return rel ? `${rel} · ${at}` : at
}
