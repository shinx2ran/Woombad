// @vitest-environment jsdom
/**
 * SPEC 7.38: on a weak signal the KTP photo takes long. The check-in is already saved then, and the recovery note is
 * gone: a "Hanya input" member must read "Tersimpan" at once, not after the upload. Invented people.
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
import type { DocumentScannerProps } from '../scanner/DocumentScanner'
import { QuickCheckInModal } from './QuickCheckInModal'

const ORG = 'org-1'
let repo: OrgRepo
const read = { id_type: 'ktp', full_name: 'TAMU CONTOH', nik: '6171000000000999' } as const

vi.mock('../scanner/DocumentScanner', () => ({
  DocumentScanner: (props: DocumentScannerProps) => (
    <button type="button" onClick={() => props.onApply({ ...read }, new Blob(['ktp']), read)}>
      Pakai hasil
    </button>
  ),
}))
vi.mock('../expenses/scanNota', async (original) => ({ ...(await original<object>()), prepareScanImage: async (file: File) => ({ file }) }))
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: 'penjaga@contoh.id' } } }) }))
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({
    repo,
    org: { id: ORG, name: 'Kos' },
    role: 'staff',
    inputOnly: true,
    canCorrect: true,
    isLocalMode: false,
    properties: [{ id: 'P1', org_id: ORG, name: 'Kos Contoh' }],
    selectedPropertyId: 'P1',
    propertyFilterIds: ['P1'],
    financePropertyIds: [],
  }),
}))

const room = { org_id: ORG, id: 'R1', property_id: 'P1', name: 'D2', floor: null, price_daily: 150_000, price_weekly: null, price_monthly: null, status: 'active', notes: null } as unknown as Room
const uploads = vi.fn()

beforeEach(async () => {
  localStorage.clear()
  uploads.mockClear()
  const real = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  await real.insert('properties', { id: 'P1', name: 'Kos Contoh', address: null, notes: null, payment_info: null } as never)
  await real.insert('rooms', room)
  // the document photo never gets through
  repo = {
    ...real,
    uploadFile: ((bucket: Parameters<OrgRepo['uploadFile']>[0], ...rest: [string, Blob, string]) => {
      if (bucket !== 'ktp') return real.uploadFile(bucket, ...rest)
      uploads()
      return new Promise<never>(() => {})
    }) as OrgRepo['uploadFile'],
  }
})
afterEach(cleanup)

describe('a check-in with a scanned KTP on a weak signal', () => {
  it('says "Tersimpan" while the photo is still going up', async () => {
    const onSaved = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <SimpleUiProvider simple>
              <QuickCheckInModal room={room} onClose={() => {}} onSaved={onSaved} />
            </SimpleUiProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(await screen.findByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Contoh' } })
    fireEvent.click(screen.getByRole('button', { name: 'Scan KTP / Paspor' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pakai hasil' }))
    fireEvent.change(screen.getByLabelText('Foto bukti bayar'), { target: { files: [new File(['foto'], 'bukti.jpg', { type: 'image/jpeg' })] } })
    await screen.findByAltText('Pratinjau foto bukti')
    fireEvent.click(screen.getByRole('button', { name: 'Simpan check-in' }))
    const save = (await screen.findByRole('button', { name: 'Simpan' })) as HTMLButtonElement
    await waitFor(() => expect(save.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 })
    fireEvent.click(save)
    await waitFor(() => expect(uploads).toHaveBeenCalled(), { timeout: 3000 })
    expect((await screen.findByTestId('saved-screen')).textContent).toContain('Tersimpan')
    expect(onSaved).toHaveBeenCalled()
    expect(await repo.list('leases')).toHaveLength(1)
  })
})
