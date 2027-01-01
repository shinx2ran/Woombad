// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { Room } from '../../types/db'
import { QuickCheckInModal } from '../quick/QuickCheckInModal'
import { NewLeasePage } from './NewLeasePage'

// The two check-in forms: a warning (domain/stayCheck or the price question) holds the save until it is ticked; ordinary
// input shows no block. Invented names.
const ORG = 'org-1'
const TICK = 'Saya sudah periksa, tetap simpan'
let repo: OrgRepo
let role: 'owner' | 'staff' = 'owner'

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role,
    inputOnly: false,
    canCorrect: true,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'P1',
    propertyFilterIds: ['P1'],
    financePropertyIds: ['P1'],
  }),
}))

const room: Room = {
  id: 'R1',
  org_id: ORG,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  property_id: 'P1',
  name: 'D2',
  floor: null,
  price_daily: 200_000,
  price_weekly: null,
  price_monthly: 2_000_000,
  status: 'active',
  notes: null,
}

beforeEach(async () => {
  role = 'owner'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 31, 10, 0, 0))
  repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  await repo.insert('properties', { id: 'P1', name: 'Kos Contoh', address: null, notes: null, payment_info: null } as never)
  await repo.insert('rooms', room)
  await repo.insert('tenants', { id: 'T1', property_id: 'P1', full_name: 'Imran', phone: '0800000000' } as never)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const settle = () => new Promise((r) => setTimeout(r, 30))
const block = () => screen.queryByTestId('stay-confirm')
const tick = () => screen.getByRole('checkbox', { name: TICK }) as HTMLInputElement
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

function show(ui: React.ReactNode, url = '/') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[url]}>
        <ToastProvider>{ui}</ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Check-in cepat', () => {
  async function open() {
    show(<QuickCheckInModal room={room} onClose={() => {}} onSaved={() => {}} />)
    await screen.findByLabelText(/^Total bayar/)
    type(/^Nama penyewa/, 'Imran Baru')
  }
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Simpan check-in' }))

  it('ordinary input shows no block and saves at once', async () => {
    await open()
    expect(block()).toBeNull()
    save()
    await waitFor(async () => expect(await repo.list('leases')).toHaveLength(1))
  })

  it('a wrong date holds the save until ticked; another warning asks again', async () => {
    await open()
    type(/^Tanggal check-in/, '2026-12-20')
    expect(block()?.textContent).toContain('Tanggal check-in 20 Des 2026 sudah 11 hari yang lalu. Sudah benar?')
    save()
    await settle()
    expect(await repo.list('leases')).toEqual([])
    expect(document.activeElement).toBe(tick())

    fireEvent.click(tick())
    expect(tick().checked).toBe(true)
    type(/^Tanggal check-in/, '2026-12-21')
    expect(tick().checked).toBe(false)
    // back to the date it was ticked for: still asked again
    type(/^Tanggal check-in/, '2026-12-20')
    expect(tick().checked).toBe(false)

    fireEvent.click(tick())
    save()
    await waitFor(async () => expect(await repo.list('leases')).toHaveLength(1))
  })

  it('a deposit with a zero too many or too few is asked about', async () => {
    await open()
    type(/^Uang jaminan/, '200000')
    expect(block()).toBeNull()
    type(/^Uang jaminan/, '2000000')
    expect(block()?.textContent).toContain('Deposit Rp 2.000.000 besar sekali')
    save()
    await settle()
    expect(await repo.list('leases')).toEqual([])
    type(/^Uang jaminan/, '20000')
    expect(block()?.textContent).toContain('Deposit Rp 20.000 sangat kecil')
  })

  it('a tap on another rent type and back keeps the total and the nights typed', async () => {
    await open()
    const total = () => screen.getByLabelText(/^Total bayar/) as HTMLInputElement
    type(/^Jumlah malam/, '4')
    type(/^Total bayar/, '720000')
    fireEvent.click(screen.getByRole('radio', { name: 'Bulanan' }))
    expect(total().value).toBe('2.000.000')
    expect(screen.getByText(/Diisi ulang dari tarif kamar karena jenis sewa diganti/)).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Harian' }))
    expect(total().value).toBe('720.000')
    expect((screen.getByLabelText(/^Jumlah malam/) as HTMLInputElement).value).toBe('4')
    expect(screen.queryByText(/Diisi ulang dari tarif kamar/)).toBeNull()
  })

  it('the price question and the other warnings share one block and one tick', async () => {
    await open()
    type(/^Total bayar/, '20000')
    type(/^Tanggal check-in/, '2026-12-20')
    expect(block()?.textContent).toContain('Kurang angka nol?')
    expect(block()?.textContent).toContain('hari yang lalu')
    expect(screen.getAllByRole('checkbox', { name: TICK })).toHaveLength(1)
    expect(screen.queryByTestId('price-confirm')).toBeNull()
  })
})

describe('Sewa baru', () => {
  async function open(query = '') {
    show(<NewLeasePage />, `/sewa/baru?room=R1&tenant=T1${query}`)
    await waitFor(() => expect((screen.getByLabelText(/^Harga disepakati/) as HTMLInputElement).value).toBe('2.000.000'))
    fireEvent.click(screen.getByRole('radio', { name: /^Belum/ }))
  }
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Simpan & check-in' }))

  it('ordinary input shows no block and saves at once', async () => {
    await open()
    expect(block()).toBeNull()
    save()
    await waitFor(async () => expect(await repo.list('leases')).toHaveLength(1))
  })

  it('a wrong date holds the save until ticked', async () => {
    await open('&mulai=2026-11-01')
    expect(block()?.textContent).toContain('Tanggal check-in 1 Nov 2026 sudah 60 hari yang lalu. Sudah benar?')
    save()
    await settle()
    expect(await repo.list('leases')).toEqual([])
    expect(screen.getByTestId('wizard-errors').textContent).toContain(TICK)

    fireEvent.click(tick())
    save()
    await waitFor(async () => expect(await repo.list('leases')).toHaveLength(1))
  })

  it('money dated ahead: staff are told before anything is saved (the database would refuse it after the stay); the owner may', async () => {
    role = 'staff'
    await open()
    fireEvent.click(screen.getByRole('radio', { name: /^Lunas/ }))
    type(/^Tanggal bayar/, '2027-01-05')
    save()
    await settle()
    expect(screen.getByTestId('wizard-errors').textContent).toContain('Tanggal bayar tidak boleh setelah hari ini.')
    expect(await repo.list('leases')).toEqual([])
    cleanup()
    role = 'owner'
    await open()
    fireEvent.click(screen.getByRole('radio', { name: /^Lunas/ }))
    type(/^Tanggal bayar/, '2027-01-05')
    save()
    await waitFor(async () => expect(await repo.list('payments')).toHaveLength(1))
  })

  it('a deposit with a zero too many is asked about', async () => {
    await open()
    type(/^Deposit \(uang jaminan\)/, '20000000')
    expect(block()?.textContent).toContain('Deposit Rp 20.000.000 besar sekali')
  })

  it('a price some way off the rate is asked about, and a new price asks again', async () => {
    await open()
    type(/^Harga disepakati/, '1000000')
    expect(block()?.textContent).toContain('Tarif kamar ini Rp 2.000.000 / bulan, Anda mengisi Rp 1.000.000 / bulan.')
    fireEvent.click(tick())
    type(/^Harga disepakati/, '900000')
    expect(tick().checked).toBe(false)
    save()
    await settle()
    expect(await repo.list('leases')).toEqual([])
  })
})
