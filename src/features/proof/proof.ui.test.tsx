// @vitest-environment jsdom
/**
 * Bukti bayar (SPEC 7.36) from the screens: a "Hanya input" member cannot save a payment without the photo, others
 * can; and a payment with a photo made offline is queued with the upload first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { ToastProvider } from '../../components/ui'
import { makeDevice, ORG, setOnline } from '../../lib/offline/outbox.testkit'
import { bindOrg, type OrgRepo } from '../../lib/repo/types'
import type { Invoice, Lease, Payment } from '../../types/db'

const state: { repo: OrgRepo | null } = { repo: null }
const invalidate = vi.fn(async (..._tables: string[]) => undefined)
const checkProof = vi.fn(async (_orgId: string, _path: string) => null)

vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ org: { id: 'org-1', name: 'Kos' }, repo: state.repo, role: 'staff', inputOnly: true }),
}))
vi.mock('../../hooks/useTable', () => ({ useInvalidate: () => invalidate }))
// the image re-encode needs a real browser
vi.mock('../expenses/scanNota', () => ({ prepareScanImage: async (file: File) => ({ file }) }))
vi.mock('./checkProof', () => ({ checkProof: (orgId: string, path: string) => checkProof(orgId, path) }))

import { DepositModal } from '../leases/PaymentModal'
import { useLeaseActions, type LeaseActions } from '../leases/useLeaseActions'
import { PROOF_REQUIRED_MESSAGE, withProof, type Proof } from './proofUpload'

beforeEach(() => {
  setOnline(true)
  checkProof.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const photo = () => new File(['foto'], 'bukti.jpg', { type: 'image/jpeg' })

const lease = { id: 'L1', deposit_amount: 500_000 } as Lease

function renderDeposit(proofRequired: boolean) {
  const recordDeposit = vi.fn(async () => undefined)
  const run = vi.fn(async (_label: string, _file: File, save: (proof?: Proof) => Promise<unknown>) => save({ path: async () => 'org-1/bukti/a.jpg' }))
  const actions = { proofRequired, recordDeposit, withProof: run, isAdmin: false } as unknown as LeaseActions
  render(
    <ToastProvider>
      <DepositModal open onClose={() => {}} lease={lease} payments={[]} expenses={[]} actions={actions} />
    </ToastProvider>,
  )
  return { recordDeposit, run }
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))

describe('the photo is required of a "Hanya input" member only', () => {
  it('input-only: saving without a photo records nothing and says why; with one it goes through', async () => {
    const { recordDeposit, run } = renderDeposit(true)
    save()
    expect(screen.getByText(PROOF_REQUIRED_MESSAGE)).toBeTruthy()
    expect(recordDeposit).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Foto bukti bayar'), { target: { files: [photo()] } })
    save()
    await waitFor(() => expect(recordDeposit).toHaveBeenCalledTimes(1))
    expect(run.mock.calls[0][0]).toBe('Uang jaminan')
  })

  it('others save without a photo', async () => {
    const { recordDeposit, run } = renderDeposit(false)
    save()
    await waitFor(() => expect(recordDeposit).toHaveBeenCalledTimes(1))
    expect(run).not.toHaveBeenCalled()
  })
})

describe('a payment with its photo', () => {
  async function setup() {
    const device = await makeDevice()
    const repo = bindOrg(device.repo, ORG)
    state.repo = repo
    const actions = renderHook(() => useLeaseActions()).result.current
    const invoice = (await repo.get('invoices', 'I1')) as Invoice
    const l1 = (await repo.get('leases', 'L1')) as Lease
    const pay = (proof?: Proof) =>
      actions.recordRentPayment({ invoice, lease: l1, payments: [], amount: 1_000_000, method: 'transfer', paidAt: '2026-12-19', notes: null, ...(proof ? { proof } : {}) })
    return { ...device, repo, pay }
  }

  it('offline: the upload is queued before the payment that names it; after the sync both are on the server once', async () => {
    const { repo, pay, outbox, server, sync } = await setup()
    setOnline(false)
    await withProof(repo, 'Pembayaran sewa', photo(), pay, invalidate)
    const entries = await outbox.entries()
    expect(entries.map((e) => `${e.kind}:${e.table}`)).toEqual(['upload:payments', 'insert:payments'])
    expect(entries[0].actionLabel).toBe('Pembayaran sewa + foto bukti')
    expect(entries[1].row).toMatchObject({ proof_path: entries[0].rowId, amount: 1_000_000 })
    expect(entries[0].rowId).toMatch(/^org-1\/bukti\/[^/]+\.jpg$/)
    expect(checkProof).not.toHaveBeenCalled()

    setOnline(true)
    await sync.run()
    expect((await server.list('payments')) as Payment[]).toHaveLength(1)
    expect(await outbox.entries()).toEqual([])
  })

  it('online: saved directly, and the photo is read once afterwards', async () => {
    const { repo, pay, outbox, server } = await setup()
    await withProof(repo, 'Pembayaran sewa', photo(), pay, invalidate)
    await waitFor(() => expect(checkProof).toHaveBeenCalledTimes(1))
    const [payment] = (await server.list('payments')) as Payment[]
    expect(checkProof.mock.calls[0]).toEqual([ORG, payment.proof_path])
    expect(await outbox.entries()).toEqual([])
  })

  it('an upload that fails for another reason than being offline writes nothing', async () => {
    const { repo, pay, outbox, server, ctl } = await setup()
    ctl.errors.push({ key: 'uploadFile:receipts', error: new Error('Payload too large'), once: true })
    await expect(withProof(repo, 'Pembayaran sewa', photo(), pay, invalidate)).rejects.toThrow('Payload too large')
    expect(await server.list('payments')).toHaveLength(0)
    expect(await outbox.entries()).toEqual([])
    expect(checkProof).not.toHaveBeenCalled()
  })
})
