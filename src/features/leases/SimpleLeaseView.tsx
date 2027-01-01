/**
 * A stay as a "Hanya input" member sees it (SPEC 7.38): who, which days, what is still owed, and the large buttons for
 * what they do with it (simpleActions.ts). It is all they see of a stay: the detailed lease page is closed to them.
 */
import { useNavigate, useLocation } from 'react-router'
import { ArrowLeft } from 'lucide-react'
import { INPUT_ONLY_HOME } from '../../app/inputOnly'
import { isFirstPage } from '../../app/pageTransitions'
import { Button, LeaseStatusBadge } from '../../components/ui'
import { useSettled } from '../../components/ui/useSettled'
import { isLeaseReservedOn } from '../../domain/occupancy'
import { formatDate, formatRupiah, todayISO } from '../../lib/format'
import type { Lease, LeaseAddon } from '../../types/db'
import { leaseEndDisplay } from './leaseUtils'

export function SimpleLeaseView({
  lease,
  roomName,
  tenantName,
  owed,
  depositHeld,
  addons,
  onPay,
  onPayNext,
  deposit,
  onCharge,
  onCheckout,
  onCorrect,
  onEditPayments,
}: {
  lease: Lease
  roomName: string
  tenantName: string | undefined
  owed: number
  depositHeld: number
  addons: LeaseAddon[]
  /** null = no button */
  onPay: (() => void) | null
  onPayNext: (() => void) | null
  /** uang jaminan agreed and not yet received, and the button that takes it */
  deposit?: { due: number; onReceive: () => void } | null
  onCharge: (() => void) | null
  onCheckout: (() => void) | null
  onCorrect: (() => void) | null
  onEditPayments: (() => void) | null
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const end = leaseEndDisplay(lease)
  // booked for later: nobody to check out, and the sheet would refuse every day up to the start
  const reserved = isLeaseReservedOn(lease, todayISO())
  const big = '!h-auto min-h-16 w-full py-2 !text-xl'
  // SPEC 7.38: the buttons stand where a room card was tapped: the second tap of a double tap opens nothing
  const settled = useSettled(lease.id)
  return (
    <div className="mx-auto max-w-md space-y-4" data-testid="lease-simple">
      <button
        type="button"
        // back to where they came from; a page opened directly goes to the first screen
        onClick={() => (isFirstPage(location) ? navigate(INPUT_ONLY_HOME) : navigate(-1))}
        className="flex min-h-14 items-center gap-2 rounded-lg border-2 border-slate-500 bg-white px-4 text-lg font-semibold text-slate-900"
      >
        <ArrowLeft className="h-6 w-6" aria-hidden /> Kembali
      </button>
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Kamar {roomName}</h1>
        <p className="flex flex-wrap items-center gap-2 text-lg text-slate-900">
          <span className="font-semibold break-words">{tenantName ?? 'Penyewa tidak ditemukan'}</span>
          {lease.status !== 'active' && <LeaseStatusBadge status={lease.status} />}
        </p>
      </div>
      {reserved && (
        <p className="rounded-lg border-2 border-violet-800 bg-violet-50 p-3 text-xl font-semibold text-violet-900" data-testid="lease-reserved">
          Dipesan, mulai {formatDate(lease.start_date, 'EEEE d MMM yyyy')}. Penyewa belum masuk.
        </p>
      )}
      <dl className="space-y-1 rounded-lg border-2 border-slate-300 bg-white p-4 text-lg text-slate-900">
        <div>
          <dt className="inline">Masuk: </dt>
          <dd className="inline font-semibold">{formatDate(lease.start_date, 'EEEE d MMM yyyy')}</dd>
        </div>
        <div>
          <dt className="inline">{end.label}: </dt>
          <dd className="inline font-semibold">{end.date}</dd>
        </div>
        {lease.status !== 'cancelled' && (
          <div>
            <dt>Belum dibayar</dt>
            <dd className="text-2xl font-bold">{formatRupiah(owed)}</dd>
          </div>
        )}
        {depositHeld > 0 && (
          <div>
            <dt className="inline">Uang jaminan dipegang: </dt>
            <dd className="inline font-semibold">{formatRupiah(depositHeld)}</dd>
          </div>
        )}
        {deposit && (
          <div className="font-semibold text-amber-900" data-testid="lease-deposit-due">
            <dt className="inline">Uang jaminan belum diterima: </dt>
            <dd className="inline">{formatRupiah(deposit.due)}</dd>
          </div>
        )}
        {addons.length > 0 && (
          <div>
            <dt className="inline">Tambahan: </dt>
            <dd className="inline">{addons.map((a) => a.name).join(', ')}</dd>
          </div>
        )}
      </dl>
      <div className="space-y-3" inert={!settled}>
        {onPay && (
          <Button className={big} onClick={onPay}>
            Terima pembayaran
          </Button>
        )}
        {onPayNext && (
          <Button className={big} onClick={onPayNext}>
            Bayar &amp; perpanjang
          </Button>
        )}
        {deposit && (
          <Button variant="secondary" className={`${big} border-2 border-brand-800`} onClick={deposit.onReceive}>
            Terima uang jaminan
          </Button>
        )}
        {onCharge && (
          <Button variant="secondary" className={`${big} border-2 border-brand-800`} onClick={onCharge}>
            Tambah biaya
          </Button>
        )}
        {onCheckout && !reserved && (
          <Button variant="secondary" className={`${big} border-2 border-brand-800`} onClick={onCheckout}>
            Check-out penyewa
          </Button>
        )}
        {onCorrect && (
          <Button variant="secondary" className={`${big} border-2 border-brand-800`} onClick={onCorrect}>
            Ubah check-in
          </Button>
        )}
        {onEditPayments && (
          <Button variant="secondary" className={`${big} border-2 border-brand-800`} onClick={onEditPayments}>
            Ubah pembayaran
          </Button>
        )}
      </div>
    </div>
  )
}
