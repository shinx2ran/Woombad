// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { guardPayments, parseIntakeByRules, type IntakeCheckIn } from '../../domain/intake'
import { formatRupiah } from '../../lib/format'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { Room } from '../../types/db'
import { NOT_PAID_OFF_MESSAGE, QuickCheckInModal } from '../quick/QuickCheckInModal'
import { checkInInitial } from './intakeModel'

// SPEC 7.36, money: a message -> the form it opens -> the rows a plain "Simpan check-in" writes. Invented names.
const ORG = 'org-1'
let repo: OrgRepo

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'owner',
    inputOnly: false,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    propertyFilterIds: [],
    financePropertyIds: [],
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
  // 3 nights at the room's rate = 600.000, so a figure from the message is told apart from the default
  price_daily: 200_000,
  price_weekly: null,
  price_monthly: null,
  status: 'active',
  notes: null,
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 31, 10, 0, 0))
  repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  await repo.insert('rooms', room)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const readEntry = (words: string) => parseIntakeByRules(`check in kamar 2d imran 3 hari ${words}`, { today: '2026-12-31', roomNames: ['D2'] }).entries[0] as IntakeCheckIn

async function open(words: string, entry = readEntry(words)) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ToastProvider>
          <QuickCheckInModal room={room} initial={checkInInitial(entry)} onClose={() => {}} onSaved={() => {}} />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const total = (await screen.findByLabelText(/^Total bayar/)) as HTMLInputElement
  // the name is read from its own line or after "nama"; these one-line messages have neither
  fireEvent.change(screen.getByLabelText(/^Nama penyewa/), { target: { value: 'Imran' } })
  const full = screen.getByLabelText('Sudah dibayar lunas') as HTMLInputElement
  const figure = (label: RegExp) => {
    const input = screen.queryByLabelText(label) as HTMLInputElement | null
    return input ? Number(input.value.replace(/\D/g, '')) : null
  }
  return {
    form: () => ({
      total: Number(total.value.replace(/\D/g, '')),
      full: full.checked,
      dp: figure(/^DP dibayar sekarang/),
      deposit: figure(/^Uang jaminan/) ?? 0,
      depositReceived: (screen.queryByLabelText('Deposit sudah diterima') as HTMLInputElement | null)?.checked ?? null,
    }),
    note: () => [screen.getByTestId('quick-checkin-note'), screen.queryByTestId('quick-checkin-warnings')].map((n) => n?.textContent ?? '').join(' '),
    save: () => fireEvent.click(screen.getByRole('button', { name: /^Simpan · terima Rp/ })),
  }
}

/** what the save wrote: the rent of the stay, its invoice and the money recorded as received */
async function written() {
  await waitFor(async () => expect(await repo.list('invoices')).toHaveLength(1))
  // the payments follow the invoice; give the chain its turn
  await new Promise((r) => setTimeout(r, 30))
  const [lease] = await repo.list('leases')
  const [invoice] = await repo.list('invoices')
  const payments = await repo.list('payments')
  return {
    deposit: lease.deposit_amount,
    invoice: `${invoice.total_amount} ${invoice.status}`,
    payments: payments.map((p) => `${p.kind} ${p.amount}`).sort(),
  }
}

describe('a check-in message, the form it fills and the rows a plain Save writes', () => {
  it.each([
    [
      'bayar 500rb kurang 200rb cash',
      { total: 700_000, full: false, dp: 500_000, deposit: 0, depositReceived: null },
      { deposit: 0, invoice: '700000 partial', payments: ['rent 500000'] },
    ],
    // rent not said: the room's rate
    ['dp 100rb cash', { total: 600_000, full: false, dp: 100_000, deposit: 0, depositReceived: null }, { deposit: 0, invoice: '600000 partial', payments: ['rent 100000'] }],
    ['sewa 450rb belum bayar', { total: 450_000, full: false, dp: 0, deposit: 0, depositReceived: null }, { deposit: 0, invoice: '450000 unpaid', payments: [] }],
    ['sewa 950rb deposit tidak ada cash', { total: 950_000, full: true, dp: null, deposit: 0, depositReceived: null }, { deposit: 0, invoice: '950000 paid', payments: ['rent 950000'] }],
    ['bayar 450rb deposit belum', { total: 450_000, full: true, dp: null, deposit: 0, depositReceived: null }, { deposit: 0, invoice: '450000 paid', payments: ['rent 450000'] }],
    [
      'bayar 1150rb termasuk deposit 200rb cash',
      { total: 950_000, full: true, dp: null, deposit: 200_000, depositReceived: true },
      { deposit: 200_000, invoice: '950000 paid', payments: ['deposit 200000', 'rent 950000'] },
    ],
    ['harga 150rb/malam cash', { total: 450_000, full: true, dp: null, deposit: 0, depositReceived: null }, { deposit: 0, invoice: '450000 paid', payments: ['rent 450000'] }],
    ['3 x 150rb cash', { total: 450_000, full: true, dp: null, deposit: 0, depositReceived: null }, { deposit: 0, invoice: '450000 paid', payments: ['rent 450000'] }],
    // a price alone does not say the money has come
    ['3 x 150rb', { total: 450_000, full: false, dp: 0, deposit: 0, depositReceived: null }, { deposit: 0, invoice: '450000 unpaid', payments: [] }],
    ['bayar 1jt 200rb', { total: 1_200_000, full: true, dp: null, deposit: 0, depositReceived: null }, { deposit: 0, invoice: '1200000 paid', payments: ['rent 1200000'] }],
    [
      'sewa 450rb dp 100rb deposit 200rb',
      { total: 450_000, full: false, dp: 100_000, deposit: 200_000, depositReceived: false },
      { deposit: 200_000, invoice: '450000 partial', payments: ['rent 100000'] },
    ],
  ])('%s', async (words, form, rows) => {
    const sheet = await open(words)
    expect(sheet.form()).toEqual(form)
    sheet.save()
    // a price far from the room's rate is asked about once (SPEC 7.14)
    const confirm = screen.queryByRole('checkbox', { name: /Ya, harganya benar/ })
    if (confirm) {
      fireEvent.click(confirm)
      sheet.save()
    }
    expect(await written()).toEqual(rows)
  })

  it('shows the doubt inside the form too', async () => {
    const sheet = await open('bayar 500rb bayar 200rb')
    expect(sheet.note()).toContain('lebih dari satu jumlah yang dibayar')
    expect(sheet.form()).toMatchObject({ total: 600_000, full: false, dp: 0 })
  })

  it('does not save a DP that equals the rent of a message that says it is not paid off', async () => {
    // the rent is not said and 3 nights at the room's rate come to exactly the DP
    const sheet = await open('dp 600rb')
    expect(sheet.form()).toMatchObject({ total: 600_000, full: false, dp: 600_000 })
    expect(screen.getByText(NOT_PAID_OFF_MESSAGE)).toBeTruthy()
    sheet.save()
    await new Promise((r) => setTimeout(r, 30))
    expect(await repo.list('leases')).toEqual([])
    // saying it is paid off is the person's own call
    fireEvent.click(screen.getByLabelText('Sudah dibayar lunas'))
    sheet.save()
    expect(await written()).toEqual({ deposit: 0, invoice: '600000 paid', payments: ['rent 600000'] })
  })
})

// SPEC 7.36: the reproduced cases, proven to the saved rows. Columns: invoice, rent received, deposit received.
describe('money that is not affirmed is not written', () => {
  it.each([
    ['950rb termasuk deposit 200rb belum bayar', 750_000, 0, 0],
    ['total 950rb termasuk deposit 200rb, baru bayar 500rb', 750_000, 500_000, 0],
    ['total 950rb termasuk deposit 200rb, bayar besok', 750_000, 0, 0],
    ['sewa 600rb, bayar minggu depan', 600_000, 0, 0],
    ['sewa 600rb nanti ditransfer', 600_000, 0, 0],
    ['sewa 600rb besok transfer', 600_000, 0, 0],
    ['sewa 600rb bayar tanggal 5', 600_000, 0, 0],
    ['sewa 600rb msh kurang', 600_000, 0, 0],
    ['sewa 600rb bayar separo', 600_000, 0, 0],
    ['sewa 600rb bayar 2x', 600_000, 0, 0],
    ['sewa 600rb baru 300', 600_000, 300_000, 0],
    // the rent is not said: the form holds the room's rate
    ['bayar 300rb, besok lagi', 600_000, 300_000, 0],
  ])('%s', async (words, invoice, rent, deposit) => {
    const sheet = await open(words)
    expect(screen.getByTestId('quick-checkin-warnings').textContent).not.toBe('')
    const total = rent + deposit
    expect(screen.getByRole('button', { name: /^Simpan · terima/ }).textContent).toBe(`Simpan · terima ${formatRupiah(total)}`)
    expect(screen.getByTestId('quick-checkin-received').textContent).toContain(total > 0 ? `Uang diterima sekarang: ${formatRupiah(total)}` : 'Belum ada uang diterima')
    sheet.save()
    const confirm = screen.queryByRole('checkbox', { name: /Ya, harganya benar/ })
    if (confirm) {
      fireEvent.click(confirm)
      sheet.save()
    }
    const rows = await written()
    expect(rows.invoice.split(' ')[0]).toBe(String(invoice))
    expect(rows.payments).toEqual([...(deposit ? [`deposit ${deposit}`] : []), ...(rent ? [`rent ${rent}`] : [])])
  })

  // neither a rent nor a payment (an older draft, or a reading that left both out): the room's rate is no payment
  it('does not tick "lunas" when the message gave neither a rent nor a payment', async () => {
    const sheet = await open('', { ...readEntry('sewa 450rb cash'), rent_total: null, paid_amount: null, warnings: undefined })
    expect(sheet.form()).toMatchObject({ total: 600_000, full: false, dp: 0 })
    expect(screen.getByTestId('quick-checkin-received').textContent).toContain('Belum ada uang diterima')
    sheet.save()
    expect(await written()).toEqual({ deposit: 0, invoice: '600000 unpaid', payments: [] })
  })

  it('a paid sum without a rent is a part of the bill at the room rate', async () => {
    const entry = guardPayments({ entries: [{ ...readEntry('sewa 450rb cash'), rent_total: null, deposit: 100_000 }], unclear: [] }, 'check in kamar 2d imran 3 hari bayar 500rb deposit 100rb cash').entries[0] as IntakeCheckIn
    const sheet = await open('', entry)
    expect(sheet.form()).toMatchObject({ total: 600_000, full: false, dp: 500_000, deposit: 100_000, depositReceived: false })
    expect(sheet.note()).toContain('tagihan mengikuti tarif kamar')
    sheet.save()
    expect(await written()).toEqual({ deposit: 100_000, invoice: '600000 partial', payments: ['rent 500000'] })
  })

  it('shows rent and deposit apart, and follows what is changed in the form', async () => {
    await open('bayar 950rb deposit 200rb cash')
    const box = () => screen.getByTestId('quick-checkin-received').textContent
    expect(box()).toContain('Uang diterima sekarang: Rp 1.150.000')
    expect(box()).toContain('sewa Rp 950.000, deposit Rp 200.000')
    expect(box()).toContain('Tagihan Rp 950.000 · belum dibayar Rp 0')
    fireEvent.click(screen.getByLabelText('Deposit sudah diterima'))
    expect(box()).toContain('Uang diterima sekarang: Rp 950.000')
    expect(box()).toContain('deposit Rp 200.000 belum diterima')
    expect(screen.getByRole('button', { name: 'Simpan · terima Rp 950.000' })).toBeTruthy()
  })

  it('saves a DP that equals the rent only after "Sudah saya periksa"', async () => {
    const sheet = await open('dp 600rb')
    sheet.save()
    await new Promise((r) => setTimeout(r, 30))
    expect(await repo.list('leases')).toEqual([])
    fireEvent.click(screen.getByLabelText('Sudah saya periksa'))
    sheet.save()
    expect(await written()).toEqual({ deposit: 0, invoice: '600000 paid', payments: ['rent 600000'] })
  })
})
