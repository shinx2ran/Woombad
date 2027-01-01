// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  localStorage.clear()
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

  // the owner's "Batalkan sewa" leaves the entry booked: it must not read as if the person had a room
  it('an entry whose stay was cancelled says so', async () => {
    const lease = await repo.insert('leases', { property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, start_date: '2027-01-09', end_date: '2027-01-11', status: 'cancelled', checkout_date: null, notes: null } as never)
    await add({ name: 'Batal Sewa', status: 'booked', lease_id: lease.id })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Sudah selesai (1)' }))
    const card = within(screen.getByTestId('waitlist-done'))
    await waitFor(() => expect(card.getByText(/^Sewa dibatalkan · /)).toBeTruthy())
    expect(card.queryByText(/Sudah dapat kamar/)).toBeNull()
  })

  // a cancel whose answer was lost leaves the entry booked: without this button the person is never offered a room again
  it('an entry whose stay was cancelled can be put back on the list', async () => {
    await repo.insert('leases', { id: 'L1', property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, start_date: '2027-01-09', end_date: '2027-01-11', status: 'cancelled', checkout_date: null, notes: null } as never)
    await add({ name: 'Batal Sewa', status: 'booked', lease_id: 'L1' })
    show()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sudah selesai (1)' })).toBeTruthy())
    click('Sudah selesai (1)')
    fireEvent.click(await screen.findByRole('button', { name: 'Masukkan lagi ke daftar' }))
    expect(await screen.findByTestId('waitlist-saved')).toBeTruthy()
    expect(await all()).toMatchObject([{ status: 'waiting', lease_id: null }])
  })

  it('an entry whose stay runs has no such button', async () => {
    await repo.insert('leases', { id: 'L1', property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, start_date: '2027-01-09', end_date: '2027-01-11', status: 'active', checkout_date: null, notes: null } as never)
    await add({ name: 'Sudah Masuk', status: 'booked', lease_id: 'L1' })
    show()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sudah selesai (1)' })).toBeTruthy())
    click('Sudah selesai (1)')
    await screen.findByText(/Sudah dapat kamar/)
    expect(screen.queryByRole('button', { name: 'Masukkan lagi ke daftar' })).toBeNull()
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

describe('taps and the phone’s back button (SPEC 7.38)', () => {
  it('every screen takes no tap for a moment: a double tap on "Batalkan" must not confirm on the next screen', async () => {
    await add({ name: 'Nanti' })
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    const page = () => screen.getByTestId('waitlist-simple')
    await waitFor(() => expect(page().hasAttribute('data-settling')).toBe(false), { timeout: 2000 })
    click('Batalkan')
    expect(screen.getByRole('button', { name: 'Ya, batalkan' }).closest('[data-settling]')).not.toBeNull()
    await waitFor(() => expect(page().hasAttribute('data-settling')).toBe(false), { timeout: 2000 })
  })

  it('"Kembali" on a filled-in form asks before it throws the entry away; an untouched form just closes', async () => {
    show()
    await openForm()
    click('Kembali')
    expect(screen.getByRole('button', { name: 'Tambah daftar tunggu' })).toBeTruthy()
    await openForm()
    type('Nama', 'Tamu Contoh')
    click('Kembali')
    expect(screen.getByText('Buang isian?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tetap mengisi' }))
    expect((screen.getByLabelText('Nama') as HTMLInputElement).value).toBe('Tamu Contoh')
    click('Kembali')
    fireEvent.click(screen.getByRole('button', { name: 'Buang isian' }))
    expect(screen.queryByTestId('waitlist-simple-form')).toBeNull()
  })
})

describe('a half-filled entry survives the app being closed', () => {
  const name = () => (screen.getByLabelText('Nama') as HTMLInputElement).value

  it('comes back when the form is opened again; "Buang isian" empties it for good', async () => {
    show()
    await openForm()
    type('Nama', 'Tamu Contoh')
    pick('Besok')
    cleanup()
    // opened the next morning, "Besok" still means the day after
    show()
    await openForm()
    expect(name()).toBe('Tamu Contoh')
    expect((screen.getByRole('radio', { name: 'Besok' }) as HTMLElement).getAttribute('aria-checked')).toBe('true')
    click('Buang isian')
    expect(name()).toBe('')
    cleanup()
    show()
    await openForm()
    expect(name()).toBe('')
  })

  it('is gone once the entry is saved', async () => {
    show()
    await openForm()
    type('Nama', 'Tamu Contoh')
    pick('Besok')
    save()
    await waitFor(async () => expect(await all()).toHaveLength(1))
    await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith('woombad.draft.'))).toEqual([]))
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
    // a key held down: a number longer than any amount of this kos is not taken, what was typed stays
    type(/^Harga paling tinggi/, '150000150000150000')
    expect((screen.getByLabelText(/^Harga paling tinggi/) as HTMLInputElement).value).toBe('750.000')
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
    // an entry holds no money: the saved screen says that nothing was received, as the normal check-in names the money
    expect(screen.getByTestId('waitlist-saved').textContent?.replace(/\u00a0/g, ' ')).toContain('Total Rp 300.000. Uang sewa belum diterima.')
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

  // SPEC 7.38.3: another person turned up; the first one's NIK and card must not go with the new name
  it.each([
    ['whose NIK is a tenant already', true],
    ['who is nobody yet', false],
  ])('a different name typed over the entry %s drops its NIK and card, and says so', async (_case, known) => {
    if (known) await repo.insert('tenants', { property_id: 'P1', full_name: 'Tamu Nanti', nik: NIK, id_type: 'ktp', phone: null } as never)
    await add({ ...entry, tenant_prefill: { id_type: 'ktp', full_name: 'Tamu Nanti', nik: NIK, address: 'Jl. Contoh 9' } })
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    click('Jadikan check-in')
    fireEvent.click(await screen.findByRole('button', { name: /Pilih kamar A3/ }))
    const dialog = within(await screen.findByRole('dialog'))
    const name = (await dialog.findByLabelText(/^Nama penyewa/)) as HTMLInputElement
    const nik = () => (dialog.getByLabelText(/NIK/) as HTMLInputElement).value
    // a first name, or one letter misread, is still that person
    fireEvent.change(name, { target: { value: 'Tamu' } })
    expect(nik()).toBe(NIK)
    // the name emptied to type it again keeps them too
    fireEvent.change(name, { target: { value: '' } })
    expect(nik()).toBe(NIK)
    fireEvent.change(name, { target: { value: 'Orang Baru' } })
    expect(nik()).toBe('')
    expect(dialog.getByTestId('quick-checkin-other-name').textContent).toMatch(/tidak dipakai/)
    // back to the first name: they come back
    fireEvent.change(name, { target: { value: 'Tamu Nanti' } })
    expect(nik()).toBe(NIK)
    expect(dialog.queryByTestId('quick-checkin-other-name')).toBeNull()
    fireEvent.change(name, { target: { value: 'Orang Baru' } })
    await waitFor(() => expect((dialog.getByRole('button', { name: 'Simpan check-in' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(dialog.getByRole('button', { name: 'Simpan check-in' }))
    expect(await screen.findByText('Check-in kamar A3 untuk Orang Baru tersimpan.')).toBeTruthy()
    const [lease] = await repo.list('leases')
    const tenant = await repo.get('tenants', lease.tenant_id)
    expect(tenant).toMatchObject({ full_name: 'Orang Baru' })
    expect(tenant!.nik ?? null).toBeNull()
    expect(tenant!.address ?? null).toBeNull()
  })

  it('changing an entry: a different name does not keep the first person’s NIK and card', async () => {
    const e = await add({ name: 'Tamu Nanti', nik: NIK, tenant_prefill: { id_type: 'ktp', full_name: 'Tamu Nanti', nik: NIK, address: 'Jl. Contoh 9' } })
    show()
    await waitFor(() => expect(entries()).toHaveLength(1))
    click('Ubah data')
    const nik = () => (screen.getByLabelText(/^NIK/) as HTMLInputElement).value
    type(/^Nama/, 'Orang Baru')
    expect(nik()).toBe('')
    expect(screen.getByTestId('wl-other-name').textContent).toMatch(/tidak dipakai/)
    type(/^Nama/, 'Tamu Nanti')
    expect(nik()).toBe(NIK)
    type(/^Nama/, 'Orang Baru')
    save()
    expect(await screen.findByText('Data Orang Baru sudah diubah.')).toBeTruthy()
    const stored = (await repo.get('waitlist', e.id))!
    expect(stored.nik ?? null).toBeNull()
    expect(stored.tenant_prefill ?? null).toBeNull()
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

// the phone closes the app in the middle of a check-in from here, and the entry is changed afterwards
describe('a check-in kept for an entry', () => {
  const openRoom = async () => {
    await waitFor(() => expect(entries()).toHaveLength(1))
    click('Jadikan check-in')
    fireEvent.click(await screen.findByRole('button', { name: /Pilih kamar A3/ }))
    return (await screen.findByLabelText(/^Tanggal check-in/)) as HTMLInputElement
  }

  it('comes back while the entry is the same, and is dropped once the entry was changed', async () => {
    const entry = await add({ name: 'Antre' })
    show()
    expect((await openRoom()).value).toBe('2027-01-09')
    cleanup()
    show()
    await openRoom()
    expect(screen.getByTestId('draft-restored')).toBeTruthy()
    cleanup()
    await repo.update('waitlist', entry.id, { wanted_from: '2027-01-16', quantity: 5 })
    show()
    expect((await openRoom()).value).toBe('2027-01-16')
    expect((screen.getByLabelText(/^Jumlah malam/) as HTMLInputElement).value).toBe('5')
    expect((screen.getByLabelText(/^Total bayar/) as HTMLInputElement).value).toBe('500.000')
    expect(screen.queryByTestId('draft-restored')).toBeNull()
  })
})

describe('the card that is read is another person’s', () => {
  const card = { id_type: 'ktp' as const, full_name: 'Orang Lain', nik: '6171000000000999', address: 'Jl. Lain 9' }
  it('nothing of it is taken, and it is said', async () => {
    show()
    await openForm()
    click('Foto KTP')
    // the second photo: other values than the form holds start unticked, what was empty is ticked (the address)
    act(() => void scan.props!.onResult({ fullName: '', nik: '', prefill: { id_type: 'ktp', address: 'Jl. Lain 9' } }, null, card))
    expect(screen.getByTestId('wl-other-card').textContent).toContain('Orang Lain')
    expect((screen.getByLabelText(/^Nama/) as HTMLInputElement).value).toBe('Tamu Scan')
    pick('Secepatnya')
    save()
    await waitFor(async () => expect(await all()).toHaveLength(1))
    expect((await all())[0]).toMatchObject({ name: 'Tamu Scan', nik: NIK, tenant_prefill: { address: 'Jl. Contoh 1' } })
  })
})

describe('"Besok" in a kept entry', () => {
  it('stays the day she meant when the app is opened the next day', async () => {
    show()
    await openForm()
    type(/^Nama/, 'Tamu Contoh')
    pick('Besok')
    cleanup()
    vi.setSystemTime(new Date(2027, 0, 2, 7, 0, 0))
    show()
    await openForm()
    expect(screen.getByRole('radio', { name: 'Hari ini' }).getAttribute('aria-checked')).toBe('true')
    save()
    await waitFor(async () => expect(await all()).toHaveLength(1))
    expect((await all())[0]).toMatchObject({ wanted_from: '2027-01-02' })
  })
})
