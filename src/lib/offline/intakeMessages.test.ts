/**
 * The Catat chat history (SPEC 7.36) in the demo repo, the device copy and the offline queue: a message written without
 * a connection is sent once, never holds up the records behind it, and nobody can change or delete one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Insert } from '../../types/db'
import { emptyLocalDb, LocalRepo } from '../repo/localRepo'
import { newId } from '../ids'
import { runAsOfflineAction } from './actionGroup'
import { advance, makeDevice, NOW, ORG, payment, setOnline } from './outbox.testkit'

const message = (content: string, extra: Record<string, unknown> = {}) =>
  ({ id: newId(), org_id: ORG, user_id: 'u1', role: 'user', content, payload: null, ...extra }) as Insert<'intake_messages'>

const contents = (rows: { content: string }[]) => rows.map((r) => r.content)
const oldestFirst = { orderBy: { column: 'created_at', ascending: true } } as const

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('intake_messages in the demo repo', () => {
  const repo = () => new LocalRepo(emptyLocalDb(), { persist: false })

  it('keeps messages with their id, payload and time, in the order written', async () => {
    const db = repo()
    const first = message('satu')
    await db.insert('intake_messages', first)
    await db.insert('intake_messages', message('dua', { role: 'assistant', payload: { entries: [] } }))
    const rows = await db.list('intake_messages', oldestFirst)
    expect(contents(rows)).toEqual(['satu', 'dua'])
    expect(rows[0]).toMatchObject({ id: first.id, payload: null, created_at: NOW })
    expect(rows[1].payload).toEqual({ entries: [] })
  })

  it('refuses what the database refuses: an empty or too long message, and any change or delete', async () => {
    const db = repo()
    await expect(db.insert('intake_messages', message(''))).rejects.toThrow()
    await expect(db.insert('intake_messages', message('x'.repeat(4001)))).rejects.toThrow()
    await expect(db.insert('intake_messages', message('a', { role: 'system' }))).rejects.toThrow()
    const saved = await db.insert('intake_messages', message('a'))
    await expect(db.update('intake_messages', saved.id, { content: 'b' })).rejects.toThrow()
    await expect(db.remove('intake_messages', saved.id)).rejects.toThrow()
    expect(contents(await db.list('intake_messages'))).toEqual(['a'])
  })
})

describe('a chat message without a connection', () => {
  it('is queued without any action, shows from the device copy, and is delivered once', async () => {
    const { rawRepo, server, outbox, sync, ctl } = await makeDevice()
    await rawRepo.insert('intake_messages', message('sebelum'))
    await rawRepo.list('intake_messages', oldestFirst)

    setOnline(false)
    advance()
    // outside runAsOfflineAction: every other write would be refused here
    const sentLater = message('tanpa sinyal')
    await rawRepo.insert('intake_messages', sentLater)
    const [entry] = await outbox.entries()
    expect(entry).toMatchObject({ kind: 'insert', table: 'intake_messages', actionId: null })
    expect(contents(await rawRepo.list('intake_messages', oldestFirst))).toEqual(['sebelum', 'tanpa sinyal'])
    // the device's clock does not travel: the database stamps the message itself
    expect(entry.row).not.toHaveProperty('created_at')

    setOnline(true)
    ctl.lose = 'insert:intake_messages'
    await sync.run()
    await sync.run()
    expect(await outbox.entries()).toEqual([])
    expect(contents(await server.list('intake_messages', oldestFirst))).toEqual(['sebelum', 'tanpa sinyal'])
  })

  it('does not join a record being saved at the same moment', async () => {
    const { rawRepo, outbox } = await makeDevice()
    setOnline(false)
    await runAsOfflineAction('Bayar', async () => {
      await rawRepo.insert('payments', payment('I1', 100_000))
      await rawRepo.insert('intake_messages', message('bersamaan'))
    })
    const entries = await outbox.entries()
    expect(entries.map((e) => [e.table, e.actionId === null])).toEqual([
      ['payments', false],
      ['intake_messages', true],
    ])
  })

  it('that the server says it has already counts as delivered, without reading it back', async () => {
    const { rawRepo, repo, server, outbox, sync, ctl } = await makeDevice()
    setOnline(false)
    const there = message('sudah sampai')
    await rawRepo.insert('intake_messages', there)
    await repo.insert('payments', payment('I1', 100_000))
    // the answer of an earlier send was lost, and this account cannot read the row
    await server.insert('intake_messages', there)
    ctl.errors.push({ key: 'get:intake_messages', error: new Error('permission denied for table intake_messages') })
    setOnline(true)

    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 2 })
    expect(await outbox.entries()).toEqual([])
    expect(await server.list('payments')).toHaveLength(1)
    expect(contents(await server.list('intake_messages'))).toEqual(['sudah sampai'])
  })

  it('that the server refuses never holds up the payment behind it, and leaves the queue after three tries', async () => {
    const { rawRepo, repo, server, outbox, sync, ctl } = await makeDevice()
    setOnline(false)
    await rawRepo.insert('intake_messages', message('ditolak'))
    await rawRepo.insert('intake_messages', message('sesudahnya'))
    await repo.insert('payments', payment('I1', 100_000))
    setOnline(true)
    ctl.errors.push({ key: 'insert:intake_messages', error: new Error('relation "intake_messages" does not exist') })

    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(await server.list('payments')).toHaveLength(1)
    expect((await outbox.entries()).map((e) => [e.table, e.state])).toEqual([
      ['intake_messages', 'pending'],
      ['intake_messages', 'pending'],
    ])

    await sync.run()
    await sync.run()
    // the first is given up; the second is now the refused one and gets its own tries
    await sync.run()
    await sync.run()
    expect(await outbox.entries()).toEqual([])
    expect(await server.list('intake_messages')).toEqual([])
  })

  it.each(['JWT expired', 'Unauthorized', 'PGRST301: invalid JWT'])('waits while the login has expired (%s): no try is counted', async (text) => {
    const { rawRepo, server, outbox, sync, ctl } = await makeDevice()
    setOnline(false)
    await rawRepo.insert('intake_messages', message('menunggu masuk lagi'))
    setOnline(true)
    for (let i = 0; i < 5; i++) ctl.errors.push({ key: 'insert:intake_messages', error: new Error(text) })

    for (let i = 0; i < 5; i++) expect(await sync.run()).toMatchObject({ outcome: 'offline', sent: 0 })
    expect((await outbox.entries()).map((e) => [e.state, e.attempts ?? 0])).toEqual([['pending', 0]])

    ctl.errors.length = 0
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 1 })
    expect(contents(await server.list('intake_messages'))).toEqual(['menunggu masuk lagi'])
  })
})
