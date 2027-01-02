import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { clsx } from 'clsx'
import { AlertTriangle, ScanLine, X } from 'lucide-react'
import { focusFirstInvalid, CancelButton, Button, ConfirmBody, ConfirmFooter, CountInput, DateShortcuts, Input, LoadingState, Modal, MoneyInput, Select, useSimpleUi, useToast } from '../../components/ui'
import { checkInSentence, forSimple } from '../../domain/saveSentence'
import { useSaveLock } from '../../hooks/useSaveLock'
import { nextReservation } from '../../domain/occupancy'
import { daysBetween } from '../../domain/period'
import { implausiblePrice } from '../../domain/priceCheck'
import { paymentLowWarning, stayWarnings } from '../../domain/stayCheck'
import { normalizePlate } from '../../domain/plate'
import { useOrg } from '../../hooks/useOrg'
import { roomWithKos } from '../properties/roomUtils'
import { useInvalidate, useTable } from '../../hooks/useTable'
import { mayChangeTenant, TENANT_OF_OTHER_KOS_MESSAGE } from '../../hooks/kosLimit'
import { checkoutISO, formatCheckout, formatDate, formatRupiah, formatStay, todayISO } from '../../lib/format'
import { ID_TYPE_LABEL, PAYMENT_METHOD_LABEL, PERIOD_UNIT_LABEL, type PaymentMethod, type PeriodType, type Room, type Tenant } from '../../types/db'
import { cashMethodOptions } from '../leases/leaseUtils'
import { PlateInput } from '../leases/PlateInput'
import { StayConfirm } from '../leases/StayConfirm'
import { useStayConfirm } from '../leases/useStayConfirm'
import { useRencanaActions } from '../rencana/useRencanaActions'
import { DocumentScanner } from '../scanner/DocumentScanner'
import { ktpPhotoName } from '../scanner/ktpPhoto'
import { SCAN_FIELD_LABEL, SCAN_PREFILL_ORDER, type ScanPrefill } from '../scanner/types'
import {
  mergeScanPrefill,
  perPeriodText,
  planStayBooking,
  QuickCheckInError,
  quantityText,
  resolveScanTenant,
  compactIdNumber,
  isOtherName,
  isOtherPersonCard,
  otherCardMessage,
  sameDocument,
  sameNameCandidates,
  scanFillsTenant,
  scannedDocument,
  scannedNumber,
  stayIdentity,
  tenantByDocument,
  tenantsNamed,
  validateStayBooking,
  type StayBookingInput,
} from './quickCheckIn'
import { useBoardData } from './useBoardData'
import { runAsOfflineAction } from '../../lib/offline/actionGroup'
import { photoFailureDetail } from '../../lib/offline/requireOnline'
import { ProofPhotoField } from '../proof/ProofPhotoField'
import { PROOF_REQUIRED_MESSAGE, withProof, type Proof } from '../proof/proofUpload'
import { saveFailureText } from '../../lib/networkError'
import { removeDraft, saveDraft, useFormDraft, useKeepDraft } from '../../lib/formDraft'
import { findWaitingPerson, localPhone, wantedText } from '../rencana/waitlistSimple'
import { checkInDraftKey, checkInSavingKey, waitlistDraftKey, type SavingCheckIn } from './checkinRecovery'

const NEW_TENANT = 'baru'

/** What the owner picks: the lease's period type, with a year as 12 months (SPEC 7.4). */
type StayKind = PeriodType | 'yearly'
const STAY_KINDS: { kind: StayKind; label: string }[] = [
  { kind: 'daily', label: 'Harian' },
  { kind: 'weekly', label: 'Mingguan' },
  { kind: 'monthly', label: 'Bulanan' },
  { kind: 'yearly', label: 'Tahunan' },
]
const periodTypeOf = (kind: StayKind): PeriodType => (kind === 'yearly' ? 'monthly' : kind)
const defaultQuantity = (kind: StayKind) => (kind === 'yearly' ? 12 : 1)
const QUANTITY_LABEL: Record<StayKind, string> = { daily: 'Jumlah malam', weekly: 'Jumlah minggu', monthly: 'Jumlah bulan', yearly: 'Jumlah bulan dibayar' }
const rateOf = (room: Room, kind: StayKind) => (kind === 'daily' ? room.price_daily : kind === 'weekly' ? room.price_weekly : room.price_monthly)

/** Starting values of the form's fields; a field left out keeps the form's own default. */
export interface QuickCheckInInitial {
  name?: string
  kind?: PeriodType
  startDate?: string
  quantity?: number
  /** "Total bayar"; 0 leaves it empty for the person to type */
  total?: number
  /**
   * rent received: unticks "Sudah dibayar lunas" and fills "DP dibayar sekarang" (0 = nothing). Left out = the whole
   * `total`; without a `total` either, nothing is taken as received.
   */
  paidAmount?: number
  deposit?: number
  /** false unticks "Deposit sudah diterima" */
  depositNow?: boolean
  method?: 'cash' | 'transfer'
  /** shown above the form, e.g. where the values come from */
  note?: string
  /** doubts about the values, shown with the note */
  warnings?: string[]
}

/** A daftar tunggu entry being checked in (SPEC 7.7): pre-fills the form; saving marks the entry booked. */
export interface QuickCheckInWaitlist {
  entryId: string
  name: string
  phone: string
  nik: string
  /** what a KTP scan read when the entry was made */
  prefill: ScanPrefill | null
  /** the entry's own data: a check-in kept from it before it was changed is not brought back */
  source?: string
  kind: PeriodType
  startDate: string
  quantity: number
  /** shown above the form */
  note?: string
}

/** how the attested money came, inside the sentence of the tick */
const METHOD_IN_WORDS: Record<PaymentMethod, string> = { cash: 'tunai', transfer: 'transfer', qris: 'QRIS', deposit: 'potong jaminan', other: 'cara lain' }
/** SPEC 7.36.3: why Save waits, beside the button */
export const RECEIPT_UNTICKED_MESSAGE = 'Centang dulu bahwa uangnya sudah diterima.'

/** A DP from a message that says "not paid off" must not add up to the whole rent without the person attesting it. */
export const NOT_PAID_OFF_MESSAGE = 'Pesan menyebut belum lunas: isi Total bayar yang benar, atau centang Sudah dibayar lunas bila memang sudah lunas.'

/** What a check-in that stayed on the calling page saved (Catat, SPEC 7.36). */
export interface QuickCheckInSaved {
  roomName: string
  tenantName: string
  startDate: string
  /** last night (SPEC 7.3) */
  endDate: string
  /** the first bill's total; absent when a step after the stay failed */
  total?: number
  paidAmount: number
  method: PaymentMethod
  /** null without a deposit */
  deposit: { amount: number; paidNow: boolean } | null
  /** payments.proof_path, null when no photo was saved with a payment */
  proofPath: string | null
  /** set when the stay exists but a later step failed: the person is taken to the lease */
  problem: string | null
  /** the check-in of a daftar tunggu entry is saved but the entry could not be marked booked */
  waitlistError?: string | null
}

export interface QuickCheckInModalProps {
  room: Room
  onClose: () => void
  initial?: QuickCheckInInitial
  initialPhoto?: File | null
  /** `initialPhoto` was taken out of the form's field (removed or replaced) */
  onPhotoRemoved?: () => void
  onSaved?: (saved: QuickCheckInSaved) => void
  waitlist?: QuickCheckInWaitlist
}

/**
 * Check-in cepat for an empty room (SPEC 7.4): name, how long (nights / weeks / months, or a year = 12 months with
 * optional bonus months) and the total; paid in full, a DP or nothing yet; an optional uang jaminan for any
 * rent type (SPEC 7.26); an optional vehicle plate (SPEC 7.11); an optional No. KTP (NIK), typed or scanned (SPEC 7.30).
 * Scan KTP (SPEC 7.19) fills the name and the NIK field and keeps the document's other values for the tenant that is
 * created (and the photo, in Mode Online); a NIK (scanned or typed) that an existing tenant already has picks that
 * tenant, and one that nobody has makes the stay a new tenant's unless an existing one is picked by hand; an existing
 * tenant only gets the columns still empty on his record. "Scan ulang" adds to the
 * earlier scan; "Hapus hasil scan" drops it. Saved through the Rencana booking path (bookStay: a fresh room check, then
 * the same rows as the Sewa baru wizard). Add-ons use the full form. `initial` only pre-fills the fields (Catat,
 * SPEC 7.36): everything stays editable and is checked the same way on save, and money recorded as received waits for the
 * person's own tick. `initialPhoto` puts a proof photo already
 * picked in the chat into its field. With `onSaved` the page stays after a save (no jump to the lease). `waitlist`
 * pre-fills a daftar tunggu entry for the room picked; nothing is taken as paid until it is ticked.
 */
export function QuickCheckInModal(props: QuickCheckInModalProps) {
  // "Buang isian" on a restored draft starts the form again, empty
  const [round, setRound] = useState(0)
  return <QuickCheckInForm key={round} {...props} onStartOver={() => setRound((r) => r + 1)} />
}

/** SPEC 7.38: what is kept of a check-in a "Hanya input" member has not saved yet; no photo, no tick. */
interface CheckInDraft {
  /** the room picked for a daftar tunggu entry (its draft is kept under the entry) */
  roomId?: string
  /** that entry's data when the draft was made (QuickCheckInWaitlist.source) */
  source?: string
  name: string
  phone: string
  scanned: ScanPrefill | null
  idNumber: string
  idFromScan: boolean
  plate: string
  tenantChoice: string
  kind: StayKind
  /** the day the draft was made with (null in a draft of an earlier version: today) */
  startDate: string | null
  quantity: number
  bonus: number
  typedTotal: number | null
  paidFull: boolean
  dp: number
  method: PaymentMethod
  depositAmount: number
  depositNow: boolean
}

function QuickCheckInForm({
  room,
  onClose,
  initial,
  initialPhoto,
  onPhotoRemoved,
  onSaved,
  waitlist,
  onStartOver,
}: QuickCheckInModalProps & { onStartOver: () => void }) {
  // the number of the entry's document: the passport number after a passport scan, else the NIK
  const waitlistNumber = waitlist ? ((waitlist.prefill && waitlist.prefill.id_type !== 'ktp' ? waitlist.prefill.id_number : waitlist.nik) ?? '') : ''
  const data = useBoardData()
  const actions = useRencanaActions()
  const { repo, isLocalMode, inputOnly, properties, propertyFilterIds, memberPropertyId } = useOrg()
  const invalidate = useInvalidate()
  const toast = useToast()
  const navigate = useNavigate()
  const today = todayISO()
  const { simple, showSaved } = useSimpleUi()
  // SPEC 7.38: "Check-in baru" for somebody on the daftar tunggu would leave them waiting, to be checked in twice
  const waitingList = useTable('waitlist', undefined, { enabled: simple && !waitlist })
  /** "Ya" or "Bukan" for the waiting entry this guest looks like; another entry is asked anew */
  const [waitingAnswer, setWaitingAnswer] = useState<{ id: string; same: boolean } | null>(null)
  // a chat message keeps its own data. A daftar tunggu check-in is kept under its entry, from the moment it opens: the
  // camera can close the app before anything is typed
  const draft = useFormDraft<CheckInDraft>(!inputOnly || initial ? null : waitlist ? waitlistDraftKey(room.org_id, waitlist.entryId) : checkInDraftKey(room.org_id, room.id))
  // what was typed for another room picked for the same entry does not come back: its price is another. Nor what was
  // made from the entry before it was changed: it would put the old dates and total back
  const kept = draft.restored && (!waitlist || (draft.restored.roomId === room.id && draft.restored.source === waitlist.source)) ? draft.restored : null

  const [name, setName] = useState(kept?.name ?? initial?.name ?? waitlist?.name ?? '')
  const [phone, setPhone] = useState(kept?.phone ?? waitlist?.phone ?? '')
  /** SPEC 7.19: the scanner panel, and what it read (kept for the new tenant) */
  const [scannerOpen, setScannerOpen] = useState(false)
  const [scanned, setScanned] = useState<ScanPrefill | null>(kept ? kept.scanned : (waitlist?.prefill ?? null))
  const [scanImage, setScanImage] = useState<Blob | null>(null)
  /** SPEC 7.30: the No. KTP (NIK) field (the passport number after a passport scan), optional; a scan fills it */
  const [idNumber, setIdNumber] = useState(kept?.idNumber ?? waitlistNumber)
  /** the field holds the number a scan put there (not one typed, nor one the scan merely confirmed) */
  const [idFromScan, setIdFromScan] = useState(kept?.idFromScan ?? (Boolean(waitlist?.prefill) && waitlistNumber !== ''))
  const idRef = useRef<HTMLInputElement>(null)
  /** optional, SPEC 7.11 */
  const [plate, setPlate] = useState(kept?.plate ?? '')
  /** '' = automatic (the one same-name tenant, if any), NEW_TENANT, or a tenant id */
  const [tenantChoice, setTenantChoice] = useState(kept?.tenantChoice ?? '')
  /** the number "Bukan dia?" / "Orang lain" was chosen for: that choice holds until another owned number comes */
  const [refusedFor, setRefusedFor] = useState<{ column: string; value: string } | null>(null)
  const [kind, setKind] = useState<StayKind>(kept?.kind ?? initial?.kind ?? waitlist?.kind ?? 'daily')
  const [startDate, setStartDate] = useState(kept?.startDate ?? initial?.startDate ?? waitlist?.startDate ?? today)
  const [quantity, setQuantity] = useState(kept?.quantity ?? initial?.quantity ?? waitlist?.quantity ?? 1)
  const [bonus, setBonus] = useState(kept?.bonus ?? 0)
  /** an agreed total typed by the user; until then the total follows the room's rate x quantity */
  const [typedTotal, setTypedTotal] = useState<number | null>(kept ? kept.typedTotal : (initial?.total ?? null))
  /** what was typed for a rent type before another one was picked (SPEC 7.38) */
  const [typedPerKind, setTypedPerKind] = useState<Partial<Record<StayKind, { quantity: number; bonus: number; total: number | null }>>>({})
  // a message that gave neither a rent nor a payment says nothing was received (SPEC 7.36.3): the room's rate is no payment
  // nor does a daftar tunggu entry: it holds no money
  const [paidFull, setPaidFull] = useState(kept?.paidFull ?? (initial === undefined ? !waitlist : initial.paidAmount === undefined && (initial.total ?? 0) > 0))
  const [dp, setDp] = useState(kept?.dp ?? initial?.paidAmount ?? 0)
  const [depositAmount, setDepositAmount] = useState(kept?.depositAmount ?? initial?.deposit ?? 0)
  const [depositNow, setDepositNow] = useState(kept?.depositNow ?? initial?.depositNow ?? true)
  const [method, setMethod] = useState<PaymentMethod>(kept?.method ?? initial?.method ?? 'cash')
  /** SPEC 7.36: one proof photo for what is paid now (rent and deposit) */
  const [photo, setPhoto] = useState<File | null>(initialPhoto ?? null)
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  // SPEC 7.38: with two kos shown she reads which kos the room is in
  const roomWords = simple ? roomWithKos(room, properties, propertyFilterIds) : room.name
  /** SPEC 7.38: the whole check-in in one sentence, shown for "Ubah" or "Simpan" before it is saved */
  const [confirming, setConfirming] = useState(false)
  const lock = useSaveLock()
  /** SPEC 7.38: the last save's failure, and how many saves were refused by the form itself */
  const [failure, setFailure] = useState<string | null>(null)
  const [refused, setRefused] = useState(0)
  useEffect(() => {
    if (refused > 0) focusFirstInvalid()
  }, [refused])
  // a tap on "Simpan" without the tick: to the tick, after the message above the buttons has taken its room
  const [unticked, setUnticked] = useState(0)
  useEffect(() => {
    if (unticked === 0) return
    receiptRef.current?.focus()
    receiptRef.current?.scrollIntoView?.({ block: 'center' })
  }, [unticked])
  /** opened from a chat message: what will be recorded as received stays in view beside Save */
  const fromChat = initial !== undefined
  /** SPEC 7.36.3: the receipt the person ticked ("Uang Rp Z sudah saya terima ..."), null while unticked */
  const [attested, setAttested] = useState<string | null>(null)
  const receiptRef = useRef<HTMLInputElement>(null)

  const draftValues: CheckInDraft = { ...(waitlist ? { roomId: room.id, source: waitlist.source } : {}), name, phone, scanned, idNumber, idFromScan, plate, tenantChoice, kind, startDate, quantity, bonus, typedTotal, paidFull, dp, method, depositAmount, depositNow }
  useKeepDraft(draft.keep, waitlist || name.trim() || phone || idNumber || plate || scanned || typedTotal !== null ? draftValues : null)
  const [openedWith] = useState(() => JSON.stringify(draftValues))
  /** closed on purpose: a daftar tunggu check-in nothing was changed in leaves no note behind */
  const close = () => {
    if (waitlist && !kept && JSON.stringify(draftValues) === openedWith) draft.finish()
    onClose()
  }

  const periodType = periodTypeOf(kind)
  const unit = PERIOD_UNIT_LABEL[periodType]
  const rate = rateOf(room, kind)
  const total = typedTotal ?? (rate ?? 0) * quantity
  const paidAmount = paidFull ? total : dp
  const deposit = depositAmount > 0 ? { amount: depositAmount, paidNow: depositNow } : null
  const depositReceived = deposit?.paidNow ? deposit.amount : 0
  const received = Math.max(0, paidAmount) + depositReceived
  // the reader only proposes figures: a person attests this very sum, method and split, and any change asks again
  const receiptText = `Uang ${formatRupiah(received)} sudah saya terima ${METHOD_IN_WORDS[method]} (sewa ${formatRupiah(Math.max(0, paidAmount))}, deposit ${formatRupiah(depositReceived)})`
  if (attested !== null && attested !== receiptText) setAttested(null)
  const receiptMissing = fromChat && received > 0 && attested !== receiptText
  // SPEC 7.38.3: another name typed over a daftar tunggu entry's is another person: the entry's NIK and card do not
  // follow it. They come back with the first name; what was typed or scanned anew stays.
  const renamed = waitlist !== undefined && isOtherName(name, waitlist.name, waitlist.prefill?.full_name)
  const entryHasIdentity = waitlistNumber !== '' || Boolean(waitlist?.prefill)
  const [entryDropped, setEntryDropped] = useState(false)
  if (renamed !== entryDropped) {
    setEntryDropped(renamed)
    if (renamed) {
      if (idNumber === waitlistNumber) {
        setIdNumber('')
        setIdFromScan(false)
      }
      if (JSON.stringify(scanned) === JSON.stringify(waitlist?.prefill ?? null)) setScanned(null)
    } else if (waitlist) {
      if (idNumber === '') {
        setIdNumber(waitlistNumber)
        setIdFromScan(Boolean(waitlist.prefill) && waitlistNumber !== '')
      }
      if (scanned === null) setScanned(waitlist.prefill)
    }
  }
  // SPEC 7.30: what the stay carries for the tenant: the scan's values with the number in the NIK field (a valid one)
  const identity = useMemo(() => stayIdentity(scanned, idNumber, data.tenants), [scanned, idNumber, data.tenants])
  const card = identity.prefill
  // a same-name tenant whose known NIK / passport number differs from this one is another person (SPEC 7.19)
  const sameName = useMemo(() => sameNameCandidates(data.tenants, name, card), [data.tenants, name, card])
  // a number (scanned or typed) an existing tenant already has: that tenant, whatever the name was typed as
  const byDocument = useMemo(() => tenantByDocument(data.tenants, card), [data.tenants, card])
  // the number's owner; with a scan never a pick by name alone (a tenant picked by hand, or a new tenant); with a typed
  // number the name match still counts among the same-name tenants whose own number does not differ (SPEC 7.30)
  const named = useMemo(() => tenantsNamed(data.tenants, name), [data.tenants, name])
  const typedIdType = card !== null && scannedDocument(card) !== null ? identity.idType : null
  const tenantId = resolveScanTenant({ sameName, byDocument, choice: tenantChoice, newChoice: NEW_TENANT, scanned, typedIdType, named })
  const existing = tenantId ? data.tenantById.get(tenantId) ?? null : null
  // what the scan or the typed number adds to that tenant (matched by number or picked by hand): only what he lacks
  // (a limited member leaves the record of another kos' tenant as it is, SPEC 7.41)
  const changeable = existing && mayChangeTenant(existing, memberPropertyId) ? existing : null
  const missingOnRecord = existing && card ? scanFillsTenant(existing, card) : null
  const fill = changeable ? missingOnRecord : null
  /** something typed or scanned here stays out of that record: said, not dropped silently */
  const notKept =
    existing !== null && !changeable && ((missingOnRecord !== null && Object.keys(missingOnRecord).length > 0) || (scanned !== null && !identity.otherCard && scanImage !== null && !existing.ktp_image_path))
  const fillLabels = fill
    ? SCAN_PREFILL_ORDER.filter((k) => k in fill && fill[k as keyof typeof fill] != null).map((k) => (k === 'nik' ? 'NIK' : SCAN_FIELD_LABEL[k].toLowerCase()))
    : []

  /** the last scan was another person's card than the form holds: nothing of it was taken */
  const [otherScan, setOtherScan] = useState<string | null>(null)
  const applyScan = (prefill: ScanPrefill, image: Blob | null, detected?: ScanPrefill) => {
    const merged = mergeScanPrefill(scanned, prefill)
    // the NIK field takes the number the review applied; one left unticked keeps what is in the field, unless the
    // scan is of another document type (a NIK is not a passport number)
    const read = scannedNumber(prefill)
    const sameType = prefill.id_type === identity.idType
    const nextNumber = read || (sameType ? idNumber : '')
    // SPEC 7.38.3: judged on everything the reader saw: a name or NIK left unticked still says whose card it is
    if (detected && isOtherPersonCard(detected, { idType: identity.idType, number: idNumber, name }, { number: read, name: prefill.full_name ?? '' })) {
      setOtherScan(otherCardMessage(detected))
      setScannerOpen(false)
      return false
    }
    setOtherScan(null)
    if (prefill.full_name) setName(prefill.full_name)
    const nextFromScan = read ? idFromScan || !sameType || compactIdNumber(prefill.id_type, read) !== compactIdNumber(identity.idType, idNumber) : sameType && idFromScan
    const next = stayIdentity(merged, nextNumber, data.tenants).prefill
    // a rescan of the same document keeps the tenant picked by hand, another document starts the choice over; "Bukan
    // dia?" / "Orang lain" holds unless the scan brings another number an existing tenant carries
    const after = scannedDocument(next)
    const changed = !sameDocument(scannedDocument(card), after) && !sameDocument(scannedDocument(scanned), after)
    const reset =
      tenantChoice === NEW_TENANT
        ? after !== null && !sameDocument(refusedFor, after) && tenantByDocument(data.tenants, next) !== null
        : changed && scanned !== null
    if (reset) setTenantChoice('')
    setScanned(merged)
    setIdNumber(nextNumber)
    setIdFromScan(nextFromScan)
    if (image) setScanImage(image)
    setScannerOpen(false)
    // only when the stay will go to him (not after "Bukan dia?" for this same number)
    const match = tenantByDocument(data.tenants, next)
    if (match && (reset || tenantChoice !== NEW_TENANT)) toast.success(`${after?.column === 'nik' ? 'NIK' : 'Nomor paspor'} ini milik penyewa lama ${match.full_name}: sewa dicatat atas namanya.`)
  }

  // the tenant picked by hand stays picked (also one this form created before a failed save); the number the scan put
  // in the NIK field goes with it (a number typed, or typed over it, stays; a passport number always goes)
  const dropScan = () => {
    if (scanned && (scanned.id_type !== 'ktp' || idFromScan)) setIdNumber('')
    setIdFromScan(false)
    setScanned(null)
    setScanImage(null)
  }

  const changeIdNumber = (value: string) => {
    setIdNumber(value)
    setIdFromScan(false)
    // "Orang lain" chosen for one number does not hold for another that an existing tenant carries (the same number
    // typed again, after a digit was deleted, is not another one)
    const next = stayIdentity(scanned, value, data.tenants).prefill
    if (tenantChoice === NEW_TENANT && !sameDocument(refusedFor, scannedDocument(next)) && tenantByDocument(data.tenants, next)) setTenantChoice('')
  }

  const chooseTenant = (value: string) => {
    setTenantChoice(value)
    if (value === NEW_TENANT) setRefusedFor(scannedDocument(card))
  }

  /**
   * After the stay is saved, and never failing it: the tenant matched or picked gets what his record lacks (from the scan
   * or the typed NIK), and the document photo goes with the tenant (Mode Online) unless he already has one, as in the
   * Sewa baru wizard.
   */
  const saveScanExtras = async (created: Tenant | null) => {
    if (!card) return
    if (existing && fill && Object.keys(fill).length > 0) {
      try {
        await runAsOfflineAction('Penghuni', () => repo.update('tenants', existing.id, fill))
      } catch (err) {
        toast.error(`Data penyewa lama gagal dilengkapi: ${err instanceof Error ? err.message : 'kesalahan tak dikenal'}. Check-in tetap tersimpan.`)
      }
    }
    const photoFor = created ?? (changeable && !changeable.ktp_image_path ? changeable : null)
    if (scanned && !identity.otherCard && photoFor && scanImage && !isLocalMode) {
      try {
        const path = await repo.uploadFile('ktp', ktpPhotoName(photoFor.id, inputOnly), scanImage, 'image/jpeg')
        if (path) await repo.update('tenants', photoFor.id, { ktp_image_path: path })
      } catch (err) {
        toast.error(`Foto dokumen gagal diunggah: ${photoFailureDetail(err)}. Check-in tetap tersimpan.`)
      }
    }
    // bookStay refreshed the tenants before these were written
    await invalidate('tenants').catch(() => undefined)
  }

  const match = simple && !waitlist ? findWaitingPerson(waitingList.data ?? [], { name, phone, nik: idNumber }) : null
  const sameAsWaiting = match && waitingAnswer?.id === match.id ? waitingAnswer.same : null
  const unanswered = match !== null && sameAsWaiting === null
  /** the daftar tunggu entry this check-in is for */
  const entryId = waitlist?.entryId ?? (match && sameAsWaiting ? match.id : null)

  const input: StayBookingInput = {
    room,
    periodType,
    startDate,
    quantity,
    total,
    paidAmount,
    method,
    tenantId: existing?.id ?? null,
    name,
    phone,
    notes: null,
    vehiclePlate: plate,
    bonusQuantity: kind === 'yearly' ? bonus : 0,
    deposit,
    tenantPrefill: existing ? null : card,
  }
  const errors = validateStayBooking(input, data.leases, today)
  const notPaidOff = initial?.paidAmount !== undefined && !paidFull && dp > 0 && total > 0 && dp >= total
  if (notPaidOff && receiptMissing) errors.paid ??= NOT_PAID_OFF_MESSAGE
  // the NIK field is optional; a number typed into it must be one the tenant form would accept
  const idError = identity.error
  // SPEC 7.20: the room may be booked for later: it is let until that guest arrives (a booking ahead of today, not a
  // tenant already living there)
  const booking = useMemo(
    () => (startDate ? nextReservation(data.leases, room.id, startDate > today ? startDate : today) : null),
    [data.leases, room.id, startDate, today],
  )
  const nightsBeforeBooking = booking && startDate ? daysBetween(startDate, booking.start_date.slice(0, 10)) : null
  const plan = planStayBooking(startDate, periodType, quantity, total, input.bonusQuantity)
  const hasErrors = Object.keys(errors).length > 0 || idError !== null
  /** a payment row is written with this check-in */
  const collects = paidAmount > 0 || (deposit?.paidNow ?? false)
  // SPEC 7.14: the price per night / week / month the total works out to, against the room's rate
  const priceWarning = implausiblePrice(plan?.pricePerPeriod ?? 0, rate, unit)
  // the smaller slips (a wrong date, a long stay, a price some way off the rate) share one tick with it
  const slips = plan
    ? stayWarnings({ mode: 'checkin', periodType, startDate, endDate: plan.end, quantity, pricePerPeriod: plan.pricePerPeriod, total, deposit: depositAmount, standardRate: rate, today })
    : []
  // SPEC 7.38: a part payment with a zero too few, as "Terima pembayaran" asks: the day's cash would be short by the rest
  const lowPayment = simple && !paidFull ? paymentLowWarning(dp, total, 'Total sewa') : null
  const stayConfirm = useStayConfirm([...(priceWarning ? [priceWarning.message] : []), ...slips.map((w) => w.message), ...(lowPayment ? [lowPayment] : [])])

  const changePhoto = (file: File | null) => {
    if (initialPhoto && photo === initialPhoto && file !== initialPhoto) onPhotoRemoved?.()
    setPhoto(file)
  }

  const pickKind = (next: StayKind) => {
    // re-tapping the selected kind (to close the keyboard, a mis-tap) keeps what was typed
    if (next === kind) return
    // a tap on the type beside the right one must cost nothing: what was typed for each type comes back with it
    setTypedPerKind((prev) => ({ ...prev, [kind]: { quantity, bonus, total: typedTotal } }))
    const before = typedPerKind[next]
    setKind(next)
    setQuantity(before?.quantity ?? defaultQuantity(next))
    setBonus(before?.bonus ?? 0)
    setTypedTotal(before?.total ?? null)
  }
  /** a total typed for another rent type was replaced by this type's rate: said beside the field */
  const totalReplaced = typedTotal === null && STAY_KINDS.some((k) => k.kind !== kind && (typedPerKind[k.kind]?.total ?? null) !== null)

  // SPEC 7.38: after a tap on "Simpan" that saved nothing, what is still missing is said beside it
  const missing =
    errors.room ??
    errors.name ??
    idError ??
    errors.phone ??
    (unanswered ? 'Jawab dulu: apakah ini orang yang ada di daftar tunggu?' : null) ??
    errors.startDate ??
    errors.quantity ??
    errors.total ??
    errors.paid ??
    errors.deposit ??
    (!stayConfirm.ok ? 'Centang “Saya sudah periksa, tetap simpan” dulu.' : receiptMissing ? RECEIPT_UNTICKED_MESSAGE : collects && inputOnly && !photo ? PROOF_REQUIRED_MESSAGE : null)
  const alert = simple && !confirming ? (failure ?? (touched && missing ? `Belum bisa disimpan: ${missing}` : undefined)) : undefined

  /** `confirmed`: "Simpan" under the sentence was tapped (SPEC 7.38); every check runs again */
  const submit = async (confirmed = false) => {
    setTouched(true)
    setFailure(null)
    if (hasErrors || !plan || unanswered) {
      setConfirming(false)
      // the field that is wrong can be far above the button: bring it into view
      setRefused((n) => n + 1)
      return
    }
    if (!stayConfirm.ok) {
      setConfirming(false)
      stayConfirm.focus()
      return
    }
    if (receiptMissing) {
      setConfirming(false)
      setUnticked((n) => n + 1)
      return
    }
    if (collects && inputOnly && !photo) {
      setConfirming(false)
      setRefused((n) => n + 1)
      return
    }
    // after the ticks, the warnings and the photo: it adds a look, it replaces none of them
    if (simple && !confirmed) {
      setScannerOpen(false)
      setConfirming(true)
      return
    }
    if (!lock.take()) return
    setSaving(true)
    // SPEC 7.38: a phone that closes the app in the middle of the save must still say so when it is opened again
    const savingKey = inputOnly ? checkInSavingKey(room.org_id, room.id) : null
    if (savingKey) {
      const before = data.leases.filter((l) => l.room_id === room.id).map((l) => l.id)
      saveDraft(savingKey, { tenantName: existing?.full_name ?? name.trim(), startDate, expected: received, before } satisfies SavingCheckIn)
    }
    let proofPath: string | null = null
    const report = (tenantName: string, start: string, end: string, problem: string | null, waitlistError: string | null = null, billed?: number) =>
      onSaved?.({ roomName: room.name, tenantName, startDate: start, endDate: end, paidAmount, method, deposit, proofPath, problem, ...(billed === undefined ? {} : { total: billed }), ...(entryId ? { waitlistError } : {}) })
    try {
      const book = (proof?: Proof) =>
        actions.bookStay({
          ...input,
          orgInvoices: data.orgInvoices,
          today,
          ...(entryId ? { waitlistId: entryId, actionLabel: 'Check-in dari daftar tunggu' } : {}),
          ...(proof ? { proof: { path: async () => (proofPath = await proof.path()) } } : {}),
        })
      const { lease, invoice, createdTenant, waitlistError } = await (collects && photo ? withProof(repo, `Check-in ${room.name}`, photo, book, () => invalidate('payments')) : book())
      draft.finish()
      if (savingKey) removeDraft(savingKey)
      // SPEC 7.38: on a weak signal the document photo takes long; a "Hanya input" member reads "Tersimpan" now and the
      // photo goes up behind it (a failure is still said in a message)
      const extras = saveScanExtras(createdTenant)
      if (!simple) await extras
      const noPhone = !existing && !phone.trim() ? ' HP penyewa belum diisi: lengkapi di halaman penyewa.' : ''
      const paid = paidAmount <= 0 ? ' belum dibayar' : paidAmount >= invoice.total_amount ? ' lunas' : ` DP ${formatRupiah(paidAmount)}`
      // SPEC 7.38: a "Hanya input" member gets the "Tersimpan" screen instead, with nothing lying over it
      if (!simple) toast.success(`Check-in kamar ${room.name} tersimpan. Tagihan ${invoice.invoice_number}${paid}.${noPhone}`)
      // a check-in from Daftar tunggu has its own "Tersimpan" screen there
      if (!waitlist) {
        const tenantName = createdTenant?.full_name ?? existing?.full_name ?? name.trim()
        showSaved(`Check-in kamar ${roomWords}, atas nama ${tenantName}, sudah tersimpan. Total ${formatRupiah(invoice.total_amount)}, diterima ${formatRupiah(received)}.`)
      }
      if (waitlistError) toast.error(`Check-in tersimpan, tetapi daftar tunggu belum ditandai: ${waitlistError}`)
      report(createdTenant?.full_name ?? existing?.full_name ?? name.trim(), lease.start_date, lease.end_date, null, waitlistError, invoice.total_amount)
      onClose()
      if (!onSaved) navigate(`/sewa/${lease.id}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menyimpan check-in.'
      // she reads what failed here; with a stay already saved the money may still be missing, so that one is kept
      if (savingKey && !(err instanceof QuickCheckInError && err.lease)) removeDraft(savingKey)
      const friendly = /violates foreign key constraint/i.test(msg) ? 'Data yang dirujuk tidak ditemukan. Muat ulang lalu coba lagi.' : msg
      if (err instanceof QuickCheckInError && err.lease) {
        toast.error(
          `Sewa tersimpan, tetapi langkah berikutnya gagal: ${friendly} ${simple ? 'Periksa “Belum dibayar” di layar ini. Kalau uangnya sudah diterima, tekan “Terima pembayaran”.' : 'Periksa tagihan & pembayaran di halaman sewa.'}`,
        )
        // the stay exists: the scan's data and photo go with its tenant all the same
        draft.finish()
        await saveScanExtras(err.createdTenant)
        report(err.createdTenant?.full_name ?? existing?.full_name ?? name.trim(), err.lease.start_date, err.lease.end_date, friendly)
        onClose()
        navigate(`/sewa/${err.lease.id}`)
      } else if (err instanceof QuickCheckInError && err.createdTenant) {
        // the tenant exists now: a retry uses it instead of creating a duplicate
        setTenantChoice(err.createdTenant.id)
        const partly = `Penyewa ${err.createdTenant.full_name} tersimpan, tetapi sewa gagal dibuat: ${friendly}`
        toast.error(partly)
        setFailure(partly)
      } else {
        toast.error(friendly)
        setFailure(saveFailureText(friendly))
      }
      // back to the form, with everything still typed
      setConfirming(false)
    } finally {
      lock.free()
      setSaving(false)
    }
  }

  const sentence =
    confirming && plan
      ? checkInSentence({
          room: roomWords,
          tenant: existing?.full_name ?? name,
          duration: quantityText(quantity, input.bonusQuantity ?? 0, periodType),
          startDate,
          checkoutDate: checkoutISO(plan.end),
          total,
          paid: Math.max(0, paidAmount),
          method,
          deposit,
        })
      : ''

  // SPEC 7.30: the NIK field (always shown: a typed number is what tells two same-name guests apart)
  const idDigits = compactIdNumber(identity.idType, idNumber)
  const numberWord = identity.idType === 'ktp' ? 'NIK' : 'Nomor'
  const numberFromScan = scanned !== null && idFromScan && idDigits !== ''
  const onFile = existing ? (existing.nik ? `NIK ${existing.nik}` : existing.id_number ? `nomor ${existing.id_number}` : null) : null
  const idHint = numberFromScan
    ? 'Terisi dari scan: cocokkan dengan kartunya.'
    : idDigits === '' && existing && onFile
      ? `Penyewa lama ini tercatat dengan ${onFile}. Isi hanya bila tamunya orang lain.`
      : idDigits === '' && existing
        ? changeable
          ? `Penyewa lama ini belum punya ${identity.idType === 'ktp' ? 'NIK' : 'nomor identitas'}: isi untuk melengkapi datanya.`
          : 'Boleh dikosongkan. Data penyewa lama ini hanya bisa dilengkapi pemilik atau admin.'
        : idDigits === ''
          ? 'Boleh dikosongkan. Ketik manual, atau isi lewat Scan KTP di atas.'
          : identity.idType === 'ktp' && /^\d+$/.test(idDigits) && idDigits.length < 16
            ? `${idDigits.length} dari 16 digit.`
            : undefined

  const payText = paidAmount <= 0 ? `Belum bayar (${formatRupiah(total)})` : paidAmount >= total ? `Lunas ${formatRupiah(total)} · ${PAYMENT_METHOD_LABEL[method]}` : `DP ${formatRupiah(paidAmount)} · sisa ${formatRupiah(total - paidAmount)} · ${PAYMENT_METHOD_LABEL[method]}`

  const buttons = (
    <>
      <CancelButton onClick={close}>
        Batal
      </CancelButton>
      <Button onClick={() => void submit()} loading={saving} disabled={data.isPending}>
        {fromChat && !data.isPending ? `Simpan · terima ${formatRupiah(received)}` : 'Simpan check-in'}
      </Button>
    </>
  )
  /** SPEC 7.36: the parser's doubts, what Save records as received, and the tick for it right above the button */
  const moneyCheck = fromChat && !data.isPending && (
    <>
      {initial.warnings?.length ? (
        <div className="max-h-24 space-y-1 overflow-y-auto rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="quick-checkin-warnings">
          {initial.warnings.map((w) => (
            <p key={w} className="flex items-start gap-1.5 font-medium">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> {simple ? forSimple(w) : w}
            </p>
          ))}
        </div>
      ) : null}
      <div
        className={clsx('rounded-lg border-2 px-3 py-2 text-sm', received > 0 ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-amber-500 bg-amber-50 text-amber-900')}
        data-testid="quick-checkin-received"
      >
        <p className="text-base font-semibold">{received > 0 ? `Uang diterima sekarang: ${formatRupiah(received)}` : 'Belum ada uang diterima'}</p>
        {received > 0 && (
          <p>
            sewa {formatRupiah(paidAmount)}, deposit {formatRupiah(depositReceived)}
          </p>
        )}
        <p>
          Tagihan {formatRupiah(total)} · belum dibayar {formatRupiah(Math.max(0, total - paidAmount))}
          {deposit && !deposit.paidNow ? ` · deposit ${formatRupiah(deposit.amount)} belum diterima` : ''}
        </p>
      </div>
      {received > 0 && (
        <label className="flex items-start gap-2 text-sm font-medium text-slate-900">
          <input ref={receiptRef} type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-brand-700" checked={!receiptMissing} onChange={(e) => setAttested(e.target.checked ? receiptText : null)} />
          {receiptText}
        </label>
      )}
    </>
  )

  return (
    <Modal
      open
      onClose={confirming ? () => (saving ? undefined : setConfirming(false)) : close}
      title={confirming ? 'Sudah benar?' : simple ? `Check-in baru · Kamar ${roomWords}` : `Check-in cepat · Kamar ${room.name}`}
      size="sm"
      alert={alert}
      onDiscard={draft.finish}
      footer={
        confirming ? (
          <ConfirmFooter onEdit={() => setConfirming(false)} onSave={() => void submit(true)} saving={saving} />
        ) : fromChat ? (
          <div className="flex w-full flex-col gap-2">
            {/* SPEC 7.38: not for "Hanya input": with large text this box left the form a few pixels (it is in the body) */}
            {!simple && moneyCheck}
            <div className="modal-actions flex flex-wrap items-center justify-end gap-2">
              {/* for "Hanya input" the message above the buttons says it after a tap */}
              {receiptMissing && !data.isPending && !alert && (
                <p className="order-last w-full text-right text-xs text-red-700 sm:order-first sm:mr-auto sm:w-auto" role="status" data-testid="quick-checkin-unticked">
                  {RECEIPT_UNTICKED_MESSAGE}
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
      {data.isPending ? (
        <LoadingState />
      ) : confirming ? (
        <ConfirmBody sentence={sentence} />
      ) : (
        <div className="space-y-4">
          {kept && (
            <div className="space-y-3 rounded-lg bg-amber-50 px-3 py-2 text-amber-900" data-testid="draft-restored">
              <p>Isian yang tadi belum disimpan dimunculkan lagi. Periksa dulu; foto harus diambil lagi.</p>
              {kept.startDate && kept.startDate !== today && (
                <p className="font-semibold">Tanggal check-in tetap {formatDate(kept.startDate, 'EEEE, d MMM')}, hari isian itu dibuat. Periksa.</p>
              )}
              <Button
                variant="outline"
                onClick={() => {
                  draft.finish()
                  onStartOver()
                }}
              >
                Buang isian
              </Button>
            </div>
          )}
          {initial?.note && (
            <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="quick-checkin-note">
              <p>{initial.note}</p>
            </div>
          )}
          {waitlist?.note && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="quick-checkin-waitlist-note">
              {waitlist.note}
            </p>
          )}
          {errors.room && (
            <p role="alert" data-invalid="" className="flex items-start gap-1.5 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {errors.room}
            </p>
          )}
          {/* a "Hanya input" member's large scanner has its own way out at the top */}
          {!(inputOnly && scannerOpen) && (
            <Button
              type="button"
              variant={scannerOpen ? 'ghost' : 'secondary'}
              fullWidth
              icon={scannerOpen ? <X className="h-4 w-4" /> : <ScanLine className="h-4 w-4" />}
              onClick={() => setScannerOpen((o) => !o)}
            >
              {scannerOpen ? 'Tutup scanner' : scanned ? 'Scan ulang KTP / Paspor' : 'Scan KTP / Paspor'}
            </Button>
          )}
          {scannerOpen && (
            <DocumentScanner
              autoStart
              engineLock={inputOnly ? 'claude' : undefined}
              // what the form holds so far (the NIK field included, typed or scanned): the review leaves a different
              // number unticked, warns before a passport drops it, and never repeats a value
              current={{
                ...scanned,
                id_type: identity.idType,
                nik: undefined,
                id_number: undefined,
                [identity.column]: compactIdNumber(identity.idType, idNumber) || undefined,
                full_name: name.trim() || undefined,
              }}
              onApply={applyScan}
              onCancel={() => setScannerOpen(false)}
            />
          )}
          {otherScan && !scannerOpen && (
            <p role="alert" className="rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-900" data-testid="quick-checkin-other-scan">
              {otherScan}
            </p>
          )}
          {scanned && !scannerOpen && (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600" data-testid="quick-checkin-scan-result">
              <span>
                Hasil scan {ID_TYPE_LABEL[scanned.id_type]}
                {scanned.nik ? ` · NIK ${scanned.nik}` : scanned.id_number ? ` · ${scanned.id_number}` : ''}
              </span>
              <button type="button" className="font-medium text-red-700 underline" onClick={dropScan}>
                Hapus hasil scan
              </button>
              {identity.otherCard && (
                <span className="w-full font-medium text-amber-800" data-testid="quick-checkin-other-card">
                  {numberWord} di isian berbeda dari KTP yang difoto: data dan foto KTP itu tidak disimpan.
                </span>
              )}
            </p>
          )}
          <Input label="Nama penyewa" value={name} onChange={(e) => setName(e.target.value)} required autoFocus={!waitlist && !simple} autoComplete="off" error={touched ? errors.name : undefined} />
          <Input
            ref={idRef}
            label={identity.label}
            value={idNumber}
            onChange={(e) => changeIdNumber(e.target.value)}
            inputMode={identity.idType === 'ktp' ? 'numeric' : 'text'}
            autoCapitalize={identity.idType === 'ktp' ? 'off' : 'characters'}
            autoComplete="off"
            maxLength={24}
            placeholder={identity.idType === 'ktp' ? '16 digit' : undefined}
            error={idError && (touched || idDigits.length >= 16) ? idError : undefined}
            hint={idHint}
            data-testid="quick-checkin-id-number"
          />
          {renamed && entryHasIdentity && (
            <p role="status" className="rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-900" data-testid="quick-checkin-other-name">
              Nama diganti menjadi orang lain: NIK dan KTP dari daftar tunggu tidak dipakai. Isi NIK orang ini, atau biarkan kosong.
            </p>
          )}
          {byDocument && tenantChoice !== NEW_TENANT && (
            <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-testid="quick-checkin-nik-match">
              {scannedDocument(card)?.column === 'nik' ? 'NIK' : 'Nomor paspor'} {numberFromScan ? 'dari scan ' : 'ini '}milik penyewa lama <strong>{byDocument.full_name}</strong>
              {byDocument.phone ? ` · ${byDocument.phone}` : ''}.{' '}
              <button type="button" className="font-medium underline" onClick={() => chooseTenant(NEW_TENANT)}>
                Bukan dia?
              </button>
            </p>
          )}
          {!byDocument && sameName.length > 0 && (
            <Select
              label="Nama ini sudah ada"
              value={tenantId ?? NEW_TENANT}
              onChange={(e) => chooseTenant(e.target.value)}
              options={[
                ...sameName.map((t) => ({ value: t.id, label: `Penyewa lama · ${t.phone ?? 'tanpa HP'}` })),
                { value: NEW_TENANT, label: 'Orang lain (penyewa baru)' },
              ]}
              hint={
                scanned
                  ? `Hasil scan dianggap penyewa baru. Pilih penyewa lama bila orangnya sama${sameName.every((t) => mayChangeTenant(t, memberPropertyId)) ? '; data yang masih kosong dilengkapi dari scan' : ''}.`
                  : card && existing && fill && (fill.nik || fill.id_number)
                    ? `${numberWord} ini ditambahkan ke data penyewa lama ini. Pilih "Orang lain" bila bukan dia.`
                    : card && existing && onFile
                      ? `Penyewa lama ini tercatat dengan ${onFile}; ${numberWord} yang diketik tidak disimpan. Pilih "Orang lain" bila bukan dia.`
                    : card && !existing
                      ? `${numberWord} ini dianggap penyewa baru. Pilih penyewa lama bila orangnya sama${sameName.every((t) => !t.nik && !t.id_number && mayChangeTenant(t, memberPropertyId)) ? `; ${numberWord}-nya ditambahkan ke datanya` : ''}.`
                      : 'Pilih penyewa lama supaya datanya tidak dobel.'
              }
            />
          )}
          {notKept && (
            <p role="status" className="rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-900" data-testid="quick-checkin-not-kept">
              {TENANT_OF_OTHER_KOS_MESSAGE}
            </p>
          )}
          {!existing && (
            <Input
              label="Nomor HP"
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              autoComplete="off"
              error={touched ? errors.phone : undefined}
              hint="Boleh dikosongkan; lengkapi nanti di halaman penyewa."
            />
          )}
          {match && (
            <div className="space-y-3 rounded-lg border-2 border-amber-700 bg-amber-50 p-3 text-slate-900" data-testid="quick-checkin-waiting-match" data-invalid={touched && unanswered ? '' : undefined}>
              <p className="font-semibold">
                {match.name} ada di daftar tunggu (mau masuk {wantedText(match.wanted_from, today)}
                {match.phone ? `, HP ${localPhone(match.phone)}` : ''}). Ini orang yang sama?
              </p>
              {[true, false].map((same) => (
                <Button key={String(same)} type="button" fullWidth variant={sameAsWaiting === same ? 'primary' : 'outline'} aria-pressed={sameAsWaiting === same} onClick={() => setWaitingAnswer({ id: match.id, same })}>
                  {same ? 'Ya, orang yang sama' : 'Bukan, orang lain'}
                </Button>
              ))}
            </div>
          )}
          <PlateInput value={plate} onChange={setPlate} />
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-slate-700">Jenis sewa</span>
            <div role="radiogroup" aria-label="Jenis sewa" className="grid grid-cols-4 rounded-lg border border-slate-200 bg-white p-1 text-sm">
              {STAY_KINDS.map((k) => (
                <button
                  key={k.kind}
                  type="button"
                  role="radio"
                  aria-checked={k.kind === kind}
                  onClick={() => pickKind(k.kind)}
                  className={clsx('min-h-11 rounded-md px-1 py-2 font-medium transition-colors sm:min-h-0 sm:py-1.5', k.kind === kind ? 'bg-brand-700 text-white' : 'text-slate-600 hover:bg-slate-100')}
                >
                  {k.label}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <CountInput label={QUANTITY_LABEL[kind]} value={quantity} onChange={setQuantity} required error={touched ? errors.quantity : undefined} />
            <div className="flex min-w-0 flex-col gap-2">
              <Input label="Tanggal check-in" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required error={touched ? errors.startDate : undefined} />
              <DateShortcuts value={startDate} onPick={setStartDate} tomorrow />
            </div>
          </div>
          {booking && nightsBeforeBooking !== null && nightsBeforeBooking > 0 && !errors.room && (
            <p className="rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-900" data-testid="quick-checkin-booking">
              Kamar ini dipesan mulai {formatDate(booking.start_date)}: check-out paling lambat {formatDate(booking.start_date, 'd MMM')} (maks{' '}
              {nightsBeforeBooking} malam).
            </p>
          )}
          {kind === 'yearly' && (
            <CountInput label="Bonus bulan gratis" value={bonus} onChange={setBonus} min={0} max={12} error={touched ? errors.bonus : undefined} hint="Mis. bayar 12 bulan, bonus 1 bulan: sewa 13 bulan, tagihan tetap 12 bulan." />
          )}
          <MoneyInput
            label="Total bayar"
            value={total}
            onChange={setTypedTotal}
            required
            error={touched ? errors.total : undefined}
            hint={`${totalReplaced && rate ? 'Diisi ulang dari tarif kamar karena jenis sewa diganti: periksa lagi. ' : ''}${plan ? perPeriodText(plan, total, periodType) : rate ? `Tarif kamar ${formatRupiah(rate)} / ${unit}` : `Kamar ini belum punya tarif ${kind === 'yearly' ? 'bulanan' : STAY_KINDS.find((k) => k.kind === kind)!.label.toLowerCase()}.`}`}
          />
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={paidFull} onChange={(e) => setPaidFull(e.target.checked)} />
            Sudah dibayar lunas
          </label>
          {!paidFull && <MoneyInput label="DP dibayar sekarang" value={dp} onChange={setDp} error={touched || notPaidOff ? errors.paid : undefined} hint="0 bila belum bayar sama sekali." />}
          {/* SPEC 7.26: every rent type, daily and weekly too */}
          <MoneyInput label="Uang jaminan (deposit)" value={depositAmount} onChange={setDepositAmount} error={touched ? errors.deposit : undefined} hint="0 bila tanpa deposit. Dikembalikan saat check-out." />
          {depositAmount > 0 && (
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={depositNow} onChange={(e) => setDepositNow(e.target.checked)} />
              Deposit sudah diterima
            </label>
          )}
          {collects && <Select label="Metode" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} options={cashMethodOptions(simple)} />}
          {collects && <ProofPhotoField value={photo} onChange={changePhoto} required={inputOnly} error={touched && inputOnly ? PROOF_REQUIRED_MESSAGE : undefined} />}
          {plan && (
            <div className="space-y-0.5 rounded-lg bg-slate-50 p-3 text-sm text-slate-700" data-testid="quick-checkin-summary">
              <p>
                <span className="text-slate-500">Menginap</span> {formatStay(startDate, plan.end)} · {quantityText(quantity, input.bonusQuantity ?? 0, periodType)}
              </p>
              <p>
                <span className="text-slate-500">Check-out</span> <strong>{formatCheckout(plan.end)}</strong>
              </p>
              <p>
                <span className="text-slate-500">Bayar</span> {payText}
              </p>
              {deposit && (
                <p>
                  <span className="text-slate-500">Deposit</span> {formatRupiah(deposit.amount)} {deposit.paidNow ? `diterima · ${PAYMENT_METHOD_LABEL[method]}` : 'belum diterima'}
                </p>
              )}
              {normalizePlate(plate) && (
                <p>
                  <span className="text-slate-500">Kendaraan</span> {normalizePlate(plate)}
                </p>
              )}
              {existing && <p className="text-slate-500">Penyewa lama: {existing.full_name}{existing.phone ? ` · ${existing.phone}` : ' · tanpa HP'}</p>}
              {!existing && card && (
                <p data-testid="quick-checkin-scanned">
                  <span className="text-slate-500">Dokumen</span> {ID_TYPE_LABEL[card.id_type]}
                  {card.nik ? ` · NIK ${card.nik}` : card.id_number ? ` · ${card.id_number}` : ''}
                  {scanned ? ' · data penyewa diisi dari scan' : ''}
                </p>
              )}
              {existing && fillLabels.length > 0 && (
                <p data-testid="quick-checkin-scan-fill">
                  {scanned ? (
                    <>
                      <span className="text-slate-500">Dari scan</span> melengkapi {fillLabels.join(', ')}
                    </>
                  ) : (
                    <>
                      <span className="text-slate-500">Ditambahkan</span> ke data penyewa: {fillLabels.join(', ')}
                    </>
                  )}
                </p>
              )}
            </div>
          )}
          <StayConfirm state={stayConfirm} showError={touched} />
          {simple && moneyCheck}
          {!simple && <p className="text-xs text-slate-500">Add-on (listrik, laundry, dll.): pakai Form lengkap.</p>}
        </div>
      )}
    </Modal>
  )
}
