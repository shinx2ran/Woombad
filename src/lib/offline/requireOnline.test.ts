// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalRepo, emptyLocalDb } from '../repo/localRepo'
import { bindOrg } from '../repo/types'
import { watchedFetch } from '../supabase'
import { OFFLINE_REFUSED_MESSAGE, OUTBOX_BUSY_MESSAGE, OfflineRefusedError } from './outbox'
import { ORG, expense, makeDevice, setOnline } from './outbox.testkit'
import { isOfflineRefusal, photoFailureDetail, requireOnline } from './requireOnline'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('requireOnline', () => {
  it('lets everything through that has no offline copy: Mode Demo, a plain object, nothing', async () => {
    const local = new LocalRepo(emptyLocalDb())
    setOnline(false)
    await expect(requireOnline(local)).resolves.toBeUndefined()
    await expect(requireOnline(bindOrg(local, ORG))).resolves.toBeUndefined()
    await expect(requireOnline({ mode: 'supabase' })).resolves.toBeUndefined()
    await expect(requireOnline(undefined)).resolves.toBeUndefined()
  })

  it('passes online with an empty queue, for the org repo and the raw repo', async () => {
    const { repo } = await makeDevice()
    await expect(requireOnline(repo)).resolves.toBeUndefined()
    await expect(requireOnline(bindOrg(repo, ORG))).resolves.toBeUndefined()
  })

  it('refuses offline with the engine message, before anything is read or written', async () => {
    const { repo, ctl, outbox } = await makeDevice()
    setOnline(false)
    const err = await requireOnline(bindOrg(repo, ORG)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(OfflineRefusedError)
    expect(isOfflineRefusal(err)).toBe(true)
    expect(err).toMatchObject({ reason: 'offline', message: OFFLINE_REFUSED_MESSAGE })
    expect(ctl.log).toEqual([])
    expect(await outbox.entries()).toEqual([])
  })

  it('refuses online while records wait, with the other message', async () => {
    const { repo } = await makeDevice()
    setOnline(false)
    await repo.insert('expenses', expense(10_000))
    setOnline(true)
    const err = await requireOnline(repo).catch((e: unknown) => e)
    expect(err).toMatchObject({ reason: 'outbox', message: OUTBOX_BUSY_MESSAGE })
  })

  it('refuses when the last request to the server got no answer, and passes again once one succeeds', async () => {
    const { repo } = await makeDevice()
    await watchedFetch('https://x.supabase.co/rest/v1/', undefined, async () => {
      throw new TypeError('Failed to fetch')
    }).catch(() => undefined)
    await expect(requireOnline(repo)).rejects.toMatchObject({ reason: 'offline' })
    await watchedFetch('https://x.supabase.co/rest/v1/', undefined, async () => new Response('[]'))
    await expect(requireOnline(repo)).resolves.toBeUndefined()
  })
})

describe('photoFailureDetail', () => {
  it('says what to do about a photo that could not go, and keeps other errors as they are', () => {
    expect(photoFailureDetail(new OfflineRefusedError('offline'))).toBe('tidak ada koneksi internet. Tambahkan fotonya nanti saat online')
    expect(photoFailureDetail(new OfflineRefusedError('outbox'))).toBe('masih ada catatan yang belum terkirim. Tambahkan fotonya nanti')
    expect(photoFailureDetail(new Error('Bucket penuh'))).toBe('Bucket penuh')
    expect(photoFailureDetail('x')).toBe('kesalahan tak dikenal')
  })
})
