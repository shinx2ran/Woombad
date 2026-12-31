/**
 * What a queued record says, in words (SPEC 7.35, phase 2): the table's noun, the amount, the date, and the people and
 * room behind it where the device's copy knows them. Pure; the page looks the names up and passes them in.
 */
import type { Invoice, Lease, PaymentKind, Room, Tenant } from '../../types/db'
import { PAYMENT_METHOD_LABEL } from '../../types/db'
import { formatCheckout, formatDate, formatRupiah } from '../../lib/format'
import type { OutboxEntry } from '../../lib/offline/outbox'

/** Rows found for the entries of the list; whatever is missing is simply left out of the text. */
export interface OutboxNames {
  tenants: ReadonlyMap<string, Pick<Tenant, 'id' | 'full_name'>>
  rooms: ReadonlyMap<string, Pick<Room, 'id' | 'name'>>
  leases: ReadonlyMap<string, Pick<Lease, 'id' | 'tenant_id' | 'room_id'>>
  invoices: ReadonlyMap<string, Pick<Invoice, 'id' | 'invoice_number' | 'lease_id'>>
}

export const EMPTY_NAMES: OutboxNames = { tenants: new Map(), rooms: new Map(), leases: new Map(), invoices: new Map() }

export interface EntryText {
  /** e.g. "Pembayaran sewa Rp 500.000" */
  title: string
  /** who / where / when, e.g. ["Budi", "Kamar A1", "19 Des 2026"] */
  details: string[]
}

const PAYMENT_NOUN: Record<PaymentKind, string> = { rent: 'Pembayaran sewa', deposit: 'Uang jaminan', other: 'Pemasukan lain' }

/**
 * Columns a queued update may carry, in the owner's words. A column that is not listed is never shown by its name: it
 * is counted ("2 kolom lain").
 */
const COLUMN_LABEL: Record<string, string> = {
  full_name: 'nama',
  name: 'nama',
  phone: 'No. HP',
  notes: 'catatan',
  amount: 'jumlah',
  expense_date: 'tanggal',
  description: 'keterangan',
  end_date: 'tanggal selesai',
  deposit_amount: 'deposit',
  vehicle_plate: 'no. kendaraan',
  planned_checkout_date: 'rencana keluar',
  status: 'status',
  total_amount: 'total',
  discount_amount: 'diskon',
  extra_amount: 'biaya lain',
  category: 'kategori',
  vendor: 'penjual',
  address: 'alamat',
  occupation: 'pekerjaan',
  gender: 'jenis kelamin',
  birth_date: 'tanggal lahir',
  birth_place: 'tempat lahir',
  nik: 'NIK',
  id_number: 'no. identitas',
  emergency_contact_name: 'kontak darurat',
  emergency_contact_phone: 'no. HP kontak darurat',
}

/** Columns whose number is a sum of money. */
const MONEY_COLUMN: ReadonlySet<string> = new Set(['amount', 'deposit_amount', 'total_amount', 'discount_amount', 'extra_amount'])

/** A column in the owner's words ("tanggal selesai"); an unlisted column is shown by its own name, underscores as spaces. */
export function columnLabel(key: string): string {
  return COLUMN_LABEL[key] ?? key.replace(/_/g, ' ')
}

/** A column's value as a person reads it: money in Rupiah, a date as a date, nothing as "(kosong)". */
export function describeFieldValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '(kosong)'
  if (MONEY_COLUMN.has(key) && (typeof value === 'number' || typeof value === 'string')) return formatRupiah(Number(value))
  if (/_date$/.test(key) && typeof value === 'string') return formatDate(value)
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : Number(value ?? 0) || 0)

/** The tenant and room of a lease, as "Budi" and "Kamar A1". */
function leaseParty(leaseId: string | null, names: OutboxNames): string[] {
  const lease = leaseId ? names.leases.get(leaseId) : undefined
  if (!lease) return []
  const tenant = names.tenants.get(lease.tenant_id)
  const room = names.rooms.get(lease.room_id)
  return [tenant?.full_name, room ? `Kamar ${room.name}` : null].filter((x): x is string => Boolean(x))
}

/** "tanggal selesai sampai 31 Des 2026, deposit Rp 500.000, 2 kolom lain": what an update changes. */
function patchSummary(patch: Record<string, unknown>): string {
  const parts: string[] = []
  let others = 0
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'updated_at') continue
    const label = COLUMN_LABEL[key]
    if (!label) {
      others++
      continue
    }
    if (key === 'end_date') parts.push(`${label} sampai ${formatCheckout(str(value))}`)
    else if (MONEY_COLUMN.has(key) && typeof value === 'number') parts.push(`${label} ${formatRupiah(value)}`)
    else parts.push(label)
  }
  if (others > 0) parts.push(`${others} kolom lain`)
  return parts.length > 0 ? `Mengubah ${parts.join(', ')}` : ''
}

export function describeOutboxEntry(entry: OutboxEntry, names: OutboxNames = EMPTY_NAMES): EntryText {
  const insert = entry.kind === 'insert'
  const row = ((entry.shown ?? entry.row ?? {}) as Record<string, unknown>)
  // an update only carries its patch: the row it changes is looked up by id
  const patch = (entry.patch ?? {}) as Record<string, unknown>
  const details: string[] = []
  const add = (...items: (string | null | undefined | false)[]) => {
    for (const item of items) if (item) details.push(item)
  }
  const change = !insert ? patchSummary(patch) : ''
  // the proof photo of a payment (SPEC 7.36), sent before it; its action label says which tap it belongs to
  if (entry.kind === 'upload') return { title: 'Foto bukti bayar', details: [] }

  switch (entry.table) {
    case 'payments': {
      const kind = (row.kind as PaymentKind | undefined) ?? 'rent'
      const invoice = names.invoices.get(String(row.invoice_id ?? ''))
      add(...leaseParty(str(row.lease_id), names), invoice?.invoice_number, str(row.paid_at) && formatDate(str(row.paid_at)), PAYMENT_METHOD_LABEL[row.method as keyof typeof PAYMENT_METHOD_LABEL])
      return { title: `${PAYMENT_NOUN[kind] ?? 'Pembayaran'} ${formatRupiah(num(row.amount))}`, details }
    }
    case 'expenses': {
      const amount = insert ? num(row.amount) : patch.amount !== undefined ? num(patch.amount) : null
      const date = str(row.expense_date) ?? str(patch.expense_date)
      add(str(row.description) ?? str(patch.description), date && formatDate(date), change)
      return { title: `${insert ? 'Pengeluaran' : 'Ubah pengeluaran'}${amount === null ? '' : ` ${formatRupiah(amount)}`}`, details }
    }
    case 'invoices': {
      const charge = row.invoice_type === 'charge'
      const lease = names.invoices.get(entry.rowId)?.lease_id ?? str(row.lease_id)
      add(str(row.invoice_number) ?? names.invoices.get(entry.rowId)?.invoice_number, ...leaseParty(lease, names), insert && str(row.due_date) && `jatuh tempo ${formatDate(str(row.due_date))}`, change)
      return { title: insert ? `${charge ? 'Biaya tambahan' : 'Tagihan sewa'} ${formatRupiah(num(row.total_amount))}` : 'Ubah tagihan', details }
    }
    case 'tenants': {
      const tenant = names.tenants.get(entry.rowId)
      add(str(row.full_name) ?? str(patch.full_name) ?? tenant?.full_name, str(row.phone), change)
      return { title: insert ? 'Penghuni baru' : 'Ubah data penghuni', details }
    }
    case 'leases': {
      const lease = names.leases.get(entry.rowId)
      const tenant = names.tenants.get(str(row.tenant_id) ?? lease?.tenant_id ?? '')
      const room = names.rooms.get(str(row.room_id) ?? lease?.room_id ?? '')
      add(tenant?.full_name, room && `Kamar ${room.name}`, insert && str(row.start_date) && `mulai ${formatDate(str(row.start_date))}`, change)
      return { title: insert ? 'Sewa baru' : 'Ubah sewa', details }
    }
    case 'lease_addons': {
      add(...leaseParty(str(row.lease_id), names), str(row.name), change)
      return { title: insert ? `Biaya tambahan sewa ${formatRupiah(num(row.amount))}` : 'Ubah biaya tambahan sewa', details }
    }
    case 'intake_messages': {
      const text = str(row.content)
      add(text && (text.length > 60 ? `${text.slice(0, 59)}…` : text))
      return { title: 'Pesan chat Catat', details }
    }
    case 'waitlist': {
      add(str(row.name) ?? str(patch.name), change)
      return { title: insert ? 'Daftar tunggu' : 'Ubah daftar tunggu', details }
    }
    default:
      return { title: `${insert ? 'Tambah' : 'Ubah'} data (${entry.table})`, details }
  }
}

/** Ids the names of a list of entries are looked up by. */
export function referencedIds(entries: readonly OutboxEntry[]): { leases: string[]; invoices: string[]; tenants: string[]; rooms: string[] } {
  const leases = new Set<string>()
  const invoices = new Set<string>()
  const tenants = new Set<string>()
  const rooms = new Set<string>()
  for (const entry of entries) {
    const row = ((entry.shown ?? entry.row ?? {}) as Record<string, unknown>)
    const patch = (entry.patch ?? {}) as Record<string, unknown>
    const take = (set: Set<string>, value: unknown) => {
      if (typeof value === 'string' && value) set.add(value)
    }
    take(leases, row.lease_id)
    take(invoices, row.invoice_id)
    take(tenants, row.tenant_id)
    take(rooms, row.room_id)
    take(tenants, patch.tenant_id)
    take(rooms, patch.room_id)
    if (entry.table === 'leases') take(leases, entry.rowId)
    if (entry.table === 'invoices') take(invoices, entry.rowId)
    if (entry.table === 'tenants') take(tenants, entry.rowId)
  }
  return { leases: [...leases], invoices: [...invoices], tenants: [...tenants], rooms: [...rooms] }
}
