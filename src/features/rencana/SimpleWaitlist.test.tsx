// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { WaitlistEntry } from '../../types/db'
import type { KtpScanButtonProps } from '../scanner/KtpScanButton'
import { WaitlistPage } from './WaitlistPage'

// Daftar tunggu as a "Hanya input" member sees it, and for everyone else (SPEC 7.7). Invented people.
const ORG = 'org-1'
const NIK = '6171000000000001'
const ctx = { inputOnly: true }
let repo: OrgRepo
const scan: { props: KtpScanButtonProps | null } = { props: null }

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'staff',
    inputOnly: ctx.inputOnly,
    canCorrect: false,
    isLocalMode: true,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'all',
    propertyFilterIds: ['P1'],
    financePropertyIds: ['P1'],
  }),
}))
// the scanner has tests of its own: here a button that "reads" one card
vi.mock('../scanner/KtpScanButton', () => ({
  KtpScanButton: (props: KtpScanButtonProps) => {
    scan.props = props
    return (
      <button type="button" onClick={() => props.onResult({ fullName: 'Tamu Scan', nik: '6171000000000001', prefill: { id_type: 'ktp', full_name: 'Tamu Scan', nik: '6171000000000001', address: 'Jl. Contoh 1' } }, null)}>
        Foto KTP
      </button>
    )
  },
}))

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2027, 0, 1, 9, 0, 0))
  ctx.inputOnly = true
  repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  await repo.insert('properties', { id: 'P1', name: 'Kos Contoh', address: null, notes: null, payment_info: null } as never)
  await repo.insert('rooms', { id: 'R1', property_id: 'P1', name: 'A3', floor: null, price_daily: 100_000, price_weekly: null, price_monthly: null, status: 'active', notes: null })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const add = (extra: Partial<WaitlistEntry> & { name: string }) =>
  repo.insert('waitlist', { property_id: null, phone: null, wanted_from: '2027-01-09', period_type: 'daily', quantity: 3, status: 'waiting', lease_id: null, ...extra } as never)
const all = () => repo.list('waitlist')

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/daftar-tunggu']}>
        <ToastProvider>
          <WaitlistPage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const click = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }))
const pick = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const entries = () => screen.queryAllByTestId('waitlist-entry')
const openForm = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Tambah daftar tunggu' }))
}
const save = () => click('Simpan daftar tunggu')

describe('the list', () => {
  it('shows large cards, Secepatnya first, the computed check-out, overdue entries; no planner or tenant links', async () => {
    await add({ name: 'Nanti', phone: '+6281200000001' })
    await add({ name: 'Lewat', wanted_from: '2026-12-28' })
    await add({ name: 'Segera', wanted_from: null, period_type: 'weekly', quantity: 2 })
    await add({ name: 'Sudah', status: 'cancelled' })
    show()
    await waitFor(() => expect(entries()).toHaveLength(3))
    expect(entries().map((e) => e.getAttribute('data-name'))).toEqual(['Segera', 'Lewat', 'Nanti'])
    const later = within(entries()[2])
    expect(later.getByText('Mau masuk: Sabtu, 9 Jan')).toBeTruthy()
    expect(later.getByText('3 malam, keluar Selasa, 12 Jan')).toBeTruthy()
    expect(later.getByRole('link', { name: 'WhatsApp 0812 0000 0001' }).getAttribute('href')).toBe('https://wa.me/6281200000001')
    expect(later.getByRole('button', { name: 'Jadikan check-in' })).toBeTruthy()
    expect(later.getByRole('button', { name: 'Batalkan' })).toBeTruthy()
    expect(within(entries()[1]).getByText('Tanggal sudah lewat')).toBeTruthy()
    expect(within(entries()[0]).getByText('Mau masuk: Secepatnya')).toBeTruthy()
    for (const link of screen.queryAllByRole('link')) expect(link.getAttribute('href')).not.toMatch(/^\/(rencana|penyewa)/)
    // finished entries wait folded away
    expect(screen.queryByTestId('waitlist-done')).toBeNull()
    click('Sudah selesai (1)')
    expect(within(screen.getByTestId('waitlist-done')).getByText('Sudah')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Hapus/ })).toBeNull()
  })

  it('everyone else keeps the full page', async () => {
    ctx.inputOnly = false
    await add({ name: 'Nanti' })
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    expect(screen.queryByTestId('waitlist-simple')).toBeNull()
    expect(screen.getByRole('link', { name: /Cek kamar/ }).getAttribute('href')).toBe('/rencana')
    expect(screen.getByRole('tab', { name: 'Menunggu (1)' })).toBeTruthy()
    // the form has the NIK field and the scan button too
    click(/^Tambah$/)
    expect(screen.getByLabelText('NIK')).toBeTruthy()
    click('Foto KTP')
    expect((screen.getByLabelText(/^Nama/) as HTMLInputElement).value).toBe('Tamu Scan')
    expect((screen.getByLabelText('NIK') as HTMLInputElement).value).toBe(NIK)
    expect(scan.props?.engineLock).toBeUndefined()
    click('Simpan')
    await waitFor(async () => expect(await all()).toHaveLength(2))
    expect((await all()).find((e) => e.name === 'Tamu Scan')).toMatchObject({ nik: NIK, tenant_prefill: { address: 'Jl. Contoh 1' } })
  })

  it('cancelling asks once, names the person, and never deletes', async () => {
    const e = await add({ name: 'Nanti' })
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    click('Batalkan')
    expect(screen.getByRole('heading', { name: 'Batalkan Nanti dari daftar tunggu?' })).toBeTruthy()
    click('Tidak, biarkan di daftar')
    expect((await repo.get('waitlist', e.id))!.status).toBe('waiting')
    click('Batalkan')
    click('Ya, batalkan')
    expect(await screen.findByText('Nanti dibatalkan dari daftar tunggu.')).toBeTruthy()
    expect((await repo.get('waitlist', e.id))!.status).toBe('cancelled')
    click('Kembali ke daftar tunggu')
    expect(screen.getByRole('button', { name: 'Sudah selesai (1)' })).toBeTruthy()
  })
})

describe('the form', () => {
  it('asks for a name and for the day; nothing is assumed', async () => {
    show()
    await openForm()
    save()
    expect(screen.getByText('Isi nama orangnya.')).toBeTruthy()
    expect(screen.getByText('Pilih kapan mau masuk.')).toBeTruthy()
    expect(await all()).toHaveLength(0)
  })

  it('computes the check-out, bounds the stepper, and saves without the empty newer columns', async () => {
    show()
    await openForm()
    type('Nama', 'Tamu Baru')
    const less = () => screen.getByRole('button', { name: /^Kurangi/ }) as HTMLButtonElement
    const more = () => screen.getByRole('button', { name: /^Tambah (malam|minggu|bulan)$/ }) as HTMLButtonElement
    expect(less().disabled).toBe(true)
    pick('Besok')
    fireEvent.click(more())
    fireEvent.click(more())
    expect(screen.getByTestId('wl-quantity').textContent).toBe('3 malam')
    expect(screen.getByTestId('wl-checkout').textContent).toBe('Keluar Selasa, 5 Jan')
    for (let i = 0; i < 70; i++) fireEvent.click(more())
    expect(screen.getByTestId('wl-quantity').textContent).toBe('60 malam')
    expect(more().disabled).toBe(true)
    // another kind of stay starts at 1
    pick('Mingguan')
    expect(screen.getByTestId('wl-quantity').textContent).toBe('1 minggu')
    const spy = vi.spyOn(repo, 'insert')
    // a double tap saves once
    save()
    fireEvent.click(screen.getByRole('button', { name: /Simpan daftar tunggu|Menyimpan/ }))
    expect(await screen.findByText('Tamu Baru masuk daftar tunggu.')).toBeTruthy()
    expect(spy).toHaveBeenCalledTimes(1)
    const row = spy.mock.calls[0][1] as Record<string, unknown>
    expect(row).toMatchObject({ name: 'Tamu Baru', wanted_from: '2027-01-02', period_type: 'weekly', quantity: 1, status: 'waiting', phone: null })
    expect(row).not.toHaveProperty('nik')
    expect(row).not.toHaveProperty('tenant_prefill')
    expect(await all()).toHaveLength(1)
  })

  it('a scan fills name and NIK and is kept; money is said in words', async () => {
    show()
    await openForm()
    click('Foto KTP')
    expect(scan.props?.engineLock).toBe('claude')
    expect((screen.getByLabelText('Nama') as HTMLInputElement).value).toBe('Tamu Scan')
    expect(screen.getByTestId('wl-nik-check').textContent).toBe('6171 0000 0000 0001')
    pick('Secepatnya')
    expect(screen.getByTestId('wl-checkout').textContent).toBe('Tanggal keluar dihitung saat check-in.')
    click('Isian lain')
    type(/^Harga paling tinggi/, '750000')
    expect((screen.getByLabelText(/^Harga paling tinggi/) as HTMLInputElement).value).toBe('750.000')
    expect(screen.getByText('tujuh ratus lima puluh ribu rupiah')).toBeTruthy()
    save()
    await waitFor(async () => expect(await all()).toHaveLength(1))
    expect((await all())[0]).toMatchObject({ nik: NIK, wanted_from: null, max_price: 750_000, tenant_prefill: { id_type: 'ktp', nik: NIK, address: 'Jl. Contoh 1' } })
  })

  it('warnings hold the save until the tick, and typed values stay', async () => {
    await add({ name: 'Sama', phone: '+6281200000009' })
    show()
    await openForm()
    type('Nama', 'Tamu Dua')
    type('Nomor HP', '0812-0000-0009')
    pick('Pilih tanggal')
    type('Tanggal masuk', '2026-12-20')
    const block = screen.getByTestId('stay-confirm')
    expect(block.textContent).toMatch(/sudah lewat/)
    expect(block.textContent).toMatch('Orang ini sudah ada di daftar tunggu.')
    save()
    expect(await all()).toHaveLength(1)
    expect((screen.getByLabelText('Nama') as HTMLInputElement).value).toBe('Tamu Dua')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Saya sudah periksa, tetap simpan' }))
    save()
    await waitFor(async () => expect(await all()).toHaveLength(2))
  })

  it('a wrong number is explained beside its field and blocks the save', async () => {
    show()
    await openForm()
    type('Nama', 'Tamu')
    type('Nomor HP', '12')
    type(/^NIK/, '617100')
    pick('Hari ini')
    save()
    expect(screen.getByText(/Nomor HP belum benar/)).toBeTruthy()
    expect(screen.getByText(/NIK harus 16 angka, sekarang 6/)).toBeTruthy()
    expect(await all()).toHaveLength(0)
    expect((screen.getByLabelText(/^NIK/) as HTMLInputElement).value).toBe('617100')
  })

  it('changes an entry, clearing a NIK it had', async () => {
    const e = await add({ name: 'Nanti', nik: NIK })
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    click('Ubah data')
    expect((screen.getByRole('radio', { name: 'Pilih tanggal' }) as HTMLElement).getAttribute('aria-checked')).toBe('true')
    type(/^NIK/, '')
    save()
    expect(await screen.findByText('Data Nanti sudah diubah.')).toBeTruthy()
    expect((await repo.get('waitlist', e.id))!.nik).toBeNull()
  })
})

describe('Jadikan check-in', () => {
  const entry = { name: 'Tamu Nanti', phone: '+6281200000001', nik: NIK, wanted_from: '2027-01-09', quantity: 3 }

  it('asks for the room, opens the filled form, and marks the entry booked after the save', async () => {
    const e = await add(entry)
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    click('Jadikan check-in')
    fireEvent.click(await screen.findByRole('button', { name: /Pilih kamar A3/ }))
    const dialog = within(await screen.findByRole('dialog'))
    await waitFor(() => expect((dialog.getByLabelText(/^Nama penyewa/) as HTMLInputElement).value).toBe('Tamu Nanti'))
    expect((dialog.getByLabelText(/NIK/) as HTMLInputElement).value).toBe(NIK)
    expect((dialog.getByLabelText(/^Nomor HP/) as HTMLInputElement).value).toBe('081200000001')
    expect((dialog.getByLabelText(/^Tanggal check-in/) as HTMLInputElement).value).toBe('2027-01-09')
    expect((dialog.getByLabelText(/^Jumlah malam/) as HTMLInputElement).value).toBe('3')
    expect(dialog.getByRole('radio', { name: 'Harian' }).getAttribute('aria-checked')).toBe('true')
    // an entry holds no money: nothing is taken as paid
    expect((dialog.getByLabelText('Sudah dibayar lunas') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(dialog.getByRole('button', { name: 'Simpan check-in' }))
    expect(await screen.findByText('Check-in kamar A3 untuk Tamu Nanti tersimpan.')).toBeTruthy()
    const [lease] = await repo.list('leases')
    expect(lease).toMatchObject({ room_id: 'R1', start_date: '2027-01-09', end_date: '2027-01-11' })
    expect(await repo.list('payments')).toHaveLength(0)
    expect((await repo.list('tenants'))[0]).toMatchObject({ full_name: 'Tamu Nanti', nik: NIK, phone: '+6281200000001' })
    expect(await repo.get('waitlist', e.id)).toMatchObject({ status: 'booked', lease_id: lease.id })
    click('Kembali ke daftar tunggu')
    await waitFor(() => expect(entries()).toHaveLength(0))
    click('Sudah selesai (1)')
    expect(screen.getByRole('link', { name: 'Lihat sewa' }).getAttribute('href')).toBe(`/sewa/${lease.id}`)
  })

  it('an entry no longer waiting is refused and nothing is written', async () => {
    const e = await add(entry)
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    click('Jadikan check-in')
    fireEvent.click(await screen.findByRole('button', { name: /Pilih kamar A3/ }))
    const dialog = within(await screen.findByRole('dialog'))
    const submit = await dialog.findByRole('button', { name: 'Simpan check-in' })
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false))
    await repo.update('waitlist', e.id, { status: 'cancelled' })
    fireEvent.click(submit)
    expect(await screen.findByText(/sudah dipesan, dibatalkan atau dihapus/)).toBeTruthy()
    expect(await repo.list('leases')).toHaveLength(0)
  })

  it('says so when no room is free', async () => {
    await repo.update('rooms', 'R1', { status: 'maintenance' })
    await add(entry)
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    click('Jadikan check-in')
    expect(await screen.findByText('Tidak ada kamar kosong untuk tanggal itu.')).toBeTruthy()
  })
})
