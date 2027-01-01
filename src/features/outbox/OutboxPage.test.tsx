// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui'
import { setMirrorForTests } from '../../lib/offline/mirror'
import { setOutboxForTests } from '../../lib/offline/outbox'
import { runAsOfflineAction } from '../../lib/offline/actionGroup'
import { ORG, advance, expense, makeDevice, payment, setOnline } from '../../lib/offline/outbox.testkit'
import { bindOrg } from '../../lib/repo/types'

const ctx: { isLocalMode: boolean; inputOnly: boolean; repo: ReturnType<typeof bindOrg> | null } = { isLocalMode: false, inputOnly: false, repo: null }
vi.mock('../../hooks/useOrg', () => ({
  useOrg: () => ({ isLocalMode: ctx.isLocalMode, inputOnly: ctx.inputOnly, org: { id: ORG, name: 'Kos' }, repo: ctx.repo }),
}))

import { OFFLINE_SYNC_NOTE, OutboxPage } from './OutboxPage'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T03:00:00Z'))
  setOnline(true)
  ctx.isLocalMode = false
  ctx.inputOnly = false
})
afterEach(() => {
  cleanup()
  setOutboxForTests(null)
  setMirrorForTests(null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  const device = await makeDevice()
  // the page reaches the device's copy through the singletons: point them at this test's device
  setMirrorForTests(device.mirror)
  setOutboxForTests(device.outbox)
  await device.outbox.load()
  ctx.repo = bindOrg(device.repo, ORG)
  // the sender runs as in the app (its manual button and the retry both go through it)
  const stop = device.sync.start()
  await device.sync.run()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <OutboxPage />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { ...device, stop, view }
}

const row = (text: RegExp | string) => screen.getByText(text).closest('li') as HTMLElement

describe('Belum terkirim', () => {
  it('lists each record in the order it will be sent, readable, with the people and room from the copy', async () => {
    const { repo, stop } = await setup()
    setOnline(false)
    await repo.insert('payments', payment('I1', 400_000, { method: 'transfer' }))
    await repo.insert('expenses', expense(45_000, { description: 'Sapu' }))
    expect(await screen.findByText('1. Pembayaran sewa Rp 400.000')).toBeTruthy()
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0].textContent).toContain('1. Pembayaran sewa Rp 400.000')
    expect(items[1].textContent).toContain('2. Pengeluaran Rp 45.000')
    // names resolved from the device's copy: tenant, room, invoice, the date paid and the way
    await waitFor(() => expect(items[0].textContent).toContain('Budi · Kamar A1 · INV-202612-0001 · 19 Des 2026 · Transfer'))
    expect(items[1].textContent).toContain('Sapu · 19 Des 2026')
    // both wait: no buttons for them, a state each
    expect(within(items[0]).getByText('Menunggu')).toBeTruthy()
    expect(within(items[1]).getByText('Menunggu')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Kirim ulang' })).toBeNull()
    expect(screen.getByText('2 menunggu · 0 ditahan')).toBeTruthy()
    stop()
  })

  it('shows an empty list as a good thing', async () => {
    const { stop } = await setup()
    expect(screen.getByText('Tidak ada catatan yang belum terkirim')).toBeTruthy()
    expect(screen.getByText('Semua catatan sudah terkirim.')).toBeTruthy()
    stop()
  })

  it('offline the sync button is off and says why; online it sends the records', async () => {
    const { repo, server, outbox, stop } = await setup()
    setOnline(false)
    await repo.insert('expenses', expense(9_000))
    // the page reads the browser state from the window events
    window.dispatchEvent(new Event('offline'))
    const button = (await screen.findByRole('button', { name: 'Sinkronkan sekarang' })) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(true))
    expect(screen.getByText(OFFLINE_SYNC_NOTE)).toBeTruthy()

    setOnline(true)
    window.dispatchEvent(new Event('online'))
    await waitFor(() => expect(button.disabled).toBe(false))
    expect(screen.queryByText(OFFLINE_SYNC_NOTE)).toBeNull()
    fireEvent.click(button)
    await waitFor(async () => expect(await outbox.entries()).toEqual([]))
    expect(await server.list('expenses')).toHaveLength(2)
    await screen.findByText('Tidak ada catatan yang belum terkirim')
    stop()
  })

  it('a held record shows the server’s reason; "Kirim ulang" puts it back and it goes out', async () => {
    const { repo, ctl, server, outbox, stop } = await setup()
    setOnline(false)
    await repo.insert('payments', payment('I1', 300_000))
    ctl.errors.push({ key: 'insert:payments', error: new Error('Tagihan sudah dibatalkan di perangkat lain.') })
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    const item = await waitFor(() => {
      const li = row('1. Pembayaran sewa Rp 300.000')
      expect(within(li).getByText('Ditahan')).toBeTruthy()
      return li
    })
    expect(within(item).getByText('Tagihan sudah dibatalkan di perangkat lain.')).toBeTruthy()
    expect(screen.getByText('0 menunggu · 1 ditahan')).toBeTruthy()
    expect(await server.list('payments')).toHaveLength(0)

    // the server accepts it now
    ctl.errors.length = 0
    fireEvent.click(within(item).getByRole('button', { name: 'Kirim ulang' }))
    await screen.findByText('Tidak ada catatan yang belum terkirim')
    expect(await outbox.entries()).toEqual([])
    expect(await server.list('payments')).toHaveLength(1)
    stop()
  })

  it('a "Hanya input" member is not offered "Buang": her record may hold money that is nowhere else (SPEC 7.38)', async () => {
    ctx.inputOnly = true
    const { repo, ctl, stop } = await setup()
    setOnline(false)
    await repo.insert('expenses', expense(7_000, { description: 'Lampu' }))
    ctl.errors.push({ key: 'insert:expenses', error: new Error('Kamar tidak ditemukan.') })
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    const item = await waitFor(() => {
      const li = row(/^1\. Pengeluaran Rp 7\.000/)
      expect(within(li).getByText('Ditahan')).toBeTruthy()
      return li
    })
    expect(within(item).queryByRole('button', { name: 'Buang' })).toBeNull()
    expect(within(item).getByRole('button', { name: 'Kirim ulang' })).toBeTruthy()
    expect(item.textContent).toContain('Jangan dibuang. Tunjukkan HP ini ke pemilik.')
    // the one way past a record that will always be refused is on the card for the owner to read
    expect(within(item).getByTestId('outbox-owner-steps').textContent).toMatch(/matikan “Hanya input”.*tombol “Buang” muncul.*nyalakan lagi/s)
    stop()
  })

  it('"Buang" asks first, naming what goes with it; Batal keeps everything; confirming removes it and its rows', async () => {
    const { repo, ctl, outbox, server, stop } = await setup()
    setOnline(false)
    const invoice = await repo.insert('invoices', {
      org_id: ORG, property_id: 'P1', lease_id: 'L1', invoice_number: 'INV-202612-0003', period_type: 'monthly', period_start: '2026-12-01', period_end: '2026-12-31',
      quantity: 1, base_amount: 300_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 300_000, due_date: '2026-12-01', status: 'unpaid', notes: null,
    } as never)
    await repo.insert('payments', payment(invoice.id, 100_000))
    await repo.insert('expenses', expense(7_000, { description: 'Lampu' }))
    ctl.errors.push({ key: 'insert:invoices', error: new Error('Kamar tidak ditemukan.') })
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    const item = await waitFor(() => {
      const li = row(/^1\. Tagihan sewa Rp 300\.000/)
      expect(within(li).getByText('Ditahan')).toBeTruthy()
      return li
    })

    fireEvent.click(within(item).getByRole('button', { name: 'Buang' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Buang catatan ini?')).toBeTruthy()
    // the invoice, and the payment that depends on it; the unrelated expense stays out
    const lines = within(dialog).getAllByRole('listitem').map((li) => li.textContent ?? '')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('Tagihan sewa Rp 300.000')
    expect(lines[0]).toContain('INV-202612-0003')
    expect(lines[1]).toContain('Pembayaran sewa Rp 100.000')
    expect(within(dialog).queryByText(/Lampu/)).toBeNull()
    expect(within(dialog).getByText(/ikut dibuang/)).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await outbox.entries()).toHaveLength(3)

    fireEvent.click(within(row(/^1\. Tagihan sewa/)).getByRole('button', { name: 'Buang' }))
    const again = await screen.findByRole('dialog')
    fireEvent.click(within(again).getByRole('button', { name: 'Buang' }))
    await waitFor(async () => expect((await outbox.entries()).map((e) => e.table)).toEqual(['expenses']))
    // the rows those records made are gone from the device; the unrelated expense is still queued, and goes out
    expect(await repo.get('invoices', invoice.id)).toBeNull()
    await waitFor(async () => expect(await outbox.entries()).toEqual([]))
    expect((await server.list('expenses')).map((e) => e.amount).sort((a, b) => a - b)).toEqual([7_000, 25_000])
    expect(await server.list('payments')).toHaveLength(0)
    expect((await server.list('invoices')).some((i) => i.id === invoice.id)).toBe(false)
    stop()
  })

  it('a record held as "changed elsewhere" offers "Tetap kirim perubahan saya": it lists the server value and the user value, and only then writes over it', async () => {
    const { repo, server, outbox, ctl, stop } = await setup()
    setOnline(false)
    await repo.update('expenses', 'E1', { description: 'Lampu LED', amount: 30_000 })
    advance()
    await server.update('expenses', 'E1', { description: 'Lampu halogen', vendor: 'Toko B' })
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    const item = await waitFor(() => {
      const li = row(/^1\. Ubah pengeluaran Rp 30\.000/)
      expect(within(li).getByText('Ditahan')).toBeTruthy()
      return li
    })
    expect(within(item).getByText('Data ini sudah diubah dari perangkat lain.')).toBeTruthy()
    // the button says what it does; a plain "Kirim ulang" could never succeed
    expect(within(item).queryByRole('button', { name: 'Kirim ulang' })).toBeNull()

    fireEvent.click(within(item).getByRole('button', { name: 'Tetap kirim perubahan saya' }))
    const dialog = await screen.findByRole('dialog')
    const lines = within(dialog).getAllByRole('listitem').map((li) => li.textContent ?? '')
    expect(lines).toHaveLength(2)
    expect(lines.find((l) => l.includes('keterangan'))).toContain('di server sekarang Lampu halogen, perubahan Anda Lampu LED')
    expect(lines.find((l) => l.includes('jumlah'))).toMatch(/di server sekarang Rp\s?25\.000, perubahan Anda Rp\s?30\.000/)
    // Batal keeps it held, untouched
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((await outbox.entries())[0]).toMatchObject({ state: 'held', holdCode: 'changed' })
    expect(await server.get('expenses', 'E1')).toMatchObject({ description: 'Lampu halogen', amount: 25_000 })

    ctl.log.length = 0
    fireEvent.click(within(row(/^1\. Ubah pengeluaran/)).getByRole('button', { name: 'Tetap kirim perubahan saya' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Kirim perubahan saya' }))
    await screen.findByText('Tidak ada catatan yang belum terkirim')
    // the user's fields are written; what the user did not change stays as the server has it
    expect(await server.get('expenses', 'E1')).toMatchObject({ description: 'Lampu LED', amount: 30_000, vendor: 'Toko B' })
    stop()
  })

  // her check-in from Daftar tunggu, made without signal, while the owner booked the same person into another room
  it.each([
    ['booked elsewhere meanwhile', { status: 'booked' }, false],
    ['only its note changed, still waiting', { notes: 'datang sore' }, true],
  ])('a held check-in from Daftar tunggu, the entry %s: a "Hanya input" member can send it anyway only while it still waits', async (_case, change, offered) => {
    ctx.inputOnly = true
    const { repo, server, outbox, mirror, remote, stop } = await setup()
    const entry = await server.insert('waitlist', { org_id: ORG, property_id: null, name: 'Tamu Nanti', phone: null, wanted_from: '2026-12-20', period_type: 'daily', quantity: 2, status: 'waiting', lease_id: null } as never)
    await mirror.refreshAll(ORG, remote)
    setOnline(false)
    await runAsOfflineAction('Check-in dari daftar tunggu', async () => {
      const lease = await repo.insert('leases', { org_id: ORG, property_id: 'P1', room_id: 'R2', tenant_id: 'T1', period_type: 'daily', price_per_period: 100_000, deposit_amount: 0, start_date: '2026-12-20', end_date: '2026-12-21', status: 'active', checkout_date: null, notes: null } as never)
      await repo.update('waitlist', entry.id, { status: 'booked', lease_id: lease.id })
    })
    advance()
    await server.update('waitlist', entry.id, change as never)
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    const item = await waitFor(() => {
      const li = screen.getByText('Ditahan').closest('li') as HTMLElement
      expect(li).toBeTruthy()
      return li
    })
    if (offered) {
      fireEvent.click(await within(item).findByRole('button', { name: 'Tetap kirim perubahan saya' }))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Kirim perubahan saya' }))
      await screen.findByText('Tidak ada catatan yang belum terkirim')
    } else {
      expect(await within(item).findByTestId('outbox-taken')).toBeTruthy()
      expect(within(item).queryByRole('button', { name: 'Tetap kirim perubahan saya' })).toBeNull()
      expect(item.textContent).toContain('Tunjukkan HP ini ke pemilik.')
      // her record stays in the queue
      expect((await outbox.entries()).map((e) => e.table)).toEqual(['leases', 'waitlist'])
      expect(await server.list('leases', { where: { room_id: 'R2' } })).toHaveLength(0)
    }
    stop()
  })

  it('"Buang" of a group that was delivered in part says which parts stay on the server', async () => {
    const { repo, ctl, outbox, server, stop } = await setup()
    setOnline(false)
    await runAsOfflineAction('Tagihan berikutnya', async () => {
      const invoice = await repo.insert('invoices', {
        org_id: ORG, property_id: 'P1', lease_id: 'L1', invoice_number: 'INV-202701-0001', period_type: 'monthly', period_start: '2027-01-01', period_end: '2027-01-31',
        quantity: 1, base_amount: 300_000, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: 300_000, due_date: '2027-01-01', status: 'unpaid', notes: null,
      } as never)
      await repo.insert('payments', payment(invoice.id, 300_000))
      await repo.update('leases', 'L1', { end_date: '2027-01-31' })
    })
    // the invoice and its payment arrive; the lease update is refused by the server
    ctl.errors.push({ key: 'update:leases', error: new Error('Ditolak server.') })
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    const item = await waitFor(() => {
      const li = row(/^1\. Ubah sewa/)
      expect(within(li).getByText('Ditahan')).toBeTruthy()
      return li
    })
    expect(await server.list('payments')).toHaveLength(1)

    fireEvent.click(within(item).getByRole('button', { name: 'Buang' }))
    const dialog = await screen.findByRole('dialog')
    const note = within(dialog).getByText(/Bagian yang sudah terkirim tetap ada di server:/)
    expect(note.textContent).toContain('Tambah tagihan INV-202701-0001')
    expect(note.textContent).toContain('Tambah pembayaran')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(await outbox.entries()).toHaveLength(1)

    stop()
  })

  it('"Buang" of an entry whose action delivered nothing does not mention delivered parts', async () => {
    const { repo, ctl, stop } = await setup()
    setOnline(false)
    await repo.insert('payments', payment('I1', 300_000))
    ctl.errors.push({ key: 'insert:payments', error: new Error('Ditolak server.') })
    setOnline(true)
    window.dispatchEvent(new Event('online'))
    const item = await waitFor(() => {
      const li = row('1. Pembayaran sewa Rp 300.000')
      expect(within(li).getByText('Ditahan')).toBeTruthy()
      return li
    })
    fireEvent.click(within(item).getByRole('button', { name: 'Buang' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText(/sudah terkirim tetap ada di server/)).toBeNull()
    stop()
  })

  it('Mode Demo: nothing to send, and the queue is never touched', async () => {
    ctx.isLocalMode = true
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <OutboxPage />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    )
    expect(screen.getByText('Tidak tersedia di Mode Demo')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sinkronkan sekarang' })).toBeNull()
  })
})
