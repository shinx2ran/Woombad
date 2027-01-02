import { useMemo, useState } from 'react'
import { CancelButton, Button, ConfirmBody, ConfirmFooter, DateShortcuts, Input, Modal, MoneyInput, Select, Textarea, useSimpleUi, useToast } from '../../components/ui'
import { METHOD_WORDS, editSentence } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import { depositBalance, isChargeInvoice, outstandingFor, paymentKindLabel } from '../../domain/billing'
import { formatRupiah, todayISO } from '../../lib/format'
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL, type Expense, type Invoice, type Lease, type Payment, type PaymentMethod } from '../../types/db'
import { RecordHistory } from '../settings/audit/RecordHistory'
import { PAYMENT_DATE_FUTURE_MESSAGE, isSamePayment, paymentEditLocks, paymentEditQuestions, validatePaymentEdit, type PaymentEditPatch } from './paymentEdit'
import { StayConfirm } from './StayConfirm'
import { useStayConfirm } from './useStayConfirm'
import { LEASE_DATA_CHANGED_MESSAGE } from './leaseUtils'
import { isMaybeSaved, keepUnsure, saveFailureText, UNSURE_SAVE_MESSAGE } from '../../lib/networkError'
import type { LeaseActions } from './useLeaseActions'
import { ProofPhotoField } from '../proof/ProofPhotoField'
import { PROOF_REQUIRED_MESSAGE } from '../proof/proofUpload'

export interface EditPaymentModalProps {
  payment: Payment | null
  onClose: () => void
  /** after a save, instead of `onClose` */
  onSaved?: () => void
  lease: Lease
  invoices: Invoice[]
  payments: Payment[]
  expenses: Expense[]
  actions: LeaseActions
  /** for the sentence a "Hanya input" member reads before saving (SPEC 7.38) */
  roomName?: string
  tenantName?: string
}

/** Ubah pembayaran (SPEC 7.5): amount, date, method and note of one payment, with its history underneath. */
export function EditPaymentModal(props: EditPaymentModalProps) {
  return props.payment ? <EditPayment key={props.payment.id} {...props} payment={props.payment} /> : null
}

function EditPayment({ payment: opened, onClose, onSaved, lease, invoices, payments, expenses, actions, roomName, tenantName }: EditPaymentModalProps & { payment: Payment }) {
  const toast = useToast()
  const { simple, showSaved } = useSimpleUi()
  /**
   * the payment as it was when the sheet opened: the fields hold its figures, so a correction made elsewhere meanwhile
   * must not become "what was there before" by a refresh in the background (updatePayment refuses it)
   */
  const [payment, setPayment] = useState(opened)
  /** SPEC 7.38: the change in one sentence, for "Ubah" or "Simpan" */
  const [confirming, setConfirming] = useState(false)
  const [tried, setTried] = useState(false)
  const lock = useSaveLock()
  const [amount, setAmount] = useState(payment.amount)
  const [paidAt, setPaidAt] = useState(payment.paid_at)
  const [method, setMethod] = useState<PaymentMethod>(payment.method)
  const [notes, setNotes] = useState(payment.notes ?? '')
  const [saving, setSaving] = useState(false)
  /** SPEC 7.38: the last save's failure, kept beside the button */
  const [failure, setFailure] = useState<string | null>(null)
  /** SPEC 7.26: uang jaminan received with this rent payment, recorded as its own deposit payment on save */
  const [depositAdd, setDepositAdd] = useState(0)
  /** SPEC 7.36: the proof photo of that deposit */
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoMissing, setPhotoMissing] = useState(false)

  const invoice = useMemo(() => (payment.invoice_id ? invoices.find((i) => i.id === payment.invoice_id) ?? null : null), [payment, invoices])
  const invoiceById = useMemo(() => new Map(invoice ? [[invoice.id, invoice]] : []), [invoice])

  const locks = paymentEditLocks(payment)
  const patch: PaymentEditPatch = { amount, paid_at: paidAt, method, notes: notes.trim() || null }
  const today = todayISO()
  const ctx = { invoice, payments, lease, expenses, ...(actions.isAdmin ? {} : { staffToday: today }) }
  // the deposit added below is a new payment with this date: not ahead, even when this payment already is
  const error = validatePaymentEdit(payment, patch, ctx) ?? (depositAdd > 0 && !actions.isAdmin && paidAt > today ? PAYMENT_DATE_FUTURE_MESSAGE : null)
  const unchanged = isSamePayment(payment, patch)
  // what the invoice still owes without this payment: the most this payment may be
  const room = invoice ? outstandingFor(invoice, payments.filter((p) => p.id !== payment.id)) : null
  const methodOptions = locks.method
    ? [{ value: payment.method, label: PAYMENT_METHOD_LABEL[payment.method] }]
    : PAYMENT_METHODS.filter((m) => m !== 'deposit' && (m !== 'other' || actions.isAdmin || payment.method === 'other')).map((m) => ({ value: m, label: PAYMENT_METHOD_LABEL[m] }))

  // a deposit may be added from a rent payment of a running lease that was paid in money (not from the deposit itself);
  // never from a biaya tambahan payment (SPEC 7.31): that money is not rent the deposit came with. Not for a "Hanya input"
  // member (SPEC 7.38): money received today would get the date of the old rent, and the agreed deposit would change unsaid;
  // "Terima uang jaminan" records it
  const canAddDeposit = !simple && payment.kind === 'rent' && !(invoice && isChargeInvoice(invoice)) && !locks.method && lease.status === 'active'
  const balance = depositBalance(lease, payments, expenses)
  const addDeposit = canAddDeposit && depositAdd > 0
  const confirm = useStayConfirm(actions.isAdmin || error ? [] : paymentEditQuestions(payment, patch, simple ? { lease, received: balance.received } : undefined))

  const submit = async (confirmed = false) => {
    if (error || (unchanged && !addDeposit)) return setConfirming(false)
    if (!confirm.ok) {
      setConfirming(false)
      setTried(true)
      confirm.focus()
      return
    }
    if (addDeposit && actions.proofRequired && !photo) {
      setConfirming(false)
      setPhotoMissing(true)
      return
    }
    if (simple && !confirmed) return setConfirming(true)
    if (!lock.take()) return
    setSaving(true)
    setFailure(null)
    try {
      if (!unchanged) {
        await actions.updatePayment(payment, patch, ctx)
        // saved: when the deposit below fails, a second try has only the deposit left
        setPayment({ ...payment, ...patch })
      }
      if (addDeposit) {
        const agreedAfter = balance.received + depositAdd
        if (photo) await actions.withProof('Uang jaminan', photo, (proof) => actions.recordDeposit(lease, depositAdd, method, paidAt, 'Uang jaminan', agreedAfter, proof))
        else await actions.recordDeposit(lease, depositAdd, method, paidAt, 'Uang jaminan', agreedAfter)
      }
      const done = (addDeposit ? `Deposit ${formatRupiah(depositAdd)} dicatat${unchanged ? '' : '; pembayaran diperbarui'}.` : 'Pembayaran diperbarui.')
      if (simple) showSaved(`${done} Sekarang tercatat ${formatRupiah(amount)}, ${METHOD_WORDS[method]}.`)
      else toast.success(done)
      ;(onSaved ?? onClose)()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal memperbarui pembayaran.'
      if (message === LEASE_DATA_CHANGED_MESSAGE) {
        // these fields hold the old figures: back to the page, which shows the new ones
        toast.error(message, { durationMs: 12_000 })
        onClose()
        return
      }
      // SPEC 7.38.2: a write was sent and its answer got lost: never "belum tersimpan"
      const unsure = isMaybeSaved(err)
      toast.error(unsure ? UNSURE_SAVE_MESSAGE : message)
      setFailure(unsure ? UNSURE_SAVE_MESSAGE : keepUnsure(failure, saveFailureText(message), err))
      setConfirming(false)
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  if (confirming) {
    return (
      <Modal
        open
        onClose={() => (saving ? undefined : setConfirming(false))}
        title="Sudah benar?"
        size="sm"
        footer={<ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void submit(true)} saving={saving} />}
      >
        <ConfirmBody
          sentence={editSentence({
            action: 'Ubah pembayaran',
            room: roomName,
            tenant: tenantName,
            amount,
            previous: payment.amount,
            method: { from: payment.method, to: method },
            date: { from: payment.paid_at, to: paidAt },
            // a lowered payment makes a debt, a raised one settles the bill: said before it is saved
            extra: room === null || amount === payment.amount ? undefined : room > amount ? `Sisa tagihan sesudahnya ${formatRupiah(room - amount)}.` : 'Tagihan menjadi lunas.',
          })}
        />
      </Modal>
    )
  }

  // SPEC 7.38: her sheet names the room and the person, and what keeps "Simpan" off stands beside it
  const title = simple ? ['Ubah pembayaran', roomName && `Kamar ${roomName}`, tenantName].filter(Boolean).join(' · ') : 'Ubah pembayaran'

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      alert={simple ? (error ?? failure ?? undefined) : undefined}
      size="sm"
      footer={
        <>
          <CancelButton onClick={onClose}>
            Batal
          </CancelButton>
          <Button onClick={() => void submit()} loading={saving} disabled={Boolean(error) || (unchanged && !addDeposit)}>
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
        <Input label="Tanggal bayar" type="date" value={paidAt} max={actions.isAdmin ? undefined : today} onChange={(e) => setPaidAt(e.target.value)} required />
        <DateShortcuts value={paidAt} onPick={setPaidAt} />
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
        <StayConfirm state={confirm} showError={tried} />
        {error && !simple && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <p className="text-xs text-slate-500">
          {simple
            ? 'Salah penyewa atau salah tagihan? Jangan diubah di sini: beri tahu pemilik.'
            : actions.isAdmin
            ? 'Salah tagihan? Hapus pembayaran ini lalu catat ulang lewat Bayar pada tagihan yang benar.'
            : 'Salah tagihan? Minta pemilik/admin menghapus pembayaran ini, lalu catat ulang lewat Bayar pada tagihan yang benar.'}
        </p>
        {/* the change history is read by owners/admins only */}
        {actions.isAdmin && <RecordHistory table="payments" rowId={payment.id} />}
      </div>
    </Modal>
  )
}
