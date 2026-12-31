/**
 * The queued file upload of the outbox (SPEC 7.36): the proof photo of a payment made without a connection is kept on
 * the device with its payment, uploaded before it, exactly once, and leaves the device with the entry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Payment } from '../../types/db'
import type { StorageBucket } from '../repo/types'
import { runAsOfflineAction, runOnlineOnly } from './actionGroup'
import { MemoryKvStore } from './kvStore'
import { Mirror } from './mirror'
import { OfflineRefusedError, Outbox, uploadKey } from './outbox'
import { FakeServer, fakeLocks, fakeStoreLock, makeDevice, NOW, ORG, payment, seedDb, sent, setOnline } from './outbox.testkit'
import { HOLD_PHOTO_LOST_MESSAGE, OutboxSync } from './sync'

const PATH = `${ORG}/bukti/aaa-111.jpg`
const photo = (text = 'foto') => new Blob([text], { type: 'image/jpeg' })

/** The fake server with a storage that keeps what it got and refuses a second upload of a path, like Supabase. */
class StorageServer extends FakeServer {
  readonly files = new Map<string, string>()
  override async uploadFile(_bucket: StorageBucket, path: string, file: Blob): Promise<string | null> {
    if (this.files.has(path)) throw new Error('The resource already exists')
    this.files.set(path, await file.text())
    return path
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const setup = async (options: Parameters<typeof makeDevice>[0] = {}) => {
  const server = new StorageServer(seedDb())
  const device = await makeDevice({ server, ...options })
  return { ...device, server }
}

/** One tap: the photo, then a rent and a deposit payment that share it. */
const paidWithPhoto = (repo: Awaited<ReturnType<typeof setup>>['rawRepo']) =>
  runAsOfflineAction('Check-in A1 + foto bukti', async () => {
    await repo.uploadFile('receipts', PATH, photo(), 'image/jpeg')
    await repo.insert('payments', payment('I1', 400_000, { proof_path: PATH }))
    await repo.insert('payments', { ...payment('I1', 500_000, { proof_path: PATH, kind: 'deposit' }), invoice_id: null })
  })

describe('a queued photo upload', () => {
  it('is queued offline before its payments, in the same action, with its bytes kept on the device', async () => {
    const { rawRepo, outbox, store, server } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)

    const entries = await outbox.entries()
    expect(entries.map((e) => `${e.kind}:${e.table}`)).toEqual(['upload:payments', 'insert:payments', 'insert:payments'])
    expect(new Set(entries.map((e) => e.actionId)).size).toBe(1)
    expect(entries[0]).toMatchObject({ rowId: PATH, actionLabel: 'Check-in A1 + foto bukti' })
    expect(entries[1].shown).toMatchObject({ proof_path: PATH, proof_status: 'pending' })
    expect(await store.get(uploadKey(entries[0].id))).toMatchObject({ type: 'image/jpeg' })
    expect(await (await outbox.uploadFile(entries[0].id))!.text()).toBe('foto')
    expect(server.files.size).toBe(0)
  })

  it('goes first, then the payments; the bytes leave the device and the photo is reported once', async () => {
    const delivered = vi.fn()
    const { rawRepo, outbox, store, server, ctl, mirror, remote } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)
    const [upload] = await outbox.entries()

    setOnline(true)
    ctl.log.length = 0
    const sync = new OutboxSync({ remote, mirror, outbox, orgId: ORG, locks: null, onProofDelivered: delivered })
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 3 })
    const writes = ctl.log.filter((l) => l.startsWith('uploadFile:') || l.startsWith('insert:'))
    expect(writes[0]).toBe('uploadFile:receipts')
    expect(writes).toHaveLength(3)
    expect(server.files.get(PATH)).toBe('foto')
    expect((await server.list('payments')).map((p) => p.proof_path)).toEqual([PATH, PATH])
    expect(await store.get(uploadKey(upload.id))).toBeUndefined()
    expect(delivered.mock.calls).toEqual([[ORG, PATH]])
  })

  it('counts "already exists" as delivered: an upload whose answer was lost is not stored twice', async () => {
    const { rawRepo, outbox, server, ctl, sync } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)
    setOnline(true)
    ctl.lose = 'uploadFile:receipts'
    expect(await sync.run()).toMatchObject({ outcome: 'offline', sent: 0 })
    expect(server.files.size).toBe(1)
    expect(await server.list('payments')).toHaveLength(0)

    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 3 })
    expect(server.files.size).toBe(1)
    expect(await outbox.entries()).toEqual([])
    expect(await server.list('payments')).toHaveLength(2)
  })

  it('survives a reload and an app restart', async () => {
    const { rawRepo, store, server, remote } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)

    // the app starts again: nothing but the device's store is left
    const mirror = new Mirror(store, () => new Date(NOW))
    const outbox = new Outbox(mirror)
    const sync = new OutboxSync({ remote, mirror, outbox, orgId: ORG, locks: null })
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'done', sent: 3 })
    expect(server.files.get(PATH)).toBe('foto')
  })

  it('is delivered once by two tabs', async () => {
    const store = new MemoryKvStore()
    const storeLock = fakeStoreLock()
    const locks = fakeLocks()
    const first = await setup({ store, storeLock, locks })
    const second = await makeDevice({ store, storeLock, locks, server: first.server })
    setOnline(false)
    await paidWithPhoto(first.rawRepo)
    setOnline(true)
    first.ctl.log.length = 0
    second.ctl.log.length = 0
    await Promise.all([first.sync.run(), second.sync.run()])
    expect(sent(first.ctl, 'uploadFile:').length + sent(second.ctl, 'uploadFile:').length).toBe(1)
    expect(sent(first.ctl, 'insert:').length + sent(second.ctl, 'insert:').length).toBe(2)
    expect(await first.server.list('payments')).toHaveLength(2)
  })

  it('discarding a payment takes the photo and its bytes off the device (no orphan)', async () => {
    const { rawRepo, outbox, store } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)
    const [upload, rent] = await outbox.entries()

    expect((await outbox.previewDiscard(rent.id)).map((e) => e.kind)).toEqual(['upload', 'insert', 'insert'])
    await outbox.discard(rent.id)
    expect(await outbox.entries()).toEqual([])
    expect(await store.get(uploadKey(upload.id))).toBeUndefined()
  })

  it('is not uploaded when the preflight holds the action, and discarding the held group removes the bytes', async () => {
    const { rawRepo, outbox, store, server, sync } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)
    // another device paid the invoice in full meanwhile
    await server.insert('payments', payment('I1', 1_000_000, { id: 'OTHER' }))
    setOnline(true)
    expect(await sync.run()).toMatchObject({ outcome: 'held', sent: 0 })
    expect(server.files.size).toBe(0)
    const [first] = await outbox.entries()
    expect(first).toMatchObject({ kind: 'upload', state: 'held', holdCode: 'overpaid' })
    expect(await store.get(uploadKey(first.id))).toBeDefined()

    await outbox.discard(first.id)
    expect(await outbox.entries()).toEqual([])
    expect(await store.get(uploadKey(first.id))).toBeUndefined()
  })

  it('a photo the server refuses, or one that is gone from the device, holds the queue: no payment without it', async () => {
    const { rawRepo, outbox, store, server, ctl, sync } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)
    setOnline(true)
    ctl.errors.push({ key: 'uploadFile:receipts', error: new Error('new row violates row-level security policy'), once: true })
    expect(await sync.run()).toMatchObject({ outcome: 'held', sent: 0 })
    expect(await server.list('payments')).toHaveLength(0)

    const [upload] = await outbox.entries()
    await store.del(uploadKey(upload.id))
    await outbox.retry(upload.id)
    expect(await sync.run()).toMatchObject({ outcome: 'held', heldReason: HOLD_PHOTO_LOST_MESSAGE })
  })

  it('is wiped with the device copy (sign-out)', async () => {
    const { rawRepo, outbox, store, mirror } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)
    const [upload] = await outbox.entries()
    await mirror.clear()
    expect(await store.get(uploadKey(upload.id))).toBeUndefined()
  })

  it('settleUpload keeps a photo queued rows use and drops one that none does', async () => {
    const { rawRepo, outbox, store } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)
    expect(await rawRepo.settleUpload(PATH)).toBe('queued')
    expect(await outbox.entries()).toHaveLength(3)

    const orphan = `${ORG}/bukti/orphan.jpg`
    await runAsOfflineAction('x', () => rawRepo.uploadFile('receipts', orphan, photo(), 'image/jpeg'))
    const added = (await outbox.entries()).find((e) => e.rowId === orphan)!
    expect(await rawRepo.settleUpload(orphan)).toBe('clear')
    expect(await outbox.entries()).toHaveLength(3)
    expect(await store.get(uploadKey(added.id))).toBeUndefined()
    expect([...(await rawRepo.queuedProofPaths())]).toEqual([PATH])
  })

  it('goes straight to storage when online; offline it is queued only inside an action, and only a proof photo', async () => {
    const { rawRepo, outbox, server } = await setup()
    expect(await runAsOfflineAction('x', () => rawRepo.uploadFile('receipts', PATH, photo(), 'image/jpeg'))).toBe(PATH)
    expect(server.files.size).toBe(1)
    expect(await outbox.entries()).toEqual([])

    setOnline(false)
    const other = `${ORG}/bukti/b.jpg`
    await expect(rawRepo.uploadFile('receipts', other, photo(), 'image/jpeg')).rejects.toThrow(OfflineRefusedError)
    await expect(runAsOfflineAction('x', () => runOnlineOnly(() => rawRepo.uploadFile('receipts', other, photo(), 'image/jpeg')))).rejects.toThrow(OfflineRefusedError)
    await expect(runAsOfflineAction('x', () => rawRepo.uploadFile('receipts', `${ORG}/nota.jpg`, photo(), 'image/jpeg'))).rejects.toThrow(OfflineRefusedError)
    await expect(runAsOfflineAction('x', () => rawRepo.uploadFile('ktp', other, photo(), 'image/jpeg'))).rejects.toThrow(OfflineRefusedError)
    expect(await outbox.entries()).toEqual([])
  })

  it('does not report a photo while a payment that uses it is still waiting', async () => {
    const delivered = vi.fn()
    const { rawRepo, outbox, mirror, remote, ctl } = await setup()
    setOnline(false)
    await paidWithPhoto(rawRepo)
    setOnline(true)
    // the second payment is refused by the server
    ctl.errors.push({ key: 'insert:payments', error: new Error('ditolak'), skip: 1 })
    const sync = new OutboxSync({ remote, mirror, outbox, orgId: ORG, locks: null, onProofDelivered: delivered })
    expect(await sync.run()).toMatchObject({ outcome: 'held', sent: 2 })
    expect(delivered).not.toHaveBeenCalled()
    ctl.errors.length = 0
    await outbox.retry((await outbox.entries())[0].id)
    await sync.run()
    expect(delivered.mock.calls).toEqual([[ORG, PATH]])
    expect((await outbox.entries()).length).toBe(0)
    expect(((await remote.list('payments')) as Payment[]).length).toBe(2)
  })
})
