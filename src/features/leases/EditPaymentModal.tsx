import { useEffect, useMemo, useState } from 'react'
import { Button, Input, Modal, MoneyInput, Select, Textarea, useToast } from '../../components/ui'
import { depositBalance, isChargeInvoice, outstandingFor, paymentKindLabel } from '../../domain/billing'
import { formatRupiah } from '../../lib/format'
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL, type Expense, type Invoice, type Lease, type Payment, type PaymentMethod } from '../../types/db'
import { RecordHistory } from '../settings/audit/RecordHistory'
import { isSamePayment, paymentEditLocks, validatePaymentEdit, type PaymentEditPatch } from './paymentEdit'
import type { LeaseActions } from './useLeaseActions'
import { ProofPhotoField } from '../proof/ProofPhotoField'
import { PROOF_REQUIRED_MESSAGE } from '../proof/proofUpload'

export interface EditPaymentModalProps {
  payment: Payment | null
  onClose: () => void
  lease: Lease
  invoices: Invoice[]
  payments: Payment[]
  expenses: Expense[]
  actions: LeaseActions
}

/** Ubah pembayaran (SPEC 7.5): amount, date, method and note of one payment, with its history underneath. */
export function EditPaymentModal({ payment, onClose, lease, invoices, payments, expenses, actions }: EditPaymentModalProps) {
  const toast = useToast()
  const [amount, setAmount] = useState(0)
  const [paidAt, setPaidAt] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  /** SPEC 7.26: uang jaminan received with this rent payment, recorded as its own deposit payment on save */
  const [depositAdd, setDepositAdd] = useState(0)
  /** SPEC 7.36: the proof photo of that deposit */
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoMissing, setPhotoMissing] = useState(false)

  useEffect(() => {
    if (!payment) return
    setAmount(payment.amount)
    setPaidAt(payment.paid_at)
    setMethod(payment.method)
    setNotes(payment.notes ?? '')
    setDepositAdd(0)
    setPhoto(null)
    setPhotoMissing(false)
  }, [payment])

  const invoice = useMemo(() => (payment?.invoice_id ? invoices.find((i) => i.id === payment.invoice_id) ?? null : null), [payment, invoices])
  const invoiceById = useMemo(() => new Map(invoice ? [[invoice.id, invoice]] : []), [invoice])
  if (!payment) return null

  const locks = paymentEditLocks(payment)
  const patch: PaymentEditPatch = { amount, paid_at: paidAt, method, notes: notes.trim() || null }
  const ctx = { invoice, payments, lease, expenses }
  const error = validatePaymentEdit(payment, patch, ctx)
  const unchanged = isSamePayment(payment, patch)
  // what the invoice still owes without this payment: the most this payment may be
  const room = invoice ? outstandingFor(invoice, payments.filter((p) => p.id !== payment.id)) : null
  const methodOptions = locks.method
    ? [{ value: payment.method, label: PAYMENT_METHOD_LABEL[payment.method] }]
    : PAYMENT_METHODS.filter((m) => m !== 'deposit').map((m) => ({ value: m, label: PAYMENT_METHOD_LABEL[m] }))

  // a deposit may be added from a rent payment of a running lease that was paid in money (not from the deposit itself);
  // never from a biaya tambahan payment (SPEC 7.31): that money is not rent the deposit came with
  const canAddDeposit = payment.kind === 'rent' && !(invoice && isChargeInvoice(invoice)) && !locks.method && lease.status === 'active'
  const balance = depositBalance(lease, payments, expenses)
  const addDeposit = canAddDeposit && depositAdd > 0

  const submit = async () => {
    if (error || (unchanged && !addDeposit)) return
    if (addDeposit && actions.proofRequired && !photo) {
      setPhotoMissing(true)
      return
    }
    setSaving(true)
    try {
      if (!unchanged) await actions.updatePayment(payment, patch, ctx)
      if (addDeposit) {
        const agreedAfter = balance.received + depositAdd
        if (photo) await actions.withProof('Uang jaminan', photo, (proof) => actions.recordDeposit(lease, depositAdd, method, paidAt, 'Uang jaminan', agreedAfter, proof))
        else await actions.recordDeposit(lease, depositAdd, method, paidAt, 'Uang jaminan', agreedAfter)
      }
      toast.success(addDeposit ? `Deposit ${formatRupiah(depositAdd)} dicatat${unchanged ? '' : '; pembayaran diperbarui'}.` : 'Pembayaran diperbarui.')
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memperbarui pembayaran.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Ubah pembayaran"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button onClick={submit} loading={saving} disabled={Boolean(error) || (unchanged && !addDeposit)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          {paymentKindLabel(payment, invoiceById)}
          {invoice ? ` · ${invoice.invoice_number} (total ${formatRupiah(invoice.total_amount)})` : ''}
        </p>
        <MoneyInput
          label="Jumlah"
          value={amount}
          onChange={setAmount}
          required
          disabled={locks.amount}
          hint={
            locks.amount
              ? actions.isAdmin
                ? 'Pembayaran dari jaminan: hapus lalu catat ulang bila jumlahnya salah.'
                : 'Pembayaran dari jaminan: bila jumlahnya salah, minta pemilik/admin menghapusnya lalu catat ulang.'
              : room !== null
                ? `Paling banyak ${formatRupiah(room)} (sisa tagihan tanpa pembayaran ini).`
                : undefined
          }
        />
        <Input label="Tanggal bayar" type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} required />
        <Select label="Metode" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} options={methodOptions} disabled={locks.method} />
        {canAddDeposit && (
          <MoneyInput
            label="Deposit diterima (uang jaminan)"
            value={depositAdd}
            onChange={setDepositAdd}
            hint={`Dicatat terpisah dari sewa, dengan tanggal dan metode di atas. 0 bila tidak ada. Deposit dipegang sekarang ${formatRupiah(balance.held)}.`}
          />
        )}
        {addDeposit && <ProofPhotoField value={photo} onChange={setPhoto} required={actions.proofRequired} error={photoMissing ? PROOF_REQUIRED_MESSAGE : undefined} />}
        {addDeposit && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700" data-testid="edit-payment-deposit">
            Sewa {formatRupiah(amount)} + deposit {formatRupiah(depositAdd)} = diterima {formatRupiah(amount + depositAdd)}. Deposit bukan pendapatan; dikembalikan saat check-out.
          </p>
        )}
        <Textarea label="Catatan" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="opsional" />
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <p className="text-xs text-slate-500">
          {actions.isAdmin
            ? 'Salah tagihan? Hapus pembayaran ini lalu catat ulang lewat Bayar pada tagihan yang benar.'
            : 'Salah tagihan? Minta pemilik/admin menghapus pembayaran ini, lalu catat ulang lewat Bayar pada tagihan yang benar.'}
        </p>
        {/* the change history is read by owners/admins only */}
        {actions.isAdmin && <RecordHistory table="payments" rowId={payment.id} />}
      </div>
    </Modal>
  )
}
