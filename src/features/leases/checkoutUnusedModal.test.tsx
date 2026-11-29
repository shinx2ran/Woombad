// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ToastProvider } from '../../components/ui'
import type { Invoice, Lease, Payment } from '../../types/db'
import { CheckoutModal } from './LifecycleModals'
import type { LeaseActions } from './useLeaseActions'

// SPEC 7.33.10: monthly Rp 1.500.000, invoice 8 Nov - 7 Dec paid in full, check-out 10 Nov
const lease = {
  id: 'L1', org_id: 'o', property_id: 'P1', room_id: 'R1', tenant_id: 'T1', period_type: 'monthly', price_per_period: 1_500_000, deposit_amount: 0,
  start_date: '2026-11-08', end_date: '2026-12-07', status: 'active', checkout_date: null, notes: null,
} as unknown as Lease
const invoice = (id: string, start: string, end: string, total: number): Invoice =>
  ({ id, org_id: 'o', property_id: 'P1', lease_id: 'L1', invoice_number: `INV-${id}`, period_type: null, period_start: start, period_end: end, quantity: 1, base_amount: total, addons_amount: 0, extra_amount: 0, discount_amount: 0, total_amount: total, due_date: start, status: 'paid', notes: null }) as Invoice
const paid = (id: string, amount: number): Payment => ({ id: `p-${id}`, invoice_id: id, lease_id: 'L1', amount, kind: 'rent', method: 'cash', paid_at: '2026-11-08' }) as Payment

function renderCheckout(invoices: Invoice[], payments: Payment[], initialDate: string) {
  render(
    <ToastProvider>
      <CheckoutModal open onClose={() => {}} lease={lease} invoices={invoices} payments={payments} expenses={[]} actions={{ canEditInvoices: true } as LeaseActions} initialDate={initialDate} />
    </ToastProvider>,
  )
}

afterEach(cleanup)

describe('Checkout: paid nights left unused (SPEC 7.33.10)', () => {
  it('names the nights and the rupiah once; the date can be changed; no refund is prefilled', () => {
    renderCheckout([invoice('a', '2026-11-08', '2026-12-07', 1_500_000)], [paid('a', 1_500_000)], '2026-11-10')
    expect(screen.getByTestId('checkout-unused').textContent).toContain('Sudah dibayar sampai malam 7 Des: 28 malam (Rp 1.400.000) belum terpakai bila check-out 10 Nov.')
    // the invoice started before the check-out day: the older paid-ahead sentence is not repeated
    expect(screen.queryByText(/Sudah lunas untuk periode sejak hari checkout/)).toBeNull()
    expect(document.body.textContent?.match(/1\.400\.000/g)).toHaveLength(1)
    fireEvent.change(screen.getByLabelText(/Tanggal checkout/), { target: { value: '2026-12-08' } })
    expect(screen.queryByTestId('checkout-unused')).toBeNull()
  })

  it('a paid invoice starting on the check-out day is in the box only; one after a gap stays in the older note only', () => {
    const invoices = [invoice('a', '2026-11-08', '2026-11-14', 700_000), invoice('b', '2026-11-15', '2026-11-21', 700_000), invoice('c', '2026-11-29', '2026-12-05', 700_000)]
    renderCheckout(invoices, [paid('a', 700_000), paid('b', 700_000), paid('c', 700_000)], '2026-11-12')
    expect(screen.getByTestId('checkout-unused').textContent).toContain('sampai malam 21 Nov: 10 malam (Rp 1.000.000)')
    const older = screen.getByText(/Sudah lunas untuk periode sejak hari checkout/).textContent ?? ''
    expect(older).toContain('INV-c')
    expect(older).not.toContain('INV-b')
  })
})
