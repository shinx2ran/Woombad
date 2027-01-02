/** "Ubah pembayaran" of the short view (SPEC 7.38): which payment of this stay; the one tapped opens EditPaymentModal. */
import { Modal } from '../../components/ui'
import { paymentKindLabel } from '../../domain/billing'
import { METHOD_WORDS, dayWords } from '../../domain/saveSentence'
import { formatRupiah, formatStay } from '../../lib/format'
import type { Invoice, Payment } from '../../types/db'
import { chargeTitle } from './charges'

export function SimplePaymentList({
  title,
  payments,
  invoices,
  onPick,
  onClose,
}: {
  title: string
  payments: Payment[]
  /** the stay's bills: what each payment was for */
  invoices: Invoice[]
  onPick: (payment: Payment) => void
  onClose: () => void
}) {
  const billById = new Map(invoices.map((i) => [i.id, i]))
  const what = (p: Payment): string => {
    const bill = p.invoice_id ? billById.get(p.invoice_id) : undefined
    if (!bill) return paymentKindLabel(p, billById)
    return bill.invoice_type === 'charge' ? chargeTitle(bill) : `${paymentKindLabel(p, billById)} ${formatStay(bill.period_start, bill.period_end)}`
  }
  return (
    <Modal open onClose={onClose} title={title} size="sm">
      {payments.length === 0 ? (
        <p className="text-lg text-slate-900">Belum ada uang yang tercatat untuk sewa ini.</p>
      ) : (
        <div className="space-y-4" data-testid="simple-payments">
          <p className="text-lg font-semibold text-slate-900">Pembayaran mana yang diubah?</p>
          <ul className="space-y-3">
            {payments.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => onPick(p)}
                  className="flex min-h-16 w-full flex-col items-start rounded-xl border-2 border-slate-500 bg-white px-4 py-3 text-left text-slate-900 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-400"
                >
                  <span className="text-2xl font-bold">{formatRupiah(p.amount)}</span>
                  <span className="text-lg">
                    {dayWords(p.paid_at)}, {METHOD_WORDS[p.method]}
                  </span>
                  <span className="text-lg break-words">{what(p)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  )
}
