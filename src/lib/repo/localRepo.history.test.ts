import { describe, expect, it } from 'vitest'
import type { HistoryIncome } from '../../types/db'
import { buildDemoDb } from './demoSeed'
import { HISTORY_INSERT_DENIED_MESSAGE, HISTORY_REMARK_REQUIRED_MESSAGE, LocalRepo, STORAGE_KEY } from './localRepo'
import { DELETE_DENIED_MESSAGE, UPDATE_DENIED_MESSAGE } from './types'

function setup() {
  const db = buildDemoDb(new Date(2026, 11, 13))
  const repo = new LocalRepo(db)
  return { db, repo, row: db.history_income[0], property: db.properties[0] }
}

describe('LocalRepo history_income (SPEC 7.34.1)', () => {
  it('refuses insert and insertMany, and stores nothing', async () => {
    const { repo, row } = setup()
    const { id: _id, created_at: _c, updated_at: _u, ...rest } = row
    await expect(repo.insert('history_income', rest)).rejects.toThrow(HISTORY_INSERT_DENIED_MESSAGE)
    await expect(repo.insertMany('history_income', [rest, rest])).rejects.toThrow(HISTORY_INSERT_DENIED_MESSAGE)
    expect(await repo.list('history_income')).toHaveLength(8)
  })

  it('refuses remove, even for an existing row', async () => {
    const { repo, row } = setup()
    await expect(repo.remove('history_income', row.id)).rejects.toThrow(DELETE_DENIED_MESSAGE)
    expect(await repo.get('history_income', row.id)).not.toBeNull()
  })

  it('changes status and remark, and stamps updated_at', async () => {
    const { repo, row } = setup()
    const next = await repo.update('history_income', row.id, { status: 'review', remark: 'Perlu dicek lagi' })
    expect(next).toMatchObject({ status: 'review', remark: 'Perlu dicek lagi', amount: row.amount })
    expect(next.updated_at).not.toBe(row.updated_at)
    // back to counted: the remark may be empty again
    await expect(repo.update('history_income', row.id, { status: 'counted', remark: '' })).resolves.toMatchObject({ status: 'counted', remark: '' })
  })

  it('refuses a patch that changes any other field, and leaves the row as it was', async () => {
    const { repo, row } = setup()
    for (const patch of [{ amount: 1 }, { paid_at: '2024-01-01' }, { property_id: null }, { tenant_name: 'X' }, { status: 'review' as const, note: 'x', remark: 'r' }]) {
      await expect(repo.update('history_income', row.id, patch as Partial<HistoryIncome>)).rejects.toThrow(UPDATE_DENIED_MESSAGE)
    }
    expect(await repo.get('history_income', row.id)).toMatchObject({ amount: row.amount, status: row.status, note: row.note })
    // like the column grant online: naming another column is refused even when the value is the stored one
    await expect(repo.update('history_income', row.id, { amount: row.amount, status: 'counted' })).rejects.toThrow(UPDATE_DENIED_MESSAGE)
    await expect(repo.update('history_income', row.id, { status: 'review', remark: 'cek', amount: row.amount })).rejects.toThrow(UPDATE_DENIED_MESSAGE)
  })

  it('refuses an unknown status and a blank remark unless counted', async () => {
    const { repo, row } = setup()
    await expect(repo.update('history_income', row.id, { status: 'bogus' as HistoryIncome['status'] })).rejects.toThrow()
    await expect(repo.update('history_income', row.id, { status: 'excluded' })).rejects.toThrow(HISTORY_REMARK_REQUIRED_MESSAGE)
    await expect(repo.update('history_income', row.id, { status: 'review', remark: '   ' })).rejects.toThrow(HISTORY_REMARK_REQUIRED_MESSAGE)
    expect(HISTORY_REMARK_REQUIRED_MESSAGE).toBe('Alasan wajib diisi bila baris tidak berstatus Dihitung.')
    expect((await repo.get('history_income', row.id))?.status).toBe('counted')
    // a row that is already excluded keeps its remark when only the remark changes
    const d4 = (await repo.list('history_income')).find((h) => h.source_ref === 'd4')!
    await expect(repo.update('history_income', d4.id, { remark: '' })).rejects.toThrow(HISTORY_REMARK_REQUIRED_MESSAGE)
    await expect(repo.update('history_income', d4.id, { remark: 'Dobel' })).resolves.toMatchObject({ remark: 'Dobel', status: 'excluded' })
  })

  it('update of a missing row or another organisation is refused', async () => {
    const { repo, row } = setup()
    await expect(repo.update('history_income', 'nope', { status: 'counted' })).rejects.toThrow(UPDATE_DENIED_MESSAGE)
    await expect(repo.update('history_income', row.id, { status: 'counted' }, 'other-org')).rejects.toThrow(UPDATE_DENIED_MESSAGE)
  })

  it('deleting a property clears property_id on its history rows and is not blocked by them', async () => {
    const { repo, db } = setup()
    // a kos with no rooms, leases, invoices or payments, only history rows
    const [kos] = await repo.insertMany('properties', [
      { org_id: db.organizations[0].id, name: 'Kos Lama', address: null, notes: null, payment_info: null, logo_path: null },
    ])
    db.history_income.push({ ...db.history_income[0], id: 'h-lama', source_ref: 'x1', property_id: kos.id })
    await repo.remove('properties', kos.id)
    const rows = await repo.list('history_income')
    expect(rows).toHaveLength(9)
    expect(rows.find((h) => h.id === 'h-lama')?.property_id).toBeNull()
    expect(rows.filter((h) => h.property_id === db.properties[0].id)).toHaveLength(8)
  })
})

describe('LocalRepo loading a database stored before history_income existed', () => {
  it('loads with history_income = []', async () => {
    const stored = buildDemoDb(new Date(2026, 11, 13)) as unknown as Record<string, unknown>
    delete stored.history_income
    const memory = new Map<string, string>([[STORAGE_KEY, JSON.stringify(stored)]])
    const original = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) },
    })
    try {
      const repo = new LocalRepo()
      expect(await repo.list('history_income')).toEqual([])
      expect((await repo.list('properties')).length).toBe(2)
      expect(repo.isEmpty()).toBe(false)
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: original })
    }
  })
})
