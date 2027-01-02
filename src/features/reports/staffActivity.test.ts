import { describe, expect, it } from 'vitest'
import type { AuditAction, AuditLogEntry } from '../../types/db'
import {
  ACTION_GAP_MS,
  buildLookups,
  byDay,
  completeGroups,
  dayHeading,
  describeAction,
  filterActions,
  groupActions,
  parseStaffRange,
  staffLogOptions,
  staffPeople,
  staffRangeDays,
  stayMovesOptions,
  wibTime,
} from './staffActivity'
import { applyListOptions } from '../../lib/repo'

type Data = Record<string, unknown>

// 10.00 WIB on 5 Jan 2027
const T0 = Date.parse('2027-01-05T03:00:00.000Z')
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString()

let n = 0
const row = (seconds: number, table: string, action: AuditAction, rowId: string, before: Data | null, after: Data | null, by = 'staff-1'): AuditLogEntry => ({
  id: `a${++n}`,
  org_id: 'org',
  table_name: table,
  row_id: rowId,
  action,
  changed_by: by,
  changed_by_email: `${by}@contoh.id`,
  changed_at: at(seconds),
  old_data: before,
  new_data: after,
})
const insert = (s: number, table: string, id: string, data: Data, by?: string) => row(s, table, 'insert', id, null, data, by)
const update = (s: number, table: string, id: string, before: Data, patch: Data, by?: string) => row(s, table, 'update', id, before, { ...before, ...patch }, by)
const remove = (s: number, table: string, id: string, data: Data) => row(s, table, 'delete', id, data, null)

const lease: Data = { property_id: 'k', room_id: 'r1', tenant_id: 't1', period_type: 'daily', price_per_period: 250_000, deposit_amount: 100_000, start_date: '2027-01-05', end_date: '2027-01-06', status: 'active', checkout_date: null, notes: null }
const bill: Data = { lease_id: 'l1', property_id: 'k', invoice_number: 'INV-1', invoice_type: 'rent', period_start: '2027-01-05', period_end: '2027-01-06', total_amount: 500_000, base_amount: 500_000, discount_amount: 0, status: 'unpaid' }
const pay = (over: Data = {}): Data => ({ lease_id: 'l1', invoice_id: 'i1', amount: 500_000, paid_at: '2027-01-05', method: 'cash', kind: 'rent', notes: null, ...over })

const lookups = buildLookups({
  leases: [
    { id: 'l1', room_id: 'r1', tenant_id: 't1', property_id: 'k' },
    { id: 'l2', room_id: 'r2', tenant_id: 't2', property_id: 'k' },
  ],
  rooms: [{ id: 'r1', name: 'A1' }, { id: 'r2', name: 'A2' }],
  tenants: [{ id: 't1', full_name: 'Tamu Satu' }, { id: 't2', full_name: 'Tamu Dua' }],
  properties: [{ id: 'k', name: 'Kos Contoh' }],
  history: [],
})

/** as the page gets them: newest first */
const actionsOf = (rows: AuditLogEntry[]) => groupActions([...rows].reverse()).map((g) => describeAction(g, lookups))

const checkInRows = () => [
  insert(0, 'tenants', 't1', { full_name: 'Tamu Satu', property_id: 'k' }),
  insert(2, 'leases', 'l1', lease),
  insert(4, 'invoices', 'i1', bill),
  insert(6, 'payments', 'p1', pay()),
  update(6.01, 'invoices', 'i1', bill, { status: 'paid' }),
  insert(8, 'payments', 'p2', pay({ invoice_id: null, amount: 100_000, kind: 'deposit', method: 'transfer' })),
  update(10, 'waitlist', 'w1', { name: 'Tamu Satu', status: 'waiting', lease_id: null, quantity: 2, period_type: 'daily' }, { status: 'booked', lease_id: 'l1' }),
  update(25, 'tenants', 't1', { full_name: 'Tamu Satu', ktp_image_path: null }, { ktp_image_path: 'org/t1.jpg' }),
]

describe('one action, one line', () => {
  it('a check-in with new tenant, bill, two payments, waitlist entry and KTP photo is one "Check-in"', () => {
    const actions = actionsOf(checkInRows())
    expect(actions).toHaveLength(1)
    const [a] = actions
    expect(a.title).toBe('Check-in')
    expect(a.place).toBe('Kamar A1 · Tamu Satu')
    expect(a.details).toEqual(['Total Rp 500.000 · 5 Jan – 7 Jan 2027', 'Dibayar Rp 500.000 tunai', 'Uang jaminan diterima Rp 100.000 transfer', 'Dari daftar tunggu'])
    expect(a.changes).toEqual([])
    expect(a.marks).toEqual([])
    expect(a).toMatchObject({ leaseId: 'l1', money: true, changed: false, at: at(0), actorEmail: 'staff-1@contoh.id' })
  })

  it('a booking for a later day says so', () => {
    const [a] = actionsOf([insert(0, 'leases', 'l1', { ...lease, start_date: '2027-01-09', end_date: '2027-01-09', deposit_amount: 0 })])
    expect(a.title).toBe('Pesan kamar (masuk 9 Jan 2027)')
    expect(a.details).toEqual(['Harga Rp 250.000 per malam'])
  })

  it('a payment with the status the database writes after it is one line without the status', () => {
    const actions = actionsOf([insert(0, 'payments', 'p1', pay({ method: 'qris', amount: 200_000 })), update(0.01, 'invoices', 'i1', bill, { status: 'partial' })])
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({ title: 'Terima pembayaran', details: ['Dibayar Rp 200.000 QRIS'], changes: [], money: true, changed: false, leaseId: 'l1' })
  })

  it('says the date of money that is dated another day', () => {
    const [a] = actionsOf([insert(0, 'payments', 'p1', pay({ paid_at: '2027-01-03' }))])
    expect(a.details).toEqual(['Dibayar Rp 500.000 tunai (bertanggal 3 Jan 2027)'])
  })

  it('two rent payments of one bill seconds apart are two actions', () => {
    const actions = actionsOf([insert(0, 'payments', 'p1', pay({ amount: 100_000 })), insert(3, 'payments', 'p2', pay({ amount: 100_000 }))])
    expect(actions.map((a) => a.title)).toEqual(['Terima pembayaran', 'Terima pembayaran'])
  })

  it('joins rows up to the gap and splits beyond it', () => {
    const deposit = pay({ invoice_id: null, kind: 'deposit', amount: 100_000 })
    const gap = ACTION_GAP_MS / 1000
    expect(actionsOf([insert(0, 'payments', 'p1', pay()), insert(gap, 'payments', 'p2', deposit)])).toHaveLength(1)
    expect(actionsOf([insert(0, 'payments', 'p1', pay()), insert(gap + 0.001, 'payments', 'p2', deposit)])).toHaveLength(2)
  })

  it('a charge right after an extension is its own line', () => {
    const next = { ...bill, invoice_number: 'INV-2', period_start: '2027-01-07', period_end: '2027-01-07', total_amount: 250_000 }
    const actions = actionsOf([
      insert(0, 'invoices', 'i2', next),
      update(1, 'leases', 'l1', lease, { end_date: '2027-01-07' }),
      insert(2, 'payments', 'p2', pay({ invoice_id: 'i2', amount: 250_000 })),
      insert(12, 'invoices', 'i3', { ...bill, invoice_type: 'charge', invoice_number: 'INV-3', total_amount: 50_000, notes: 'Kunci hilang' }),
    ])
    expect(actions.map((a) => a.title)).toEqual(['Biaya tambahan', 'Perpanjang sewa'])
    expect(actions[0].details).toEqual(['Biaya Rp 50.000: Kunci hilang'])
    expect(actions[1].details).toEqual(['Tagihan Rp 250.000 · 7 Jan – 8 Jan 2027', 'Dibayar Rp 250.000 tunai'])
    // the later end follows from the extension: not a change of saved data
    expect(actions[1]).toMatchObject({ changes: [], changed: false, money: true })
  })

  it('never joins two people, two stays, or two general expenses', () => {
    expect(actionsOf([insert(0, 'payments', 'p1', pay()), insert(1, 'payments', 'p2', pay({ kind: 'deposit', invoice_id: null }), 'staff-2')])).toHaveLength(2)
    expect(actionsOf([insert(0, 'payments', 'p1', pay()), insert(1, 'payments', 'p2', pay({ lease_id: 'l2', invoice_id: 'i9' }))])).toHaveLength(2)
    const expense = { property_id: 'k', lease_id: null, category: 'supplies', amount: 25_000, expense_date: '2027-01-05', description: 'Sabun' }
    const two = actionsOf([insert(0, 'expenses', 'e1', expense), insert(0, 'expenses', 'e2', { ...expense, description: 'Lampu', amount: 40_000 })])
    expect(two.map((a) => [a.title, a.details[0]])).toEqual([
      ['Catat pengeluaran', 'Rp 40.000 · Lampu · Perlengkapan & Kebersihan'],
      ['Catat pengeluaran', 'Rp 25.000 · Sabun · Perlengkapan & Kebersihan'],
    ])
    expect(two[0]).toMatchObject({ leaseId: null, place: null, money: true, changed: false })
  })
})

describe('changes and cancellations', () => {
  it('a correction shows before → after', () => {
    const [a, ...rest] = actionsOf([
      update(0, 'invoices', 'i1', bill, { total_amount: 600_000, base_amount: 600_000 }),
      update(2, 'leases', 'l1', lease, { price_per_period: 300_000 }),
      update(4, 'leases', 'l1', { ...lease, price_per_period: 300_000 }, { notes: 'Koreksi …' }),
    ])
    expect(rest).toEqual([])
    expect(a.title).toBe('Koreksi')
    expect(a.changes).toContain('Harga sewa: Rp 250.000 → Rp 300.000')
    expect(a.changes).toContain('Tagihan · Total: Rp 500.000 → Rp 600.000')
    expect(a.changes.join()).not.toContain('Catatan')
    expect(a.details).toEqual(['Tagihan: INV-1 · Rp 600.000'])
    expect(a).toMatchObject({ money: true, changed: true, marks: [] })
  })

  it('a correction that moves the check-in and changes the price stays one line', () => {
    const moved = { ...lease, start_date: '2027-01-04' }
    const actions = actionsOf([
      update(0, 'invoices', 'i1', bill, { period_start: '2027-01-04' }),
      update(0.01, 'leases', 'l1', lease, { start_date: '2027-01-04' }),
      update(3, 'leases', 'l1', moved, { price_per_period: 300_000 }),
      update(5, 'invoices', 'i1', { ...bill, period_start: '2027-01-04' }, { total_amount: 900_000 }),
    ])
    expect(actions).toHaveLength(1)
    expect(actions[0].changes).toEqual(expect.arrayContaining(['Harga sewa: Rp 250.000 → Rp 300.000', 'Mulai: 5 Jan 2027 → 4 Jan 2027', 'Tagihan · Total: Rp 500.000 → Rp 900.000']))
  })

  it('a price changed right after the check-in is a second line', () => {
    const actions = actionsOf([insert(0, 'leases', 'l1', lease), insert(1, 'invoices', 'i1', bill), update(12, 'leases', 'l1', lease, { price_per_period: 300_000 })])
    expect(actions.map((a) => a.title)).toEqual(['Koreksi', 'Check-in'])
  })

  it('an edit right after the entry is its own line: the way of paying, the date, a plate', () => {
    const paid = actionsOf([insert(0, 'payments', 'p1', pay()), update(9, 'payments', 'p1', pay(), { method: 'transfer' })])
    expect(paid.map((a) => [a.title, a.changes])).toEqual([
      ['Ubah pembayaran', ['Metode: Tunai → Transfer']],
      ['Terima pembayaran', []],
    ])
    const stay = actionsOf([insert(0, 'leases', 'l1', lease), update(9, 'leases', 'l1', { ...lease, vehicle_plate: null }, { vehicle_plate: 'KB 1 AA' })])
    expect(stay.map((a) => a.title)).toEqual(['Nomor kendaraan', 'Check-in'])
  })

  it('a deposit agreed by itself is a change; written down while receiving it is not', () => {
    const none = { ...lease, deposit_amount: 0 }
    const [alone] = actionsOf([update(0, 'leases', 'l1', none, { deposit_amount: 100_000 })])
    expect(alone).toMatchObject({ title: 'Koreksi', changes: ['Deposit: Rp 0 → Rp 100.000'], changed: true, money: true })
    const received = actionsOf([update(0, 'leases', 'l1', none, { deposit_amount: 100_000 }), insert(1, 'payments', 'p2', pay({ invoice_id: null, kind: 'deposit', amount: 100_000 }))])
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ title: 'Terima uang jaminan', changed: false })
  })

  it('a second correction of the same amount is a second line', () => {
    const actions = actionsOf([
      update(0, 'payments', 'p1', pay(), { amount: 400_000 }),
      update(8, 'payments', 'p1', pay({ amount: 400_000 }), { amount: 450_000 }),
    ])
    expect(actions.map((a) => [a.title, a.changes])).toEqual([
      ['Ubah pembayaran', ['Jumlah: Rp 400.000 → Rp 450.000']],
      ['Ubah pembayaran', ['Jumlah: Rp 500.000 → Rp 400.000']],
    ])
  })

  it('a cancelled check-in is one marked line', () => {
    const cancelled = { status: 'cancelled', end_date: '2027-01-05', notes: 'Check-in dibatalkan karena salah input (5 Jan 2027)' }
    const actions = actionsOf([
      update(0, 'invoices', 'i1', bill, { status: 'void' }),
      update(0.01, 'leases', 'l1', lease, cancelled),
      update(1, 'waitlist', 'w1', { name: 'Tamu Satu', status: 'booked', lease_id: 'l1' }, { status: 'waiting', lease_id: null }),
    ])
    expect(actions).toHaveLength(1)
    expect(actions[0].title).toBe('Batalkan check-in')
    expect(actions[0].marks).toEqual(['Dibatalkan', 'Tagihan dibatalkan'])
    expect(actions[0].changes).toContain('Tagihan INV-1 · Rp 500.000 dibatalkan')
    expect(actions[0]).toMatchObject({ changed: true, money: true, leaseId: 'l1' })
  })

  it('a check-out with money given back and kept is one line, not a correction', () => {
    const actions = actionsOf([
      insert(0, 'expenses', 'e1', { property_id: 'k', lease_id: 'l1', category: 'deposit_refund', amount: 60_000, expense_date: '2027-01-05' }),
      insert(1, 'payments', 'p3', pay({ invoice_id: null, amount: 40_000, method: 'deposit', kind: 'other' })),
      update(2, 'leases', 'l1', lease, { status: 'ended', checkout_date: '2027-01-05', end_date: '2027-01-05' }),
    ])
    expect(actions).toHaveLength(1)
    expect(actions[0].title).toBe('Check-out')
    expect(actions[0].details).toEqual(['Keluar 5 Jan 2027', 'Uang jaminan dikembalikan Rp 60.000', 'Rp 40.000 dipotong dari uang jaminan (potongan lain)'])
    expect(actions[0]).toMatchObject({ changes: [], changed: false, money: true })
  })

  it('a deleted row is marked and has no stay to open', () => {
    const [a] = actionsOf([remove(0, 'expenses', 'e1', { property_id: 'k', category: 'supplies', amount: 25_000, description: 'Sabun' })])
    expect(a).toMatchObject({ title: 'Hapus pengeluaran', marks: ['Dihapus'], details: ['Dihapus: pengeluaran · Sabun · Rp 25.000'], leaseId: null, changed: true, money: true })
  })

  it('waitlist, tenant, plate and room move say what they are', () => {
    const entry = { name: 'Calon Contoh', status: 'waiting', quantity: 2, period_type: 'monthly', wanted_from: null, lease_id: null, phone: null }
    expect(actionsOf([insert(0, 'waitlist', 'w2', entry)])[0]).toMatchObject({ title: 'Daftar tunggu baru', place: 'Calon Contoh · 2 bulan', details: ['Mau masuk secepatnya'], money: false, changed: false })
    expect(actionsOf([update(0, 'waitlist', 'w2', entry, { status: 'cancelled' })])[0]).toMatchObject({ title: 'Batalkan daftar tunggu', marks: ['Dibatalkan'], changed: true })
    expect(actionsOf([update(0, 'tenants', 't1', { full_name: 'Tamu Satu', phone: '0800' }, { phone: '0811' })])[0]).toMatchObject({ title: 'Ubah data penyewa', place: 'Tamu Satu', changes: ['HP: 0800 → 0811'], changed: true, money: false })
    expect(actionsOf([update(0, 'leases', 'l1', { ...lease, vehicle_plate: null }, { vehicle_plate: 'KB 1 AA' })])[0]).toMatchObject({ title: 'Nomor kendaraan', changed: false, money: false })
    expect(actionsOf([update(0, 'leases', 'l1', { ...lease, room_id: 'r2' }, { room_id: 'r1', notes: 'Pindah' })])[0]).toMatchObject({ title: 'Pindah kamar', changes: ['Kamar: A2 → A1'], changed: true })
  })
})

describe('nothing is dropped', () => {
  it('what cannot be named appears with a plain line', () => {
    const [unknown, auto] = actionsOf([
      update(0, 'rooms', 'r1', { name: 'A1', updated_at: 'x' }, { updated_at: 'y' }),
      insert(60, 'something_new', 'z1', { name: 'Hal baru' }),
    ])
    expect(unknown).toMatchObject({ title: 'Tambah something_new', place: 'Hal baru' })
    expect(auto).toMatchObject({ title: 'Ubah kamar tanpa perubahan isi', place: 'Kamar A1' })
  })

  it('a status or a note on its own is still said', () => {
    expect(actionsOf([update(0, 'invoices', 'i1', bill, { status: 'paid' })])[0]).toMatchObject({ title: 'Ubah tagihan', changes: ['Status: Belum Bayar → Lunas'] })
    expect(actionsOf([update(0, 'leases', 'l1', lease, { notes: 'kunci cadangan' })])[0]).toMatchObject({ title: 'Catatan sewa', changes: ['Catatan diubah'], money: false })
  })

  it('every row is in exactly one action', () => {
    const rows = [...checkInRows(), insert(300, 'payments', 'p9', pay({ lease_id: 'l2', invoice_id: 'i2' })), insert(301, 'something_new', 'z1', {})]
    const ids = groupActions([...rows].reverse()).flatMap((g) => g.map((e) => e.id))
    expect(ids.sort()).toEqual(rows.map((r) => r.id).sort())
  })

  it('a deleted stay keeps its names from the history and gets no link', () => {
    const gone = { room_id: 'r9', tenant_id: 't9', property_id: 'k' }
    const history = [remove(100, 'leases', 'l9', gone), remove(101, 'rooms', 'r9', { name: 'Z9' }), remove(102, 'tenants', 't9', { full_name: 'Sudah Dihapus' })]
    const names = buildLookups({ leases: [], rooms: [], tenants: [], properties: [], history })
    const a = describeAction([insert(0, 'payments', 'p1', pay({ lease_id: 'l9' }))], names)
    expect(a).toMatchObject({ place: 'Kamar Z9 · Sudah Dihapus', leaseId: null })
  })

  it('names the kos when there are two', () => {
    const two = buildLookups({
      leases: [{ id: 'l1', room_id: 'r1', tenant_id: 't1', property_id: 'k' }],
      rooms: [{ id: 'r1', name: 'A1' }],
      tenants: [],
      properties: [{ id: 'k', name: 'Kos Contoh' }, { id: 'm', name: 'Kos Lain' }],
      history: [],
    })
    expect(describeAction([insert(0, 'payments', 'p1', pay())], two).place).toBe('Kamar A1 · Kos Contoh')
  })
})

describe('filters, paging and days', () => {
  it('"Hanya uang" and "Hanya perubahan & pembatalan"', () => {
    const actions = actionsOf([
      insert(0, 'payments', 'p1', pay()),
      update(100, 'tenants', 't2', { full_name: 'Tamu Dua', phone: '1' }, { phone: '2' }),
      update(200, 'payments', 'p1', pay(), { amount: 1 }),
    ])
    const titles = (moneyOnly: boolean, changesOnly: boolean) => filterActions(actions, { moneyOnly, changesOnly }).map((a) => a.title)
    expect(titles(true, false)).toEqual(['Ubah pembayaran', 'Terima pembayaran'])
    expect(titles(false, true)).toEqual(['Ubah pembayaran', 'Ubah data penyewa'])
    expect(titles(true, true)).toEqual(['Ubah pembayaran'])
  })

  it('holds back the action the page boundary may have cut', () => {
    const rows = [insert(100, 'payments', 'p2', pay({ lease_id: 'l2' })), insert(5, 'payments', 'p1', pay()), insert(0, 'expenses', 'e1', {})]
    const groups = groupActions(rows)
    expect(completeGroups(groups, rows, true)).toEqual([groups[0]])
    expect(completeGroups(groups, rows, false)).toEqual(groups)
    // one action only: better shown than an empty page
    const one = groupActions([rows[1]])
    expect(completeGroups(one, [rows[1]], true)).toEqual(one)
  })

  it('takes the days of a shortcut in WIB and asks for those people only, one row more', () => {
    expect(staffRangeDays('today', '2027-01-05')).toEqual({ from: '2027-01-05', to: '2027-01-05' })
    expect(staffRangeDays('yesterday', '2027-01-01')).toEqual({ from: '2026-12-31', to: '2026-12-31' })
    expect(staffRangeDays('7', '2027-01-05')).toEqual({ from: '2026-12-30', to: '2027-01-05' })
    expect(staffRangeDays('30', '2027-01-30')).toEqual({ from: '2027-01-01', to: '2027-01-30' })
    expect(parseStaffRange('30')).toBe('30')
    expect(parseStaffRange('999')).toBe('7')
    expect(staffLogOptions(['s1', 's2'], 'today', '2027-01-05', 100)).toEqual({
      where: { changed_by: ['s1', 's2'] },
      gte: { changed_at: '2027-01-04T17:00:00.000Z' },
      lte: { changed_at: '2027-01-05T16:59:59.999Z' },
      orderBy: { column: 'changed_at', ascending: false },
      limit: 101,
    })
  })

  it('lists staff and removed staff, never an owner or admin', () => {
    const members = [
      { user_id: 'boss', email: 'pemilik@contoh.id', role: 'owner' as const },
      { user_id: 'adm', email: 'admin@contoh.id', role: 'admin' as const },
      { user_id: 's1', email: 'staf@contoh.id', role: 'staff' as const },
    ]
    const gone = [
      remove(5, 'organization_members', 'm2', { user_id: 'old', email: 'lama@contoh.id', role: 'staff' }),
      remove(4, 'organization_members', 'm3', { user_id: 'exadm', email: 'exadmin@contoh.id', role: 'admin' }),
      remove(3, 'organization_members', 'm4', { user_id: 's1', email: 'staf@contoh.id', role: 'staff' }),
    ]
    expect(staffPeople(members, gone)).toEqual([
      { userId: 's1', label: 'staf@contoh.id', removed: false },
      { userId: 'old', label: 'lama@contoh.id', removed: true },
    ])
  })

  it('heads the days in WIB: 23.59 and 00.01 are different days', () => {
    const late = insert(0, 'expenses', 'e1', {})
    late.changed_at = '2027-01-04T16:59:00.000Z'
    const early = insert(0, 'expenses', 'e2', {})
    early.changed_at = '2027-01-04T17:01:00.000Z'
    const days = byDay(actionsOf([late, early]))
    expect(days.map((d) => d.day)).toEqual(['2027-01-05', '2027-01-04'])
    expect(wibTime(early.changed_at)).toBe('00.01')
    expect(dayHeading('2027-01-05', '2027-01-05')).toBe('Hari ini · Selasa, 5 Januari 2027')
    expect(dayHeading('2027-01-04', '2027-01-05')).toBe('Kemarin · Senin, 4 Januari 2027')
    expect(dayHeading('2027-01-01', '2027-01-05')).toBe('Jumat, 1 Januari 2027')
  })
})

describe('an earlier line stays true', () => {
  const moveLookups = (history: AuditLogEntry[]) =>
    buildLookups({
      leases: [{ id: 'l1', room_id: 'r3', tenant_id: 't1', property_id: 'm' }],
      rooms: [{ id: 'r1', name: 'A1' }, { id: 'r2', name: 'A2' }, { id: 'r3', name: 'B1' }],
      tenants: [{ id: 't1', full_name: 'Tamu Satu' }],
      properties: [{ id: 'k', name: 'Kos Contoh' }, { id: 'm', name: 'Kos Lain' }],
      history,
    })

  it('names the room and kos of that moment, not the ones the stay has now', () => {
    const inA2 = { ...lease, room_id: 'r2' }
    const rows = [
      insert(0, 'leases', 'l1', lease),
      insert(3600, 'payments', 'p1', pay({ property_id: 'k' })),
      update(7200, 'leases', 'l1', lease, { room_id: 'r2' }),
      insert(9000, 'payments', 'p2', pay({ invoice_id: null, kind: 'deposit' })),
      update(10800, 'leases', 'l1', inA2, { room_id: 'r3', property_id: 'm' }),
    ]
    const names = moveLookups(rows)
    expect(groupActions([...rows].reverse()).map((g) => describeAction(g, names).place)).toEqual([
      'Kamar B1 · Tamu Satu · Kos Lain',
      // no lease row and no kos of its own: the room the later move left
      'Kamar A2 · Tamu Satu · Kos Contoh',
      'Kamar A2 · Tamu Satu · Kos Contoh',
      'Kamar A1 · Tamu Satu · Kos Contoh',
      'Kamar A1 · Tamu Satu · Kos Contoh',
    ])
  })

  it('a check-out day corrected seconds after the check-out is a line of its own', () => {
    const ended = { ...lease, status: 'ended', checkout_date: '2027-01-05', end_date: '2027-01-05' }
    const actions = actionsOf([
      update(0, 'leases', 'l1', lease, { status: 'ended', checkout_date: '2027-01-05', end_date: '2027-01-05' }),
      update(15, 'leases', 'l1', ended, { checkout_date: '2027-01-03', end_date: '2027-01-02' }),
      update(16, 'leases', 'l1', { ...ended, checkout_date: '2027-01-03', end_date: '2027-01-02' }, { notes: 'Koreksi …' }),
    ])
    expect(actions.map((a) => a.title)).toEqual(['Koreksi', 'Check-out'])
    expect(actions[0].changes).toEqual(['Checkout: 5 Jan 2027 → 3 Jan 2027'])
    expect(actions[0].changed).toBe(true)
  })

  it('two edits of the same field are two lines, not one netted one', () => {
    const transferred = pay({ method: 'transfer', paid_at: '2027-01-04' })
    const back = actionsOf([
      update(0, 'payments', 'p1', pay(), { method: 'transfer', paid_at: '2027-01-04' }),
      update(12, 'payments', 'p1', transferred, { method: 'cash', paid_at: '2027-01-05' }),
    ])
    expect(filterActions(back, { moneyOnly: false, changesOnly: true })).toHaveLength(2)

    const columns: [string, unknown, unknown, unknown][] = [
      ['planned_checkout_date', '2027-01-08', '2027-01-09', '2027-01-10'],
      ['vehicle_plate', 'KB 1 AA', 'KB 2 AA', 'KB 3 AA'],
      ['room_id', 'r1', 'r2', 'r1'],
    ]
    for (const [column, a, b, c] of columns) {
      const actions = actionsOf([update(0, 'leases', 'l1', { ...lease, [column]: a }, { [column]: b }), update(12, 'leases', 'l1', { ...lease, [column]: b }, { [column]: c })])
      expect([column, actions.length]).toEqual([column, 2])
    }
  })

  it.each([
    ['planned_checkout_date', '2027-01-09', 'Rencana keluar'],
    ['vehicle_plate', 'KB 1 AA', 'Nomor kendaraan'],
    ['room_id', 'r2', 'Pindah kamar'],
  ])('a payment keeps its name next to a change of %s', (column, value, title) => {
    const before = { ...lease, vehicle_plate: null, planned_checkout_date: null }
    const money = (s: number) => [insert(s, 'payments', 'p1', pay()), update(s + 0.01, 'invoices', 'i1', bill, { status: 'paid' })]
    const after = actionsOf([...money(0), update(15, 'leases', 'l1', before, { [column]: value })])
    expect(after.map((a) => a.title)).toEqual([title, 'Terima pembayaran'])
    const first = actionsOf([update(0, 'leases', 'l1', before, { [column]: value }), ...money(15)])
    expect(first.map((a) => a.title)).toEqual(['Terima pembayaran', title])
  })

  it('does not list what the database resets on a corrected payment', () => {
    const checked = pay({ proof_path: 'org/bukti/x.jpg', proof_status: 'match', proof_note: 'Jumlah cocok', proof_checked_at: '2027-01-04T18:00:00.000Z' })
    const [a] = actionsOf([update(0, 'payments', 'p1', checked, { amount: 450_000, proof_status: 'pending', proof_note: null, proof_checked_at: null })])
    expect(a.title).toBe('Ubah pembayaran')
    expect(a.changes).toEqual(['Jumlah: Rp 500.000 → Rp 450.000'])
  })

  it('a room set to Perbaikan is not called a correction, and the kos is named once', () => {
    const two = buildLookups({ leases: [], rooms: [{ id: 'r1', name: 'A1' }], tenants: [], properties: [{ id: 'k', name: 'Kos Contoh' }, { id: 'm', name: 'Kos Lain' }], history: [] })
    const a = describeAction([update(0, 'rooms', 'r1', { name: 'A1', property_id: 'k', status: 'active' }, { status: 'maintenance' })], two)
    expect(a).toMatchObject({ title: 'Status kamar', place: 'Kamar A1 · Kos Contoh', changes: ['Status: Aktif → Perbaikan'] })
  })

  it('a check-in that completes a returning tenant does not print their identity', () => {
    const known = { full_name: 'Tamu Satu', nik: null, birth_date: null, address: '', religion: null, id_type: 'ktp' }
    const [a, ...rest] = actionsOf([
      insert(0, 'leases', 'l1', lease),
      insert(1, 'invoices', 'i1', bill),
      insert(2, 'payments', 'p1', pay()),
      update(3, 'tenants', 't1', known, { nik: '3100000000000001', birth_date: '1990-02-03', address: 'Jl. Karangan No. 1', religion: 'Islam' }),
    ])
    expect(rest).toEqual([])
    expect(a.details).toEqual(['Total Rp 500.000 · 5 Jan – 7 Jan 2027', 'Dibayar Rp 500.000 tunai', 'Uang jaminan disepakati Rp 100.000', 'Data penyewa dilengkapi'])
    expect(a.changes).toEqual([])
    expect(a.changed).toBe(false)
  })
})

describe('a separate change is not swallowed by the action next to it', () => {
  const titles = (rows: AuditLogEntry[]) => actionsOf(rows).map((a) => a.title)
  const ended = { status: 'ended', checkout_date: '2027-01-05', end_date: '2027-01-05' }
  const extension = (s: number, before: Data) => [
    insert(s, 'invoices', 'i2', { ...bill, invoice_number: 'INV-2', period_start: '2027-01-09', period_end: '2027-01-09', total_amount: 250_000 }),
    update(s + 0.3, 'leases', 'l1', before, { end_date: '2027-01-09' }),
  ]

  it('a note written over, right after a payment, keeps its own line', () => {
    const actions = actionsOf([insert(0, 'payments', 'p1', pay()), update(15, 'leases', 'l1', { ...lease, notes: 'Kunci cadangan dititip' }, { notes: 'x' })])
    expect(actions.map((a) => [a.title, a.changes, a.changed])).toEqual([
      ['Catatan sewa', ['Catatan diubah'], true],
      ['Terima pembayaran', [], false],
    ])
  })

  it('a note only added to stays with its action', () => {
    const noted = { ...lease, notes: 'Koreksi lama' }
    expect(titles([insert(0, 'payments', 'p1', pay()), update(5, 'leases', 'l1', noted, { notes: 'Koreksi lama\nBaris baru' })])).toEqual(['Terima pembayaran'])
  })

  it('Rencana keluar changed just before the check-out keeps its own line', () => {
    const planned = { ...lease, planned_checkout_date: '2027-01-20' }
    const actions = actionsOf([
      update(0, 'leases', 'l1', planned, { planned_checkout_date: '2027-01-05' }),
      update(15, 'leases', 'l1', { ...planned, planned_checkout_date: '2027-01-05' }, ended),
    ])
    expect(actions.map((a) => a.title)).toEqual(['Check-out', 'Rencana keluar'])
    expect(actions[1].changes).toEqual(['Rencana keluar: 20 Jan 2027 → 5 Jan 2027'])
    expect(actions[1].changed).toBe(true)
  })

  it('an end date changed just before an extension or a check-out keeps its own line', () => {
    const corrected = { ...lease, end_date: '2027-01-08' }
    const correction = [update(0, 'leases', 'l1', lease, { end_date: '2027-01-08' }), update(0.5, 'leases', 'l1', corrected, { notes: 'Koreksi …' })]
    const extended = actionsOf([...correction, ...extension(15, { ...corrected, notes: 'Koreksi …' })])
    expect(extended.map((a) => a.title)).toEqual(['Perpanjang sewa', 'Koreksi'])
    expect(extended[1].changes.join()).toMatch(/7 Jan 2027 → 9 Jan 2027/)
    expect(extended[1].changed).toBe(true)
    const out = actionsOf([...correction, update(15, 'leases', 'l1', { ...corrected, notes: 'Koreksi …' }, ended)])
    expect(out.map((a) => a.title)).toEqual(['Check-out', 'Koreksi'])
    expect(out[1].changes.join()).toMatch(/7 Jan 2027 → 9 Jan 2027/)
  })

  it('an end date changed just after an extension keeps its own line', () => {
    const actions = actionsOf([...extension(0, lease), update(15, 'leases', 'l1', { ...lease, end_date: '2027-01-09' }, { end_date: '2027-01-08' })])
    expect(actions.map((a) => a.title)).toEqual(['Koreksi', 'Perpanjang sewa'])
    expect(actions[0].changed).toBe(true)
  })
})

describe('says which row, what was agreed and when', () => {
  const addon = (name: string, amount: number): Data => ({ lease_id: 'l1', name, amount, billing: 'per_period' })

  it('a change of two payments says which amount belongs to which', () => {
    const [a] = actionsOf([
      update(0, 'payments', 'p1', pay(), { amount: 400_000 }),
      update(1, 'payments', 'p2', pay({ invoice_id: null, kind: 'deposit', amount: 300_000 }), { amount: 400_000 }),
    ])
    expect(a.changes).toEqual(['Pembayaran Sewa · Jumlah: Rp 500.000 → Rp 400.000', 'Pembayaran Deposit (Uang Jaminan) · Jumlah: Rp 300.000 → Rp 400.000'])
  })

  it('two payments of the same kind are numbered, in the names and in the changes', () => {
    const [a] = actionsOf([update(0, 'payments', 'p1', pay(), { method: 'transfer' }), update(1, 'payments', 'p2', pay({ amount: 100_000 }), { method: 'transfer' })])
    expect(a.details).toEqual(['Pembayaran Sewa (1): Rp 500.000 · Sewa · Transfer', 'Pembayaran Sewa (2): Rp 100.000 · Sewa · Transfer'])
    expect(a.changes).toEqual(['Pembayaran Sewa (1) · Metode: Tunai → Transfer', 'Pembayaran Sewa (2) · Metode: Tunai → Transfer'])
  })

  it('several bills moved at once: each line carries its bill number', () => {
    const [a] = actionsOf(['INV-5', 'INV-6', 'INV-7'].map((number, i) => update(i, 'invoices', `i${i}`, { ...bill, invoice_number: number }, { period_start: '2027-01-04' })))
    expect(a.changes).toEqual(['INV-5', 'INV-6', 'INV-7'].map((number) => `Tagihan ${number} · Awal periode: 5 Jan 2027 → 4 Jan 2027`))
  })

  it('an add-on amount change names the add-on', () => {
    const [one] = actionsOf([update(0, 'lease_addons', 'x1', addon('AC', 10_000), { amount: 300_000 })])
    expect(one.details).toEqual(['Add-on sewa: AC · Rp 300.000'])
    expect(one.changes).toEqual(['Jumlah: Rp 10.000 → Rp 300.000'])
    const [two] = actionsOf([update(0, 'lease_addons', 'x1', addon('AC', 10_000), { amount: 300_000 }), update(1, 'lease_addons', 'x2', addon('Parkir', 5_000), { amount: 150_000 })])
    expect(two.changes).toEqual(['Add-on AC · Jumlah: Rp 10.000 → Rp 300.000', 'Add-on Parkir · Jumlah: Rp 5.000 → Rp 150.000'])
  })

  it('a check-in with part of the deposit received says what was agreed', () => {
    const [a] = actionsOf([
      insert(0, 'leases', 'l1', { ...lease, deposit_amount: 500_000 }),
      insert(1, 'invoices', 'i1', bill),
      insert(2, 'payments', 'p1', pay()),
      insert(3, 'payments', 'p2', pay({ invoice_id: null, kind: 'deposit', amount: 100_000 })),
    ])
    expect(a.details).toEqual(['Total Rp 500.000 · 5 Jan – 7 Jan 2027', 'Dibayar Rp 500.000 tunai', 'Uang jaminan diterima Rp 100.000 tunai', 'Uang jaminan disepakati Rp 500.000'])
  })

  it('an extra charge dated another day says so', () => {
    const charge = { ...bill, invoice_type: 'charge', period_start: '2027-01-02', period_end: '2027-01-02', due_date: '2027-01-02', total_amount: 50_000, notes: 'Late checkout' }
    const [a] = actionsOf([insert(0, 'invoices', 'i3', charge)])
    expect(a.details).toEqual(['Biaya Rp 50.000: Late checkout (bertanggal 2 Jan 2027)'])
  })

  it('a room move that takes the new price is "Pindah kamar"; a price saved on its own next to a move is not', () => {
    const [a] = actionsOf([update(0, 'leases', 'l1', { ...lease, room_id: 'r2' }, { room_id: 'r1', price_per_period: 300_000, notes: 'Pindah' })])
    expect(a).toMatchObject({ title: 'Pindah kamar', changes: ['Harga sewa: Rp 250.000 → Rp 300.000', 'Kamar: A2 → A1'], changed: true, money: true })
    const separate = actionsOf([
      update(0, 'leases', 'l1', { ...lease, room_id: 'r2' }, { price_per_period: 300_000 }),
      update(9, 'leases', 'l1', { ...lease, room_id: 'r2', price_per_period: 300_000 }, { room_id: 'r1' }),
    ])
    expect(separate.map((x) => x.title)).toEqual(['Koreksi'])
  })
})

describe('only what this person did', () => {
  it('a price the owner changed between two staff saves is not printed under the staff member', () => {
    const [a, ...rest] = actionsOf([
      update(0, 'leases', 'l1', { ...lease, vehicle_plate: null }, { vehicle_plate: 'KB 1 AA' }),
      // the owner's raise to 400.000 is not among the staff rows
      update(15, 'leases', 'l1', { ...lease, vehicle_plate: 'KB 1 AA', price_per_period: 400_000 }, { notes: 'Kunci cadangan' }),
    ])
    expect(rest).toEqual([])
    expect(a.changes).toEqual(['No. kendaraan: – → KB 1 AA'])
    expect(a).toMatchObject({ changed: false, money: false })
  })

  it('a passport scanned for a returning guest at check-in is filling in, not a correction', () => {
    const known = { full_name: 'Tamu Satu', nik: null, id_number: null, id_type: 'ktp', nationality: null }
    const actions = actionsOf([
      insert(0, 'leases', 'l1', lease),
      insert(1, 'invoices', 'i1', bill),
      insert(2, 'payments', 'p1', pay()),
      update(3, 'tenants', 't1', known, { id_type: 'passport', id_number: 'X0000001', nationality: 'Negeri Contoh' }),
    ])
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({ title: 'Check-in', changes: [], changed: false })
    expect(actions[0].details).toContain('Data penyewa dilengkapi')
  })

  it('beyond the cap the newest stay moves are the ones loaded', () => {
    const notes = Array.from({ length: 1000 }, (_, i) => update(i - 10 * 86_400, 'leases', 'l2', lease, { notes: 'x' }))
    const move = update(-3600, 'leases', 'l1', { ...lease, room_id: 'r2' }, { room_id: 'r1' })
    const moves = applyListOptions([...notes, move], stayMovesOptions('30', '2027-01-05'))
    const names = buildLookups({ leases: [{ id: 'l1', room_id: 'r1', tenant_id: 't1', property_id: 'k' }], rooms: [{ id: 'r1', name: 'A1' }, { id: 'r2', name: 'A2' }], tenants: [], properties: [], history: moves })
    expect(describeAction([insert(-86_400, 'payments', 'p1', pay())], names).place).toBe('Kamar A2')
  })
})
