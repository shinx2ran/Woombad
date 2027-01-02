import { useEffect, useMemo, useRef, useState } from 'react'
import { MessageCircle, Check } from 'lucide-react'
import { CancelButton, Button, ConfirmBody, ConfirmFooter, DateShortcuts, Input, Modal, MoneyInput, Select, Textarea, useSimpleUi, useToast } from '../../components/ui'
import { moneySentence } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import { readDraft, removeDraft, saveDraft } from '../../lib/formDraft'
import { paymentDraftKey, paymentDraftStale, type PaymentDraft } from '../quick/checkinRecovery'
import type { Expense, Invoice, Lease, PaymentMethod, Payment, Property, Room, Tenant } from '../../types/db'
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from '../../types/db'
import { chargeNote, depositBalance, isChargeInvoice, outstandingFor, validateRentPayment } from '../../domain/billing'
import { chargeLineLabel } from '../../domain/invoiceDocument'
import { receiptText } from '../../domain/messages'
import { formatCheckout, formatDate, formatRupiah, formatStay, todayISO, whatsappLink } from '../../lib/format'
import { cashMethodOptions, openInvoicesSorted } from './leaseUtils'
import { Row } from './components'
import { chargeTitle } from './charges'
import type { LeaseActions } from './useLeaseActions'
import { ProofPhotoField } from '../proof/ProofPhotoField'
import { PROOF_REQUIRED_MESSAGE, type Proof } from '../proof/proofUpload'
import { saveFailureText } from '../../lib/networkError'
import { StayConfirm } from './StayConfirm'
import { useEntryDateConfirm } from './useEntryDateConfirm'
import { useStayConfirm } from './useStayConfirm'
import { depositReceivedWarning, paymentLowWarning } from '../../domain/stayCheck'
import { NEW_PAYMENT_DATE_TOO_OLD_MESSAGE, PAYMENT_DATE_FUTURE_MESSAGE, newPaymentDateTooOld } from '../../lib/repo/types'

/** What an invoice is for in the picker: its stay, or a charge with its keterangan and day (SPEC 7.31). */
function invoiceWhat(invoice: Invoice): string {
  return isChargeInvoice(invoice) ? `${chargeTitle(invoice)} (${formatDate(invoice.period_start, 'd MMM')})` : formatStay(invoice.period_start, invoice.period_end)
}

/** 'sewa 19 Sep – 19 Okt', or the charge and its day: what the payment sentence says the money is for */
function billPeriod(invoice: Invoice): string {
  return isChargeInvoice(invoice) ? `biaya ${invoiceWhat(invoice)}` : `sewa ${formatStay(invoice.period_start, invoice.period_end)}`
}

export interface PaymentModalProps {
  open: boolean
  onClose: () => void
  lease: Lease
  /** invoices of this lease */
  invoices: Invoice[]
  /** all payments (superset is fine) */
  payments: Payment[]
  expenses: Expense[]
  property: Property | undefined
  room: Room | undefined
  tenant: Tenant | undefined
  actions: LeaseActions
  defaultInvoiceId?: string
  /** how the room is named to who records it (SPEC 7.38: with its kos); the receipt names the kos on its own */
  roomLabel?: string
}

interface Receipt {
  text: string
  remaining: number
}

const METHOD_OPTIONS = (held: number, amount: number, simple: boolean) =>
  // a "Hanya input" member is not offered 'Lainnya' (cashMethodOptions)
  PAYMENT_METHODS.filter((m) => !(simple && m === 'other')).map((m) => ({
    value: m,
    label: m === 'deposit' ? `${PAYMENT_METHOD_LABEL[m]} (dipegang ${formatRupiah(held)})` : PAYMENT_METHOD_LABEL[m],
    disabled: m === 'deposit' && (held <= 0 || held < amount),
  }))

/**
 * Money received is never dated ahead by who is no owner/admin, nor in a year typed wrong by a "Hanya input" member
 * (payments_proof_insert): it would leave today's count.
 */
function paymentDateError(actions: Pick<LeaseActions, 'isAdmin'>, simple: boolean, paidAt: string): string | undefined {
  if (!actions.isAdmin && paidAt > todayISO()) return PAYMENT_DATE_FUTURE_MESSAGE
  return simple && newPaymentDateTooOld(paidAt, todayISO()) ? NEW_PAYMENT_DATE_TOO_OLD_MESSAGE : undefined
}

/** said under an amount left empty or 0 (SPEC 7.38) */
const NO_AMOUNT_MESSAGE = 'Isi jumlah yang diterima.'

/** Record a rent payment against one invoice (SPEC 2b.6/2b.7), then offer a WhatsApp receipt. */
export function PaymentModal(props: PaymentModalProps) {
  const { open, onClose, lease, invoices, payments, expenses, property, room, tenant, actions, defaultInvoiceId, roomLabel = room?.name } = props
  const toast = useToast()
  const selectable = useMemo(
    () => invoices.filter((i) => i.status !== 'void').sort((a, b) => a.due_date.localeCompare(b.due_date)),
    [invoices],
  )
  const openInvoices = useMemo(() => openInvoicesSorted(lease.id, invoices, payments), [lease.id, invoices, payments])
  const deposit = useMemo(() => depositBalance(lease, payments, expenses), [lease, payments, expenses])

  const [invoiceId, setInvoiceId] = useState('')
  const [amount, setAmount] = useState(0)
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [paidAt, setPaidAt] = useState(todayISO())
  const [notes, setNotes] = useState('')
  const [settleWithDiscount, setSettleWithDiscount] = useState(false)
  const [excessAsOther, setExcessAsOther] = useState(false)
  const [photo, setPhoto] = useState<File | null>(null)
  /** a save was tried without the photo this member must add (SPEC 7.36) */
  const [photoMissing, setPhotoMissing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const { simple, showSaved } = useSimpleUi()
  /** SPEC 7.38: the payment in one sentence, for "Ubah" or "Simpan" */
  const [confirming, setConfirming] = useState(false)
  /** SPEC 7.38: the last save's failure, kept beside the button */
  const [failure, setFailure] = useState<string | null>(null)
  /** a save was tried with a date that waits for its tick */
  const [dateTried, setDateTried] = useState(false)
  const lock = useSaveLock()
  // SPEC 7.38: a "Hanya input" member's payment is kept on the phone while the sheet is open: the camera can close the app
  const draftKey = simple ? paymentDraftKey(lease.org_id, lease.id) : null
  /** the kept payment the sheet opened with, and the values it opened with */
  const [restored, setRestored] = useState<PaymentDraft | null>(null)
  const openedWith = useRef('')
  const before = useRef<string[]>([])
  const values = (v: Omit<PaymentDraft, 'before'>) => JSON.stringify([v.invoiceId, v.amount, v.method, v.paidAt, v.notes])

  const invoice = selectable.find((i) => i.id === invoiceId)
  const outstanding = invoice ? outstandingFor(invoice, payments) : 0
  // SPEC 7.38: one tick for a day far back and for an amount with a zero too few
  const dateError = paymentDateError(actions, simple, paidAt)
  const dateCheck = useEntryDateConfirm('bayar', dateError ? '' : paidAt, [paymentLowWarning(amount, outstanding)])

  /** the fields as a sheet opened fresh shows them: the requested invoice, else the oldest open one */
  const freshValues = () => {
    const initial = (defaultInvoiceId && selectable.find((i) => i.id === defaultInvoiceId)) || openInvoices[0] || selectable[0]
    return { invoiceId: initial?.id ?? '', amount: initial ? outstandingFor(initial, payments) : 0, method: 'cash' as PaymentMethod, paidAt: todayISO(), notes: '' }
  }
  const fill = (v: Omit<PaymentDraft, 'before'>) => {
    setInvoiceId(v.invoiceId)
    setAmount(v.amount)
    setMethod(v.method)
    setPaidAt(v.paidAt)
    setNotes(v.notes)
  }

  // Reset on open.
  useEffect(() => {
    if (!open) return
    const fresh = freshValues()
    const stored = draftKey ? readDraft<PaymentDraft>(draftKey) : null
    // not for another bill than the one asked for, and not once a payment was recorded since
    const kept =
      stored && !paymentDraftStale(stored, payments, lease.id) && selectable.some((i) => i.id === stored.invoiceId) && (!defaultInvoiceId || stored.invoiceId === defaultInvoiceId) ? stored : null
    before.current = payments.filter((p) => p.lease_id === lease.id).map((p) => p.id)
    openedWith.current = values(fresh)
    setRestored(kept)
    fill(kept ?? fresh)
    setSettleWithDiscount(false)
    setExcessAsOther(false)
    setPhoto(null)
    setPhotoMissing(false)
    setReceipt(null)
    setConfirming(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open || !draftKey || !invoiceId || receipt) return
    saveDraft(draftKey, { invoiceId, amount, method, paidAt, notes, before: before.current } satisfies PaymentDraft)
  }, [open, draftKey, invoiceId, amount, method, paidAt, notes, receipt])
  const forget = () => {
    if (draftKey) removeDraft(draftKey)
  }
  /** closed on purpose: a sheet nothing was changed in leaves no note behind */
  const close = () => {
    if (!restored && values({ invoiceId, amount, method, paidAt, notes }) === openedWith.current) forget()
    onClose()
  }

  const onPickInvoice = (id: string) => {
    setInvoiceId(id)
    const inv = selectable.find((i) => i.id === id)
    setAmount(inv ? outstandingFor(inv, payments) : 0)
    setSettleWithDiscount(false)
    setExcessAsOther(false)
  }

  const baseError = invoice ? validateRentPayment(invoice, payments, amount, { method, depositHeld: deposit.held }) : 'Pilih tagihan.'
  const isExcess = Boolean(invoice) && amount > outstanding && outstanding > 0
  // 'Anggap lunas' writes discount/total to the invoice: only who may correct invoices (SPEC section 3), and never a
  // "Hanya input" member: giving up money the owner is owed is not theirs to offer (SPEC 7.38)
  const isShort = Boolean(invoice) && amount > 0 && amount < outstanding && actions.canUpdateInvoices && !simple
  let error = baseError
  if (isExcess && simple) {
    // SPEC 7.38: an extra zero, not a gift: "pemasukan lain" would hide it as income nobody received
    error = `Lebih besar dari sisa tagihan ${formatRupiah(outstanding)}. Mungkin kelebihan angka nol. Kalau uangnya memang lebih, beri tahu pemilik.`
  } else if (isExcess && excessAsOther) {
    error = method === 'deposit' && amount > deposit.held ? `Jaminan yang dipegang hanya ${formatRupiah(deposit.held)}.` : null
  }

  const submit = async (confirmed = false) => {
    if (!invoice || error || dateError) return setConfirming(false)
    if (actions.proofRequired && !photo) {
      setConfirming(false)
      setPhotoMissing(true)
      return
    }
    if (!dateCheck.ok) {
      setConfirming(false)
      setDateTried(true)
      dateCheck.focus()
      return
    }
    if (simple && !confirmed) return setConfirming(true)
    if (!lock.take()) return
    setSaving(true)
    setFailure(null)
    try {
      const record = (proof?: Proof) =>
        actions.recordRentPayment({
          invoice,
          lease,
          payments,
          amount,
          method,
          paidAt,
          notes: notes.trim() || null,
          settleWithDiscount: isShort && settleWithDiscount,
          excessAsOther: isExcess && excessAsOther && !simple,
          ...(proof ? { proof } : {}),
        })
      const result = await (photo ? actions.withProof('Pembayaran sewa', photo, record) : record())
      forget()
      if (!simple) toast.success(result.remaining <= 0 ? 'Pembayaran dicatat (Lunas)' : 'Pembayaran dicatat (DP / Sebagian)')
      if (result.excessRecorded > 0) toast.toast(`Kelebihan ${formatRupiah(result.excessRecorded)} dicatat sebagai Pemasukan Lain.`)
      if (result.excessWarning) toast.error(result.excessWarning, { durationMs: 12_000 })
      const saved: Receipt = {
        remaining: result.remaining,
        text: receiptText({
          tenantName: tenant?.full_name ?? 'Penyewa',
          roomName: room?.name ?? '-',
          propertyName: property?.name ?? 'Kos',
          amount,
          paidAt,
          methodLabel: PAYMENT_METHOD_LABEL[method],
          invoiceNumber: invoice.invoice_number,
          // a charge (SPEC 7.31) is not rent for a period: the receipt names no period
          periodStart: isChargeInvoice(invoice) ? undefined : invoice.period_start,
          periodEnd: isChargeInvoice(invoice) ? undefined : invoice.period_end,
          forLabel: isChargeInvoice(invoice) ? chargeLineLabel(chargeNote(invoice)) : undefined,
          remaining: result.remaining,
        }),
      }
      if (!simple) return setReceipt(saved)
      // SPEC 7.38: one "Tersimpan" screen; the WhatsApp receipt stays on offer there
      const link = whatsappLink(tenant?.phone, saved.text)
      showSaved(
        <>
          <p>
            Pembayaran {formatRupiah(amount)} kamar {roomLabel ?? '-'} sudah tersimpan. {saved.remaining > 0 ? `Sisa tagihan ${formatRupiah(saved.remaining)}.` : 'Tagihan lunas.'}
          </p>
          {link && (
            <a href={link} target="_blank" rel="noreferrer" className="mt-4 flex min-h-14 items-center justify-center gap-2 rounded-lg border-2 border-emerald-800 px-4 font-semibold text-emerald-800">
              <MessageCircle className="h-6 w-6" aria-hidden /> Kirim kwitansi via WhatsApp
            </a>
          )}
        </>,
      )
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal mencatat pembayaran.'
      toast.error(message)
      setFailure(saveFailureText(message))
      setConfirming(false)
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  const waLink = receipt ? whatsappLink(tenant?.phone, receipt.text) : null

  return (
    <Modal
      open={open}
      onClose={confirming ? () => (saving ? undefined : setConfirming(false)) : close}
      onDiscard={forget}
      title={confirming ? 'Sudah benar?' : receipt ? 'Pembayaran tercatat' : 'Catat pembayaran'}
      alert={simple && !confirming ? (failure ?? undefined) : undefined}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void submit(true)} saving={saving} />
        ) : receipt ? (
          <Button onClick={onClose}>Selesai</Button>
        ) : (
          <>
            <CancelButton onClick={close}>
              Batal
            </CancelButton>
            <Button onClick={() => void submit()} loading={saving} disabled={Boolean(error || dateError) || !invoice}>
              Simpan pembayaran
            </Button>
          </>
        )
      }
    >
      {confirming ? (
        <ConfirmBody
          sentence={moneySentence({
            action: 'Terima pembayaran',
            room: roomLabel,
            tenant: tenant?.full_name,
            amount,
            method,
            date: paidAt,
            // SPEC 7.38: which month's bill the money is for, not only the room and the amount
            extra: (invoice ? `Untuk ${billPeriod(invoice)}. ` : '') + (
              isExcess && excessAsOther
                ? `Kelebihan ${formatRupiah(amount - outstanding)} dicatat sebagai pemasukan lain.`
                : amount >= outstanding
                  ? 'Tagihan menjadi lunas.'
                  : isShort && settleWithDiscount
                    ? `Selisih ${formatRupiah(outstanding - amount)} menjadi diskon; tagihan lunas.`
                    : `Sisa tagihan sesudahnya ${formatRupiah(outstanding - amount)}.`),
          })}
        />
      ) : receipt ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
            <Check className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">{formatRupiah(amount)} diterima via {PAYMENT_METHOD_LABEL[method]}.</p>
              <p>{receipt.remaining > 0 ? `Sisa tagihan ${formatRupiah(receipt.remaining)}.` : 'Tagihan lunas.'}</p>
            </div>
          </div>
          <pre className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs text-slate-700">{receipt.text}</pre>
          {waLink ? (
            <a href={waLink} target="_blank" rel="noreferrer" className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 text-sm font-medium text-white hover:bg-emerald-700">
              <MessageCircle className="h-4 w-4" /> Kirim kwitansi via WhatsApp
            </a>
          ) : (
            <p className="text-xs text-slate-500">Nomor HP penyewa belum ada, kwitansi tidak bisa dikirim via WhatsApp.</p>
          )}
        </div>
      ) : selectable.length === 0 ? (
        <p className="text-sm text-slate-600">Belum ada tagihan untuk sewa ini. Buat tagihan dahulu.</p>
      ) : (
        <div className="space-y-4">
          {restored && (
            <div className="space-y-3 rounded-lg bg-amber-50 px-3 py-2 text-amber-900" data-testid="payment-draft-restored">
              <p>Isian yang tadi belum disimpan dimunculkan lagi. Periksa dulu; foto harus diambil lagi.</p>
              {restored.paidAt !== todayISO() && <p className="font-semibold">Tanggal bayar tetap {formatDate(restored.paidAt, 'EEEE, d MMM')}. Periksa.</p>}
              <Button
                variant="outline"
                onClick={() => {
                  forget()
                  setRestored(null)
                  fill(freshValues())
                }}
              >
                Buang isian
              </Button>
            </div>
          )}
          <Select
            label="Tagihan"
            value={invoiceId}
            onChange={(e) => onPickInvoice(e.target.value)}
            options={selectable.map((i) => ({
              value: i.id,
              // SPEC 7.38: large type on a narrow phone cuts the end off: what is owed comes first, no bill number
              label: simple
                ? `sisa ${formatRupiah(outstandingFor(i, payments))} · ${isChargeInvoice(i) ? chargeTitle(i) : `${formatDate(i.period_start, 'd MMM')} – ${formatCheckout(i.period_end, 'd MMM')}`}`
                : `${i.invoice_number} · ${invoiceWhat(i)} · sisa ${formatRupiah(outstandingFor(i, payments))}`,
            }))}
          />
          {invoice && (
            <div className="rounded-lg bg-slate-50 p-3">
              {isChargeInvoice(invoice) && (
                <p className="mb-1 break-words text-sm font-medium text-slate-800" data-testid="payment-charge-title">
                  {chargeTitle(invoice)} · {formatDate(invoice.period_start)}
                </p>
              )}
              {simple && !isChargeInvoice(invoice) && <Row label="Untuk sewa" value={formatStay(invoice.period_start, invoice.period_end)} strong />}
              <Row label="Total tagihan" value={formatRupiah(invoice.total_amount)} />
              <Row label="Sudah dibayar" value={formatRupiah(invoice.total_amount - outstanding)} />
              <Row label="Sisa tagihan" value={formatRupiah(outstanding)} strong />
            </div>
          )}
          <MoneyInput
            label="Jumlah dibayar"
            value={amount}
            onChange={setAmount}
            required
            // SPEC 7.38: "Simpan" grey without a word is a dead button to a "Hanya input" member
            error={amount > 0 ? (error && (simple || !isExcess) ? error : undefined) : simple ? (outstanding > 0 ? NO_AMOUNT_MESSAGE : (error ?? undefined)) : undefined}
          />
          {isExcess && !simple && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <input type="checkbox" className="mt-0.5" checked={excessAsOther} onChange={(e) => setExcessAsOther(e.target.checked)} />
              <span>
                Jumlah melebihi sisa tagihan. <strong>Catat kelebihan {formatRupiah(amount - outstanding)} sebagai Pemasukan Lain</strong> (sisanya melunasi tagihan).
              </span>
            </label>
          )}
          {isShort && (
            <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm text-slate-700">
              <input type="checkbox" className="mt-0.5" checked={settleWithDiscount} onChange={(e) => setSettleWithDiscount(e.target.checked)} />
              <span>
                <strong>Anggap lunas</strong> (selisih {formatRupiah(outstanding - amount)} jadi diskon tagihan). Tanpa ini pembayaran dicatat sebagai DP / sebagian.
              </span>
            </label>
          )}
          <Select
            label="Metode"
            value={method}
            onChange={(e) => setMethod(e.target.value as PaymentMethod)}
            options={METHOD_OPTIONS(deposit.held, amount, simple)}
            hint={method === 'deposit' ? 'Memotong uang jaminan yang dipegang; dihitung sebagai pendapatan.' : undefined}
          />
          <Input label="Tanggal bayar" type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} required error={dateError} />
          <DateShortcuts value={paidAt} onPick={setPaidAt} />
          <StayConfirm state={dateCheck} showError={dateTried} />
          <Textarea label="Catatan" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="opsional" />
          <ProofPhotoField value={photo} onChange={setPhoto} required={actions.proofRequired} error={photoMissing ? PROOF_REQUIRED_MESSAGE : undefined} />
        </div>
      )}
    </Modal>
  )
}

export interface DepositModalProps {
  open: boolean
  onClose: () => void
  lease: Lease
  payments: Payment[]
  expenses: Expense[]
  actions: LeaseActions
  /** for the sentence a "Hanya input" member reads before saving (SPEC 7.38) */
  roomName?: string
  tenantName?: string
  /** opened from the check-out sheet, which comes back: no "Tersimpan" screen in between */
  partOfCheckout?: boolean
}

/** Record deposit money received (payment kind='deposit', invoice_id null). */
export function DepositModal({ open, onClose, lease, payments, expenses, actions, roomName, tenantName, partOfCheckout }: DepositModalProps) {
  const toast = useToast()
  const { simple, showSaved } = useSimpleUi()
  const [confirming, setConfirming] = useState(false)
  /** SPEC 7.38: the last save's failure, kept beside the button */
  const [failure, setFailure] = useState<string | null>(null)
  /** a save was tried with a date that waits for its tick */
  const [dateTried, setDateTried] = useState(false)
  const lock = useSaveLock()
  const balance = useMemo(() => depositBalance(lease, payments, expenses), [lease, payments, expenses])
  const [amount, setAmount] = useState(0)
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [paidAt, setPaidAt] = useState(todayISO())
  const dateError = paymentDateError(actions, simple, paidAt)
  const dateCheck = useEntryDateConfirm('bayar', dateError ? '' : paidAt)
  /** SPEC 7.38: an amount that looks like a slip of a zero waits for its tick */
  const amountWarning = simple
    ? depositReceivedWarning({ amount, agreed: balance.agreed, received: balance.received, pricePerPeriod: lease.price_per_period, periodType: lease.period_type })
    : null
  const amountCheck = useStayConfirm(amountWarning ? [amountWarning] : [])
  const [amountTried, setAmountTried] = useState(false)
  const [notes, setNotes] = useState('Uang jaminan')
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoMissing, setPhotoMissing] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    // nothing owed: no amount is suggested (a second deposit is typed on purpose)
    setAmount(balance.shortfall)
    setMethod('cash')
    setPaidAt(todayISO())
    setNotes('Uang jaminan')
    setPhoto(null)
    setPhotoMissing(false)
    setAmountTried(false)
    setConfirming(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const submit = async (confirmed = false) => {
    if (dateError) return setConfirming(false)
    if (!amountCheck.ok) {
      setConfirming(false)
      setAmountTried(true)
      amountCheck.focus()
      return
    }
    if (actions.proofRequired && !photo) {
      setConfirming(false)
      setPhotoMissing(true)
      return
    }
    if (!dateCheck.ok) {
      setConfirming(false)
      setDateTried(true)
      dateCheck.focus()
      return
    }
    if (simple && !confirmed) return setConfirming(true)
    if (!lock.take()) return
    setSaving(true)
    setFailure(null)
    try {
      const agreedAfter = balance.received + amount
      if (photo) await actions.withProof('Uang jaminan', photo, (proof) => actions.recordDeposit(lease, amount, method, paidAt, notes.trim() || null, agreedAfter, proof))
      else await actions.recordDeposit(lease, amount, method, paidAt, notes.trim() || null, agreedAfter)
      if (simple && !partOfCheckout) showSaved(`Uang jaminan ${formatRupiah(amount)}${roomName ? ` kamar ${roomName}` : ''} sudah tersimpan.`)
      else toast.success('Deposit dicatat.')
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal mencatat deposit.'
      toast.error(message)
      setFailure(saveFailureText(message))
      setConfirming(false)
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={confirming ? () => (saving ? undefined : setConfirming(false)) : onClose}
      title={confirming ? 'Sudah benar?' : 'Catat deposit diterima'}
      size="sm"
      alert={simple && !confirming ? (failure ?? undefined) : undefined}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void submit(true)} saving={saving} />
        ) : (
          <>
            <CancelButton onClick={onClose}>
              Batal
            </CancelButton>
            <Button onClick={() => void submit()} loading={saving} disabled={amount <= 0 || Boolean(dateError)}>
              {simple ? 'Simpan deposit' : 'Simpan'}
            </Button>
          </>
        )
      }
    >
      {confirming ? (
        <ConfirmBody
          sentence={moneySentence({
            action: 'Terima uang jaminan',
            room: roomName,
            tenant: tenantName,
            amount,
            method,
            date: paidAt,
            extra:
              balance.agreed > 0 && balance.received + amount !== balance.agreed
                ? `Deposit yang disepakati ${formatRupiah(balance.agreed)}${balance.received > 0 ? `, sebelumnya sudah diterima ${formatRupiah(balance.received)}` : ''}.`
                : undefined,
          })}
        />
      ) : (
      <div className="space-y-4">
        <div className="rounded-lg bg-slate-50 p-3">
          <Row label="Deposit disepakati" value={formatRupiah(balance.agreed)} />
          <Row label="Sudah diterima" value={formatRupiah(balance.received)} />
          <Row label="Belum diterima" value={formatRupiah(balance.shortfall)} strong />
        </div>
        <MoneyInput
          label="Jumlah diterima"
          value={amount}
          onChange={setAmount}
          required
          error={simple && amount <= 0 ? NO_AMOUNT_MESSAGE : undefined}
          hint={actions.canEditLeaseTerms && amount > 0 && balance.agreed === 0 ? `Deposit disepakati menjadi ${formatRupiah(balance.received + amount)}.` : undefined}
        />
        <StayConfirm state={amountCheck} showError={amountTried} />
        <Select
          label="Metode"
          value={method}
          onChange={(e) => setMethod(e.target.value as PaymentMethod)}
          options={cashMethodOptions(simple)}
        />
        <Input label="Tanggal" type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} required error={dateError} />
        <DateShortcuts value={paidAt} onPick={setPaidAt} />
        <StayConfirm state={dateCheck} showError={dateTried} />
        <Input label="Catatan" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <ProofPhotoField value={photo} onChange={setPhoto} required={actions.proofRequired} error={photoMissing ? PROOF_REQUIRED_MESSAGE : undefined} />
      </div>
      )}
    </Modal>
  )
}
