import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react'
import { CancelButton, Button, ConfirmBody, ConfirmFooter, CountInput, Input, Modal, MoneyInput, Select, Textarea, useSimpleUi, useToast } from '../../components/ui'
import { METHOD_WORDS, dayWords, editSentence, moneySentence, moneyWords } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import type { Expense, Invoice, Lease, LeaseAddon, Payment, PaymentMethod, PeriodType, Room } from '../../types/db'
import { PAYMENT_METHOD_LABEL, PERIOD_TYPE_LABEL, PERIOD_UNIT_LABEL } from '../../types/db'
import { buildInvoiceDraft, chargeNote, chargeNoteRest, depositBalance, isChargeInvoice, nextPeriodBounds, outstandingFor, paidAmountFor, type ExtraBreakdown, type InvoiceDraft } from '../../domain/billing'
import { newId } from '../../lib/ids'
import { checkoutISO, formatCheckout, formatDate, formatRupiah, formatStay, lastNightISO, todayISO } from '../../lib/format'
import { runAsOfflineAction } from '../../lib/offline/actionGroup'
import { plannedCheckoutOf } from '../../domain/occupancy'
import {
  cashMethodOptions,
  checkoutInputError,
  composeInvoiceNotes,
  coverUntilCheckout,
  coverUntilCheckoutHint,
  defaultMakePermanent,
  extensionChangesTerms,
  extensionPriceFor,
  invoicesToPinType,
  nextPeriodCheckout,
  openInvoicesSorted,
  permanentSwitchAddonsAmount,
  previewFollowingPeriod,
  proRataSuggestion,
  rescaledAddonDefaults,
  roomPriceFor,
  splitInvoiceNotes,
  sumExtraBreakdown,
} from './leaseUtils'
import { PeriodTypePicker, PriceField, Row } from './components'
import { INVOICE_ZERO_MESSAGE, InvoiceIssuedError, type LeaseActions } from './useLeaseActions'
import { ProofPhotoField } from '../proof/ProofPhotoField'
import { PROOF_REQUIRED_MESSAGE, type Proof } from '../proof/proofUpload'
import { saveFailureText } from '../../lib/networkError'
import { CHARGE_DESCRIPTION_MAX } from './charges'
import { RecordHistory } from '../settings/audit/RecordHistory'
import { usePriceConfirm } from './usePriceConfirm'
import { PriceConfirm } from './PriceConfirm'
import { StayConfirm } from './StayConfirm'
import { useStayConfirm } from './useStayConfirm'
import { NEW_PAYMENT_DATE_TOO_OLD_MESSAGE, newPaymentDateTooOld } from '../../lib/repo/types'
import { depositClearedMessage, depositWarning, entryDateWarning, shiftWarning, stayWarnings } from '../../domain/stayCheck'

interface ExtraFieldsProps {
  parts: ExtraBreakdown
  onChange: (parts: ExtraBreakdown) => void
  discount: number
  onDiscount: (v: number) => void
  text: string
  onText: (v: string) => void
}

/** Listrik / Denda / Lainnya inputs that sum into extra_amount (notes convention, SPEC billing.parseExtraBreakdown). */
function ExtraFields({ parts, onChange, discount, onDiscount, text, onText }: ExtraFieldsProps) {
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <MoneyInput label="Listrik / token" value={parts.listrik ?? 0} onChange={(v) => onChange({ ...parts, listrik: v })} />
        <MoneyInput label="Denda" value={parts.denda ?? 0} onChange={(v) => onChange({ ...parts, denda: v })} />
        <MoneyInput label="Lainnya" value={parts.lainnya ?? 0} onChange={(v) => onChange({ ...parts, lainnya: v })} />
      </div>
      <MoneyInput label="Diskon" value={discount} onChange={onDiscount} />
      <Textarea label="Catatan" value={text} onChange={(e) => onText(e.target.value)} rows={2} placeholder="opsional" />
    </>
  )
}

function DraftSummary({ draft, hasAddons, custom }: { draft: InvoiceDraft; hasAddons: boolean; custom: boolean }) {
  const unit = PERIOD_UNIT_LABEL[draft.period_type]
  return (
    <div className="space-y-1 rounded-lg bg-slate-50 p-3" data-testid="invoice-draft">
      <Row label="Nomor" value={<span className="font-mono text-xs">{draft.invoice_number}</span>} />
      <Row label="Periode" value={formatStay(draft.period_start, draft.period_end)} />
      <Row label="Jatuh tempo" value={formatDate(draft.due_date)} />
      <Row
        label={custom ? 'Sewa periode khusus' : `Sewa ${draft.quantity} ${unit}`}
        value={
          <span>
            {formatRupiah(draft.base_amount)}
            {!custom && draft.quantity > 1 && <span className="block text-xs text-slate-500">{`${draft.quantity} × ${formatRupiah(draft.price_per_period)}`}</span>}
          </span>
        }
      />
      {(hasAddons || draft.addons_amount > 0) && <Row label="Add-on" value={formatRupiah(draft.addons_amount)} />}
      {draft.extra_amount > 0 && <Row label="Tambahan" value={formatRupiah(draft.extra_amount)} />}
      {draft.discount_amount > 0 && <Row label="Diskon" value={`- ${formatRupiah(draft.discount_amount)}`} />}
      <div className="border-t border-slate-200 pt-1">
        <Row label="Total tagihan" value={formatRupiah(draft.total_amount)} strong />
      </div>
      <Row label="Check-out menjadi" value={formatCheckout(draft.new_lease_end_date)} />
      {draft.warnings.map((w) => (
        <p key={w} className="flex items-start gap-1.5 pt-1 text-xs text-amber-700" data-testid="draft-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {w}
        </p>
      ))}
    </div>
  )
}

export interface NextInvoiceModalProps {
  open: boolean
  onClose: () => void
  lease: Lease
  /** the lease's room (standard rates per period type for the price hint / prefill) */
  room?: Room
  addons: LeaseAddon[]
  /** invoices of this lease */
  leaseInvoices: Invoice[]
  /** every invoice of the org (numbering) */
  orgInvoices: Invoice[]
  /** the org's payments and expenses: how much deposit this lease already received (SPEC 7.12) */
  payments?: Payment[]
  expenses?: Expense[]
  actions: LeaseActions
  onCreated?: (invoice: Invoice) => void
  /**
   * SPEC 7.13 "Bayar & perpanjang": the tenant hands over the rent for the next period. The sheet asks how it was paid
   * ("Sudah dibayar lunas", ticked) and records the payment on the fresh invoice in the same save.
   */
  payNow?: boolean
  /** for the sentence a "Hanya input" member reads before saving (SPEC 7.38) */
  tenantName?: string
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'kesalahan tak dikenal')

/**
 * "Buat tagihan berikutnya": quantity-driven (SPEC 2b.10) with a pro-rata 'Periode khusus' override, a
 * 'Jenis periode' switch (SPEC 5.2: a daily guest extends monthly) and a negotiable price for this invoice
 * (SPEC 5.4). Switching the type prefills the room's standard rate for that type; 'Jadikan jenis/harga tetap
 * sewa ini' copies type and price to the lease (default on when the type changed). The custom pro-rata price
 * follows the chosen end date until the user edits it. Every end date typed here is a CHECK-OUT day: the period
 * ends the night before (lastNightISO), and computed ends are shown as check-out days (SPEC 7.3). Switching into a
 * weekly or monthly period asks for the uang jaminan a daily stay usually went without (SPEC 7.12). With `payNow` it is
 * "Bayar & perpanjang" (SPEC 7.13): the same sheet, plus the rent payment. A price far from the room's rate asks for a
 * confirmation tap (SPEC 7.14).
 */
export function NextInvoiceModal({ open, onClose, lease, room, addons, leaseInvoices, orgInvoices, payments = [], expenses = [], actions, onCreated, payNow = false, tenantName }: NextInvoiceModalProps) {
  const toast = useToast()
  const { simple, showSaved } = useSimpleUi()
  /** SPEC 7.38: the next bill in one sentence, for "Ubah" or "Simpan" */
  const [confirming, setConfirming] = useState(false)
  /** SPEC 7.38: the last save's failure, kept beside the button */
  const [failure, setFailure] = useState<string | null>(null)
  const lock = useSaveLock()
  /** the bill of this opened sheet: a second try after a lost answer finds it instead of billing again */
  const invoiceId = useRef('')
  const [periodType, setPeriodType] = useState<PeriodType>(lease.period_type)
  const [price, setPrice] = useState(lease.price_per_period)
  const [permanentOverride, setPermanentOverride] = useState<boolean | null>(null)
  const [addonOverrides, setAddonOverrides] = useState<Record<string, number>>({})
  const [quantity, setQuantity] = useState(1)
  /** 'atau sampai tanggal check-out': the day the tenant leaves, as typed (SPEC 7.3) */
  const [untilDate, setUntilDate] = useState('')
  const [custom, setCustom] = useState(false)
  /** 'Periode khusus' end as typed: a CHECK-OUT day; the period ends the night before (customLastNight) */
  const [customEnd, setCustomEnd] = useState('')
  const [baseAmount, setBaseAmount] = useState(0)
  const [baseTouched, setBaseTouched] = useState(false)
  const [showExtras, setShowExtras] = useState(false)
  const [parts, setParts] = useState<ExtraBreakdown>({})
  const [discount, setDiscount] = useState(0)
  const [text, setText] = useState('')
  /** SPEC 7.12: the agreed deposit after a switch into weekly/monthly, and whether what is still owed is paid now */
  const [depositAmount, setDepositAmount] = useState(lease.deposit_amount)
  /** "sudah diterima": ticked by default only once the deposit was typed here, never for an old unpaid one (null = default) */
  const [depositNowChoice, setDepositNowChoice] = useState<boolean | null>(null)
  const [depositTyped, setDepositTyped] = useState(false)
  const [depositMethod, setDepositMethod] = useState<PaymentMethod>('cash')
  /** SPEC 7.13 (payNow): paid in full now, how and on which day */
  const [paidFull, setPaidFull] = useState(true)
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash')
  const [paidAt, setPaidAt] = useState(todayISO())
  /** SPEC 7.36: one photo for the rent and the deposit handed over here */
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoMissing, setPhotoMissing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [touched, setTouched] = useState(false)

  const nextBounds = useMemo(() => {
    try {
      return nextPeriodBounds(lease, leaseInvoices, 1, periodType)
    } catch {
      return null
    }
  }, [lease, leaseInvoices, periodType])

  useEffect(() => {
    if (!open) return
    setPeriodType(lease.period_type)
    setPrice(lease.price_per_period)
    setPermanentOverride(null)
    setAddonOverrides({})
    setQuantity(1)
    setUntilDate('')
    setCustom(false)
    // prefilled with the check-out day of one full next period
    setCustomEnd(nextPeriodCheckout(lease, leaseInvoices))
    setBaseAmount(lease.price_per_period)
    setBaseTouched(false)
    setShowExtras(false)
    setParts({})
    setDiscount(0)
    setText('')
    setDepositAmount(lease.deposit_amount)
    setDepositNowChoice(null)
    setDepositTyped(false)
    setDepositMethod('cash')
    setPaidFull(true)
    setPayMethod('cash')
    setPaidAt(todayISO())
    setPhoto(null)
    setPhotoMissing(false)
    priceCheck.reset()
    setTouched(false)
    setConfirming(false)
    setFailure(null)
    invoiceId.current = newId()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const changeType = (t: PeriodType) => {
    if (t === periodType) return
    setPeriodType(t)
    setPrice(extensionPriceFor(lease, room, t))
    setAddonOverrides({})
    setUntilDate('')
    setQuantity(1)
    setBaseTouched(false)
    const out = nextPeriodCheckout(lease, leaseInvoices, t)
    if (out) setCustomEnd(out) // else keep the previous end
  }

  const unit = PERIOD_UNIT_LABEL[periodType]
  const standard = roomPriceFor(room, periodType)
  // SPEC 7.14: a price far from the room's rate (Rp 1, a zero too few or too many) waits for "Harga ini memang benar"
  const priceCheck = usePriceConfirm(price, standard, unit)
  const typeChanged = periodType !== lease.period_type
  const changesTerms = extensionChangesTerms(lease, periodType, price)
  // Staff may bill a one-off extension but never change the lease's type or price (SPEC 6.2). Old invoices with
  // period_type null get pinned on a permanent type switch, which needs invoice updates (Supabase RLS).
  const staffBlocked = !actions.canEditLeaseTerms
  const permanentBlocked = staffBlocked || (typeChanged && !actions.canWriteInvoiceStatus && invoicesToPinType(lease, leaseInvoices, periodType).length > 0)
  const permanent = !permanentBlocked && (permanentOverride ?? defaultMakePermanent(lease, periodType))
  const makePermanent = changesTerms && permanent

  // SPEC 7.12: a daily stay often has no deposit; extending it as weekly or monthly asks for one (a lease term: owner/admin)
  const askDeposit = typeChanged && periodType !== 'daily'
  const setsDeposit = askDeposit && actions.canEditLeaseTerms
  const depositReceived = useMemo(() => depositBalance(lease, payments, expenses).received, [lease, payments, expenses])
  const depositDue = setsDeposit ? Math.max(0, depositAmount - depositReceived) : 0
  const depositError = setsDeposit && depositAmount < 0 ? 'Tidak boleh negatif.' : undefined
  const depositNow = depositNowChoice ?? depositTyped
  // part of the deposit came in earlier: what is (or is not yet) received now is the rest
  const rest = depositReceived > 0 ? 'sisa ' : ''

  // A permanent type switch converts the per-period add-ons to the new unit (editable), so later invoices stay consistent.
  const perPeriodAddons = useMemo(() => addons.filter((a) => a.billing === 'per_period'), [addons])
  const rescaleAddons = makePermanent && typeChanged && perPeriodAddons.length > 0
  const addonAmounts = useMemo<Record<string, number>>(() => {
    if (!rescaleAddons || !nextBounds) return {}
    return { ...rescaledAddonDefaults(addons, lease.period_type, periodType, nextBounds.period_start), ...addonOverrides }
  }, [rescaleAddons, nextBounds, addons, lease.period_type, periodType, addonOverrides])
  const addonsAmount = rescaleAddons ? permanentSwitchAddonsAmount(addons, addonAmounts, custom ? 1 : quantity, leaseInvoices) : undefined

  // The typed check-out day -> the last night the custom period bills (SPEC 7.3); null while the field is empty.
  const customLastNight = customEnd ? lastNightISO(customEnd) : null
  const customError = custom ? (customEnd ? checkoutInputError(customEnd, nextBounds?.period_start) : 'Isi tanggal check-out.') : null
  // Pro-rata suggestion for the custom period against the full next period (SPEC 2b.10 'tambah 2 minggu saja').
  const proRata = useMemo(
    () => (custom && nextBounds && customLastNight ? proRataSuggestion(price, nextBounds.period_start, nextBounds.period_end, customLastNight) : null),
    [custom, nextBounds, price, customLastNight],
  )
  // Follow the suggestion while the user has not typed a price of their own.
  useEffect(() => {
    if (custom && !baseTouched && proRata) setBaseAmount(proRata.amount)
  }, [custom, baseTouched, proRata])

  // SPEC 2b.10 + 7.3: when the user picks a check-out day, derive the quantity on the billing grid (up to the night
  // before, coverUntilCheckout) and show the computed check-out day.
  const untilError = custom ? null : checkoutInputError(untilDate, nextBounds?.period_start)
  const coverInfo = useMemo(
    () => (custom ? null : coverUntilCheckout(lease, leaseInvoices, periodType, untilDate)),
    [custom, untilDate, lease, leaseInvoices, periodType],
  )

  useEffect(() => {
    if (coverInfo) setQuantity(coverInfo.n)
  }, [coverInfo])

  // Periode khusus bills its own amount, but a switch made permanent still writes this price to the lease
  const priceError = price <= 0 && (!custom || makePermanent) ? `Isi harga per ${unit}.` : undefined
  const extraAmount = sumExtraBreakdown(parts)
  const preview = useMemo<{ draft: InvoiceDraft | null; error: string | null }>(() => {
    try {
      const draft = buildInvoiceDraft({
        lease,
        addons,
        quantity,
        periodType,
        // Always pass the agreed price: on a type change the domain would otherwise bill the old unit's price.
        pricePerPeriod: price,
        periodEnd: custom && customLastNight ? customLastNight : undefined,
        baseAmount: custom ? baseAmount : undefined,
        addonsAmount,
        extraAmount,
        discountAmount: discount,
        existingInvoices: leaseInvoices,
        orgInvoices,
      })
      return { draft, error: null }
    } catch (err) {
      return { draft: null, error: err instanceof Error ? err.message : 'Tidak dapat menghitung tagihan.' }
    }
  }, [lease, addons, quantity, periodType, price, custom, customLastNight, baseAmount, addonsAmount, extraAmount, discount, leaseInvoices, orgInvoices])

  const following = useMemo(
    () => (preview.draft ? previewFollowingPeriod(lease, leaseInvoices, preview.draft, makePermanent) : null),
    [preview.draft, lease, leaseInvoices, makePermanent],
  )

  // SPEC 7.8: the tenant said he leaves on or before the start of the period billed here. Only a warning: he may have
  // changed his mind (the plan is changed or cancelled on the lease page), and nothing about the billing changes.
  const planned = plannedCheckoutOf(lease)
  const billedFrom = preview.draft?.period_start ?? nextBounds?.period_start ?? null
  const leavingBefore = planned !== null && billedFrom !== null && planned <= billedFrom

  const dateError = customError ?? untilError
  // SPEC 7.38: a next period for nothing is the owner's to give (issueInvoice refuses it too)
  const customPriceError = simple && custom && baseAmount <= 0 ? 'Isi harga periode khusus.' : undefined
  // SPEC 7.13: money handed over here pays the NEXT period; an older bill still open is named so it is not mistaken for it
  const openBefore = useMemo(() => (payNow ? openInvoicesSorted(lease.id, leaseInvoices, payments) : []), [payNow, lease.id, leaseInvoices, payments])
  // SPEC 7.13: the rent handed over now, recorded on the fresh invoice (a part payment: untick, then Catat pembayaran)
  const paying = payNow && paidFull
  const today = todayISO()
  const payError = paying ? (!paidAt ? 'Isi tanggal bayar.' : paidAt > today ? 'Tanggal bayar tidak boleh sesudah hari ini.' : simple && newPaymentDateTooOld(paidAt, today) ? NEW_PAYMENT_DATE_TOO_OLD_MESSAGE : undefined) : undefined
  const cashMethods = cashMethodOptions(simple)
  /** money is received with this invoice: a payment row is written */
  const collects = paying || (depositDue > 0 && depositNow)
  // SPEC 7.38: the questions of a check-in for the next period too, for a "Hanya input" member. A price agreed before is
  // not asked about at every extension; a typo-sized one is usePriceConfirm's.
  const questions = (): string[] => {
    const draft = preview.draft
    if (!simple || !draft) return []
    const newPrice = typeChanged || price !== lease.price_per_period
    const messages = stayWarnings({
      mode: 'correction',
      periodType,
      startDate: draft.period_start,
      endDate: draft.period_end,
      quantity: custom ? null : quantity,
      pricePerPeriod: price,
      total: null,
      standardRate: newPrice ? standard : null,
      today,
    }).map((w) => w.message)
    if (!custom && !standard && !typeChanged) messages.push(shiftWarning('price_shift', `Harga per ${unit}`, lease.price_per_period, price)?.message ?? '')
    if (custom && proRata && shiftWarning('price_shift', '', proRata.amount, baseAmount)) {
      messages.push(`Harga yang disarankan ${formatRupiah(proRata.amount)} untuk ${proRata.days} malam, Anda mengisi ${formatRupiah(baseAmount)}. Sudah benar?`)
    }
    if (setsDeposit && depositTyped) messages.push(depositClearedMessage(lease.deposit_amount, depositAmount) ?? depositWarning(depositAmount, price, periodType)?.message ?? '')
    if (paying && !payError) messages.push(entryDateWarning('bayar', paidAt, today) ?? '')
    return messages.filter(Boolean)
  }
  const stayCheck = useStayConfirm(questions())
  /** everything that holds a save back; also asked again by "Simpan" under the sentence (SPEC 7.38) */
  const ready = () => {
    setTouched(true)
    if (!preview.draft || priceError || customPriceError || dateError || depositError || payError) return false
    if (!priceCheck.ok) {
      setConfirming(false)
      priceCheck.focus()
      return false
    }
    if (!stayCheck.ok) {
      setConfirming(false)
      stayCheck.focus()
      return false
    }
    if (collects && actions.proofRequired && !photo) {
      setConfirming(false)
      setPhotoMissing(true)
      return false
    }
    return true
  }
  const submitSteps = async (proof?: Proof) => {
    if (!preview.draft) return
    setSaving(true)
    setFailure(null)
    try {
      // the photo goes before the invoice: when it cannot be uploaded, nothing is written
      if (proof) await proof.path()
      const invoice = await actions.issueInvoice({
        lease,
        addons,
        quantity,
        periodType,
        pricePerPeriod: price,
        makePermanent,
        periodEnd: custom && customLastNight ? customLastNight : undefined,
        baseAmount: custom ? baseAmount : undefined,
        addonsAmount,
        addonAmounts: rescaleAddons ? addonAmounts : undefined,
        extraAmount,
        discountAmount: discount,
        notes: composeInvoiceNotes(parts, text),
        depositAmount: setsDeposit ? depositAmount : undefined,
        existingInvoices: leaseInvoices,
        orgInvoices,
        invoiceId: invoiceId.current,
      })
      const terms = makePermanent ? ` Sewa kini ${PERIOD_TYPE_LABEL[periodType]} ${formatRupiah(price)} / ${unit}.` : ''
      // the invoice and the lease are saved: a step after them that fails is named, with where to finish it
      const failures: string[] = []
      let rentPaid = false
      if (paying && invoice.total_amount > 0) {
        try {
          // a brand-new invoice has no payments yet: the whole total is outstanding
          await actions.recordRentPayment({ invoice, lease, payments: [], amount: invoice.total_amount, method: payMethod, paidAt, notes: null, ...(proof ? { proof } : {}) })
          rentPaid = true
        } catch (err) {
          failures.push(`pembayaran sewanya gagal dicatat: ${errorText(err)} ${simple ? 'Tekan “Terima pembayaran” untuk mencatatnya.' : 'Catat lewat Catat pembayaran.'}`)
        }
      }
      let deposit = ''
      if (setsDeposit && depositAmount !== lease.deposit_amount) {
        deposit = ` Deposit ${formatRupiah(depositAmount)}${depositDue > 0 && !depositNow ? (depositReceived > 0 ? `, sisa ${formatRupiah(depositDue)} belum diterima` : ' belum diterima') : ''}.`
      }
      if (depositDue > 0 && depositNow) {
        try {
          // handed over with the rent (SPEC 7.13): the same day as the rent payment
          await actions.recordDeposit(lease, depositDue, depositMethod, paying ? paidAt : todayISO(), 'Uang jaminan', undefined, proof)
          deposit = ` Deposit ${formatRupiah(depositAmount)}, ${rest}diterima ${formatRupiah(depositDue)} (${PAYMENT_METHOD_LABEL[depositMethod]}).`
        } catch (err) {
          failures.push(`deposit yang diterima gagal dicatat: ${errorText(err)} ${simple ? 'Beri tahu pemilik.' : 'Catat lewat Lainnya → Catat deposit diterima.'}`)
        }
      }
      if (failures.length > 0) {
        toast.error(`Tagihan ${invoice.invoice_number} dibuat${rentPaid ? ' dan lunas' : ''}, tetapi ${failures[0]}${failures[1] ? ` Selain itu, ${failures[1]}` : ''}`)
        setConfirming(false)
        onCreated?.(invoice)
        onClose()
        return
      }
      const billed = rentPaid
        ? `lunas, ${formatRupiah(invoice.total_amount)} diterima (${PAYMENT_METHOD_LABEL[payMethod]}).`
        : 'dibuat.'
      const done = `Tagihan ${invoice.invoice_number} ${billed} Sewa diperpanjang, check-out ${formatCheckout(invoice.period_end)}.${terms}${deposit}`
      // SPEC 7.38: the "Tersimpan" screen instead of the share sheet; sending a bill is the owner's
      if (simple) showSaved(done)
      else {
        toast.success(done)
        onCreated?.(invoice)
      }
      onClose()
    } catch (err) {
      if (err instanceof InvoiceIssuedError) {
        // the invoice exists: say what is left and close, so a retry cannot bill (and pay) another period
        const left = paying ? ` Pembayaran sewanya belum dicatat: ${simple ? 'tekan “Terima pembayaran”.' : 'catat lewat Catat pembayaran.'}` : ''
        toast.error(`${err.message}${left} Jangan buat tagihan lagi${actions.isAdmin ? ': periksa data sewanya.' : '; minta pemilik memeriksa sewa ini.'}`, { durationMs: 12_000 })
        onClose()
        return
      }
      const message = err instanceof Error ? err.message : 'Gagal membuat tagihan.'
      toast.error(message)
      setFailure(saveFailureText(message))
      setConfirming(false)
    } finally {
      setSaving(false)
    }
  }

  // the invoice, its payment and the deposit are one tap: one offline action, so a discard takes them together
  const submit = async (confirmed = false) => {
    if (!ready()) return
    if (simple && !confirmed) return setConfirming(true)
    if (!lock.take()) return
    setFailure(null)
    try {
      await (collects && photo ? actions.withProof('Tagihan berikutnya', photo, submitSteps) : runAsOfflineAction('Tagihan berikutnya', () => submitSteps()))
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal membuat tagihan.'
      toast.error(message)
      setFailure(saveFailureText(message))
      setConfirming(false)
    } finally {
      lock.free()
    }
  }

  return (
    <Modal
      open={open}
      onClose={confirming ? () => (saving ? undefined : setConfirming(false)) : onClose}
      title={confirming ? 'Sudah benar?' : payNow ? 'Bayar & perpanjang' : 'Buat tagihan berikutnya'}
      alert={simple && !confirming ? (failure ?? undefined) : undefined}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void submit(true)} saving={saving} />
        ) : (
          <>
            <CancelButton onClick={onClose}>
              Batal
            </CancelButton>
            <Button onClick={() => void submit()} loading={saving} disabled={!preview.draft || Boolean(dateError)}>
              {paying ? 'Simpan & perpanjang' : 'Buat tagihan'}
            </Button>
          </>
        )
      }
    >
      {confirming && preview.draft ? (
        <ConfirmBody
          sentence={moneySentence({
            action: 'Tagihan berikutnya',
            room: room?.name,
            tenant: tenantName,
            amount: preview.draft.total_amount,
            method: paying ? payMethod : null,
            date: paying ? paidAt : today,
            extra: [
              `Sewa sampai ${dayWords(checkoutISO(preview.draft.period_end))}.`,
              // what stays after this bill: the price of every next one
              ...(makePermanent ? [`Harga sewa seterusnya menjadi ${formatRupiah(price)} per ${unit}.`] : []),
              ...(setsDeposit && depositAmount !== lease.deposit_amount
                ? [`Deposit disepakati berubah dari ${formatRupiah(lease.deposit_amount)} menjadi ${formatRupiah(depositAmount)}.`]
                : []),
              ...(depositDue > 0
                ? [depositNow ? `Deposit diterima ${moneyWords(depositDue)}, ${METHOD_WORDS[depositMethod]}.` : `Deposit ${moneyWords(depositDue)} belum diterima.`]
                : []),
            ].join(' '),
          })}
        />
      ) : (
      <div className="space-y-4">
        {openBefore.length > 0 && (
          <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="pay-now-open-invoices">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>
              <strong>
                Masih ada tagihan belum lunas: {openBefore.map((i) => `${i.invoice_number} (sisa ${formatRupiah(outstandingFor(i, payments))})`).join(', ')}.
              </strong>{' '}
              Pembayaran di sini untuk periode berikutnya. Untuk melunasi tagihan itu, tutup lembar ini dan pakai {simple ? 'Terima pembayaran' : 'Catat pembayaran'}.
            </span>
          </p>
        )}
        {leavingBefore && (
          <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="planned-checkout-warning">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>
              <strong>Penyewa berencana keluar {formatDate(planned)}.</strong> Tagihan ini untuk periode mulai {formatDate(billedFrom)}: pastikan ia memang
              memperpanjang. {simple ? 'Bila rencananya berubah, beri tahu pemilik.' : 'Bila rencananya berubah, ubah atau batalkan lewat Lainnya → Rencana keluar.'}
            </span>
          </p>
        )}
        {nextBounds && (
          <p className="text-sm text-slate-600">
            Periode berikutnya mulai <strong>{formatDate(nextBounds.period_start)}</strong>. Sewa saat ini {PERIOD_TYPE_LABEL[lease.period_type].toLowerCase()}{' '}
            {formatRupiah(lease.price_per_period)} / {PERIOD_UNIT_LABEL[lease.period_type]}.
          </p>
        )}
        <PeriodTypePicker value={periodType} onChange={changeType} />
        <PriceField
          label={`Harga per ${unit}`}
          value={price}
          onChange={setPrice}
          standard={standard}
          unit={unit}
          required
          error={touched ? priceError : undefined}
          extraHint={typeChanged ? `Diisi dari tarif kamar untuk sewa ${PERIOD_TYPE_LABEL[periodType].toLowerCase()}; boleh diubah sesuai kesepakatan.` : 'Boleh diubah khusus untuk tagihan ini.'}
        />
        <PriceConfirm state={priceCheck} showError={touched} />
        {changesTerms && (
          <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={permanent}
              disabled={permanentBlocked}
              onChange={(e) => setPermanentOverride(e.target.checked)}
              aria-label="Jadikan jenis/harga tetap sewa ini"
            />
            <span>
              <span className="block font-medium text-slate-900">Jadikan jenis/harga tetap sewa ini</span>
              <span className="block text-xs text-slate-500">
                {permanentBlocked
                  ? `${staffBlocked ? 'Hanya pemilik/admin yang dapat mengubah harga atau jenis sewa.' : 'Hanya pemilik/admin yang dapat mengganti jenis sewa secara tetap.'} Tagihan ini dibuat sekali saja.`
                  : permanent
                    ? `Sewa menjadi ${PERIOD_TYPE_LABEL[periodType]} ${formatRupiah(price)} / ${unit}; catatan otomatis ditambahkan.`
                    : `Hanya tagihan ini; sewa tetap ${PERIOD_TYPE_LABEL[lease.period_type]} ${formatRupiah(lease.price_per_period)} / ${PERIOD_UNIT_LABEL[lease.period_type]}.`}
              </span>
            </span>
          </label>
        )}
        {askDeposit && (
          <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3" data-testid="extension-deposit">
            {setsDeposit ? (
              <>
                <MoneyInput
                  label="Uang jaminan (deposit)"
                  value={depositAmount}
                  onChange={(v) => {
                    setDepositTyped(true)
                    setDepositAmount(v)
                  }}
                  error={depositError}
                  hint={`Disepakati untuk sewa ${PERIOD_TYPE_LABEL[periodType].toLowerCase()}; dikembalikan saat check-out.${depositReceived > 0 ? ` Sudah diterima ${formatRupiah(depositReceived)}.` : ''}`}
                />
                {depositAmount <= 0 && (
                  <p className="flex items-start gap-1.5 text-xs text-amber-800" data-testid="extension-deposit-missing">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                    Belum ada deposit. {lease.period_type === 'daily' ? 'Harian biasanya tanpa deposit, tetapi sewa' : 'Sewa'} {PERIOD_TYPE_LABEL[periodType].toLowerCase()} sebaiknya memakai deposit.
                  </p>
                )}
                {depositDue > 0 && (
                  <>
                    <label className="flex items-center gap-2 text-sm text-slate-700">
                      <input type="checkbox" checked={depositNow} onChange={(e) => setDepositNowChoice(e.target.checked)} />
                      {depositReceived > 0 ? 'Sisa deposit' : 'Deposit'} {formatRupiah(depositDue)} sudah diterima
                    </label>
                    {depositNow && <Select label="Metode deposit" value={depositMethod} onChange={(e) => setDepositMethod(e.target.value as PaymentMethod)} options={cashMethods} />}
                  </>
                )}
              </>
            ) : (
              <p className="text-xs text-slate-500">
                Deposit untuk sewa {PERIOD_TYPE_LABEL[periodType].toLowerCase()}: hanya pemilik/admin yang dapat mengisinya.
              </p>
            )}
          </div>
        )}
        {rescaleAddons && (
          <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3" data-testid="addon-rescale">
            <div>
              <p className="text-sm font-medium text-slate-900">Add-on per periode ikut menjadi per {unit}</p>
              <p className="text-xs text-slate-500">Dihitung dari tarif per {PERIOD_UNIT_LABEL[lease.period_type]}; sesuaikan bila perlu. Berlaku untuk tagihan ini dan berikutnya.</p>
            </div>
            {perPeriodAddons.map((a) => (
              <MoneyInput
                key={a.id}
                label={`${a.name} / ${unit}`}
                value={addonAmounts[a.id] ?? a.amount}
                onChange={(v) => setAddonOverrides((prev) => ({ ...prev, [a.id]: v }))}
                hint={`Sebelumnya ${formatRupiah(a.amount)} / ${PERIOD_UNIT_LABEL[lease.period_type]}`}
              />
            ))}
          </div>
        )}
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} />
          Periode khusus (pro-rata, mis. tambah 2 minggu saja)
        </label>
        {custom ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Sampai tanggal (check-out)"
              type="date"
              value={customEnd}
              min={checkoutISO(nextBounds?.period_start) ?? undefined}
              onChange={(e) => setCustomEnd(e.target.value)}
              required
              error={customError ?? undefined}
              hint="Hari penyewa keluar kamar."
            />
            <MoneyInput
              label="Harga periode khusus"
              value={baseAmount}
              onChange={(v) => {
                setBaseTouched(true)
                setBaseAmount(v)
              }}
              error={touched ? customPriceError : undefined}
              hint={
                proRata
                  ? `Saran pro-rata: ${formatRupiah(proRata.amount)} untuk ${proRata.days} malam (${formatRupiah(price)} / ${proRata.fullDays} malam).${
                      baseTouched && baseAmount !== proRata.amount ? ' Harga diubah manual.' : ''
                    }`
                  : 'Sesuaikan dengan kesepakatan (pro-rata).'
              }
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <CountInput
              label={`Jumlah periode (${unit})`}
              value={quantity}
              onChange={(n) => {
                setUntilDate('')
                setQuantity(n)
              }}
              required
            />
            <Input
              label="atau sampai tanggal check-out"
              type="date"
              value={untilDate}
              min={checkoutISO(nextBounds?.period_start) ?? undefined}
              onChange={(e) => setUntilDate(e.target.value)}
              error={untilError ?? undefined}
              hint={coverInfo ? coverUntilCheckoutHint(coverInfo, unit, untilDate) : 'Hari penyewa keluar; jumlah periode dihitung otomatis.'}
            />
          </div>
        )}
        {preview.draft ? <DraftSummary draft={preview.draft} hasAddons={addons.length > 0} custom={custom} /> : <p className="text-sm text-red-600">{preview.error}</p>}
        {following && (
          <p className="text-xs text-slate-500" data-testid="following-period">
            Tagihan berikutnya setelah ini: {formatStay(following.period_start, following.period_end)} ({PERIOD_TYPE_LABEL[following.period_type].toLowerCase()}
            {following.anchored && following.anchor ? `, mengikuti jadwal sejak ${formatDate(following.anchor)}` : ', dihitung dari akhir tagihan ini'}).
          </p>
        )}
        {payNow && (
          <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3" data-testid="pay-now">
            <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-slate-900">
              <input type="checkbox" className="h-5 w-5 shrink-0" checked={paidFull} onChange={(e) => setPaidFull(e.target.checked)} />
              Sudah dibayar lunas{preview.draft ? ` ${formatRupiah(preview.draft.total_amount)}` : ''}
            </label>
            {paidFull ? (
              <div className="grid grid-cols-2 gap-3">
                <Select label="Metode bayar" value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)} options={cashMethods} />
                <Input label="Tanggal bayar" type="date" value={paidAt} max={today} onChange={(e) => setPaidAt(e.target.value)} required error={touched ? payError : undefined} />
              </div>
            ) : (
              <p className="text-xs text-slate-600">Tagihan dibuat belum dibayar. Dibayar sebagian? Catat lewat {simple ? 'Terima pembayaran' : 'Catat pembayaran'} sesudah ini.</p>
            )}
          </div>
        )}
        <StayConfirm state={stayCheck} showError={touched} />
        {collects && <ProofPhotoField value={photo} onChange={setPhoto} required={actions.proofRequired} error={photoMissing ? PROOF_REQUIRED_MESSAGE : undefined} />}
        {/* SPEC 7.38: not for a "Hanya input" member: a discount is the owner's decision, and electricity or a fine is "Tambah biaya" */}
        {!simple && (
          <button
            type="button"
            onClick={() => setShowExtras((v) => !v)}
            aria-expanded={showExtras}
            className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <span>
              Tambahan & diskon
              {!showExtras && (extraAmount > 0 || discount > 0 || text.trim()) ? (
                <span className="ml-2 text-xs font-normal text-slate-500">
                  {extraAmount > 0 ? `+${formatRupiah(extraAmount)}` : ''}
                  {extraAmount > 0 && discount > 0 ? ' · ' : ''}
                  {discount > 0 ? `diskon ${formatRupiah(discount)}` : ''}
                </span>
              ) : null}
            </span>
            {showExtras ? <ChevronUp className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}
          </button>
        )}
        {!simple && showExtras && <ExtraFields parts={parts} onChange={setParts} discount={discount} onDiscount={setDiscount} text={text} onText={setText} />}
      </div>
      )}
    </Modal>
  )
}

export interface EditInvoiceModalProps {
  open: boolean
  onClose: () => void
  invoice: Invoice | null
  payments: Payment[]
  actions: LeaseActions
  /** for the sentence a "Hanya input" member reads before saving (SPEC 7.38) */
  roomName?: string
  tenantName?: string
}

/**
 * The frame of both edit dialogs: a total that moved far is asked about (who is no owner/admin), a "Hanya input" member
 * reads the change as one sentence first, and a double tap saves once (SPEC 7.38). What is typed lives in the caller.
 */
function EditInvoiceFrame({
  open,
  onClose,
  title,
  done,
  invoice,
  total,
  error,
  save,
  actions,
  roomName,
  tenantName,
  children,
}: Pick<EditInvoiceModalProps, 'open' | 'onClose' | 'actions' | 'roomName' | 'tenantName'> & {
  title: string
  /** said after the save */
  done: string
  invoice: Invoice
  total: number
  error: string | null
  save: () => Promise<unknown>
  children: ReactNode
}) {
  const toast = useToast()
  const { simple, showSaved } = useSimpleUi()
  const lock = useSaveLock()
  const [saving, setSaving] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [tried, setTried] = useState(false)
  const shift = actions.isAdmin ? null : shiftWarning('price_shift', 'Total tagihan', invoice.total_amount, total)
  const confirm = useStayConfirm(shift ? [shift.message] : [])

  const submit = async (confirmed = false) => {
    if (error) return setConfirming(false)
    if (!confirm.ok) {
      setConfirming(false)
      setTried(true)
      confirm.focus()
      return
    }
    if (simple && !confirmed) return setConfirming(true)
    if (!lock.take()) return
    setSaving(true)
    try {
      await save()
      if (simple) showSaved(`${done} Total tagihan ${invoice.invoice_number} sekarang ${formatRupiah(total)}.`)
      else toast.success(done)
      setConfirming(false)
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memperbarui tagihan.')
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
      title={confirming ? 'Sudah benar?' : title}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void submit(true)} saving={saving} />
        ) : (
          <>
            <CancelButton onClick={onClose}>
              Batal
            </CancelButton>
            <Button onClick={() => void submit()} loading={saving} disabled={Boolean(error)}>
              Simpan
            </Button>
          </>
        )
      }
    >
      {confirming ? (
        <ConfirmBody sentence={editSentence({ action: `Ubah tagihan ${invoice.invoice_number}`, room: roomName, tenant: tenantName, amount: total, previous: invoice.total_amount })} />
      ) : (
        <div className="space-y-4">
          {children}
          <StayConfirm state={confirm} showError={tried} />
          {error && <p className="text-sm text-red-600">{error}</p>}
          {/* the change history is read by owners/admins only */}
          {actions.isAdmin && <RecordHistory table="invoices" rowId={invoice.id} />}
        </div>
      )}
    </Modal>
  )
}

/**
 * Edit the rent amount (harga sewa of this invoice, SPEC 7.5), extra / discount / notes of an existing invoice; total
 * and status are recomputed (SPEC 2b.1). The invoice's change history is shown underneath.
 * A biaya tambahan (SPEC 7.31) edits Keterangan, Jumlah and Diskon instead: it has no rent and no Listrik/Denda split.
 */
export function EditInvoiceModal(props: EditInvoiceModalProps) {
  return props.invoice && isChargeInvoice(props.invoice) ? <EditChargeModal {...props} invoice={props.invoice} /> : <EditRentInvoiceModal {...props} />
}

/**
 * SPEC 7.31: Keterangan (the first line of notes, chargeNote), Jumlah (extra_amount) and Diskon of a charge; base stays 0,
 * the date stays, and lines the app added under the keterangan are kept.
 */
function EditChargeModal({ invoice, payments, ...frame }: EditInvoiceModalProps & { invoice: Invoice }) {
  const { open, actions } = frame
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState(0)
  const [discount, setDiscount] = useState(0)

  useEffect(() => {
    if (!open) return
    setDescription(chargeNote(invoice))
    setAmount(invoice.extra_amount)
    setDiscount(invoice.discount_amount)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, invoice.id])

  const total = amount - discount
  const paid = paidAmountFor(invoice.id, payments)
  const note = description.trim()
  const error = !note
    ? 'Keterangan wajib diisi.'
    : note.length > CHARGE_DESCRIPTION_MAX
      ? `Keterangan maksimal ${CHARGE_DESCRIPTION_MAX} huruf.`
      : amount <= 0
        ? 'Jumlah harus lebih dari 0.'
        : total <= 0
          ? 'Diskon harus lebih kecil dari jumlah; batalkan tagihannya bila tidak jadi ditagih.'
          : total < paid
            ? `Total tidak boleh lebih kecil dari yang sudah dibayar (${formatRupiah(paid)}).`
            : null

  // only the keterangan line is edited; closing notes the app wrote under it (Batalkan sewa, 2b.4) stay as they are
  const save = () => actions.updateInvoice(invoice, payments, { base_amount: 0, extra_amount: amount, discount_amount: discount, notes: [note, ...chargeNoteRest(invoice)].join('\n') })

  return (
    <EditInvoiceFrame {...frame} title={`Ubah biaya tambahan ${invoice.invoice_number}`} done="Biaya tambahan diperbarui." invoice={invoice} total={total} error={error} save={save}>
      <p className="text-sm text-slate-600">Tanggal {formatDate(invoice.period_start)}</p>
      <Input label="Keterangan" value={description} maxLength={CHARGE_DESCRIPTION_MAX} onChange={(e) => setDescription(e.target.value)} />
      <MoneyInput label="Jumlah" value={amount} onChange={setAmount} />
      <MoneyInput label="Diskon" value={discount} onChange={setDiscount} />
      <div className="space-y-1 rounded-lg bg-slate-50 p-3">
        <Row label="Total baru" value={formatRupiah(Math.max(0, total))} strong />
        <Row label="Sudah dibayar" value={formatRupiah(paid)} />
        <Row label="Sisa" value={formatRupiah(Math.max(0, total - paid))} />
      </div>
    </EditInvoiceFrame>
  )
}

function EditRentInvoiceModal({ invoice, payments, ...frame }: EditInvoiceModalProps) {
  const { open, actions } = frame
  const [base, setBase] = useState(0)
  const [parts, setParts] = useState<ExtraBreakdown>({})
  const [discount, setDiscount] = useState(0)
  const [text, setText] = useState('')

  useEffect(() => {
    if (!open || !invoice) return
    setBase(invoice.base_amount)
    const split = splitInvoiceNotes(invoice.notes)
    const known = sumExtraBreakdown(split.breakdown)
    const rest = invoice.extra_amount - known
    setParts(rest > 0 ? { ...split.breakdown, lainnya: (split.breakdown.lainnya ?? 0) + rest } : split.breakdown)
    setDiscount(invoice.discount_amount)
    setText(split.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, invoice?.id])

  if (!invoice) return null
  const extra = sumExtraBreakdown(parts)
  const total = base + invoice.addons_amount + extra - discount
  const paid = paidAmountFor(invoice.id, payments)
  const error =
    total < 0 ? 'Diskon melebihi jumlah tagihan.' : !actions.isAdmin && total === 0 && invoice.total_amount > 0 ? INVOICE_ZERO_MESSAGE : total < paid ? `Total tidak boleh lebih kecil dari yang sudah dibayar (${formatRupiah(paid)}).` : null

  const save = () => actions.updateInvoice(invoice, payments, { base_amount: base, extra_amount: extra, discount_amount: discount, notes: composeInvoiceNotes(parts, text) })

  return (
    <EditInvoiceFrame {...frame} title={`Ubah tagihan ${invoice.invoice_number}`} done="Tagihan diperbarui." invoice={invoice} total={total} error={error} save={save}>
      <p className="text-sm text-slate-600">
        Periode {formatStay(invoice.period_start, invoice.period_end)}
        {invoice.addons_amount > 0 ? ` · add-on ${formatRupiah(invoice.addons_amount)}` : ''}
      </p>
      <MoneyInput
        label="Harga sewa (tagihan ini)"
        value={base}
        onChange={setBase}
        hint={base !== invoice.base_amount ? `Sebelumnya ${formatRupiah(invoice.base_amount)}. Harga sewa untuk tagihan berikutnya tidak berubah.` : 'Ubah bila salah ketik; tagihan berikutnya tetap memakai harga sewa.'}
      />
      <ExtraFields parts={parts} onChange={setParts} discount={discount} onDiscount={setDiscount} text={text} onText={setText} />
      <div className="space-y-1 rounded-lg bg-slate-50 p-3">
        <Row label="Total baru" value={formatRupiah(Math.max(0, total))} strong />
        <Row label="Sudah dibayar" value={formatRupiah(paid)} />
        <Row label="Sisa" value={formatRupiah(Math.max(0, total - paid))} />
      </div>
    </EditInvoiceFrame>
  )
}
