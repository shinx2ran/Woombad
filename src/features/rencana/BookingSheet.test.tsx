// @vitest-environment jsdom
/**
 * SPEC 7.38.3: what a daftar tunggu entry holds of the person's document (the NIK, the scanned KTP) reaches the stay
 * when the owner books it with "Pesan", as it does through Check-in cepat. Invented people.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui'
import type { Room, Tenant, WaitlistEntry } from '../../types/db'
import { BookingSheet } from './BookingSheet'

const bookStay = vi.fn()
const update = vi.fn()
vi.mock('./useRencanaActions', () => ({ useRencanaActions: () => ({ bookStay }) }))
const who = vi.hoisted(() => ({ memberPropertyId: null as string | null }))
vi.mock('../../hooks/useOrg', () => ({ useOrg: () => ({ repo: { update }, inputOnly: false, memberPropertyId: who.memberPropertyId }) }))
vi.mock('../../hooks/useTable', () => ({ useInvalidate: () => async () => undefined }))

const NIK = '6171000000000001'
const room = { id: 'R1', property_id: 'P1', name: 'A3' } as Room
const entry = {
  id: 'W1',
  name: 'Tamu Scan',
  phone: null,
  notes: null,
  nik: NIK,
  tenant_prefill: { id_type: 'ktp', full_name: 'Tamu Scan', nik: NIK, address: 'Jl. Contoh 1' },
} as unknown as WaitlistEntry

beforeEach(() => {
  who.memberPropertyId = null
  bookStay.mockReset().mockResolvedValue({ lease: { id: 'L1' }, invoice: { invoice_number: 'INV-1', total_amount: 300_000 }, waitlistError: null })
  update.mockReset().mockResolvedValue({})
})
afterEach(cleanup)

const show = (tenants: Tenant[]) =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <BookingSheet
          room={room}
          property={undefined}
          stay={{ start: '2027-02-01', end: '2027-02-03', checkout: '2027-02-04', periodType: 'daily', quantity: 3, nights: 3 }}
          rate={100_000}
          entry={entry}
          tenants={tenants}
          tenantById={new Map(tenants.map((t) => [t.id, t]))}
          orgInvoices={[]}
          onClose={() => {}}
        />
      </ToastProvider>
    </MemoryRouter>,
  )

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Simpan pesanan' }))

describe('BookingSheet from a daftar tunggu entry', () => {
  it('a new tenant gets the NIK and the scanned card', async () => {
    show([])
    save()
    await waitFor(() => expect(bookStay).toHaveBeenCalledTimes(1))
    expect(bookStay.mock.calls[0][0]).toMatchObject({ tenantId: null, tenantPrefill: { nik: NIK, address: 'Jl. Contoh 1' } })
  })

  it('the tenant who already has that NIK is booked, whatever the name, and gets what the record lacks', async () => {
    const old = { id: 'T1', full_name: 'Tamu Lama', phone: null, nik: NIK, id_number: null, id_type: 'ktp', address: null, ktp_image_path: null } as unknown as Tenant
    show([old])
    expect(screen.getByRole('combobox', { name: /NIK ini milik penyewa lama/ })).toBeTruthy()
    save()
    await waitFor(() => expect(bookStay).toHaveBeenCalledTimes(1))
    expect(bookStay.mock.calls[0][0]).toMatchObject({ tenantId: 'T1' })
    await waitFor(() => expect(update).toHaveBeenCalledWith('tenants', 'T1', expect.objectContaining({ address: 'Jl. Contoh 1' })))
  })
})

describe('BookingSheet for a staff member tied to one kos (SPEC 7.41)', () => {
  const old = (property_id: string) => ({ id: 'T1', property_id, full_name: 'Tamu Lama', phone: null, nik: NIK, id_number: null, id_type: 'ktp', address: null, ktp_image_path: null }) as unknown as Tenant

  it('says that the record of another kos’ tenant stays as it is, and does not write to it', async () => {
    who.memberPropertyId = 'P1'
    show([old('P2')])
    expect(screen.getByTestId('booking-not-kept').textContent).toContain('tidak disimpan')
    save()
    await waitFor(() => expect(bookStay).toHaveBeenCalledTimes(1))
    expect(bookStay.mock.calls[0][0]).toMatchObject({ tenantId: 'T1' })
    await waitFor(() => expect(screen.getByText(/dipesan/)).toBeTruthy())
    expect(update).not.toHaveBeenCalled()
  })

  it('a tenant of the own kos is filled in, without that message', async () => {
    who.memberPropertyId = 'P1'
    show([old('P1')])
    expect(screen.queryByTestId('booking-not-kept')).toBeNull()
    save()
    await waitFor(() => expect(update).toHaveBeenCalledWith('tenants', 'T1', expect.objectContaining({ address: 'Jl. Contoh 1' })))
  })
})

describe('BookingSheet with another name typed over the entry’s', () => {
  it('books that person without the entry’s NIK, card or NIK owner', async () => {
    const old = { id: 'T1', full_name: 'Tamu Lama', phone: null, nik: NIK, id_number: null, id_type: 'ktp', address: null, ktp_image_path: null } as unknown as Tenant
    show([old])
    fireEvent.change(screen.getByLabelText(/^Nama/), { target: { value: 'Orang Lain' } })
    expect(screen.getByTestId('booking-renamed')).toBeTruthy()
    save()
    await waitFor(() => expect(bookStay).toHaveBeenCalledTimes(1))
    expect(bookStay.mock.calls[0][0]).toMatchObject({ tenantId: null, name: 'Orang Lain' })
    expect(bookStay.mock.calls[0][0].tenantPrefill ?? null).toBeNull()
    expect(update).not.toHaveBeenCalled()
  })
})
