import { describe, expect, it } from 'vitest'
import type { OutboxEntry } from '../../lib/offline/outbox'
import { describeOutboxEntry, referencedIds, type OutboxNames } from './describe'

const entry = (over: Partial<OutboxEntry>): OutboxEntry => ({
  id: 'e1', seq: 1, groupId: null, createdAt: '2026-12-19T03:00:00.000Z', kind: 'insert', table: 'payments', rowId: 'x', orgId: 'org-1', row: null, shown: null, patch: null,
  baseUpdatedAt: null, state: 'pending', holdReason: null, attempts: 0, ...over,
})

const names: OutboxNames = {
  tenants: new Map([['T1', { id: 'T1', full_name: 'Budi' }]]),
  rooms: new Map([['R1', { id: 'R1', name: 'A1' }]]),
  leases: new Map([['L1', { id: 'L1', tenant_id: 'T1', room_id: 'R1' }]]),
  invoices: new Map([['I1', { id: 'I1', invoice_number: 'INV-202612-0001', lease_id: 'L1' }]]),
}

describe('describeOutboxEntry', () => {
  it('a rent payment: noun, amount with Rp, who, which room and invoice, the date and the way', () => {
    const text = describeOutboxEntry(entry({ shown: { kind: 'rent', amount: 1_250_000, lease_id: 'L1', invoice_id: 'I1', paid_at: '2026-12-19', method: 'cash' } }), names)
    expect(text.title).toBe('Pembayaran sewa Rp 1.250.000')
    expect(text.details).toEqual(['Budi', 'Kamar A1', 'INV-202612-0001', '19 Des 2026', 'Tunai'])
  })

  it('a deposit and other income have their own nouns', () => {
    expect(describeOutboxEntry(entry({ shown: { kind: 'deposit', amount: 500_000 } })).title).toBe('Uang jaminan Rp 500.000')
    expect(describeOutboxEntry(entry({ shown: { kind: 'other', amount: 200_000 } })).title).toBe('Pemasukan lain Rp 200.000')
  })

  it('works without any names (the copy did not have them): only what the row itself says', () => {
    const text = describeOutboxEntry(entry({ shown: { kind: 'rent', amount: 100_000, lease_id: 'L9', paid_at: '2026-12-19', method: 'transfer' } }))
    expect(text.title).toBe('Pembayaran sewa Rp 100.000')
    expect(text.details).toEqual(['19 Des 2026', 'Transfer'])
  })

  it('an expense, a new tenant, a new lease and an extension of one', () => {
    expect(describeOutboxEntry(entry({ table: 'expenses', shown: { amount: 45_000, description: 'Sapu', expense_date: '2026-12-18' } }))).toEqual({ title: 'Pengeluaran Rp 45.000', details: ['Sapu', '18 Des 2026'] })
    expect(describeOutboxEntry(entry({ table: 'tenants', shown: { full_name: 'Sari', phone: '0812' } }))).toEqual({ title: 'Penghuni baru', details: ['Sari', '0812'] })
    expect(describeOutboxEntry(entry({ table: 'leases', shown: { tenant_id: 'T1', room_id: 'R1', start_date: '2026-12-20' } }), names)).toEqual({ title: 'Sewa baru', details: ['Budi', 'Kamar A1', 'mulai 20 Des 2026'] })
    const ext = describeOutboxEntry(entry({ kind: 'update', table: 'leases', rowId: 'L1', patch: { end_date: '2027-01-30', deposit_amount: 500_000 } }), names)
    expect(ext.title).toBe('Ubah sewa')
    expect(ext.details).toEqual(['Budi', 'Kamar A1', 'Mengubah tanggal selesai sampai 31 Jan 2027, deposit Rp 500.000'])
  })

  it('an update is described with Indonesian field names, and columns it has no word for are only counted', () => {
    const text = (table: OutboxEntry['table'], patch: Record<string, unknown>) => describeOutboxEntry(entry({ kind: 'update', table, rowId: 'x', patch })).details.at(-1) ?? ''
    expect(text('tenants', { full_name: 'Sari', phone: '0812', notes: 'baik' })).toBe('Mengubah nama, No. HP, catatan')
    expect(text('expenses', { amount: 45_000, expense_date: '2026-12-01', description: 'Sapu' })).toBe('Mengubah jumlah Rp 45.000, tanggal, keterangan')
    expect(text('tenants', { full_name: 'Sari', religion: 'x', marital_status: 'y', occupation_code: 'z' })).toBe('Mengubah nama, 3 kolom lain')
    const only = text('tenants', { religion: 'x', marital_status: 'y' })
    expect(only).toBe('Mengubah 2 kolom lain')
    // never a raw column name
    expect(text('leases', { end_date: '2027-01-30', some_new_column: 1 })).not.toMatch(/some_new_column|religion|marital_status/)
  })

  it('a charge is not an ordinary invoice, and an invoice shows its number', () => {
    const rent = describeOutboxEntry(entry({ table: 'invoices', shown: { invoice_number: 'INV-202612-0003', total_amount: 300_000, lease_id: 'L1', due_date: '2026-12-01' } }), names)
    expect(rent.title).toBe('Tagihan sewa Rp 300.000')
    expect(rent.details).toEqual(['INV-202612-0003', 'Budi', 'Kamar A1', 'jatuh tempo 1 Des 2026'])
    expect(describeOutboxEntry(entry({ table: 'invoices', shown: { invoice_type: 'charge', total_amount: 50_000 } })).title).toBe('Biaya tambahan Rp 50.000')
  })

  it('collects the ids to look names up by', () => {
    const ids = referencedIds([
      entry({ shown: { lease_id: 'L1', invoice_id: 'I1' } }),
      entry({ table: 'leases', kind: 'update', rowId: 'L2', patch: { end_date: '2027-01-01' } }),
      entry({ table: 'leases', shown: { tenant_id: 'T3', room_id: 'R3' }, rowId: 'L3' }),
    ])
    expect(ids.leases.sort()).toEqual(['L1', 'L2', 'L3'])
    expect(ids.invoices).toEqual(['I1'])
    expect(ids.tenants).toEqual(['T3'])
    expect(ids.rooms).toEqual(['R3'])
  })
})
