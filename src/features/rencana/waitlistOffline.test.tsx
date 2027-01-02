// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { ORG, advance, makeDevice, setOnline, sent } from '../../lib/offline/outbox.testkit'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { Room } from '../../types/db'

// A daftar tunggu entry checked in without signal (SPEC 7.35): the entry is marked in the same queued action.
const state: { repo: OrgRepo | null } = { repo: null }
vi.mock('../../hooks/useOrg', () => ({ useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, repo: state.repo, role: 'staff' }) }))
vi.mock('../../hooks/useTable', () => ({ useInvalidate: () => async () => undefined }))

import { useRencanaActions } from './useRencanaActions'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00.000Z'))
  setOnline(true)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  const device = await makeDevice()
  const entry = await device.server.insert('waitlist', {
    org_id: ORG, property_id: null, name: 'Tamu Nanti', phone: null, wanted_from: '2026-12-20', period_type: 'daily', quantity: 2, status: 'waiting', lease_id: null,
  } as never)
  await device.mirror.refreshAll(ORG, device.remote)
  device.ctl.log.length = 0
  state.repo = bindOrg(device.rawRepo, ORG)
  const room = (await device.server.get('rooms', 'R2')) as Room
  const actions = renderHook(() => useRencanaActions()).result.current
  const checkIn = () =>
    actions.bookStay({
      room, periodType: 'daily', startDate: '2026-12-20', quantity: 2, total: 200_000, paidAmount: 0, method: 'cash', tenantId: null, name: 'Tamu Nanti', phone: '',
      notes: null, orgInvoices: [], today: '2026-12-19', waitlistId: entry.id, actionLabel: 'Check-in dari daftar tunggu',
    })
  return { ...device, entry, checkIn }
}

describe('check-in of a waitlist entry without signal', () => {
  it('queues the entry with the check-in, shows it booked on the device, and sends both together', async () => {
    const { entry, checkIn, outbox, server, sync } = await setup()
    setOnline(false)
    const { lease, waitlistError } = await checkIn()
    expect(waitlistError).toBeNull()
    expect(await state.repo!.get('waitlist', entry.id)).toMatchObject({ status: 'booked', lease_id: lease.id })
    const queued = await outbox.entries()
    expect(queued.map((q) => q.table)).toEqual(['tenants', 'leases', 'invoices', 'waitlist'])
    expect(new Set(queued.map((q) => q.actionId)).size).toBe(1)
    // a second check-in of the same person is refused on the device too
    await expect(checkIn()).rejects.toThrow(/sudah dipesan, dibatalkan atau dihapus/)
    expect(await server.get('waitlist', entry.id)).toMatchObject({ status: 'waiting' })
    setOnline(true)
    advance()
    await sync.run()
    expect(await outbox.entries()).toHaveLength(0)
    expect(await server.get('waitlist', entry.id)).toMatchObject({ status: 'booked', lease_id: lease.id })
  })

  it('sends nothing of it when another phone cancelled the entry meanwhile', async () => {
    const { entry, checkIn, outbox, server, sync, ctl } = await setup()
    setOnline(false)
    await checkIn()
    advance()
    await server.update('waitlist', entry.id, { status: 'cancelled' })
    setOnline(true)
    ctl.log.length = 0
    await sync.run()
    expect((await outbox.entries()).some((q) => q.state === 'held')).toBe(true)
    expect(sent(ctl, 'insert')).toHaveLength(0)
    expect(await server.list('leases', { where: { room_id: 'R2' } })).toHaveLength(0)
    expect(await server.get('waitlist', entry.id)).toMatchObject({ status: 'cancelled', lease_id: null })
  })
})
