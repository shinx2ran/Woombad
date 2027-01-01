import { describe, expect, it } from 'vitest'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import type { WaitlistEntry } from '../../types/db'
import { formatAuditValue, changedColumns } from '../settings/audit/auditSummary'
import { normalizeRow } from '../settings/data/demoImport'
import type { BackupRow } from '../settings/data/backupFormat'
import { emptyWaitlistForm, entryToForm, formToWaitlistInsert, formToWaitlistPatch, sortWaitlist, storedPrefill, validateWaitlistForm } from './waitlist'
import {
  ALREADY_WAITING_MESSAGE,
  addedText,
  checkInFromEntry,
  checkoutDayFor,
  findWaitingDuplicate,
  isOverdue,
  localPhone,
  stayText,
  toScanPrefill,
  waitlistWarnings,
  checkInMoneyLine,
} from './waitlistSimple'

// Invented people. 1 Jan 2027 is a Friday.
const TODAY = '2027-01-01'
const NIK = '6171000000000001'
const ts = { org_id: 'org-1', created_at: '2026-12-29T08:00:00+07:00', updated_at: '2026-12-29T08:00:00+07:00' }

function entry(id: string, extra: Partial<WaitlistEntry> = {}): WaitlistEntry {
  return {
    id, property_id: null, name: 'Tamu Contoh', phone: '+6281200000001', wanted_from: '2027-01-09', period_type: 'daily', quantity: 3,
    max_price: null, room_note: null, notes: null, status: 'waiting', lease_id: null, created_by: null, ...ts, ...extra,
  }
}
const form = (extra: Partial<ReturnType<typeof emptyWaitlistForm>> = {}) => ({ ...emptyWaitlistForm(TODAY), name: 'Tamu Contoh', ...extra })

describe('the simple list', () => {
  it('orders Secepatnya first, then the soonest wanted day', () => {
    const list = sortWaitlist([entry('late', { wanted_from: '2027-02-01' }), entry('done', { status: 'booked' }), entry('asap', { wanted_from: null }), entry('soon', { wanted_from: '2027-01-02' })])
    expect(list.map((e) => e.id)).toEqual(['asap', 'soon', 'late', 'done'])
  })

  it('computes the check-out day for every kind of stay', () => {
    expect(checkoutDayFor('2027-01-09', 'daily', 3)).toBe('2027-01-12')
    expect(checkoutDayFor('2027-01-09', 'weekly', 2)).toBe('2027-01-23')
    expect(checkoutDayFor('2027-01-31', 'monthly', 1)).toBe('2027-02-28')
    expect(checkoutDayFor(null, 'daily', 3)).toBeNull()
    expect(stayText(entry('a'), TODAY)).toBe('3 malam, keluar Selasa, 12 Jan')
    expect(stayText(entry('a', { wanted_from: null }), TODAY)).toBe('3 malam')
  })

  it('marks a waiting entry whose day has passed, not one wanted today', () => {
    expect(isOverdue(entry('a', { wanted_from: '2026-12-31' }), TODAY)).toBe(true)
    expect(isOverdue(entry('a', { wanted_from: TODAY }), TODAY)).toBe(false)
    expect(isOverdue(entry('a', { wanted_from: null }), TODAY)).toBe(false)
    expect(isOverdue(entry('a', { wanted_from: '2026-12-31', status: 'booked' }), TODAY)).toBe(false)
  })

  it('says how long ago an entry was added and writes a phone number as read here', () => {
    expect(addedText('2027-01-01T08:00:00+07:00', TODAY)).toBe('Dicatat hari ini')
    expect(addedText('2026-12-31T08:00:00+07:00', TODAY)).toBe('Dicatat kemarin')
    expect(addedText('2026-12-27T08:00:00+07:00', TODAY)).toBe('Dicatat 5 hari lalu')
    expect(localPhone('+6281234567890')).toBe('0812 3456 7890')
  })
})

describe('warnings of the simple form', () => {
  it('finds a waiting entry with the same phone or NIK, not itself and not a finished one', () => {
    const entries = [entry('a', { nik: NIK }), entry('b', { phone: '+6281200000002', status: 'cancelled' })]
    expect(findWaitingDuplicate(entries, { phone: '0812-0000-0001', nik: '' })?.id).toBe('a')
    expect(findWaitingDuplicate(entries, { phone: '', nik: '6171 0000 0000 0001' })?.id).toBe('a')
    expect(findWaitingDuplicate(entries, { phone: '081200000001', nik: '' }, 'a')).toBeNull()
    expect(findWaitingDuplicate(entries, { phone: '081200000002', nik: '' })).toBeNull()
    expect(findWaitingDuplicate([entry('c', { phone: null, nik: undefined })], { phone: '', nik: '' })).toBeNull()
  })

  it('asks about a past day, more than 180 days ahead, a long stay and a duplicate; not about ordinary input', () => {
    const ask = (extra: Parameters<typeof form>[0], entries: WaitlistEntry[] = []) => waitlistWarnings(form(extra), entries, TODAY)
    expect(ask({ wantedFrom: '2027-01-09', quantity: 14 })).toEqual([])
    expect(ask({ wantedFrom: '2026-12-31' })[0]).toMatch(/sudah lewat/)
    expect(ask({ wantedFrom: '2027-06-30' })).toEqual([])
    expect(ask({ wantedFrom: '2027-07-01' })[0]).toMatch(/181 hari lagi/)
    expect(ask({ quantity: 15 })).toEqual(['Sewa harian 15 malam, lama sekali. Sudah benar?'])
    expect(ask({ periodType: 'monthly', quantity: 24 })).toEqual([])
    expect(ask({ phone: '081200000001' }, [entry('a')])).toEqual([ALREADY_WAITING_MESSAGE])
    // secepatnya has no day to question
    expect(ask({ asap: true, wantedFrom: '2026-01-01' })).toEqual([])
  })
})

describe('nik and the scan', () => {
  const card = { id_type: 'ktp', full_name: 'TAMU CONTOH', nik: NIK, address: 'Jl. Contoh 1' }

  it('names the newer columns only when they hold something', () => {
    const plain = formToWaitlistInsert(form())
    expect(plain).not.toHaveProperty('nik')
    expect(plain).not.toHaveProperty('tenant_prefill')
    const full = formToWaitlistInsert(form({ nik: '6171 0000 0000 0001', tenantPrefill: card }))
    expect(full.nik).toBe(NIK)
    expect(full.tenant_prefill).toMatchObject({ nik: NIK, address: 'Jl. Contoh 1', full_name: 'Tamu Contoh' })
    expect(formToWaitlistPatch(form(), entry('a'))).not.toHaveProperty('nik')
    // emptied: cleared on the row that had it
    expect(formToWaitlistPatch(form(), entry('a', { nik: NIK, tenant_prefill: card }))).toMatchObject({ nik: null, tenant_prefill: null })
    expect(entryToForm(entry('a', { nik: NIK, tenant_prefill: card }), TODAY)).toMatchObject({ nik: NIK, tenantPrefill: card })
  })

  it('asks for exactly 16 digits', () => {
    expect(validateWaitlistForm(form({ nik: '617100000000001' })).nik).toMatch(/sekarang 15/)
    expect(validateWaitlistForm(form({ nik: '617100000000000O' })).nik).toBeTruthy()
    expect(validateWaitlistForm(form({ nik: '6171.0000.0000.0001' })).nik).toBeUndefined()
  })

  it('keeps the scan through a corrected name or number, and drops it when another person is typed over it', () => {
    const stored = (name: string, nik: string) => storedPrefill({ name, nik, tenantPrefill: card })
    expect(stored('Tamu Contoh Baru', NIK)).toMatchObject({ full_name: 'Tamu Contoh Baru', address: 'Jl. Contoh 1' })
    expect(stored('Tamu Contoh', '6171000000000002')).toMatchObject({ nik: '6171000000000002' })
    expect(stored('Orang Lain', '6171000000000002')).toBeNull()
    expect(stored('Orang Lain', '')).toBeNull()
  })

  it('stays within the 4000 bytes of the column', () => {
    expect(storedPrefill({ name: 'A', nik: '', tenantPrefill: { id_type: 'ktp', address: 'x'.repeat(5000) } })).toEqual({ id_type: 'ktp', full_name: 'A' })
  })

  it('reads the stored values back as a scan', () => {
    expect(toScanPrefill({ ...card, gender: 'X', other: 'y' })).toEqual(card)
    expect(toScanPrefill(null)).toBeNull()
  })

  it('hands an entry to Check-in cepat; a passed day becomes today and says so', () => {
    expect(checkInFromEntry(entry('a', { nik: NIK, tenant_prefill: card }), TODAY)).toMatchObject({
      entryId: 'a', name: 'Tamu Contoh', phone: '081200000001', nik: NIK, kind: 'daily', quantity: 3, startDate: '2027-01-09', prefill: card,
    })
    const passed = checkInFromEntry(entry('a', { wanted_from: '2026-12-28' }), TODAY)
    expect(passed.startDate).toBe(TODAY)
    expect(passed.note).toMatch(/sudah lewat/)
  })
})

describe('Mode Demo, import and change log', () => {
  const repo = () => new LocalRepo(emptyLocalDb(), { persist: false })
  const add = (extra: Record<string, unknown>) => repo().insert('waitlist', { org_id: 'org-1', name: 'Tamu', ...extra } as never)

  it('LocalRepo has the defaults and the checks of the database', async () => {
    expect(await add({})).toMatchObject({ nik: null, tenant_prefill: null })
    await expect(add({ nik: '123' })).rejects.toThrow('NIK harus 16 angka.')
    await expect(add({ tenant_prefill: [] })).rejects.toThrow('Data hasil scan')
    await expect(add({ tenant_prefill: { address: 'x'.repeat(4000) } })).rejects.toThrow('Data hasil scan')
    await expect(add({ nik: NIK, tenant_prefill: { id_type: 'ktp' } })).resolves.toBeTruthy()
  })

  it('an import carries them, and omits them when empty or from an older backup', () => {
    const row = { id: 'w', name: 'Tamu', status: 'waiting' } as unknown as BackupRow
    const old = normalizeRow('waitlist', row)!
    expect(old).not.toHaveProperty('nik')
    expect(old).not.toHaveProperty('tenant_prefill')
    expect(normalizeRow('waitlist', { ...row, nik: NIK, tenant_prefill: { id_type: 'ktp' } })).toMatchObject({ nik: NIK, tenant_prefill: { id_type: 'ktp' } })
    expect(normalizeRow('waitlist', { ...row, nik: '12' })).toBeNull()
  })

  it('the change log says that the scan data changed without quoting it', () => {
    expect(changedColumns({ tenant_prefill: null }, { tenant_prefill: { id_type: 'ktp' } })).toEqual(['tenant_prefill'])
    expect(formatAuditValue('waitlist', 'nik', NIK)).toBe(NIK)
  })
})

describe('storedPrefill and a NIK typed over with another one', () => {
  const card = { id_type: 'ktp', full_name: 'Tamu Scan', nik: '6171000000000001', address: 'Jl. Contoh 1' }
  it('drops the card, keeps it when only a misread digit was corrected', () => {
    expect(storedPrefill({ name: 'Tamu Scan', nik: '6171000000000999', tenantPrefill: card })).toBeNull()
    expect(storedPrefill({ name: 'Tamu Scan', nik: '6171000000000007', tenantPrefill: card })).toMatchObject({ nik: '6171000000000007', address: 'Jl. Contoh 1' })
  })
})

describe('the money line of a check-in from the list', () => {
  const saved = { total: 300_000, paidAmount: 0, deposit: null, problem: null }
  const line = (over: object) => checkInMoneyLine({ ...saved, ...over }).replace(/\u00a0/g, ' ')

  it.each([
    [{}, 'Total Rp 300.000. Uang sewa belum diterima.'],
    [{ paidAmount: 300_000 }, 'Total Rp 300.000, diterima Rp 300.000.'],
    [{ paidAmount: 100_000, deposit: { amount: 200_000, paidNow: true } }, 'Total Rp 300.000, diterima Rp 300.000.'],
    [{ deposit: { amount: 200_000, paidNow: true } }, 'Total Rp 300.000, diterima Rp 200.000. Uang sewa belum diterima.'],
    [{ deposit: { amount: 200_000, paidNow: false } }, 'Total Rp 300.000. Uang sewa belum diterima.'],
  ])('%j', (over, text) => expect(line(over)).toBe(text))

  it('claims no money when a step after the stay failed', () => {
    expect(line({ paidAmount: 300_000, problem: 'x' })).toBe('Uangnya belum tentu tercatat: periksa sewanya.')
  })
})
