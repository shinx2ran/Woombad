// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { LocalRepo, emptyLocalDb } from '../../lib/repo/localRepo'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import { NewLeasePage } from './NewLeasePage'

// Sewa baru: a NIK an existing tenant already has books the stay for that tenant, as in check-in cepat. Invented names.
const ORG = 'org-1'
const NIK = '3273012505900002'
let repo: OrgRepo
const who = vi.hoisted(() => ({ inputOnly: false, isLocalMode: true, memberPropertyId: null as string | null }))
const uploadFile = vi.fn(async (_bucket: string, path: string) => `${ORG}/${path}`)

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: who.inputOnly ? 'staff' : 'owner',
    inputOnly: who.inputOnly,
    canCorrect: !who.inputOnly,
    isLocalMode: who.isLocalMode,
    memberPropertyId: who.memberPropertyId,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'P1',
    propertyFilterIds: ['P1'],
    financePropertyIds: ['P1'],
  }),
}))
// the scanner reads with Mode Demo's sample card (NIK above), without a server
vi.mock('../scanner/useScanEngine', () => ({
  useScanEngine: () => ({ orgId: ORG, defaultEngine: 'claude', isLocalMode: true, showsCost: false, online: true, inputOnly: who.inputOnly, recordClaudeScan: async () => undefined }),
}))

beforeEach(async () => {
  Object.assign(who, { inputOnly: false, isLocalMode: true, memberPropertyId: null })
  uploadFile.mockClear()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }))
  const bound = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  repo = { ...bound, uploadFile }
  await repo.insert('properties', { id: 'P1', name: 'Kos Contoh', address: null, notes: null, payment_info: null } as never)
  await repo.insert('rooms', { id: 'R1', property_id: 'P1', name: 'D2', floor: null, price_daily: 200_000, price_weekly: null, price_monthly: 2_000_000, status: 'active', notes: null } as never)
  await repo.insert('tenants', { id: 'T1', property_id: 'P1', full_name: 'Imran Lama', phone: '0800000000', id_type: 'ktp', nik: NIK, address: null, birth_date: null, birth_place: null, gender: null, ktp_image_path: null } as never)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const match = () => screen.queryByTestId('new-lease-nik-match')

async function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/sewa/baru?room=R1']}>
        <ToastProvider>
          <NewLeasePage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole('button', { name: /Isi sendiri/ })
}

async function save() {
  fireEvent.click(screen.getByRole('radio', { name: /Belum bayar/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: /D2/ }).getAttribute('aria-pressed')).toBe('true'))
  fireEvent.click(screen.getByRole('button', { name: 'Simpan & check-in' }))
  await waitFor(async () => expect(await repo.list('leases')).toHaveLength(1))
  return (await repo.list('leases'))[0]
}

describe('Sewa baru: a NIK that an existing tenant has', () => {
  it('books the stay for that tenant and creates no second one; no phone is asked', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: /Isi sendiri/ }))
    type(/^Nama lengkap/, 'Imran')
    type(/^NIK/, '3273 0125 0590 0002')
    expect(match()?.textContent).toContain('NIK ini milik penyewa lama Imran Lama · 0800000000')
    expect(screen.queryByLabelText(/^Nomor HP/)).toBeNull()
    const lease = await save()
    expect(lease.tenant_id).toBe('T1')
    expect(await repo.list('tenants')).toHaveLength(1)
  })

  it('"Bukan dia?" makes a new tenant, keeping what was typed', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: /Isi sendiri/ }))
    type(/^Nama lengkap/, 'Orang Baru')
    type(/^NIK/, NIK)
    fireEvent.click(screen.getByRole('button', { name: 'Bukan dia?' }))
    expect(match()).toBeNull()
    expect((screen.getByLabelText(/^Nama lengkap/) as HTMLInputElement).value).toBe('Orang Baru')
    type(/^Nomor HP/, '081200000000')
    const lease = await save()
    expect(lease.tenant_id).not.toBe('T1')
    expect(await repo.list('tenants')).toHaveLength(2)
  })

  it('a scanned NIK does the same, fills what the record lacks and adds the photo under a new name ("Hanya input")', async () => {
    Object.assign(who, { inputOnly: true, isLocalMode: false })
    await open()
    fireEvent.click(screen.getByRole('button', { name: /Scan KTP/ }))
    // "Hanya input": no reader switch
    expect(screen.queryByTestId('scanner-engine')).toBeNull()
    fireEvent.change(screen.getByTestId('scanner-file-input'), { target: { files: [new File(['x'], 'ktp.jpg', { type: 'image/jpeg' })] } })
    fireEvent.click(await screen.findByRole('button', { name: 'Pakai data ini' }))
    expect(screen.getByText('NIK ini milik penyewa lama Imran Lama: sewa dicatat atas namanya.')).toBeTruthy()
    expect(match()).toBeTruthy()
    const lease = await save()
    expect(lease.tenant_id).toBe('T1')
    const tenants = await repo.list('tenants')
    expect(tenants).toHaveLength(1)
    await waitFor(async () => expect((await repo.list('tenants'))[0].ktp_image_path).toMatch(/^org-1\/baru-T1-[0-9a-f]{8}\.jpg$/))
    const filled = (await repo.list('tenants'))[0]
    expect(filled.full_name).toBe('Imran Lama')
    expect(filled.birth_date).toBe('1990-05-25')
    expect(uploadFile).toHaveBeenCalledTimes(1)
  })

  it('of another kos than the one a staff member is tied to: says the scan is not kept, and writes nothing (SPEC 7.41)', async () => {
    Object.assign(who, { inputOnly: true, isLocalMode: false, memberPropertyId: 'P1' })
    await repo.insert('properties', { id: 'P2', name: 'Kos Lain', address: null, notes: null, payment_info: null } as never)
    await repo.update('tenants', 'T1', { property_id: 'P2' })
    await open()
    fireEvent.click(screen.getByRole('button', { name: /Scan KTP/ }))
    fireEvent.change(screen.getByTestId('scanner-file-input'), { target: { files: [new File(['x'], 'ktp.jpg', { type: 'image/jpeg' })] } })
    fireEvent.click(await screen.findByRole('button', { name: 'Pakai data ini' }))
    expect(screen.getByTestId('new-lease-not-kept').textContent).toContain('tidak disimpan')
    const lease = await save()
    expect(lease.tenant_id).toBe('T1')
    await waitFor(async () => expect(await repo.list('invoices')).toHaveLength(1))
    expect(await repo.get('tenants', 'T1')).toMatchObject({ birth_date: null, ktp_image_path: null })
    expect(uploadFile).not.toHaveBeenCalled()
  })
})
