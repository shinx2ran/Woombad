// @vitest-environment jsdom
/**
 * SPEC 7.38: a cheap phone closes the app behind her back. Opened again, the first screen says which check-in did not
 * finish: typed and not saved, cut off before anything was written, or saved with the money missing. Invented people.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { SimpleUiProvider } from '../../app/SimpleUiProvider'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { Room } from '../../types/db'
import { IntakePage } from '../intake/IntakePage'
import { checkInNotices, type PaymentDraft } from './checkinRecovery'

const ORG = 'org-1'
let repo: OrgRepo

// the photo's re-encode needs a real browser
vi.mock('../expenses/scanNota', async (original) => ({ ...(await original<object>()), prepareScanImage: async (file: File) => ({ file }) }))
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: 'penjaga@contoh.id' } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'staff',
    inputOnly: true,
    canCorrect: true,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'P1',
    propertyFilterIds: ['P1'],
    financePropertyIds: [],
  }),
}))

const room = { org_id: ORG, id: 'R1', property_id: 'P1', name: 'D2', floor: null, price_daily: 150_000, price_weekly: null, price_monthly: null, status: 'active', notes: null } as unknown as Room

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-18T10:00:00+07:00'))
  localStorage.clear()
  repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  await repo.insert('properties', { id: 'P1', name: 'Kos Contoh', address: null, notes: null, payment_info: null } as never)
  await repo.insert('rooms', room)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const app = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/catat']}>
        <ToastProvider>
          <SimpleUiProvider simple>
            <IntakePage />
          </SimpleUiProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const notice = () => screen.queryByTestId('checkin-notice')
const ready = () => waitFor(() => expect((screen.getByRole('button', { name: 'Check-in baru' }) as HTMLButtonElement).disabled).toBe(false))

async function startCheckIn() {
  await ready()
  press('Check-in baru')
  fireEvent.click(await screen.findByRole('button', { name: /D2/ }))
  await screen.findByLabelText(/^Total bayar/)
}

/** the whole check-in with money and its photo, up to the tap on "Simpan" */
async function saveCheckIn() {
  await startCheckIn()
  fireEvent.change(screen.getByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Contoh' } })
  fireEvent.change(screen.getByLabelText('Foto bukti bayar'), { target: { files: [new File(['foto'], 'bukti.jpg', { type: 'image/jpeg' })] } })
  await screen.findByAltText('Pratinjau foto bukti')
  press('Simpan check-in')
  const save = (await screen.findByRole('button', { name: 'Simpan' })) as HTMLButtonElement
  await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
  fireEvent.click(save)
}

/** the write of `table` never answers: the app is closed while it waits */
function hang(table: string) {
  const insert = repo.insert.bind(repo)
  const spy = vi.fn()
  repo.insert = ((name: Parameters<OrgRepo['insert']>[0], row: never) => {
    if (name !== table) return insert(name, row)
    spy()
    return new Promise<never>(() => {})
  }) as OrgRepo['insert']
  return {
    reached: () => waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 3000 }),
    end: () => {
      repo.insert = insert as OrgRepo['insert']
    },
  }
}

describe('the first screen after the app was closed', () => {
  it('a form that was typed and not saved: "Lanjutkan" brings it back', async () => {
    app()
    await startCheckIn()
    fireEvent.change(screen.getByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Contoh' } })
    cleanup()
    app()
    await ready()
    expect(notice()?.textContent).toContain('Check-in kamar D2 belum disimpan')
    press('Lanjutkan check-in kamar D2')
    expect(((await screen.findByLabelText(/^Nama penyewa/)) as HTMLInputElement).value).toBe('Tamu Contoh')
    expect(notice()).toBeNull()
  })

  it('brought back the next day, it keeps the check-in day it was typed for, and says so', async () => {
    app()
    await startCheckIn()
    fireEvent.change(screen.getByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Contoh' } })
    cleanup()
    vi.setSystemTime(new Date('2026-10-19T08:00:00+07:00'))
    app()
    await ready()
    press('Lanjutkan check-in kamar D2')
    expect((await screen.findByTestId('draft-restored')).textContent).toMatch(/Tanggal check-in tetap Minggu, 18 Okt/)
  })

  it('cut off after the stay, before the money: says how much is missing and opens the stay', async () => {
    const net = hang('payments')
    app()
    await saveCheckIn()
    await net.reached()
    cleanup()
    net.end()
    app()
    await ready()
    await waitFor(() => expect(notice()?.getAttribute('data-kind')).toBe('unpaid'))
    expect(notice()!.textContent).toMatch(/tersimpan sebagian.*Rp\s?150\.000 belum tercatat/s)
    expect(screen.getByRole('button', { name: 'Buka sewa kamar D2' })).toBeTruthy()
    // only a deliberate yes takes the warning away
    press('Tutup peringatan')
    press('Jangan tutup')
    expect(notice()).not.toBeNull()
  })

  it('cut off before anything was written: says so and offers to do it again', async () => {
    const net = hang('tenants')
    app()
    await saveCheckIn()
    await net.reached()
    cleanup()
    net.end()
    app()
    await ready()
    await waitFor(() => expect(notice()?.getAttribute('data-kind')).toBe('interrupted'))
    expect(screen.getByRole('button', { name: 'Ulangi check-in kamar D2' })).toBeTruthy()
  })

  it('nothing is said after a save that finished', async () => {
    app()
    await saveCheckIn()
    await screen.findByTestId('saved-message')
    await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith('woombad.draft.'))).toEqual([]))
    cleanup()
    app()
    await ready()
    expect(notice()).toBeNull()
  })
})

describe('checkInNotices', () => {
  // two guests on one room and day: the first one's stay must not stand in for the second one's lost save
  it('a stay that was there before the save is not taken for it', () => {
    const earlier = { id: 'L0', room_id: 'R1', status: 'ended', start_date: '2026-10-18' }
    const { notices, complete } = checkInNotices({
      rooms: [room],
      leases: [earlier] as never,
      invoices: [{ lease_id: 'L0', status: 'paid' }] as never,
      payments: [{ lease_id: 'L0', method: 'cash', amount: 150_000 }] as never,
      taken: () => false,
      saving: [{ id: 'R1', values: { tenantName: 'Tamu Contoh', startDate: '2026-10-18', expected: 150_000, before: ['L0'] } }],
      drafts: [],
    })
    expect(complete).toEqual([])
    expect(notices.map((n) => n.kind)).toEqual(['interrupted'])
  })
})

describe('a payment and a daftar tunggu check-in left unsaved', () => {
  const lease = { id: 'L1', room_id: 'R1', tenant_id: 'T1', status: 'active', start_date: '2026-10-01' }
  const draft: PaymentDraft = { invoiceId: 'I1', amount: 50_000, method: 'cash', paidAt: '2026-10-18', notes: '', before: ['P1'] }
  const entry = { id: 'W1', name: 'Tamu Antre', status: 'waiting' }
  const notices = (payments: { id: string; lease_id: string }[], status = 'waiting') =>
    checkInNotices({
      rooms: [room],
      leases: [lease] as never,
      invoices: [],
      payments: payments as never,
      taken: () => false,
      saving: [],
      drafts: [],
      paymentDrafts: [{ id: 'L1', values: draft }],
      waitlistDrafts: [{ id: 'W1', values: { roomId: 'R1' } }],
      entries: [{ ...entry, status }] as never,
      tenants: [{ id: 'T1', full_name: 'Tamu Contoh' }] as never,
    }).notices.map((n) => n.kind)

  it('both are said, the money first', () => {
    expect(notices([{ id: 'P1', lease_id: 'L1' }])).toEqual(['payment', 'waitlist'])
  })

  // saying "belum disimpan" then would have the money recorded twice
  it('a payment recorded on the stay since the sheet opened drops the payment note; an entry no longer waiting drops its own', () => {
    expect(notices([{ id: 'P1', lease_id: 'L1' }, { id: 'P2', lease_id: 'L1' }], 'booked')).toEqual([])
  })
})
