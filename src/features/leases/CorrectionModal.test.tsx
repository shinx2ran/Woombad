// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ToastProvider } from '../../components/ui'
import { SimpleUiContext } from '../../components/ui/simpleUi'
import type { Invoice, Lease, Payment, Room, Tenant } from '../../types/db'
import { CorrectionModal } from './CorrectionModal'
import { CorrectionPartialError, type LeaseActions } from './useLeaseActions'

const lease: Lease = {
  id: 'L1',
  org_id: 'o',
  created_at: '2026-10-17T00:00:00Z',
  updated_at: '2026-10-17T00:00:00Z',
  property_id: 'P1',
  room_id: 'R1',
  tenant_id: 'T1',
  period_type: 'daily',
  price_per_period: 150_000,
  deposit_amount: 100_000,
  start_date: '2026-10-17',
  end_date: '2026-10-19',
  status: 'active',
  checkout_date: null,
  notes: null,
}

const invoice = {
  id: 'I1',
  org_id: 'o',
  property_id: 'P1',
  lease_id: 'L1',
  invoice_number: 'INV-202610-0001',
  period_type: 'daily',
  period_start: '2026-10-17',
  period_end: '2026-10-19',
  quantity: 3,
  base_amount: 450_000,
  addons_amount: 0,
  extra_amount: 0,
  discount_amount: 0,
  total_amount: 450_000,
  due_date: '2026-10-17',
  status: 'paid',
  notes: null,
  invoice_type: 'rent',
} as Invoice

const pay = (id: string, amount: number): Payment =>
  ({ id, org_id: 'o', property_id: 'P1', invoice_id: 'I1', lease_id: 'L1', amount, paid_at: '2026-10-17', method: 'cash', kind: 'rent', notes: null, created_at: '2026-10-17T00:00:00Z' }) as Payment

const room = { id: 'R1', name: 'A1', price_daily: 150_000, price_weekly: null, price_monthly: null } as Room

const correctLease = vi.fn(async (..._args: unknown[]) => ({ plan: { moneyText: 'Tidak ada selisih uang' } }))
const onClose = vi.fn()

function open(over: { lease?: Partial<Lease>; invoices?: Invoice[]; payments?: Payment[] } = {}) {
  render(
    <ToastProvider>
      <CorrectionModal
        onClose={onClose}
        lease={{ ...lease, ...over.lease }}
        invoices={over.invoices ?? [invoice]}
        payments={over.payments ?? [pay('P1', 450_000)]}
        leases={[]}
        tenants={[]}
        room={room}
        actions={{ correctLease } as unknown as LeaseActions}
      />
    </ToastProvider>,
  )
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })
const save = () => screen.getByRole('button', { name: 'Simpan koreksi' }) as HTMLButtonElement
const tick = () => screen.queryByRole('checkbox', { name: 'Saya sudah periksa, tetap simpan' }) as HTMLInputElement | null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-18T10:00:00+07:00'))
  correctLease.mockClear()
  onClose.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('CorrectionModal (SPEC 7.37)', () => {
  it('starts from the saved data; nothing changed keeps Save off', () => {
    open()
    expect(field('Tanggal masuk').value).toBe('2026-10-17')
    expect(field('Tanggal keluar').value).toBe('2026-10-20')
    expect(field('Total sewa').value).toBe('450.000')
    expect(field('Deposit disepakati').value).toBe('100.000')
    expect(field('Uang sewa diterima').value).toBe('450.000')
    expect(save().disabled).toBe(true)
    expect(screen.queryByTestId('koreksi-changes')).toBeNull()
  })

  it('shows what changes and the money consequence, then saves', async () => {
    open()
    type('Total sewa', '600000')
    type('Tanggal keluar', '2026-10-21')
    const changes = screen.getByTestId('koreksi-changes').textContent
    expect(changes).toContain('Total sewa')
    expect(changes).toContain('Rp 600.000')
    expect(changes).not.toContain('Deposit disepakati')
    expect(screen.getByTestId('koreksi-money').textContent).toBe('Kurang bayar Rp 150.000: tagih ke penyewa')
    expect(tick()).toBeNull()
    fireEvent.click(save())
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(correctLease).toHaveBeenCalledWith(expect.objectContaining({ form: expect.objectContaining({ total: 600_000, checkoutDate: '2026-10-21' }), skipped: [] }))
  })

  it('a warning holds the save until ticked, and a changed warning asks again', async () => {
    open()
    type('Tanggal keluar', '2026-10-21')
    expect(tick()?.checked).toBe(false)
    fireEvent.click(save())
    expect(correctLease).not.toHaveBeenCalled()
    expect(screen.getByTestId('stay-confirm').textContent).toContain('Centang bila')
    fireEvent.click(tick()!)
    expect(tick()!.checked).toBe(true)
    type('Tanggal keluar', '2026-10-22')
    expect(tick()!.checked).toBe(false)
    fireEvent.click(tick()!)
    fireEvent.click(save())
    await waitFor(() => expect(correctLease).toHaveBeenCalledTimes(1))
    expect(correctLease).toHaveBeenCalledWith(expect.objectContaining({ skipped: ['total tidak cocok dengan harga dikali lama'] }))
  })

  it('an ended lease: the check-in is read-only, the check-out day is the recorded one', () => {
    open({ lease: { status: 'ended', checkout_date: '2026-10-19' } })
    expect(field('Tanggal masuk').disabled).toBe(true)
    expect(screen.getByText('Sewa sudah selesai: tanggal masuk tidak bisa diubah lagi. Kalau salah, beri tahu pemilik.')).toBeTruthy()
    expect(field('Tanggal keluar').disabled).toBe(false)
    expect(field('Tanggal keluar').value).toBe('2026-10-19')
  })

  it('an ended lease: no day ahead can be picked', () => {
    open({ lease: { status: 'ended', checkout_date: '2026-10-18' } })
    expect(field('Tanggal keluar').max).toBe('2026-10-18')
    cleanup()
    open()
    expect(field('Tanggal keluar').max).toBe('')
  })

  it('a deposit typed wrong: both the agreed and the received amount are corrected here', async () => {
    const got = { ...pay('D1', 1_000_000), invoice_id: null, kind: 'deposit' } as Payment
    open({ lease: { deposit_amount: 1_000_000 }, payments: [pay('P1', 450_000), got] })
    type('Deposit disepakati', '100000')
    expect(screen.getByTestId('koreksi-money').textContent).toBe('Tidak ada selisih uang sewa')
    expect(screen.getByTestId('koreksi-deposit').textContent).toMatch(/disepakati Rp\s?100\.000, yang tercatat diterima Rp\s?1\.000\.000/)
    type('Deposit diterima', '100000')
    expect(screen.queryByTestId('koreksi-deposit')).toBeNull()
    expect(screen.getByTestId('koreksi-changes').textContent).toContain('Deposit diterima')
    if (tick()) fireEvent.click(tick()!)
    fireEvent.click(save())
    await waitFor(() => expect(correctLease).toHaveBeenCalled())
    expect(correctLease).toHaveBeenCalledWith(expect.objectContaining({ form: expect.objectContaining({ deposit: 100_000, depositReceived: 100_000 }) }))
  })

  it('"Batalkan check-in ini" is only for a fresh check-in', () => {
    open()
    expect(screen.getByRole('button', { name: 'Batalkan check-in ini' })).toBeTruthy()
    cleanup()
    open({ lease: { start_date: '2026-10-09', created_at: '2026-10-09T00:00:00Z' } })
    expect(screen.queryByRole('button', { name: 'Batalkan check-in ini' })).toBeNull()
    expect(screen.getByTestId('batal-checkin-lama').textContent).toContain('lebih dari 7 hari yang lalu')
  })

  it('an active lease: both dates can be changed', () => {
    open()
    expect(field('Tanggal masuk').disabled).toBe(false)
    expect(field('Tanggal keluar').disabled).toBe(false)
    type('Tanggal masuk', '2026-10-18')
    expect(field('Tanggal keluar').value).toBe('2026-10-21')
  })

  it('several payments are listed read-only; a total below them is refused with both figures', () => {
    open({ payments: [pay('P1', 200_000), pay('P2', 250_000)] })
    expect(screen.queryByLabelText('Uang sewa diterima')).toBeNull()
    const box = screen.getByTestId('koreksi-payments').textContent
    expect(box).toContain('Rp 200.000')
    expect(box).toContain('Rp 250.000')
    expect(box).toContain('di bagian “Pembayaran”')
    type('Total sewa', '300000')
    const error = screen.getByTestId('koreksi-error').textContent
    expect(error).toContain('Rp 300.000')
    expect(error).toContain('Rp 450.000')
    expect(save().disabled).toBe(true)
  })

  it('says that earlier invoices stay when there is more than one', () => {
    open({ lease: { start_date: '2026-10-14' }, invoices: [invoice, { ...invoice, id: 'I0', period_start: '2026-10-14', period_end: '2026-10-16' }] })
    expect(screen.getByTestId('koreksi-earlier').textContent).toContain('2 tagihan')
  })

  it('a partial failure stays on screen and cannot be saved again', async () => {
    correctLease.mockRejectedValueOnce(new CorrectionPartialError(['total sewa'], ['harga sewa'], 'Sambungan terputus'))
    open()
    type('Total sewa', '480000')
    fireEvent.click(save())
    await waitFor(() => expect(screen.getByTestId('koreksi-failure').textContent).toContain('BELUM tersimpan: harga sewa'))
    expect(save().disabled).toBe(true)
    // the close cross and the footer button, which is no longer 'Batal'
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getAllByRole('button', { name: 'Tutup' })).toHaveLength(2)
    expect(dialog.queryByRole('button', { name: 'Batal' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('"Ubah check-in" of a "Hanya input" member (SPEC 7.38)', () => {
  const openSimple = (payments: Payment[] = [pay('P1', 450_000)]) =>
    render(
      <SimpleUiContext.Provider value={{ simple: true, showSaved: () => {} }}>
        <ToastProvider>
          <CorrectionModal
            onClose={onClose}
            lease={lease}
            invoices={[invoice]}
            payments={payments}
            leases={[]}
            tenants={[{ id: 'T1', full_name: 'Tamu Contoh' } as Tenant]}
            room={room}
            actions={{ correctLease } as unknown as LeaseActions}
          />
        </ToastProvider>
      </SimpleUiContext.Provider>,
    )

  it('"Batalkan check-in ini" with money recorded: entering it again counts the money twice, and is said before', () => {
    openSimple()
    fireEvent.click(screen.getByRole('button', { name: 'Batalkan check-in ini' }))
    expect(screen.getByTestId('batal-checkin').textContent).toContain('Kalau check-in ini dimasukkan lagi, beri tahu pemilik: uangnya akan tercatat dua kali.')
    cleanup()
    openSimple([])
    fireEvent.click(screen.getByRole('button', { name: 'Batalkan check-in ini' }))
    expect(screen.getByTestId('batal-checkin').textContent).not.toContain('dua kali')
  })

  it('a deposit typed with a minus sign is the amount itself', () => {
    openSimple()
    type('Deposit disepakati', '-200000')
    expect(field('Deposit disepakati').value).toBe('200.000')
  })

  it('with no money recorded it names the button she has: "Terima pembayaran"', () => {
    openSimple([])
    expect(screen.getByTestId('koreksi-payments').textContent).toContain('Catat lewat tombol “Terima pembayaran”.')
    cleanup()
    open({ payments: [] })
    expect(screen.getByTestId('koreksi-payments').textContent).toContain('Catat lewat tombol “Catat pembayaran”.')
  })

  it('the sheet names the room and the person', () => {
    openSimple()
    expect(screen.getByRole('heading', { name: 'Ubah check-in · Kamar A1 · Tamu Contoh' })).toBeTruthy()
  })

  it('each date has its shortcuts right under it, before the words; no "Besok" for the check-in', () => {
    openSimple()
    const groups = ['Tanggal masuk', 'Tanggal keluar'].map((label) => field(label).closest('.space-y-1') as HTMLElement)
    expect(within(groups[0]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Hari ini'])
    expect(within(groups[1]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Hari ini', 'Besok'])
    const hint = within(groups[0]).getByText(/tanggal keluar ikut bergeser/)
    expect(within(groups[0]).getByRole('button').compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
