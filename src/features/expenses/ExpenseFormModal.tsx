import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { clsx } from 'clsx'
import { Camera, ScanLine, Trash2 } from 'lucide-react'
import { focusFirstInvalid, CancelButton, Button, ConfirmBody, ConfirmFooter, DateShortcuts, Field, Input, Modal, MoneyInput, Select, Textarea, useSimpleUi, useToast } from '../../components/ui'
import { expenseSentence } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import { useOrg } from '../../hooks/useOrg'
import { useInvalidate, useTable } from '../../hooks/useTable'
import { formatRupiah, todayISO } from '../../lib/format'
import type { ExpenseCategory } from '../../types/db'
import {
  EXPENSE_TEMPLATES,
  ORDERED_CATEGORIES,
  SHARED_VALUE,
  canEditExpenses,
  categoryOptionLabel,
  depositHeldForRefund,
  depositRefundGuard,
  depositRefundSummary,
  earlierRentRefunds,
  expenseDateLimit,
  isRefundCategory,
  leaseLabel,
  rentRefundError,
  rentRefundNote,
  saveErrorMessage,
  splitEvenly,
  validateExpenseForm,
  type ExpenseDraft,
  type ExpenseFormErrors,
} from './expenseUtils'
import { saveExpense } from './saveExpense'
import { shrinkReceiptImage } from './receiptImage'
import { saveFailureText } from '../../lib/networkError'
import { readDraft, removeDraft, saveDraft } from '../../lib/formDraft'
import { expenseDraftKey, expenseDraftSaved, type ExpenseKept } from '../quick/checkinRecovery'
import { StayConfirm } from '../leases/StayConfirm'
import { useEntryDateConfirm } from '../leases/useEntryDateConfirm'
import { useStayConfirm } from '../leases/useStayConfirm'
import { expenseAmountWarning } from '../../domain/stayCheck'

export type ExpenseFormMode = 'create' | 'edit' | 'duplicate'

export interface ExpenseFormModalProps {
  mode: ExpenseFormMode
  title: string
  /** prefilled values (for edit / duplicate) */
  initial: ExpenseDraft
  /** row id when mode = 'edit' */
  editingId?: string
  onClose: () => void
  /** SPEC 7.38: keep what a "Hanya input" member typed on the phone, for when it closes the app */
  keepDraft?: boolean
  /** Called after a successful save with the expense_date of the saved row(s) and what was saved, before onClose. */
  onSaved?: (expenseDate: string, saved: ExpenseDraft) => void
  /** "Scan nota" instead (SPEC 7.16): the page closes this form and opens the scan sheet */
  onScan?: () => void
  /** the amount was filled from a chat message (SPEC 7.36.3): it is saved only after a tick, asked again when it changes */
  confirmAmount?: boolean
}

/** why Save waits when the amount came from a chat message */
export const AMOUNT_UNTICKED_MESSAGE = 'Centang dulu bahwa jumlahnya sudah benar.'

// Same limit as the `receipts` bucket (supabase/schema.sql): a bigger photo would be refused by Storage.
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024

function initialPropertyValue(initial: ExpenseDraft, mode: ExpenseFormMode, selectedPropertyId: string): string {
  // Edit / duplicate keep the row's kos ("Bersama" when null); a brand-new row follows the global filter when
  // it is one kos and otherwise forces an explicit choice.
  if (mode !== 'create') return initial.property_id ?? SHARED_VALUE
  return selectedPropertyId !== 'all' ? selectedPropertyId : ''
}

/**
 * Create / edit / duplicate form. Mounted fresh for every open (the page gives it a new `key`),
 * so state can be initialised from props without sync effects.
 */
export function ExpenseFormModal({ mode, title, initial, editingId, onClose, onSaved, onScan, confirmAmount = false, keepDraft = false }: ExpenseFormModalProps) {
  const { repo, org, role, properties, selectedPropertyId, memberPropertyId, isLocalMode } = useOrg()
  const invalidate = useInvalidate()
  const toast = useToast()
  const leasesQuery = useTable('leases')
  const tenantsQuery = useTable('tenants')
  const roomsQuery = useTable('rooms')
  const paymentsQuery = useTable('payments')
  const expensesQuery = useTable('expenses')
  // only for "was the kept form saved after all?": it may have been saved as "Bersama" before she was tied to one kos
  const everyExpense = useTable('expenses', undefined, { everyKos: true })
  const { simple, showSaved } = useSimpleUi()

  // SPEC 7.38: what a "Hanya input" member types stays on the phone until it is saved or thrown away
  const draftKey = keepDraft && simple && mode === 'create' ? expenseDraftKey(org.id) : null
  const [kept, setKept] = useState(() => {
    const stored = draftKey ? readDraft<ExpenseKept>(draftKey) : null
    return stored && !(everyExpense.data && expenseDraftSaved(stored, everyExpense.data)) ? stored : null
  })

  const [expenseDate, setExpenseDate] = useState(kept?.expenseDate ?? initial.expense_date)
  const [chosenProperty, setProperty] = useState(() => kept?.property ?? initialPropertyValue(initial, mode, selectedPropertyId))
  // SPEC 7.41: a limited member records for her kos only, whatever a restored note or the row says
  const property = memberPropertyId ?? chosenProperty
  const [category, setCategory] = useState<ExpenseCategory>(kept?.category ?? initial.category)
  const [chosenLeaseId, setLeaseId] = useState(kept?.leaseId ?? initial.lease_id ?? '')
  // SPEC 7.41: a restored note can name a stay of another kos; her lists do not hold it, so it is picked again
  const leaseId = memberPropertyId && leasesQuery.data && !leasesQuery.data.some((l) => l.id === chosenLeaseId) ? '' : chosenLeaseId
  const [amount, setAmount] = useState(kept?.amount ?? initial.amount)
  /** the amount the person ticked, null while unticked */
  const [confirmedAmount, setConfirmedAmount] = useState<number | null>(null)
  if (confirmedAmount !== null && confirmedAmount !== amount) setConfirmedAmount(null)
  const amountUnconfirmed = confirmAmount && amount > 0 && confirmedAmount !== amount
  const [description, setDescription] = useState(kept?.description ?? initial.description)
  const [vendor, setVendor] = useState(kept?.vendor ?? initial.vendor ?? '')
  const [split, setSplit] = useState(kept?.split ?? false)
  const [file, setFile] = useState<File | null>(null)
  const [removeReceipt, setRemoveReceipt] = useState(false)
  const [errors, setErrors] = useState<ExpenseFormErrors>({})
  const [saving, setSaving] = useState(false)
  const [preparingPhoto, setPreparingPhoto] = useState(false)
  /** SPEC 7.38: the expense in one sentence, for "Ubah" or "Simpan" */
  const [confirming, setConfirming] = useState(false)
  const lock = useSaveLock()
  /** SPEC 7.38: the last save's failure, and how many saves were refused by the form itself */
  const [failure, setFailure] = useState<string | null>(null)
  const [refused, setRefused] = useState(0)
  useEffect(() => {
    if (refused > 0) focusFirstInvalid()
  }, [refused])

  /** a save was tried with a date that waits for its tick */
  const [dateTried, setDateTried] = useState(false)
  const dateLimit = simple ? expenseDateLimit(expenseDate, todayISO()) : null
  const dateCheck = useEntryDateConfirm('pengeluaran', dateLimit ? '' : expenseDate)

  /** SPEC 7.38: a zero too many; the draft of a chat message says it above its own tick (confirmAmount) */
  const amountWarning = simple ? expenseAmountWarning(amount, category) : null
  const amountCheck = useStayConfirm(amountWarning && !confirmAmount ? [amountWarning] : [])
  const [amountTried, setAmountTried] = useState(false)

  /** the expenses as they were when this was typed (ExpenseKept.before) */
  const before = useRef(kept?.before ?? null)
  /** saved or thrown away: nothing more is kept of this form */
  const done = useRef(false)
  useEffect(() => {
    if (!draftKey || done.current) return
    before.current ??= everyExpense.data?.map((e) => e.id) ?? null
    if (amount > 0 || description.trim() || vendor.trim()) {
      saveDraft(draftKey, { expenseDate, property, category, leaseId, amount, description, vendor, split, before: before.current } satisfies ExpenseKept)
    } else removeDraft(draftKey)
  }, [draftKey, expenseDate, property, category, leaseId, amount, description, vendor, split, everyExpense.data])
  const forget = () => {
    done.current = true
    if (draftKey) removeDraft(draftKey)
  }
  /** closed on purpose: a restored expense is still unsaved, so its note stays; anything else leaves none */
  const close = () => {
    if (!kept) forget()
    onClose()
  }
  const startOver = () => {
    if (draftKey) removeDraft(draftKey)
    setKept(null)
    before.current = null
    setExpenseDate(initial.expense_date)
    setProperty(initialPropertyValue(initial, mode, selectedPropertyId))
    setCategory(initial.category)
    setLeaseId(initial.lease_id ?? '')
    setAmount(initial.amount)
    setDescription(initial.description)
    setVendor(initial.vendor ?? '')
    setSplit(false)
    setErrors({})
    setFailure(null)
  }

  const clearError = (field: keyof ExpenseFormErrors) =>
    setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev))

  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const isRefund = isRefundCategory(category)
  const propertyId = property && property !== SHARED_VALUE ? property : null
  const isEdit = mode === 'edit'
  const canSplit = !isEdit && property === SHARED_VALUE && properties.length > 1 && !isRefund

  const leaseOptions = useMemo(() => {
    const leases = leasesQuery.data ?? []
    const tenants = tenantsQuery.data ?? []
    const rooms = roomsQuery.data ?? []
    const scoped = propertyId ? leases.filter((l) => l.property_id === propertyId) : leases
    const order = { active: 0, ended: 1, cancelled: 2 }
    return [...scoped]
      .sort((a, b) => order[a.status] - order[b.status] || (a.start_date < b.start_date ? 1 : -1))
      .map((l) => ({
        value: l.id,
        label: leaseLabel(l, tenants, rooms, propertyId ? undefined : properties.find((p) => p.id === l.property_id)?.name),
      }))
  }, [leasesQuery.data, tenantsQuery.data, roomsQuery.data, propertyId, properties])

  // What is already refunded for the picked lease (SPEC 2a): the deposit still held, and rent refunds not to be entered twice.
  // The expense being edited is left out of both.
  const pickedLease = isRefund && leaseId ? (leasesQuery.data ?? []).find((l) => l.id === leaseId) : undefined
  const depositInfo = useMemo(
    () =>
      category === 'deposit_refund' && pickedLease && paymentsQuery.data && expensesQuery.data
        ? depositRefundSummary(depositHeldForRefund(pickedLease, paymentsQuery.data, expensesQuery.data, editingId))
        : null,
    [category, pickedLease, paymentsQuery.data, expensesQuery.data, editingId],
  )
  const rentRefundInfo = useMemo(
    () => (category === 'rent_refund' && leaseId && expensesQuery.data ? rentRefundNote(earlierRentRefunds(leaseId, expensesQuery.data, editingId)) : null),
    [category, leaseId, expensesQuery.data, editingId],
  )

  const propertyOptions = [
    // SPEC 7.41: no shared expense from a member limited to one kos
    ...(memberPropertyId ? [] : [{ value: SHARED_VALUE, label: 'Bersama (semua kos)' }]),
    ...properties.map((p) => ({ value: p.id, label: p.name })),
  ]

  const applyTemplate = (templateId: string) => {
    const t = EXPENSE_TEMPLATES.find((x) => x.id === templateId)
    if (!t) return
    setCategory(t.category)
    setDescription(t.description)
    clearError('description')
  }

  const onPickFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target
    let picked: File | null = input.files?.[0] ?? null
    if (picked) {
      setPreparingPhoto(true)
      try {
        // camera photos are scaled down first, so they fit the 5 MB limit
        picked = await shrinkReceiptImage(picked)
      } catch {
        // the browser could not decode it: keep the original and let the size check decide
      } finally {
        setPreparingPhoto(false)
      }
    }
    if (picked && picked.size > MAX_RECEIPT_BYTES) {
      toast.error('Ukuran foto maksimal 5 MB.')
      input.value = ''
      return
    }
    setFile(picked)
    if (picked) setRemoveReceipt(false)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void save(false)
  }

  /** `confirmed`: "Simpan" under the sentence was tapped (SPEC 7.38); every check runs again */
  const save = async (confirmed: boolean) => {
    const values = { expense_date: expenseDate, property, category, lease_id: isRefund ? leaseId : '', amount, description }
    const nextErrors = validateExpenseForm(values)
    if (dateLimit) nextErrors.expense_date = dateLimit
    // the same is asked of fresh rows below
    const limitRefund = simple && category === 'rent_refund'
    if (limitRefund && leaseId && !nextErrors.amount && paymentsQuery.data && expensesQuery.data) {
      const tooMuch = rentRefundError(leaseId, amount, paymentsQuery.data, expensesQuery.data)
      if (tooMuch) nextErrors.amount = tooMuch
    }
    setErrors(nextErrors)
    setFailure(null)
    if (Object.keys(nextErrors).length > 0 || amountUnconfirmed) {
      setRefused((n) => n + 1)
      return setConfirming(false)
    }
    if (!amountCheck.ok) {
      setConfirming(false)
      setAmountTried(true)
      amountCheck.focus()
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
    try {
      if (category === 'deposit_refund') {
        // Re-read the lease's payments and expenses: another phone may have recorded the refund since this form opened.
        const [leasePayments, leaseExpenses, leaseRows] = await Promise.all([
          repo.list('payments', { where: { lease_id: leaseId } }),
          repo.list('expenses', { where: { lease_id: leaseId } }),
          repo.list('leases', { where: { id: leaseId } }),
        ])
        const guardErrors = depositRefundGuard(values, leaseRows[0], leasePayments, leaseExpenses, isEdit ? editingId : undefined)
        if (Object.keys(guardErrors).length > 0) {
          setErrors(guardErrors)
          setConfirming(false)
          return
        }
      }
      if (limitRefund) {
        const where = { lease_id: leaseId }
        const tooMuch = rentRefundError(leaseId, amount, await repo.list('payments', { where }), await repo.list('expenses', { where }))
        if (tooMuch) {
          setErrors({ amount: tooMuch })
          setConfirming(false)
          return
        }
      }
      // A refund always belongs to the kos of the lease it goes back to.
      const lease = isRefund ? (leasesQuery.data ?? []).find((l) => l.id === leaseId) : undefined
      const draft: ExpenseDraft = {
        expense_date: expenseDate,
        property_id: lease ? lease.property_id : propertyId,
        lease_id: isRefund ? leaseId : null,
        category,
        amount,
        description: description.trim(),
        vendor: vendor.trim() || null,
        receipt_path: removeReceipt ? null : initial.receipt_path,
      }

      const splitPropertyIds = canSplit && split ? properties.map((p) => p.id) : undefined
      const { count, receiptWarning } = await saveExpense(repo, {
        draft,
        editingId: isEdit ? editingId : undefined,
        splitPropertyIds,
        file,
        previousReceiptPath: isEdit ? initial.receipt_path : null,
        canEdit: canEditExpenses(role),
      })
      const successMessage = isEdit
        ? 'Pengeluaran diperbarui.'
        : splitPropertyIds
          ? `${count} pengeluaran dicatat (dibagi rata ke semua kos).`
          : 'Pengeluaran dicatat.'

      // before the lists are read again: the note of this form must not outlive its save
      forget()
      await invalidate('expenses')
      if (receiptWarning) toast.error(receiptWarning)
      else if (!simple) toast.success(successMessage)
      showSaved(`Pengeluaran ${formatRupiah(draft.amount)} untuk "${draft.description}" sudah tersimpan.`)
      onSaved?.(draft.expense_date, draft)
      onClose()
    } catch (err) {
      const message = saveErrorMessage(err, 'Gagal menyimpan pengeluaran.')
      toast.error(message)
      setFailure(saveFailureText(message))
      setConfirming(false)
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  /** what the form still refuses, said beside "Simpan" (the message stands by its field too) */
  const missing = Object.values(errors).find(Boolean)
  const splitParts = canSplit && split ? splitEvenly(amount, properties.length) : null
  const buttons = (
    <>
      <CancelButton onClick={close} disabled={saving}>
        Batal
      </CancelButton>
      <Button type="submit" form="expense-form" loading={saving || preparingPhoto}>
        {isEdit ? 'Simpan perubahan' : simple ? 'Simpan pengeluaran' : 'Simpan'}
      </Button>
    </>
  )
  const hasStoredReceipt = Boolean(initial.receipt_path) && !removeReceipt && !file

  return (
    <Modal
      open
      onClose={confirming ? () => (saving ? undefined : setConfirming(false)) : close}
      onDiscard={forget}
      title={confirming ? 'Sudah benar?' : title}
      alert={simple && !confirming ? (failure ?? (missing ? `Belum bisa disimpan: ${missing}` : undefined)) : undefined}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void save(true)} saving={saving} />
        ) : confirmAmount && amount > 0 ? (
          <div className="flex w-full flex-col gap-2">
            {amountWarning && (
              <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900" data-testid="expense-amount-warning">
                {amountWarning}
              </p>
            )}
            <label className="flex items-start gap-2 text-sm font-medium text-slate-900">
              <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-brand-700" checked={!amountUnconfirmed} onChange={(e) => setConfirmedAmount(e.target.checked ? amount : null)} />
              {`Pengeluaran ${formatRupiah(amount)} sudah benar`}
            </label>
            <div className="modal-actions flex flex-wrap items-center justify-end gap-2">
              {amountUnconfirmed && (
                <p className="order-last w-full text-right text-xs text-red-700 sm:order-first sm:mr-auto sm:w-auto" role="status" data-testid="expense-unticked">
                  {AMOUNT_UNTICKED_MESSAGE}
                </p>
              )}
              {buttons}
            </div>
          </div>
        ) : (
          buttons
        )
      }
    >
      {confirming ? (
        <ConfirmBody
          sentence={expenseSentence({
            amount,
            description,
            category: categoryOptionLabel(category),
            stay: pickedLease && {
              room: (roomsQuery.data ?? []).find((r) => r.id === pickedLease.room_id)?.name ?? '?',
              tenant: (tenantsQuery.data ?? []).find((t) => t.id === pickedLease.tenant_id)?.full_name,
            },
            property: canSplit && split ? 'semua kos, dibagi rata' : (propertyOptions.find((o) => o.value === property)?.label ?? 'kos belum dipilih'),
            date: expenseDate,
          })}
        />
      ) : (
      <form id="expense-form" onSubmit={submit} className="space-y-4" noValidate>
        {kept && (
          <div className="space-y-3 rounded-lg bg-amber-50 px-3 py-2 text-amber-900" data-testid="expense-draft-restored">
            <p>Isian yang tadi belum disimpan dimunculkan lagi. Periksa dulu; foto nota harus diambil lagi.</p>
            <Button type="button" variant="outline" onClick={startOver}>
              Buang isian
            </Button>
          </div>
        )}
        {onScan && (
          <button
            type="button"
            onClick={onScan}
            className="flex w-full items-center gap-3 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2.5 text-left text-sm text-brand-900 hover:bg-brand-100"
          >
            <ScanLine className="h-5 w-5 shrink-0 text-brand-700" aria-hidden />
            <span>
              <span className="block font-medium">Scan nota</span>
              <span className="block text-xs text-brand-800">Punya nota atau catatan tulisan tangan? Foto saja, isinya terbaca otomatis.</span>
            </span>
          </button>
        )}
        {!isEdit && (
          <div>
            <p className="mb-1.5 text-xs font-medium text-slate-500">Template cepat</p>
            <div className="flex flex-wrap gap-1.5">
              {EXPENSE_TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => applyTemplate(t.id)}
                  className={clsx(
                    'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    description === t.description && category === t.category
                      ? 'border-brand-600 bg-brand-50 text-brand-800'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <Input
              label="Tanggal"
              type="date"
              required
              value={expenseDate}
              onChange={(e) => {
                setExpenseDate(e.target.value)
                clearError('expense_date')
              }}
              error={errors.expense_date ?? dateLimit ?? undefined}
            />
            <DateShortcuts
              value={expenseDate}
              onPick={(date) => {
                setExpenseDate(date)
                clearError('expense_date')
              }}
            />
            <StayConfirm state={dateCheck} showError={dateTried} />
          </div>
          <Select
            label="Kos"
            required
            value={property}
            onChange={(e) => {
              const next = e.target.value
              setProperty(next)
              // keep the chosen lease unless it belongs to another kos than the one just picked
              if (leaseId && next !== SHARED_VALUE) {
                const lease = (leasesQuery.data ?? []).find((l) => l.id === leaseId)
                if (lease && lease.property_id !== next) setLeaseId('')
              }
              setSplit(false)
              clearError('property')
            }}
            options={propertyOptions}
            placeholder="— Pilih kos —"
            error={errors.property}
            hint={
              !errors.property && selectedPropertyId === 'all' && mode === 'create' && !property
                ? isRefund
                  ? 'Boleh dikosongkan: kos mengikuti sewa yang dipilih di bawah.'
                  : 'Filter kos sedang "Semua kos": pilih kos secara eksplisit.'
                : undefined
            }
          />
        </div>

        <Select
          label="Kategori"
          required
          value={category}
          onChange={(e) => {
            setCategory(e.target.value as ExpenseCategory)
            setSplit(false)
          }}
          options={ORDERED_CATEGORIES.map((c) => ({ value: c, label: categoryOptionLabel(c) }))}
          hint={isRefund ? 'Pengembalian uang ke penyewa: bukan biaya operasional, tidak masuk laba rugi sebagai biaya.' : undefined}
        />

        {isRefund && (
          <Select
            label="Sewa yang menerima pengembalian"
            required
            value={leaseId}
            onChange={(e) => {
              const nextLeaseId = e.target.value
              setLeaseId(nextLeaseId)
              clearError('lease_id')
              // the hint promises "kos follows the lease": reflect it in the kos select straight away
              const lease = (leasesQuery.data ?? []).find((l) => l.id === nextLeaseId)
              if (lease && property !== lease.property_id) {
                setProperty(lease.property_id)
                clearError('property')
              }
            }}
            options={leaseOptions}
            placeholder={leasesQuery.isPending ? 'Memuat sewa…' : leaseOptions.length === 0 ? 'Tidak ada sewa di kos ini' : '— Pilih sewa —'}
            error={errors.lease_id}
            hint={!errors.lease_id && !propertyId ? 'Kolom Kos akan terisi otomatis mengikuti kos dari sewa yang dipilih.' : undefined}
          />
        )}

        {depositInfo && (
          <p data-testid="deposit-refund-held" className="-mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
            {depositInfo}
          </p>
        )}
        {rentRefundInfo && (
          <p data-testid="rent-refund-note" className="-mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {rentRefundInfo}
          </p>
        )}

        <MoneyInput
          label="Jumlah"
          required
          value={amount}
          onChange={(v) => {
            setAmount(v)
            clearError('amount')
          }}
          error={errors.amount}
          min={0}
        />
        <StayConfirm state={amountCheck} showError={amountTried} />

        {canSplit && (
          <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-700" checked={split} onChange={(e) => setSplit(e.target.checked)} />
            <span>
              <span className="font-medium">Bagi rata ke semua kos</span>
              <span className="block text-xs text-slate-500">
                {splitParts
                  ? `${properties.length} baris: ${formatRupiah(splitParts[0])}${splitParts[0] !== splitParts[1] ? ` + ${properties.length - 1} × ${formatRupiah(splitParts[1])}` : ` per kos`}; deskripsi diberi akhiran (1/${properties.length}) dst.`
                  : `Buat ${properties.length} baris, satu per kos, dengan jumlah dibagi rata.`}
              </span>
            </span>
          </label>
        )}

        <Textarea
          label="Deskripsi"
          required
          rows={2}
          placeholder="Contoh: Gaji penjaga kos bulan Oktober"
          value={description}
          onChange={(e) => {
            setDescription(e.target.value)
            clearError('description')
          }}
          error={errors.description}
        />

        <Input label="Vendor / penerima" placeholder="Contoh: PLN, Pak Udin" value={vendor} onChange={(e) => setVendor(e.target.value)} />

        <Field label="Foto struk" hint={isLocalMode ? 'Mode Demo: foto tidak disimpan (butuh Supabase Storage, bucket "receipts").' : 'Opsional. Foto besar otomatis diperkecil.'}>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">
              <Camera className="h-4 w-4" />
              {file ? 'Ganti foto' : hasStoredReceipt ? 'Ganti struk' : 'Pilih / ambil foto'}
              <input type="file" accept="image/*" className="sr-only" onChange={onPickFile} data-testid="receipt-input" />
            </label>
            {previewUrl && <img src={previewUrl} alt="Pratinjau struk" className="h-12 w-12 rounded-md border border-slate-200 object-cover" />}
            {file && (
              <span className="max-w-[12rem] truncate text-xs text-slate-500" title={file.name}>
                {file.name}
              </span>
            )}
            {hasStoredReceipt && (
              <>
                <span className="text-xs text-slate-500">Struk tersimpan</span>
                <button type="button" onClick={() => setRemoveReceipt(true)} className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline">
                  <Trash2 className="h-3.5 w-3.5" /> Hapus foto
                </button>
              </>
            )}
            {removeReceipt && !file && <span className="text-xs text-amber-700">Foto akan dihapus saat disimpan.</span>}
          </div>
        </Field>
      </form>
      )}
    </Modal>
  )
}
