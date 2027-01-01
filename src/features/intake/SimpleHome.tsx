/**
 * The first screen of a "Hanya input" member (SPEC 7.38): at most six large buttons, and the three lists
 * behind "Check-out", "Ubah check-in" and "Pembayaran & biaya". One screen, one task; "Kembali" top-left.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Banknote, Clock, DoorClosed, DoorOpen, Pencil, Wallet } from 'lucide-react'
import { Input } from '../../components/ui'
import { isLeaseReservedOn } from '../../domain/occupancy'
import { formatCheckout, formatDate, formatRupiah, formatStay, todayISO } from '../../lib/format'
import type { Invoice, Lease, Room, Tenant } from '../../types/db'
import { correctionBase } from '../leases/correctionModel'
import { filterStays, type StayListKind, type StayRow } from './simpleStays'
import { useSettled } from '../../components/ui/useSettled'

const HOME_BUTTON =
  'flex min-h-16 w-full items-center gap-4 rounded-xl border-2 px-5 py-3 text-left text-xl font-semibold disabled:opacity-60 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-400'
const SECOND = `${HOME_BUTTON} border-brand-800 bg-white text-brand-900`

/** how long "Memuat data…" stands alone before "Coba lagi" is offered */
export const SLOW_LOAD_MS = 5000

/** SPEC 7.38: why the buttons are still grey, in words, and a way to try again */
function LoadNote({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (failed) return
    const timer = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS)
    return () => window.clearTimeout(timer)
  }, [failed])
  return (
    <div className="space-y-3 rounded-xl border-2 border-amber-700 bg-amber-50 p-4 text-lg font-semibold text-slate-900" role="status" data-testid="home-loading">
      <p>
        {failed ? 'Data belum bisa dimuat. Periksa sinyal, lalu tekan Coba lagi.' : slow ? 'Sinyal lambat. Data masih dimuat, tunggu sebentar.' : 'Memuat data…'}
      </p>
      {(failed || slow) && (
        <button type="button" onClick={onRetry} className="min-h-14 w-full rounded-lg bg-brand-800 px-4 text-xl font-semibold text-white">
          Coba lagi
        </button>
      )}
    </div>
  )
}

/**
 * SPEC 7.38: the kos picker keeps its choice, also after a restart. A screen that shows one kos only says which, with the
 * way to all of them: "no empty room" must not turn a guest away.
 */
export function OneKos({ text, onShowAll }: { text: string; onShowAll: () => void }) {
  return (
    <div className="space-y-3 rounded-xl border-2 border-amber-700 bg-amber-50 p-4 text-lg font-semibold text-slate-900" data-testid="one-kos">
      <p>{text}</p>
      <button type="button" onClick={onShowAll} className="min-h-14 w-full rounded-lg bg-brand-800 px-4 text-xl font-semibold text-white">
        Lihat semua kos
      </button>
    </div>
  )
}

/** a screen under the first one whose data cannot be read: the same words, never the raw error (SPEC 7.38) */
export function LoadFailed({ onBack }: { onBack?: () => void }) {
  const queryClient = useQueryClient()
  return (
    <div className="space-y-4">
      {onBack && (
        <button type="button" onClick={onBack} className="flex min-h-14 items-center gap-2 rounded-lg border-2 border-slate-500 bg-white px-4 text-lg font-semibold text-slate-900">
          <ArrowLeft className="h-6 w-6" aria-hidden /> Kembali
        </button>
      )}
      <LoadNote failed onRetry={() => void queryClient.refetchQueries({ type: 'active' })} />
    </div>
  )
}

export function SimpleHome({
  ready,
  failed = false,
  onRetry = () => {},
  canCorrect,
  waiting,
  onCheckIn,
  onCheckOut,
  onCorrect,
  onMoney,
  onWaitlist,
  onExpense,
}: {
  /** the rooms and stays are loaded */
  ready: boolean
  /** reading them failed */
  failed?: boolean
  onRetry?: () => void
  canCorrect: boolean
  /** daftar tunggu entries still waiting, null while unknown */
  waiting: number | null
  onCheckIn: () => void
  onCheckOut: () => void
  onCorrect: () => void
  /** a payment, an extension or an extra charge of somebody who lives here */
  onMoney: () => void
  onWaitlist: () => void
  onExpense: () => void
}) {
  return (
    <div className="flex flex-col gap-3" data-testid="simple-home">
      {!ready && <LoadNote failed={failed} onRetry={onRetry} />}
      <button type="button" className={`${HOME_BUTTON} border-brand-800 bg-brand-800 text-white`} disabled={!ready} onClick={onCheckIn}>
        <DoorOpen className="h-7 w-7 shrink-0" aria-hidden /> Check-in baru
      </button>
      <button type="button" className={SECOND} disabled={!ready} onClick={onCheckOut}>
        <DoorClosed className="h-7 w-7 shrink-0" aria-hidden /> Check-out
      </button>
      {canCorrect && (
        <button type="button" className={SECOND} disabled={!ready} onClick={onCorrect}>
          <Pencil className="h-7 w-7 shrink-0" aria-hidden /> Ubah check-in
        </button>
      )}
      <button type="button" className={SECOND} disabled={!ready} onClick={onMoney}>
        <Banknote className="h-7 w-7 shrink-0" aria-hidden /> Pembayaran &amp; biaya
      </button>
      <button type="button" className={SECOND} onClick={onWaitlist}>
        <Clock className="h-7 w-7 shrink-0" aria-hidden />
        <span>Daftar tunggu</span>
        {waiting !== null && waiting > 0 && (
          <span className="ml-auto rounded-full bg-brand-800 px-3 py-0.5 text-lg text-white" data-testid="waiting-count">
            {waiting} <span className="sr-only">orang menunggu</span>
          </span>
        )}
      </button>
      <button type="button" className={SECOND} onClick={onExpense}>
        <Wallet className="h-7 w-7 shrink-0" aria-hidden /> Catat pengeluaran
      </button>
    </div>
  )
}

const TITLE: Record<StayListKind, string> = { keluar: 'Siapa yang check-out?', ubah: 'Check-in mana yang diubah?', bayar: 'Pembayaran & biaya kamar mana?' }
const EMPTY: Record<StayListKind, string> = {
  keluar: 'Tidak ada kamar yang sedang terisi.',
  bayar: 'Tidak ada sewa yang sedang berjalan, dan tidak ada yang belum lunas.',
  ubah: 'Tidak ada check-in yang bisa diubah: tidak ada sewa berjalan, dan tidak ada yang selesai dalam 14 hari terakhir.',
}
/** a search box only when the list no longer fits a glance */
const SEARCH_ABOVE = 8

export function SimpleStayList({
  kind,
  rows,
  invoices,
  onBack,
  onPick,
  note,
}: {
  kind: StayListKind
  rows: StayRow<Lease, Room, Tenant>[]
  invoices: Invoice[]
  onBack: () => void
  onPick: (leaseId: string) => void
  /** said under the title: the list shows one kos only */
  note?: ReactNode
}) {
  const [search, setSearch] = useState('')
  // SPEC 7.38: the cards stand where the first screen's buttons were: the second tap of a double tap opens nothing
  const settled = useSettled(kind)
  // SPEC 7.38: the stay's page is fetched on first use: on a weak signal the list stays for seconds, so it says so
  const [opening, setOpening] = useState<string | null>(null)
  const shown = filterStays(rows, search)
  const totalOf = (lease: Lease) => correctionBase(lease, invoices, []).invoice?.total_amount ?? null
  return (
    <div className="space-y-4" data-testid={`simple-list-${kind}`}>
      <button type="button" onClick={onBack} className="flex min-h-14 items-center gap-2 rounded-lg border-2 border-slate-500 bg-white px-4 text-lg font-semibold text-slate-900">
        <ArrowLeft className="h-6 w-6" aria-hidden /> Kembali
      </button>
      <h1 className="text-2xl font-bold text-slate-900">{TITLE[kind]}</h1>
      {note}
      {opening !== null && (
        <p role="status" className="sticky top-2 z-10 rounded-lg bg-brand-800 p-4 text-xl font-semibold text-white">
          Membuka kamar {opening}…
        </p>
      )}
      {rows.length > SEARCH_ABOVE && <Input label="Cari kamar atau nama" type="search" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />}
      {rows.length === 0 ? (
        <p className="rounded-lg bg-white p-4 text-lg text-slate-900">{EMPTY[kind]}</p>
      ) : shown.length === 0 ? (
        <p className="rounded-lg bg-white p-4 text-lg text-slate-900">Tidak ada yang cocok. Periksa ejaannya.</p>
      ) : (
        <ul className="space-y-3" inert={!settled || opening !== null}>
          {shown.map(({ lease, room, tenant, lastNight, owed = 0 }) => {
            const total = kind === 'ubah' ? totalOf(lease) : null
            return (
              <li key={lease.id}>
                <button
                  type="button"
                  onClick={() => {
                    setOpening(room.name)
                    onPick(lease.id)
                  }}
                  className="flex min-h-16 w-full flex-col items-start rounded-xl border-2 border-slate-500 bg-white px-4 py-3 text-left text-slate-900 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-400"
                >
                  <span className="text-2xl font-bold">Kamar {room.name}</span>
                  <span className="text-lg break-words">{tenant?.full_name ?? 'Penyewa tidak ditemukan'}</span>
                  {/* SPEC 7.38: a booking and a stay that is over must not read like the guest who lives there now */}
                  {kind !== 'ubah' && lease.status === 'active' && isLeaseReservedOn(lease, todayISO()) && (
                    <span className="text-lg font-semibold text-violet-900">Dipesan, masuk {formatDate(lease.start_date)}</span>
                  )}
                  {kind !== 'ubah' && lease.status === 'ended' ? (
                    <>
                      <span className="text-lg">sudah keluar {formatCheckout(lastNight)}</span>
                      <span className="text-lg font-semibold text-red-800">Belum dibayar {formatRupiah(owed)}</span>
                    </>
                  ) : kind !== 'ubah' ? (
                    <span className="text-lg">keluar {formatCheckout(lastNight)}</span>
                  ) : (
                    <>
                      <span className="text-lg">
                        {formatStay(lease.start_date, lastNight)}
                        {lease.status === 'ended' ? ' · sudah keluar' : ''}
                      </span>
                      <span className="text-lg font-semibold">{total === null ? 'Belum ada tagihan' : `Total ${formatRupiah(total)}`}</span>
                    </>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
