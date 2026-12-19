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

/** Columns a queued update may carry, in words (the ones the queue accepts; anything else is shown by its column name). */
const COLUMN_LABEL: Record<string, string> = {
  end_date: 'tanggal akhir',
  deposit_amount: 'uang jaminan',
  notes: 'catatan',
  vehicle_plate: 'no. kendaraan',
  planned_checkout_date: 'rencana keluar',
  status: 'status',
  amount: 'jumlah',
  full_name: 'nama',
  phone: 'telepon',
  total_amount: 'total',
  discount_amount: 'diskon',
  extra_amount: 'biaya lain',
  expense_date: 'tanggal',
  description: 'keterangan',
  category: 'kategori',
  vendor: 'penjual',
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

/** "tanggal akhir sampai 31 Des 2026, uang jaminan Rp 500.000": what an update changes. */
function patchSummary(patch: Record<string, unknown>): string {
  const parts = Object.entries(patch)
    .filter(([key]) => key !== 'updated_at')
    .map(([key, value]) => {
      const label = COLUMN_LABEL[key] ?? key
      if (key === 'end_date') return `${label} sampai ${formatCheckout(str(value))}`
      if (key === 'status') return `${label} ${String(value)}`
      if (typeof value === 'number') return `${label} ${formatRupiah(value)}`
      return label
    })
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
