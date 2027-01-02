import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { BackLink } from '../../app/BackLink'
import { clsx } from 'clsx'
import { ArrowLeft, ArrowLeftRight, Ban, CalendarClock, CalendarPlus, Car, DoorOpen, FilePlus2, LogOut, MessageCircle, Pencil, PiggyBank, Plus, ReceiptText, Share2, Trash2, Wallet } from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  InvoiceStatusBadge,
  LeaseStatusBadge,
  LoadingState,
  PageHeader,
  StatCard,
  useSimpleUi,
  passNextBack,
  useToast,
  type Column,
} from '../../components/ui'
import { SimpleLeaseView } from './SimpleLeaseView'
import { SimplePaymentList } from './SimplePaymentList'
import { simpleSheetFor, simpleStayActions, stayPayments } from './simpleActions'
import { INPUT_ONLY_HOME } from '../../app/inputOnly'
import type { Invoice, LeaseAddon, Payment } from '../../types/db'
import { PAYMENT_METHOD_LABEL, PERIOD_TYPE_LABEL, PERIOD_UNIT_LABEL } from '../../types/db'
import { depositBalance, invoiceUnitLabel, isChargeInvoice, outstandingFor, paidAmountFor, paymentKindLabel, summarizeLeaseBilling } from '../../domain/billing'
import { formatCheckout, formatDate, formatRupiah, formatStay, todayISO, whatsappLink } from '../../lib/format'
import { useOrg } from '../../hooks/useOrg'
import { roomWithKos } from '../properties/roomUtils'
import { isISODate } from '../reports/reportRange'
import { useLeaseData } from './useLeaseData'
import { removeDraft, saveDraft } from '../../lib/formDraft'
import { sheetNoteKey, type SheetNote } from '../quick/checkinRecovery'
import { LoadFailed } from '../intake/SimpleHome'
import { useLeaseActions } from './useLeaseActions'
import {
  agreedPriceText,
  invoiceDueText,
  invoiceTimeline,
  leaseEndDisplay,
  leaseReminderText,
  openInvoicesSorted,
  displayBillingState,
  plannedCheckoutBadge,
  priceDelta,
  priceDeltaText,
  roomPriceFor,
} from './leaseUtils'
import { ActionMenu, BillingStateBadge, InvoiceTimeline, Row, type MenuItem } from './components'
import { isLeaseReservedOn, plannedCheckoutOf } from '../../domain/occupancy'
import { DepositModal, PaymentModal } from './PaymentModal'
import { EditInvoiceModal, NextInvoiceModal } from './InvoiceFormModal'
import { EditPaymentModal } from './EditPaymentModal'
import { AddonModal, CancelLeaseModal, CheckoutModal, MoveRoomModal, describeAddon, type MoveWithNewType } from './LifecycleModals'
import { unusedPaidRent } from './moveCredit'
import { InvoiceShareModal } from '../invoices/InvoiceShareModal'
import { RedateLeaseModal } from './RedateLeaseModal'
import { CorrectionModal } from './CorrectionModal'
import { PlannedCheckoutModal } from './PlannedCheckoutModal'
import { PlateList } from './PlateInput'
import { VehiclePlateModal } from './VehiclePlateModal'
import { ChargeModal } from './ChargeModal'
import { PaymentProof } from '../proof/PaymentProof'
import { chargeTitle } from './charges'

type ModalKind = 'pay' | 'deposit' | 'invoice' | 'edit' | 'checkout' | 'cancel' | 'move' | 'addon' | 'redate' | 'keluar' | 'plate' | 'charge' | 'correct' | 'payments'
type Confirm =
  | { kind: 'void-invoice'; invoice: Invoice }
  | { kind: 'delete-invoice'; invoice: Invoice }
  | { kind: 'delete-payment'; payment: Payment }
  | { kind: 'remove-addon'; addon: LeaseAddon }

export function LeaseDetailPage() {
  const { id } = useParams<{ id: string }>()
  const data = useLeaseData()
  const actions = useLeaseActions()
  const toast = useToast()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  // SPEC 7.38: a "Hanya input" member sees only the short view, and the sheets of its buttons. A sheet that a list of the
  // first screen opened (?action=…) goes back to that list when it closes.
  const { simple } = useSimpleUi()
  const { org, properties, propertyFilterIds } = useOrg()
  const location = useLocation()
  const fromList = useRef((location.state as { from?: string } | null)?.from === 'awal' && params.has('action'))
  const leaveToList = () => {
    if (!simple || !fromList.current) return
    fromList.current = false
    // the sheet that was just saved is still on screen: this step back is the app's own
    passNextBack()
    navigate(-1)
  }
  const isAdmin = actions.isAdmin
  const today = todayISO()

  const [modal, setModal] = useState<ModalKind | null>(null)
  /** the check-out day a link named (the chat card, Catat): the sheet starts on it */
  const [linkedCheckout, setLinkedCheckout] = useState<string | undefined>(undefined)
  /** the chat message it came from said that the deposit was not given back (?deposit=belum) */
  const [depositSaidKept, setDepositSaidKept] = useState(false)
  /** SPEC 7.22: a move that changes the kind of stay, between its check-out and the new lease */
  const [pendingMove, setPendingMove] = useState<MoveWithNewType | null>(null)
  const moveDoneRef = useRef(false)
  /** SPEC 7.13: the next-invoice sheet opens as "Bayar & perpanjang" (the rent is recorded with it) */
  const [payNow, setPayNow] = useState(false)
  /** SPEC 7.15: "Catat deposit diterima" was opened from the checkout sheet, which comes back when it closes */
  const [depositFromCheckout, setDepositFromCheckout] = useState(false)
  /** SPEC 7.31: "Biaya tambahan" was opened from the checkout sheet, which comes back when it closes */
  const [chargeFromCheckout, setChargeFromCheckout] = useState(false)
  const [payInvoiceId, setPayInvoiceId] = useState<string | undefined>(undefined)
  const [editInvoice, setEditInvoice] = useState<Invoice | null>(null)
  /** Ubah pembayaran (SPEC 7.5) */
  const [editPayment, setEditPayment] = useState<Payment | null>(null)
  /** invoice shown in the "Kirim tagihan" (image to WhatsApp) modal */
  const [shareInvoice, setShareInvoice] = useState<Invoice | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [busy, setBusy] = useState(false)
  const [paymentsFilter, setPaymentsFilter] = useState<string | null>(null)

  const lease = useMemo(() => data.leases.find((l) => l.id === id), [data.leases, id])
  const leaseInvoices = useMemo(
    () => data.invoices.filter((i) => i.lease_id === id).sort((a, b) => b.period_start.localeCompare(a.period_start)),
    [data.invoices, id],
  )
  const leasePayments = useMemo(
    () => data.payments.filter((p) => p.lease_id === id).sort((a, b) => (a.paid_at === b.paid_at ? b.created_at.localeCompare(a.created_at) : b.paid_at.localeCompare(a.paid_at))),
    [data.payments, id],
  )
  const addons = useMemo(() => data.leaseAddons.filter((a) => a.lease_id === id), [data.leaseAddons, id])
  const summary = useMemo(() => (lease ? summarizeLeaseBilling(lease, data.invoices, data.payments, today) : null), [lease, data.invoices, data.payments, today])
  const deposit = useMemo(() => (lease ? depositBalance(lease, data.payments, data.expenses) : null), [lease, data.payments, data.expenses])
  const timeline = useMemo(() => (lease ? invoiceTimeline(lease, data.invoices, data.payments, today) : []), [lease, data.invoices, data.payments, today])
  const invoicesById = useMemo(() => new Map(leaseInvoices.map((i) => [i.id, i])), [leaseInvoices])

  // SPEC 7.38: a "Hanya input" member's phone closes the app behind their back (the camera of a proof photo above all):
  // these sheets keep nothing typed, so they leave a note while open that the first screen reads; saved or closed by hand,
  // it goes
  const noteSheet = useCallback(
    (kind: SheetNote['kind']) => {
      if (!simple || !lease) return
      const note: SheetNote = { kind, bills: leaseInvoices.map((i) => i.id), payments: stayPayments(lease, leaseInvoices, data.payments).map((p) => p.id) }
      saveDraft(sheetNoteKey(org.id, lease.id), note)
    },
    [simple, lease, leaseInvoices, data.payments, org.id],
  )
  const dropSheetNote = () => {
    if (simple && lease) removeDraft(sheetNoteKey(org.id, lease.id))
  }

  const sheetKind: SheetNote['kind'] | null =
    modal === 'invoice' && payNow
      ? 'perpanjang'
      : modal === 'charge'
        ? 'biaya'
        : modal === 'deposit'
          ? 'jaminan'
          : modal === 'checkout'
            ? 'checkout'
            : modal === 'correct'
              ? 'koreksi'
              : null
  // written once per sheet opened: a later refresh must not make what this sheet saved look as if it had been there
  useEffect(() => {
    if (sheetKind) noteSheet(sheetKind)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetKind])

  // Deep links from other modules: /sewa/:id?action=bayar|tagih|bayar-perpanjang|checkout|pindah|koreksi
  useEffect(() => {
    const action = params.get('action')
    if (!action || !lease) return
    // which sheets there are depends on the bills and payments too: not before they are all here
    if (simple && data.isPending) return
    const day = params.get('tanggal')
    setLinkedCheckout(action === 'checkout' && isISODate(day) ? day : undefined)
    setDepositSaidKept(action === 'checkout' && params.get('deposit') === 'belum')
    if (simple) {
      const sheet = simpleSheetFor(action, simpleStayActions(lease, leaseInvoices, data.payments, actions.canEditLeaseTerms, todayISO()))
      if (sheet === 'invoice') setPayNow(true)
      if (sheet) setModal(sheet)
      // nothing opened, so nothing will close: this is the short view, not a stop on the way back to the list
      else fromList.current = false
    } else if (action === 'bayar' && lease.status !== 'cancelled') setModal('pay')
    else if (action === 'tagih' && lease.status !== 'cancelled') {
      setPayNow(false)
      setModal('invoice')
    } else if (action === 'bayar-perpanjang' && lease.status === 'active') {
      setPayNow(true)
      setModal('invoice')
    } else if (action === 'checkout' && lease.status === 'active') setModal('checkout')
    else if (action === 'pindah' && lease.status === 'active') setModal('move')
    else if (action === 'koreksi' && actions.canEditLeaseTerms && lease.status !== 'cancelled') setModal('correct')
    const next = new URLSearchParams(params)
    next.delete('action')
    next.delete('tanggal')
    next.delete('deposit')
    setParams(next, { replace: true })
  }, [params, lease, leaseInvoices, data.payments, data.isPending, setParams, actions.canEditLeaseTerms, simple])

  if (data.isPending) return <LoadingState />
  if (data.error) return simple ? <LoadFailed onBack={() => navigate(INPUT_ONLY_HOME)} /> : <ErrorState error={data.error} />
  if (!lease || !summary || !deposit) {
    return (
      <EmptyState
        title="Sewa tidak ditemukan"
        description="Sewa mungkin sudah dihapus atau tautan salah."
        action={
          <Button variant="outline" onClick={() => navigate(simple ? INPUT_ONLY_HOME : '/sewa')}>
            {simple ? 'Kembali ke awal' : 'Kembali ke daftar sewa'}
          </Button>
        }
      />
    )
  }

  const room = data.roomById.get(lease.room_id)
  const tenant = data.tenantById.get(lease.tenant_id)
  const property = data.propertyById.get(lease.property_id)
  const isActive = lease.status === 'active'
  // 'Check-out <end_date + 1>' (active) / 'Checkout <checkout_date>' (ended) / 'Berakhir …' (cancelled), SPEC 7.3
  const leaseEnd = leaseEndDisplay(lease)
  // Rencana keluar (SPEC 7.8): the day the tenant said he leaves (active leases only)
  const planned = plannedCheckoutOf(lease)
  const plannedBadge = planned ? plannedCheckoutBadge(planned, today) : null
  // SPEC 5.4: the room's current rate for the lease's type is the 'harga standar'.
  const standardPrice = roomPriceFor(room, lease.period_type)
  // SPEC 7.38.5: a cancelled stay owes nothing, also not the rest of a part-paid bill (its money stays recorded)
  const isCancelled = lease.status === 'cancelled'
  const restOf = (inv: Invoice) => (isCancelled ? 0 : outstandingFor(inv, data.payments))
  const openInvoices = isCancelled ? [] : openInvoicesSorted(lease.id, leaseInvoices, data.payments)
  // SPEC 7.31: what the tenant still owes = rent + open charges (the summary keeps charges apart)
  const owed = summary.outstanding + summary.chargesOutstanding
  // SPEC 7.33.5: an active lease that still owes something: recording the payment is the main action, the next bill the second
  const payFirst = isActive && owed > 0 && openInvoices.length > 0
  // A freshly issued invoice (NextInvoiceModal.onCreated) may not be in the query cache yet: fall back to the inserted row.
  const sharedInvoice = shareInvoice ? (leaseInvoices.find((i) => i.id === shareInvoice.id) ?? shareInvoice) : null

  // WhatsApp reminder: the oldest open invoice, or the next period when nothing is open (shared with the list rows).
  const reminder = leaseReminderText({ lease, tenant, room, property, invoices: leaseInvoices, orgInvoices: data.orgInvoices, payments: data.payments, addons })
  const waLink = reminder ? whatsappLink(tenant?.phone, reminder) : null

  const openPay = (invoiceId?: string) => {
    setPayInvoiceId(invoiceId)
    setModal('pay')
  }
  /** "Buat tagihan berikutnya" (pay = false) or "Bayar & perpanjang" (SPEC 7.13) */
  const openNextInvoice = (pay: boolean) => {
    setPayNow(pay)
    setModal('invoice')
  }

  const runConfirm = async () => {
    if (!confirm) return
    setBusy(true)
    try {
      switch (confirm.kind) {
        case 'void-invoice':
          await actions.voidInvoice(confirm.invoice, lease, leaseInvoices, data.payments)
          toast.success(`Tagihan ${confirm.invoice.invoice_number} dibatalkan.`)
          break
        case 'delete-invoice':
          await actions.deleteInvoice(confirm.invoice, lease, leaseInvoices, data.payments)
          toast.success('Tagihan dihapus.')
          break
        case 'delete-payment':
          await actions.deletePayment(confirm.payment)
          toast.success('Pembayaran dihapus; status tagihan diperbarui.')
          break
        case 'remove-addon':
          await actions.removeAddon(confirm.addon)
          toast.success('Add-on dihapus. Tagihan yang sudah ada tidak berubah.')
          break
      }
      setConfirm(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memproses.')
    } finally {
      setBusy(false)
    }
  }

  // SPEC 7.31: every member; also after checkout (damage found later), never on a cancelled lease
  const chargeItem: MenuItem = {
    label: 'Biaya tambahan',
    hint: 'Late checkout, kerusakan, dll.',
    icon: <ReceiptText className="h-4 w-4" />,
    onClick: () => setModal('charge'),
  }
  const menuItems: MenuItem[] = []
  if (isActive) {
    menuItems.push({ label: 'Perpanjang', hint: 'Buat tagihan periode berikutnya', icon: <CalendarPlus className="h-4 w-4" />, onClick: () => openNextInvoice(false) })
    menuItems.push({ label: 'Bayar & perpanjang', hint: 'Tagihan periode berikutnya, langsung lunas', icon: <Wallet className="h-4 w-4" />, onClick: () => openNextInvoice(true) })
    // Order (SPEC 7.33.5): what the front desk does daily first, rarely used and risky things last.
    // Staff may check out (SPEC 6.2; the modal explains when future invoices need an admin).
    menuItems.push({ label: 'Checkout', hint: 'Penyewa keluar; selesaikan jaminan', icon: <DoorOpen className="h-4 w-4" />, onClick: () => setModal('checkout') })
    menuItems.push(chargeItem)
    // SPEC 7.26: also for a lease made without a deposit (a daily or weekly check-in whose guest pays one after all)
    menuItems.push({ label: 'Catat deposit diterima', icon: <PiggyBank className="h-4 w-4" />, onClick: () => setModal('deposit') })
    menuItems.push({ label: 'Pindah kamar', hint: 'Juga pindah sambil ganti harian/mingguan/bulanan', icon: <ArrowLeftRight className="h-4 w-4" />, onClick: () => setModal('move') })
    // SPEC 7.8: a monthly tenant rolls on until he says he leaves; front-desk work, so staff may record it too
    if (lease.period_type === 'monthly' || planned) {
      menuItems.push({
        label: 'Rencana keluar',
        hint: planned ? `Keluar ${formatDate(planned)} · ubah atau batalkan` : 'Penyewa bilang mau keluar? Catat tanggalnya',
        icon: <LogOut className="h-4 w-4" />,
        onClick: () => setModal('keluar'),
      })
    }
    // SPEC 7.11: front-desk work too; the same sheet as the pencil in Info sewa
    menuItems.push({
      label: 'No. kendaraan',
      hint: lease.vehicle_plate ? `${lease.vehicle_plate} · ubah atau kosongkan` : 'Catat plat motor/mobil penyewa',
      icon: <Car className="h-4 w-4" />,
      onClick: () => setModal('plate'),
    })
    // SPEC 7.6: moves the whole billing schedule; a correction (the hook and the database refuse other staff too)
    if (actions.canEditLeaseTerms) {
      menuItems.push({
        label: 'Ubah tanggal mulai',
        hint: 'Salah input tanggal mulai? Semua periode tagihan ikut digeser',
        icon: <CalendarClock className="h-4 w-4" />,
        onClick: () => setModal('redate'),
      })
    }
    // 'Batalkan sewa' voids invoices: admin only.
    if (isAdmin) menuItems.push({ label: 'Batalkan sewa', hint: 'Sewa tidak pernah berjalan', icon: <Ban className="h-4 w-4" />, danger: true, onClick: () => setModal('cancel') })
  } else if (lease.status === 'ended') {
    menuItems.push(chargeItem)
  }

  const invoiceMenu = (inv: Invoice): MenuItem[] => {
    const paid = paidAmountFor(inv.id, data.payments)
    const payable = inv.status !== 'void' && restOf(inv) > 0
    const items: MenuItem[] = [{ label: 'Bayar', icon: <Wallet className="h-4 w-4" />, disabled: !payable, onClick: () => openPay(inv.id) }]
    if (inv.status !== 'void') {
      items.push({ label: 'Kirim tagihan', hint: 'Gambar tagihan ke WhatsApp', icon: <Share2 className="h-4 w-4" />, onClick: () => setShareInvoice(inv) })
    }
    items.push({ label: 'Lihat pembayaran', onClick: () => setPaymentsFilter(inv.id) })
    if (actions.canUpdateInvoices && inv.status !== 'void') {
      const history = isAdmin ? ' · riwayat' : ''
      items.push({
        label: 'Ubah',
        hint: `${isChargeInvoice(inv) ? 'Keterangan, jumlah, diskon' : 'Harga sewa, listrik, denda, diskon, catatan'}${history}`,
        onClick: () => {
          setEditInvoice(inv)
          setModal('edit')
        },
      })
    }
    if (isAdmin && inv.status !== 'void') {
      items.push({ label: 'Batalkan tagihan', hint: paid > 0 ? 'Sudah ada pembayaran' : 'Nomor tetap tercatat', danger: true, disabled: paid > 0, onClick: () => setConfirm({ kind: 'void-invoice', invoice: inv }) })
      items.push({ label: 'Hapus', hint: paid > 0 ? 'Sudah ada pembayaran' : 'Lebih disarankan: batalkan', danger: true, disabled: paid > 0, onClick: () => setConfirm({ kind: 'delete-invoice', invoice: inv }) })
    }
    return items
  }

  const invoiceColumns: Column<Invoice>[] = [
    {
      key: 'number',
      header: 'Nomor',
      render: (inv) => <span className="font-mono text-xs text-slate-900">{inv.invoice_number}</span>,
    },
    {
      key: 'period',
      header: 'Periode',
      hideOnMobile: true,
      // SPEC 7.31: a charge is one day with a keterangan, not a period of nights
      render: (inv) =>
        isChargeInvoice(inv) ? (
          <span>
            <span className="break-words" data-testid="invoice-charge-title">
              {chargeTitle(inv)}
            </span>
            <span className="block text-xs text-slate-500">{formatDate(inv.period_start)}</span>
          </span>
        ) : (
          <span>
            {formatStay(inv.period_start, inv.period_end)}
            <span className="block text-xs text-slate-500">{`${inv.quantity} ${invoiceUnitLabel(inv, lease)}`}</span>
          </span>
        ),
    },
    {
      key: 'due',
      header: 'Jatuh tempo',
      hideOnMobile: true,
      render: (inv) => (inv.status === 'paid' ? <span className="text-emerald-700">{invoiceDueText(inv, data.payments)}</span> : formatDate(inv.due_date)),
    },
    { key: 'total', header: 'Total', align: 'right', render: (inv) => formatRupiah(inv.total_amount) },
    { key: 'paid', header: 'Dibayar', align: 'right', hideOnMobile: true, render: (inv) => formatRupiah(paidAmountFor(inv.id, data.payments)) },
    {
      key: 'rest',
      header: 'Sisa',
      align: 'right',
      render: (inv) => {
        const rest = restOf(inv)
        return <span className={clsx(rest > 0 && 'font-medium text-red-700')}>{formatRupiah(rest)}</span>
      },
    },
    { key: 'status', header: 'Status', render: (inv) => <InvoiceStatusBadge status={inv.status} /> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (inv) => <ActionMenu items={invoiceMenu(inv)} label={`Aksi tagihan ${inv.invoice_number}`} />,
    },
  ]

  const shownPayments = paymentsFilter ? leasePayments.filter((p) => p.invoice_id === paymentsFilter) : leasePayments
  const invoiceNumber = (invId: string | null) => leaseInvoices.find((i) => i.id === invId)?.invoice_number

  const pageBody = (
    <>
      <div className="mb-2">
        <BackLink to="/sewa" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-brand-700">
          <ArrowLeft className="h-4 w-4" /> Semua sewa
        </BackLink>
      </div>
      <PageHeader
        title={`Kamar ${room?.name ?? '?'}`}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{property?.name ?? '-'}</span>
            <span aria-hidden>·</span>
            {!tenant ? (
              <span>Penyewa tidak ditemukan</span>
            ) : (
              <Link to={`/penyewa/${tenant.id}`} className="font-medium text-brand-700 hover:underline">
                {tenant.full_name}
              </Link>
            )}
            <LeaseStatusBadge status={lease.status} />
            {/* a booking that has not started (SPEC 2a, 7.7): the same word as the room board and Kos & Kamar */}
            {isLeaseReservedOn(lease, today) && <Badge tone="brand">Dipesan · mulai {formatDate(lease.start_date, 'd MMM')}</Badge>}
            {isActive && <BillingStateBadge state={displayBillingState(lease, summary, today)} />}
            {plannedBadge && (
              <span data-testid="planned-checkout-badge">
                <Badge tone={plannedBadge.overdue ? 'danger' : 'warning'}>{plannedBadge.text}</Badge>
              </span>
            )}
          </span>
        }
        actions={
          <>
            {waLink && (
              <a href={waLink} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 text-sm font-medium text-emerald-800 hover:bg-emerald-100" title="Kirim pengingat via WhatsApp">
                <MessageCircle className="h-4 w-4" /> <span className="hidden sm:inline">Pengingat WA</span>
              </a>
            )}
            {/* nothing open to pay: the tenant pays the next period (SPEC 7.13) instead of a greyed-out button */}
            {isActive && openInvoices.length === 0 ? (
              <Button variant="secondary" icon={<Wallet className="h-4 w-4" />} onClick={() => openNextInvoice(true)}>
                Bayar &amp; perpanjang
              </Button>
            ) : (
              (isActive || owed > 0) && (
                <Button
                  variant={payFirst ? 'primary' : 'secondary'}
                  data-testid={payFirst ? 'lease-primary-action' : undefined}
                  icon={<Wallet className="h-4 w-4" />}
                  onClick={() => openPay()}
                  disabled={openInvoices.length === 0}
                >
                  Catat pembayaran
                </Button>
              )
            )}
            {isActive && (
              <Button
                variant={payFirst ? 'secondary' : 'primary'}
                data-testid={payFirst ? undefined : 'lease-primary-action'}
                icon={<FilePlus2 className="h-4 w-4" />}
                onClick={() => openNextInvoice(false)}
              >
                Buat tagihan berikutnya
              </Button>
            )}
            {/* SPEC 7.37: owner/admin and staff with "Boleh koreksi harga & tanggal", also after the check-out */}
            {actions.canEditLeaseTerms && lease.status !== 'cancelled' && (
              <Button variant="outline" icon={<Pencil className="h-4 w-4" />} onClick={() => setModal('correct')}>
                Koreksi harga / tanggal
              </Button>
            )}
            <ActionMenu items={menuItems} label="Aksi sewa" trigger={<span className="inline-flex h-10 items-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">Lainnya ▾</span>} />
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {/* paid / billed through = last nights; shown as the check-out day (SPEC 7.3) */}
        <StatCard
          label="Dibayar s/d"
          value={summary.paidThrough ? formatCheckout(summary.paidThrough) : '-'}
          sub={summary.coveredThrough ? `Ditagih s/d ${formatCheckout(summary.coveredThrough)}` : 'Belum ada tagihan'}
        />
        <StatCard
          label="Sisa tagihan"
          value={formatRupiah(owed)}
          tone={owed > 0 ? 'negative' : 'positive'}
          sub={
            (isActive && summary.nextDueDate) || summary.chargesOutstanding > 0 ? (
              <>
                {isActive && summary.nextDueDate && <span className="block">Jatuh tempo {formatDate(summary.nextDueDate)}</span>}
                {summary.chargesOutstanding > 0 && (
                  <span className="block" data-testid="charges-outstanding">
                    termasuk biaya tambahan {formatRupiah(summary.chargesOutstanding)}
                  </span>
                )}
              </>
            ) : undefined
          }
        />
        <StatCard
          label="Deposit dipegang"
          value={formatRupiah(deposit.held)}
          tone={deposit.shortfall > 0 ? 'warning' : 'default'}
          sub={`Diterima ${formatRupiah(deposit.received)} · dipotong ${formatRupiah(deposit.applied)} · dikembalikan ${formatRupiah(deposit.returned)}${deposit.shortfall > 0 ? ` · belum diterima ${formatRupiah(deposit.shortfall)}` : ''}`}
        />
        <StatCard label={leaseEnd.label} value={leaseEnd.date} sub={`Mulai ${formatDate(lease.start_date)}`} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title="Info sewa" />
          <CardBody className="space-y-1.5">
            <Row label="Periode" value={`${PERIOD_TYPE_LABEL[lease.period_type]} · ${formatRupiah(lease.price_per_period)}/${PERIOD_UNIT_LABEL[lease.period_type]}`} />
            <p className="text-right text-xs text-slate-500" data-testid="agreed-price">
              {agreedPriceText(lease.price_per_period, standardPrice)}
              {priceDeltaText(priceDelta(lease.price_per_period, standardPrice)) && (
                <span className="ml-1 font-medium text-slate-700">({priceDeltaText(priceDelta(lease.price_per_period, standardPrice))})</span>
              )}
            </p>
            <Row label="Mulai" value={formatDate(lease.start_date)} />
            <Row label={leaseEnd.label} value={leaseEnd.date} />
            {planned && <Row label="Rencana keluar" value={formatDate(planned)} />}
            <Row label="Deposit disepakati" value={formatRupiah(lease.deposit_amount)} />
            <Row label="Penyewa" value={tenant?.phone ?? '-'} />
            {/* SPEC 7.11: shown on the room board too; changed while the stay is active, an ended stay keeps it as history */}
            {(isActive || lease.vehicle_plate) && (
              <Row
                label="No. kendaraan"
                value={
                  <span className="inline-flex items-center gap-1">
                    <span data-testid="lease-vehicle-plate" className={lease.vehicle_plate ? 'font-medium' : 'text-slate-400'}>
                      {lease.vehicle_plate ? <PlateList value={lease.vehicle_plate} /> : 'Belum diisi'}
                    </span>
                    {isActive && (
                      <button
                        type="button"
                        onClick={() => setModal('plate')}
                        aria-label={lease.vehicle_plate ? 'Ubah no. kendaraan' : 'Isi no. kendaraan'}
                        className="-my-1.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-brand-700 hover:bg-brand-50"
                      >
                        <Pencil className="h-4 w-4" aria-hidden />
                      </button>
                    )}
                  </span>
                }
              />
            )}
            {lease.notes && <p className="whitespace-pre-wrap border-t border-slate-100 pt-2 text-xs text-slate-600">{lease.notes}</p>}
          </CardBody>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title="Linimasa tagihan" subtitle="Periode yang sudah ditagih; celah berarti ada hari yang belum ditagih." />
          <CardBody>
            <InvoiceTimeline segments={timeline} today={today} />
          </CardBody>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader
          title={`Tagihan (${leaseInvoices.length})`}
          action={
            isActive ? (
              <Button size="sm" variant="outline" icon={<FilePlus2 className="h-4 w-4" />} onClick={() => openNextInvoice(false)}>
                Buat tagihan
              </Button>
            ) : undefined
          }
        />
        <CardBody className="px-0 py-0">
          {/* SPEC 7.28: beside the sidebar a tablet in portrait leaves ~540px, too narrow for the table: the list until lg */}
          <div className="hidden lg:block [&>div]:rounded-none [&>div]:border-0">
            <DataTable columns={invoiceColumns} rows={leaseInvoices} rowKey={(i) => i.id} emptyMessage="Belum ada tagihan untuk sewa ini." />
          </div>
          <ul className="divide-y divide-slate-100 lg:hidden">
            {leaseInvoices.length === 0 && <li className="px-4 py-8 text-center text-sm text-slate-500">Belum ada tagihan untuk sewa ini.</li>}
            {leaseInvoices.map((inv) => {
              const rest = restOf(inv)
              return (
                <li key={inv.id} className="flex items-start gap-2 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-mono text-xs text-slate-900">{inv.invoice_number}</span>
                      <InvoiceStatusBadge status={inv.status} />
                    </p>
                    {isChargeInvoice(inv) ? (
                      <p className="text-xs text-slate-500">
                        <span className="break-words font-medium text-slate-700" data-testid="invoice-charge-title">
                          {chargeTitle(inv)}
                        </span>{' '}
                        · {formatDate(inv.period_start)}
                        {inv.status === 'paid' && ` · ${invoiceDueText(inv, data.payments)}`}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-500">
                        {formatStay(inv.period_start, inv.period_end)} · {inv.quantity} {invoiceUnitLabel(inv, lease)} · {invoiceDueText(inv, data.payments)}
                      </p>
                    )}
                    <p className="mt-0.5 text-sm tabular-nums">
                      <span className="text-slate-800">{formatRupiah(inv.total_amount)}</span>
                      {inv.status !== 'void' && (
                        <span className={clsx('ml-2', rest > 0 ? 'font-medium text-red-700' : 'text-emerald-700')}>{rest > 0 ? `sisa ${formatRupiah(rest)}` : isCancelled && inv.status !== 'paid' ? 'tidak ditagih lagi' : 'lunas'}</span>
                      )}
                    </p>
                  </div>
                  <ActionMenu items={invoiceMenu(inv)} label={`Aksi tagihan ${inv.invoice_number}`} />
                </li>
              )
            })}
          </ul>
        </CardBody>
      </Card>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title={`Pembayaran (${leasePayments.length})`}
            subtitle={
              paymentsFilter ? (
                <span>
                  Menampilkan pembayaran {invoiceNumber(paymentsFilter) ?? ''} ·{' '}
                  <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setPaymentsFilter(null)}>
                    tampilkan semua
                  </button>
                </span>
              ) : (
                'Termasuk deposit dan pemasukan lain untuk sewa ini.'
              )
            }
            action={
              (isActive || owed > 0) && openInvoices.length > 0 ? (
                <Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => openPay()}>
                  Catat
                </Button>
              ) : undefined
            }
          />
          <CardBody className="px-0 py-0">
            {shownPayments.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-slate-500">Belum ada pembayaran.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {shownPayments.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-x-2 text-slate-900">
                        <span className="font-medium">{formatDate(p.paid_at)}</span>
                        <span className="text-slate-500" data-testid="payment-kind">
                          {paymentKindLabel(p, invoicesById)}
                        </span>
                        <span className={clsx('rounded-full px-1.5 py-0.5 text-xs', p.method === 'deposit' ? 'bg-violet-100 text-violet-800' : 'bg-slate-100 text-slate-700')}>{PAYMENT_METHOD_LABEL[p.method]}</span>
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {[invoiceNumber(p.invoice_id), p.notes].filter(Boolean).join(' · ') || '—'}
                      </p>
                      <PaymentProof
                        payment={p}
                        onMarkChecked={
                          isAdmin
                            ? () => actions.markProofChecked(p, leasePayments).catch((err: unknown) => toast.error(err instanceof Error ? err.message : 'Gagal menandai bukti.'))
                            : undefined
                        }
                      />
                    </div>
                    <span className={clsx('shrink-0 tabular-nums font-semibold', p.kind === 'deposit' ? 'text-slate-700' : 'text-emerald-700')}>{formatRupiah(p.amount)}</span>
                    {actions.canUpdatePayments && (
                      <button type="button" aria-label="Ubah pembayaran" onClick={() => setEditPayment(p)} className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-brand-700">
                        <Pencil className="h-4 w-4" />
                      </button>
                    )}
                    {isAdmin && (
                      <button type="button" aria-label="Hapus pembayaran" onClick={() => setConfirm({ kind: 'delete-payment', payment: p })} className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title={`Add-on (${addons.length})`}
            subtitle="Berlaku untuk tagihan berikutnya."
            action={
              isActive ? (
                <Button size="sm" variant="outline" icon={<Plus className="h-4 w-4" />} onClick={() => setModal('addon')}>
                  Tambah
                </Button>
              ) : undefined
            }
          />
          <CardBody className="px-0 py-0">
            {addons.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-slate-500">Tidak ada add-on.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {addons.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-slate-900">{a.name}</p>
                      <p className="text-xs text-slate-500">{describeAddon(a)}</p>
                    </div>
                    {isActive && (
                      <button type="button" aria-label={`Hapus add-on ${a.name}`} onClick={() => setConfirm({ kind: 'remove-addon', addon: a })} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>

    </>
  )

  const may = simple ? simpleStayActions(lease, leaseInvoices, data.payments, actions.canEditLeaseTerms, today) : null
  // SPEC 7.38: her screen, sheets and sentences name the kos too when two kos are shown
  const roomName = room && simple ? roomWithKos(room, properties, propertyFilterIds) : room?.name
  const namedRoom = room && roomName !== room.name ? { ...room, name: roomName! } : room
  /** "Kamar D10 · Nama": a wrong card tapped is seen in the title of every sheet of the short view */
  const about = [`Kamar ${roomName ?? '?'}`, tenant?.full_name].filter(Boolean).join(' · ')

  return (
    <>
      {may ? (
        <SimpleLeaseView
          lease={lease}
          roomName={roomName ?? '?'}
          tenantName={tenant?.full_name}
          owed={owed}
          depositHeld={deposit.held}
          addons={addons}
          onPay={may.pay ? () => openPay() : null}
          onPayNext={may.payNext ? () => openNextInvoice(true) : null}
          deposit={may.deposit ? { due: deposit.shortfall, onReceive: () => setModal('deposit') } : null}
          onCharge={may.charge ? () => setModal('charge') : null}
          onCheckout={may.checkout ? () => setModal('checkout') : null}
          onCorrect={may.correct ? () => setModal('correct') : null}
          onEditPayments={may.editPayments ? () => setModal('payments') : null}
        />
      ) : (
        pageBody
      )}

      {/* Modals */}
      <PaymentModal
        open={modal === 'pay'}
        onClose={() => setModal(null)}
        lease={lease}
        invoices={leaseInvoices}
        payments={data.payments}
        expenses={data.expenses}
        property={property}
        room={room}
        roomLabel={roomName}
        tenant={tenant}
        actions={actions}
        defaultInvoiceId={payInvoiceId}
      />
      <DepositModal
        open={modal === 'deposit'}
        onClose={() => {
          dropSheetNote()
          setModal(depositFromCheckout ? 'checkout' : null)
          setDepositFromCheckout(false)
        }}
        lease={lease}
        payments={data.payments}
        expenses={data.expenses}
        actions={actions}
        roomName={roomName}
        tenantName={tenant?.full_name}
        partOfCheckout={depositFromCheckout}
      />
      {/* the fresh bill opens straight in the share modal so the owner can send it in one tap */}
      <NextInvoiceModal
        open={modal === 'invoice'}
        onClose={() => {
          dropSheetNote()
          setModal(null)
        }}
        lease={lease}
        room={namedRoom}
        addons={addons}
        leaseInvoices={leaseInvoices}
        orgInvoices={data.orgInvoices}
        payments={data.payments}
        expenses={data.expenses}
        actions={actions}
        // sending a bill is not theirs, also when the payment made with it failed
        onCreated={simple ? undefined : setShareInvoice}
        payNow={payNow}
        tenantName={tenant?.full_name}
      />
      {sharedInvoice && (
        <InvoiceShareModal
          open
          onClose={() => setShareInvoice(null)}
          invoice={sharedInvoice}
          lease={lease}
          tenant={tenant}
          room={room}
          property={property}
          payments={data.payments}
          leaseAddons={addons}
        />
      )}
      {may?.editPayments && modal === 'payments' && !editPayment && (
        <SimplePaymentList
          title={`Ubah pembayaran · ${about}`}
          payments={stayPayments(lease, leaseInvoices, data.payments)}
          invoices={leaseInvoices}
          onPick={setEditPayment}
          onClose={() => setModal(null)}
        />
      )}
      <EditPaymentModal
        payment={editPayment}
        // back to the list it was picked from (the short view); saved, that list goes too
        onClose={() => setEditPayment(null)}
        onSaved={() => {
          setEditPayment(null)
          setModal(null)
        }}
        lease={lease}
        invoices={leaseInvoices}
        payments={data.payments}
        expenses={data.expenses}
        actions={actions}
        roomName={roomName}
        tenantName={tenant?.full_name}
      />
      <CheckoutModal
        open={modal === 'checkout'}
        onClose={() => {
          // "Pakai dulu" already moved the tenant: say what is left when the checkout step is put off
          if (pendingMove?.mode === 'useFirst' && !moveDoneRef.current) {
            toast.error(`Pindah ke kamar ${pendingMove.room.name} sudah dicatat, tetapi check-out ${formatDate(pendingMove.newStart, 'd MMM')} dan sewa baru belum: lakukan Check-out, lalu Sewa Baru.`)
          }
          moveDoneRef.current = false
          dropSheetNote()
          setModal(null)
          setPendingMove(null)
          setLinkedCheckout(undefined)
          setDepositSaidKept(false)
          if (!pendingMove) leaveToList()
        }}
        roomName={roomName}
        tenantName={tenant?.full_name}
        notice={
          pendingMove?.mode === 'useFirst'
            ? `Langkah 2 dari 3: check-out sewa lama tanggal ${formatDate(pendingMove.newStart, 'd MMM')} (sehari setelah malam terbayar terakhir). Sesudahnya form Sewa Baru terbuka.`
            : pendingMove?.mode === 'credit'
              ? `Sisa ${pendingMove.unusedNights} malam terbayar (${formatRupiah(pendingMove.credit)}) dipotong dari tagihan sewa baru: jangan dicatat lagi sebagai Pengembalian Sewa.`
              : undefined
        }
        initialDate={pendingMove?.newStart ?? linkedCheckout}
        depositSaidKept={depositSaidKept}
        // SPEC 7.22: the second step of a move that changes the kind of stay: the new lease, in the Sewa baru form
        onDone={(checkoutDate) => {
          if (!pendingMove) return
          moveDoneRef.current = true
          toast.success(`Langkah 2: buat sewa ${PERIOD_TYPE_LABEL[pendingMove.periodType].toLowerCase()} di kamar ${pendingMove.room.name}.`)
          // SPEC 7.24: 'credit' takes the unused paid nights off the new stay's first invoice
          // counted again for the day the checkout was really dated (it can be edited in the sheet): whatever is paid
          // from that day on comes off the new stay, so no night is paid twice and none is credited twice
          const left = pendingMove.mode === 'none' ? null : unusedPaidRent(lease.id, leaseInvoices, data.payments, checkoutDate)
          const credit = left && left.amount > 0 ? `&potong=${left.amount}&malam=${left.nights}` : ''
          navigate(`/sewa/baru?tenant=${lease.tenant_id}&room=${pendingMove.room.id}&jenis=${pendingMove.periodType}&mulai=${checkoutDate}${credit}`)
        }}
        lease={lease}
        invoices={leaseInvoices}
        payments={data.payments}
        expenses={data.expenses}
        actions={actions}
        onRecordDeposit={() => {
          setDepositFromCheckout(true)
          setModal('deposit')
        }}
        onAddCharge={() => {
          setChargeFromCheckout(true)
          setModal('charge')
        }}
      />
      {modal === 'charge' && lease.status !== 'cancelled' && (
        <ChargeModal
          lease={lease}
          tenantName={tenant?.full_name ?? 'Penyewa'}
          roomName={roomName ?? '?'}
          orgInvoices={data.orgInvoices}
          payments={data.payments}
          expenses={data.expenses}
          actions={actions}
          partOfCheckout={chargeFromCheckout}
          onClose={() => {
            dropSheetNote()
            // back to the checkout sheet when it was opened from there, so the settlement sees the open charge
            setModal(chargeFromCheckout && isActive ? 'checkout' : null)
            setChargeFromCheckout(false)
          }}
        />
      )}
      {modal === 'correct' && actions.canEditLeaseTerms && lease.status !== 'cancelled' && (
        <CorrectionModal
          onClose={() => {
            dropSheetNote()
            setModal(null)
            leaveToList()
          }}
          lease={lease}
          invoices={leaseInvoices}
          payments={data.payments}
          expenses={data.expenses}
          addons={addons}
          leases={data.leases}
          tenants={data.tenants}
          room={namedRoom}
          actions={actions}
        />
      )}

      {/* SPEC 7.38: what only the detailed page offers: never for a "Hanya input" member, whatever opened it */}
      {!simple && (
        <>
          <EditInvoiceModal open={modal === 'edit'} onClose={() => setModal(null)} invoice={editInvoice} payments={data.payments} actions={actions} roomName={room?.name} tenantName={tenant?.full_name} />
          <CancelLeaseModal open={modal === 'cancel'} onClose={() => setModal(null)} lease={lease} invoices={leaseInvoices} payments={data.payments} expenses={data.expenses} actions={actions} />
          <MoveRoomModal
            open={modal === 'move'}
            onClose={() => setModal(null)}
            lease={lease}
            rooms={data.rooms}
            leases={data.leases}
            currentRoom={room}
            tenantName={tenant?.full_name}
            actions={actions}
            invoices={leaseInvoices}
            payments={data.payments}
            onChangeType={async (move) => {
              // SPEC 7.24 "Pakai dulu": the tenant changes rooms now on this lease and uses up the paid nights there; the
              // check-out that follows is dated the day after the last paid night
              if (move.mode === 'useFirst') {
                try {
                  await actions.moveRoom(lease, room, move.room, null, move.date, { checkoutFollows: true })
                  toast.success(`Pindah ke kamar ${move.room.name} dicatat. Lanjut: check-out ${formatDate(move.newStart, 'd MMM')}, lalu sewa baru.`)
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : 'Gagal memindahkan kamar.')
                  return
                }
              }
              setPendingMove(move)
              setModal('checkout')
            }}
          />
          <AddonModal open={modal === 'addon'} onClose={() => setModal(null)} lease={lease} catalog={data.addonCatalog} actions={actions} />
          {modal === 'keluar' && isActive && (
            <PlannedCheckoutModal lease={lease} tenantName={tenant?.full_name ?? 'Penyewa'} roomName={room?.name ?? '?'} actions={actions} onClose={() => setModal(null)} />
          )}
          {modal === 'plate' && isActive && (
            <VehiclePlateModal lease={lease} tenantName={tenant?.full_name ?? 'Penyewa'} roomName={room?.name ?? '?'} actions={actions} onClose={() => setModal(null)} />
          )}
          {modal === 'redate' && isActive && actions.canEditLeaseTerms && (
            <RedateLeaseModal
              onClose={() => setModal(null)}
              lease={lease}
              invoices={leaseInvoices}
              payments={data.payments}
              leases={data.leases}
              tenants={data.tenants}
              actions={actions}
            />
          )}
          <ConfirmDialog
            open={confirm?.kind === 'void-invoice'}
            onClose={() => setConfirm(null)}
            onConfirm={runConfirm}
            loading={busy}
            title="Batalkan tagihan?"
            confirmLabel="Batalkan tagihan"
            message={confirm?.kind === 'void-invoice' ? `Tagihan ${confirm.invoice.invoice_number} akan ditandai Dibatalkan. Nomor tagihan tetap tercatat dan tidak dipakai ulang.` : ''}
          />
          <ConfirmDialog
            open={confirm?.kind === 'delete-invoice'}
            onClose={() => setConfirm(null)}
            onConfirm={runConfirm}
            loading={busy}
            title="Hapus tagihan?"
            message={confirm?.kind === 'delete-invoice' ? `Tagihan ${confirm.invoice.invoice_number} akan dihapus permanen. Lebih disarankan membatalkan tagihan agar nomor tidak dipakai ulang.` : ''}
          />
          <ConfirmDialog
            open={confirm?.kind === 'delete-payment'}
            onClose={() => setConfirm(null)}
            onConfirm={runConfirm}
            loading={busy}
            title="Hapus pembayaran?"
            message={confirm?.kind === 'delete-payment' ? `Pembayaran ${formatRupiah(confirm.payment.amount)} tanggal ${formatDate(confirm.payment.paid_at)} akan dihapus dan status tagihan dihitung ulang.` : ''}
          />
          <ConfirmDialog
            open={confirm?.kind === 'remove-addon'}
            onClose={() => setConfirm(null)}
            onConfirm={runConfirm}
            loading={busy}
            title="Hapus add-on?"
            message={confirm?.kind === 'remove-addon' ? `Add-on ${confirm.addon.name} tidak akan ditagihkan lagi mulai tagihan berikutnya. Tagihan yang sudah ada tidak berubah.` : ''}
          />
        </>
      )}
    </>
  )
}
