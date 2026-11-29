import { describe, expect, it } from 'vitest'
import type { AuditLogEntry } from '../../../types/db'
import { actorLabel, FORMER_MEMBER_ACTOR, SYSTEM_ACTOR } from './auditSummary'
import {
  AUDIT_MAX,
  AUDIT_PAGE,
  AUDIT_TABLE_OPTIONS,
  auditCountText,
  auditEmptyText,
  auditFilterError,
  auditListOptions,
  defaultAuditFilters,
  isAutoEntry,
  nextAuditLimit,
  restoreCheckOptions,
  splitFetched,
  visibleEntries,
  wibDayBounds,
  wibTodayISO,
} from './auditFilter'

const base = { id: '1', org_id: 'o', row_id: 'r', changed_by: 'u1', changed_at: '2026-11-10T03:00:00.000Z' }
const entry = (over: Partial<AuditLogEntry>): AuditLogEntry => ({ ...base, table_name: 'payments', action: 'update', old_data: null, new_data: null, ...over })
const auto = entry({ id: 'a', old_data: { amount: 1000, updated_at: 'x' }, new_data: { amount: 1000, updated_at: 'y' } })
const real = entry({ id: 'b', old_data: { amount: 1000 }, new_data: { amount: 2000 } })
const inserted = entry({ id: 'c', action: 'insert', new_data: { amount: 1000 } })

describe('default filters', () => {
  it('cover the last 7 WIB days, today included, with automatic rows hidden', () => {
    expect(defaultAuditFilters('2026-11-10')).toEqual({ from: '2026-11-04', to: '2026-11-10', table: '', actor: '', showAuto: false })
    expect(defaultAuditFilters('2026-03-02').from).toBe('2026-02-24')
  })
})

describe('wibDayBounds', () => {
  it('turns days into the first and last millisecond of the WIB day, in UTC', () => {
    expect(wibDayBounds('2026-11-04', '2026-11-10')).toEqual({ gte: '2026-11-03T17:00:00.000Z', lte: '2026-11-10T16:59:59.999Z' })
  })
  it('leaves an empty or invalid date unbounded', () => {
    expect(wibDayBounds('', '2026-02-30')).toEqual({ gte: null, lte: null })
  })
  it('a change at 00:30 WIB belongs to that WIB day, not the day before', () => {
    const { gte, lte } = wibDayBounds('2026-11-05', '2026-11-05')
    const t = Date.parse('2026-11-04T17:30:00Z') // 5 Nov 00:30 WIB
    expect(t >= Date.parse(gte!) && t <= Date.parse(lte!)).toBe(true)
    expect(Date.parse('2026-11-04T16:59:59Z') >= Date.parse(gte!)).toBe(false)
  })
})

describe('auditListOptions', () => {
  const f = defaultAuditFilters('2026-11-10')
  it('asks for one row more than the limit, newest first, with only the date bounds when nothing else is chosen', () => {
    expect(auditListOptions(f, 100)).toEqual({
      orderBy: { column: 'changed_at', ascending: false },
      limit: 101,
      gte: { changed_at: '2026-11-03T17:00:00.000Z' },
      lte: { changed_at: '2026-11-10T16:59:59.999Z' },
    })
  })
  it('adds table_name and changed_by to where when chosen', () => {
    const o = auditListOptions({ ...f, table: 'payments', actor: 'u1' }, 200)
    expect(o.where).toEqual({ table_name: 'payments', changed_by: 'u1' })
    expect(o.limit).toBe(201)
  })
  it('never asks for more than the cap plus the probe row', () => {
    expect(auditListOptions(f, 5000).limit).toBe(AUDIT_MAX + 1)
  })
  it('omits empty date bounds', () => {
    const o = auditListOptions({ ...f, from: '', to: '' }, 100)
    expect(o.gte).toBeUndefined()
    expect(o.lte).toBeUndefined()
  })
})

describe('auditFilterError', () => {
  it('flags Dari after Sampai only', () => {
    expect(auditFilterError({ ...defaultAuditFilters('2026-11-10'), from: '2026-11-11' })).toMatch(/Dari/)
    expect(auditFilterError({ ...defaultAuditFilters('2026-11-10'), from: '2026-11-10' })).toBeNull()
    expect(auditFilterError({ ...defaultAuditFilters('2026-11-10'), from: '' })).toBeNull()
  })
})

describe('limit and "more" rule', () => {
  it('raises by 100 up to 1000', () => {
    expect(nextAuditLimit(AUDIT_PAGE)).toBe(200)
    expect(nextAuditLimit(900)).toBe(1000)
    expect(nextAuditLimit(1000)).toBe(1000)
  })
  it('knows more exist only when the probe row came back', () => {
    expect(splitFetched([1, 2, 3], 2)).toEqual({ rows: [1, 2], hasMore: true })
    expect(splitFetched([1, 2], 2)).toEqual({ rows: [1, 2], hasMore: false })
  })
  it('counts shown rows and mentions narrowing the dates only at the cap', () => {
    expect(auditCountText(12, false, 100)).toBe('Menampilkan 12 perubahan')
    expect(auditCountText(100, true, 100)).toBe('Menampilkan 100 perubahan')
    expect(auditCountText(990, true, 1000)).toBe('Menampilkan 990 perubahan. Masih ada yang lebih lama: persempit tanggalnya.')
    expect(auditCountText(1000, false, 1000)).toBe('Menampilkan 1000 perubahan')
  })
})

describe('hidden automatic rows', () => {
  it('an update that changed nothing visible is automatic; inserts, deletes and real updates are not', () => {
    expect(isAutoEntry(auto)).toBe(true)
    expect(isAutoEntry(real)).toBe(false)
    expect(isAutoEntry(inserted)).toBe(false)
    expect(isAutoEntry(entry({ action: 'delete', old_data: { amount: 1 } }))).toBe(false)
  })
  it('are hidden by default and counted only when shown', () => {
    const rows = [auto, real, inserted]
    expect(visibleEntries(rows, false).map((e) => e.id)).toEqual(['b', 'c'])
    expect(visibleEntries(rows, true)).toHaveLength(3)
  })
})

describe('table options', () => {
  it('start with Semua, then the common tables in order, one option per described table', () => {
    expect(AUDIT_TABLE_OPTIONS.slice(0, 7).map((o) => o.label)).toEqual(['Semua', 'Pembayaran', 'Tagihan', 'Sewa', 'Penyewa', 'Pengeluaran', 'Kamar'])
    const values = AUDIT_TABLE_OPTIONS.map((o) => o.value)
    expect(new Set(values).size).toBe(values.length)
    expect(values).toContain('organization_members')
  })
})

describe('actorLabel order', () => {
  const emails = new Map([['u1', 'lookup@kos.id']])
  it('prefers the e-mail stored on the row', () => {
    expect(actorLabel('u1', emails, 'row@kos.id')).toBe('row@kos.id')
    expect(actorLabel('gone', new Map(), 'row@kos.id')).toBe('row@kos.id')
  })
  it('then the member lookup, then Mantan anggota', () => {
    expect(actorLabel('u1', emails, null)).toBe('lookup@kos.id')
    expect(actorLabel('u1', emails, '  ')).toBe('lookup@kos.id')
    expect(actorLabel('gone', emails)).toBe(FORMER_MEMBER_ACTOR)
  })
  it('rows without the field behave as before; no user and no e-mail is the system', () => {
    expect(actorLabel(null, emails)).toBe(SYSTEM_ACTOR)
    expect(actorLabel(null, emails, undefined)).toBe(SYSTEM_ACTOR)
  })
})

describe('wibTodayISO', () => {
  it('is the WIB day whatever the device zone is', () => {
    expect(wibTodayISO(new Date('2026-11-10T16:59:00Z'))).toBe('2026-11-10') // 23:59 WIB
    expect(wibTodayISO(new Date('2026-11-10T17:01:00Z'))).toBe('2026-11-11') // 00:01 WIB next day
    expect(wibTodayISO(new Date('2026-12-31T20:00:00Z'))).toBe('2027-01-01')
  })
})

describe('restoreCheckOptions', () => {
  const del = (id: string, row_id: string, at: string, over: Partial<AuditLogEntry> = {}) =>
    entry({ id, action: 'delete', row_id, changed_at: at, old_data: { amount: 1 }, ...over })
  it('asks for the inserts of the shown deleted rows, without the card filters', () => {
    const o = restoreCheckOptions([del('1', 'p1', '2026-11-09T03:00:00.000Z'), del('2', 'p2', '2026-11-08T03:00:00.000Z'), del('3', 'p1', '2026-11-07T03:00:00.000Z'), real])!
    expect(o.where).toEqual({ action: 'insert', row_id: ['p1', 'p2'] })
    expect(o.gte).toEqual({ changed_at: '2026-11-07T03:00:00.000Z' })
    expect(o.limit).toBe(500)
  })
  it('is null when no shown row can be restored (no deletes, unsupported table, no old data)', () => {
    expect(restoreCheckOptions([real, inserted])).toBeNull()
    expect(restoreCheckOptions([del('1', 'x', '2026-11-09T03:00:00Z', { table_name: 'invoices' })])).toBeNull()
    expect(restoreCheckOptions([del('1', 'x', '2026-11-09T03:00:00Z', { old_data: null })])).toBeNull()
  })
  it('covers at most 50 rows', () => {
    const many = Array.from({ length: 80 }, (_, i) => del(String(i), `r${i}`, '2026-11-09T03:00:00.000Z'))
    expect((restoreCheckOptions(many)!.where!.row_id as string[]).length).toBe(50)
  })
})

describe('auditEmptyText', () => {
  it('says nothing is recorded when no row was fetched', () => {
    expect(auditEmptyText(0, false, 100)).toBe('Tidak ada perubahan tercatat pada pilihan ini.')
  })
  it('says only automatic rows exist only when the server has no more', () => {
    expect(auditEmptyText(12, false, 100)).toMatch(/^Hanya perubahan otomatis/)
  })
  it('does not claim that when older rows may hold real changes', () => {
    expect(auditEmptyText(100, true, 100)).toBe('Belum ada perubahan nyata di 100 baris terbaru. Muat lebih banyak atau nyalakan "Tampilkan perubahan otomatis".')
    expect(auditEmptyText(1000, true, 1000)).toMatch(/Persempit tanggalnya/)
  })
})
