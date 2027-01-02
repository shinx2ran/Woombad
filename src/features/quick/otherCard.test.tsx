// @vitest-environment jsdom
/**
 * SPEC 7.38.3: another person's card photographed in a check-in that already names someone. The review leaves the name
 * and NIK unticked, so the form must judge what was read, not what was accepted. Invented people.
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
const read = { id_type: 'ktp', full_name: 'ORANG LAIN', nik: '6171000000000999', address: 'Jl. Lain 9' } as const

// the scanner has tests of its own: here the review of a second card, name and NIK left unticked
vi.mock('../scanner/DocumentScanner', () => ({
  DocumentScanner: (props: DocumentScannerProps) => (
    <button type="button" onClick={() => props.onApply({ id_type: 'ktp', address: 'Jl. Lain 9' }, new Blob(['ktp']), read)}>
      Pakai hasil
    </button>
  ),
}))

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
  localStorage.clear()
  repo = bindOrg(new LocalRepo(emptyLocalDb()), ORG)
  await repo.insert('properties', { id: 'P1', name: 'Kos Contoh', address: null, notes: null, payment_info: null } as never)
  await repo.insert('rooms', room)
})
afterEach(cleanup)

describe('a scan of another person’s card in Check-in', () => {
  it('uses nothing of it and says so', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <SimpleUiProvider simple>
              <QuickCheckInModal room={room} onClose={() => {}} onSaved={() => {}} />
            </SimpleUiProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(await screen.findByLabelText(/^Nama penyewa/), { target: { value: 'Tamu Contoh' } })
    fireEvent.click(screen.getByRole('button', { name: 'Scan KTP / Paspor' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pakai hasil' }))
    expect(screen.getByTestId('quick-checkin-other-scan').textContent).toContain('ORANG LAIN')
    expect((screen.getByLabelText(/^Nama penyewa/) as HTMLInputElement).value).toBe('Tamu Contoh')
    // no card is held: nothing offers to throw a scan away, and the button still says "Scan", not "Scan ulang"
    await waitFor(() => expect(screen.getByRole('button', { name: 'Scan KTP / Paspor' })).toBeTruthy())
  })
})
