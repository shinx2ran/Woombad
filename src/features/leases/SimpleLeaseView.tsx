/**
 * A stay as a "Hanya input" member sees it first (SPEC 7.38): who, which days, what is still owed, and at most four
 * large buttons. Everything else of the lease page stays one tap away under "Lihat rincian".
 */
import { useNavigate, useLocation } from 'react-router'
import { ArrowLeft } from 'lucide-react'
import { INPUT_ONLY_HOME } from '../../app/inputOnly'
import { Button, LeaseStatusBadge } from '../../components/ui'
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
  onCheckout,
  onCorrect,
  onDetails,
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
  onCheckout: (() => void) | null
  onCorrect: (() => void) | null
  onDetails: () => void
}) {
  const navigate = useNavigate()
  const location = useLocation()
  // no page of the app behind this one: opened directly, or only the entry the back button added (BackStepGuard)
  const direct = location.key === 'default' || (location.state as { backStep?: boolean } | null)?.backStep === true
  const end = leaseEndDisplay(lease)
  // booked for later: nobody to check out, and the sheet would refuse every day up to the start
  const reserved = isLeaseReservedOn(lease, todayISO())
  const big = '!h-auto min-h-16 w-full py-2 !text-xl'
  return (
    <div className="mx-auto max-w-md space-y-4" data-testid="lease-simple">
      <button
        type="button"
        // back to where they came from; a page opened directly goes to the first screen
        onClick={() => (direct ? navigate(INPUT_ONLY_HOME) : navigate(-1))}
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
        {addons.length > 0 && (
          <div>
            <dt className="inline">Tambahan: </dt>
            <dd className="inline">{addons.map((a) => a.name).join(', ')}</dd>
          </div>
        )}
      </dl>
      <div className="space-y-3">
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
        <Button variant="outline" className={`${big} mt-6`} onClick={onDetails}>
          Lihat rincian
        </Button>
      </div>
    </div>
  )
}
