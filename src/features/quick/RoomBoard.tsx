import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { clsx } from 'clsx'
import { AlertTriangle, ArrowLeftRight, CalendarPlus, CalendarSearch, Car, DoorOpen, ExternalLink, FilePlus2, KeyRound, MessageCircle, Send, Wallet, Zap } from 'lucide-react'
import { Card, CardHeader, Modal } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import { splitPlates } from '../../domain/plate'
import { formatDate, formatRupiah, formatStay, todayISO, whatsappLink } from '../../lib/format'
import { PERIOD_TYPE_LABEL, type Room } from '../../types/db'
import { leaseReminderText, plannedCheckoutBadge } from '../leases/leaseUtils'
import { paidThroughText } from '../properties/roomUtils'
import { BOARD_TONES, BOARD_TONE_META, boardStatusText, buildBoard, countTones, leaseActionLink, type BoardTile, type BoardTone } from './boardModel'
import { PlateList } from '../leases/PlateInput'
import { QuickCheckInModal } from './QuickCheckInModal'
import { useBoardData } from './useBoardData'
import { BoardSummarySheet } from './BoardSummarySheet'
import { boardSummaryText } from './boardSummary'
import { plannerSearch } from '../rencana/rencanaParams'

const TILE_CLASS: Record<BoardTone, string> = {
  // past due: a solid red sign, so it cannot be missed among the pale tiles
  overdue: 'border-red-700 bg-red-600 text-white shadow-sm',
  // due today: orange-red, clearly warmer than "N hari" but softer than the solid red of TELAT
  today: 'border-red-500 bg-orange-200 text-red-800',
  soon: 'border-orange-400 bg-orange-100 text-orange-900',
  occupied: 'border-sky-300 bg-sky-50 text-sky-900',
  vacant: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  reserved: 'border-violet-300 bg-violet-50 text-violet-900',
  maintenance: 'border-slate-300 bg-slate-100 text-slate-500',
}

const DOT_CLASS: Record<BoardTone, string> = {
  overdue: 'bg-red-600',
  today: 'bg-orange-600',
  soon: 'bg-orange-500',
  occupied: 'bg-sky-500',
  vacant: 'bg-emerald-500',
  reserved: 'bg-violet-400',
  maintenance: 'bg-slate-400',
}

/**
 * Papan kamar (SPEC 7.4, "Tombol cepat"): every room as a coloured tile; tapping one offers the next step. Occupied
 * rooms link into the lease page, which opens its own Bayar / Perpanjang / Checkout dialog (`?action=`), so every
 * save still goes through the existing, tested dialogs. Empty rooms offer Check-in cepat or the full form.
 */
export function RoomBoard() {
  const { org, properties, propertyFilterIds } = useOrg()
  const data = useBoardData()
  const today = todayISO()
  const [openRoomId, setOpenRoomId] = useState<string | null>(null)
  const [checkInRoom, setCheckInRoom] = useState<Room | null>(null)
  /** Ringkasan WhatsApp (SPEC 7.18): the message as built when the sheet opened */
  const [summary, setSummary] = useState<string | null>(null)

  const groups = useMemo(
    () => buildBoard(properties, propertyFilterIds, data.rooms, data.leases, data.tenantById, data.invoices, data.payments, today),
    [properties, propertyFilterIds, data.rooms, data.leases, data.tenantById, data.invoices, data.payments, today],
  )
  const counts = useMemo(() => countTones(groups), [groups])
  // SPEC 7.23: occupied rooms that already have a booking after the current tenant (two colours on the tile)
  const bookedNext = useMemo(() => groups.flatMap((g) => g.tiles).filter((t) => t.upcoming && t.tone !== 'reserved').length, [groups])
  const openTile = openRoomId ? groups.flatMap((g) => g.tiles).find((t) => t.room.id === openRoomId) ?? null : null
  // The same pre-filled WhatsApp reminder as "Pengingat WhatsApp" on the lease list (leaseReminderText), built only for
  // the room that is open: the oldest open invoice, or the next period when everything is paid.
  const reminderLink = useMemo(() => {
    const lease = openTile?.lease
    const tenant = openTile?.tenant
    if (!openTile || !lease || !tenant?.phone || !openTile.summary) return null
    const text = leaseReminderText({
      lease,
      tenant,
      room: openTile.room,
      property: data.propertyById.get(lease.property_id),
      invoices: data.invoices.filter((i) => i.lease_id === lease.id),
      orgInvoices: data.orgInvoices,
      payments: data.payments,
      addons: data.leaseAddons.filter((a) => a.lease_id === lease.id),
    })
    return text ? whatsappLink(tenant.phone, text) : null
  }, [openTile, data.propertyById, data.invoices, data.orgInvoices, data.payments, data.leaseAddons])

  if (data.isPending || data.error || groups.length === 0) return null

  return (
    <Card data-testid="room-board">
      <CardHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            <Zap className="h-4 w-4 text-brand-700" aria-hidden /> Papan kamar
          </span>
        }
        subtitle="Ketuk kamar untuk aksi cepat"
        action={
          <button
            type="button"
            onClick={() => {
              // a board left open over midnight has not re-rendered since yesterday: rebuild for the day it is tapped
              const now = todayISO()
              const board = now === today ? groups : buildBoard(properties, propertyFilterIds, data.rooms, data.leases, data.tenantById, data.invoices, data.payments, now)
              setSummary(boardSummaryText(board, now, org.name))
            }}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-green-600 px-2.5 text-xs font-medium text-green-700 hover:bg-green-50"
            data-testid="board-summary-open"
          >
            <Send className="h-4 w-4" aria-hidden /> Ringkasan WA
          </button>
        }
      />
      <div className="space-y-3 px-4 py-3">
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600" aria-label="Keterangan warna">
          {BOARD_TONES.filter((t) => counts[t] > 0).map((t) => (
            <li key={t} className="inline-flex items-center gap-1">
              <span className={clsx('h-2.5 w-2.5 rounded-full', DOT_CLASS[t])} aria-hidden />
              {BOARD_TONE_META[t].legend} ({counts[t]})
            </li>
          ))}
          {bookedNext > 0 && (
            <li className="inline-flex items-center gap-1" data-testid="board-legend-booked-next">
              <span className="h-1.5 w-4 rounded-sm bg-violet-500" aria-hidden />
              Garis ungu: ada pesanan berikutnya ({bookedNext})
            </li>
          )}
        </ul>
        {groups.map((g) => (
          <section key={g.property.id} aria-label={`Kamar ${g.property.name}`}>
            {groups.length > 1 && <p className="mb-1.5 text-xs font-semibold text-slate-500">{g.property.name}</p>}
            <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-8 lg:grid-cols-10">
              {g.tiles.map((t) => (
                <button
                  key={t.room.id}
                  type="button"
                  data-testid="board-tile"
                  data-room={t.room.name}
                  data-tone={t.tone}
                  aria-label={`Kamar ${t.room.name}${t.tenant ? ` (${t.tenant.full_name})` : ''}: ${t.tone === 'soon' ? `jatuh tempo ${t.caption}` : BOARD_TONE_META[t.tone].legend}${t.bookedFrom ? ` mulai ${t.bookedFrom}, kosong sampai itu` : ''}${t.leavingOn ? `, akan keluar ${t.leavingOn}` : ''}${t.upcoming && t.tone !== 'reserved' ? `, ada pesanan mulai ${formatDate(t.upcoming.lease.start_date, 'd MMM')}` : ''}${t.lease?.vehicle_plate ? `, kendaraan ${t.lease.vehicle_plate}` : ''}`}
                  onClick={() => setOpenRoomId(t.room.id)}
                  className={clsx(
                    'relative flex min-h-12 min-w-0 flex-col items-center justify-center overflow-hidden rounded-lg border px-0 py-1 text-center',
                    TILE_CLASS[t.tone],
                    t.upcoming && t.tone !== 'reserved' && 'pb-2.5',
                  )}
                >
                  {/* SPEC 7.23: the room is occupied AND booked for later: a violet band (the "Dipesan" colour) under the tile's own colour */}
                  {t.upcoming && t.tone !== 'reserved' && <span className="absolute inset-x-0 bottom-0 h-1.5 bg-violet-500" aria-hidden data-testid="board-tile-booked-next" />}
                  {/* up to two lines, so 'Kamar 12' and 'Kamar 13' stay apart on a 360 px phone */}
                  <span className="line-clamp-2 max-w-full break-words text-sm font-semibold tabular-nums" data-testid="board-tile-name">
                    {t.room.name}
                  </span>
                  {t.name && (
                    <span className="max-w-full truncate text-[10px] font-medium leading-tight" data-testid="board-tile-tenant">
                      {t.name}
                    </span>
                  )}
                  {t.leavingOn ? (
                    // two short lines on a 360 px phone: 'Keluar' / '24 Nov'
                    <span className="max-w-full text-[10px] font-semibold leading-tight" data-testid="board-tile-leaving">
                      Keluar <span className="whitespace-nowrap">{t.leavingOn}</span>
                    </span>
                  ) : t.bookedFrom ? (
                    // SPEC 7.20: when the booked guest arrives; the room is free (and can be let) until then
                    <span className="max-w-full text-[10px] leading-tight" data-testid="board-tile-booked">
                      Dipesan <span className="whitespace-nowrap">{t.bookedFrom}</span>
                    </span>
                  ) : (
                    <span className={clsx('max-w-full truncate text-[10px] leading-tight', t.tone === 'overdue' && 'font-bold uppercase tracking-wide', t.tone === 'today' && 'font-bold')}>{t.caption}</span>
                  )}
                  {/* SPEC 7.11: the tenant's plate(s), small, under the status, one per line (two at most, then "+N"): "KB 1829
                      GN" is 49 px at 9 px type, the tile 52 px wide inside on a 360 px phone; the sheet shows them all */}
                  {tilePlates(t.lease?.vehicle_plate).map((line, i) => (
                    <span key={i} className="max-w-full truncate text-[9px] leading-tight tracking-tighter" data-testid="board-tile-plate">
                      {line}
                    </span>
                  ))}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
      {openTile && (
        <RoomActionSheet
          tile={openTile}
          reminderLink={reminderLink}
          today={today}
          onClose={() => setOpenRoomId(null)}
          onCheckIn={() => {
            setOpenRoomId(null)
            setCheckInRoom(openTile.room)
          }}
        />
      )}
      {checkInRoom && <QuickCheckInModal room={checkInRoom} onClose={() => setCheckInRoom(null)} />}
      {summary !== null && <BoardSummarySheet text={summary} onClose={() => setSummary(null)} />}
    </Card>
  )
}

/** the plate lines of a tile: two plates at most, a third line "+N" for more */
function tilePlates(value: string | null | undefined): string[] {
  const plates = splitPlates(value)
  return plates.length > 2 ? [...plates.slice(0, 2), `+${plates.length - 2}`] : plates
}

const ACTION_BASE = 'inline-flex h-12 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium'
const ACTION_PRIMARY = `${ACTION_BASE} bg-brand-700 text-white hover:bg-brand-800`
const ACTION_OUTLINE = `${ACTION_BASE} border border-slate-300 bg-white text-slate-800 hover:bg-slate-50`

function ActionLink({ to, primary, icon, children, className }: { to: string; primary?: boolean; icon: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Link to={to} className={clsx(primary ? ACTION_PRIMARY : ACTION_OUTLINE, className)}>
      {icon}
      {children}
    </Link>
  )
}

function RoomActionSheet({
  tile,
  reminderLink,
  today,
  onClose,
  onCheckIn,
}: {
  tile: BoardTile
  /** wa.me link with the reminder text, or null (no phone / nothing to remind) */
  reminderLink: string | null
  today: string
  onClose: () => void
  onCheckIn: () => void
}) {
  const { room, lease, tenant, summary, tone, plannedCheckout, freeNights, freeUntil, upcoming } = tile
  // SPEC 7.20: a room booked for later is empty until the booked guest arrives, and can be let for those nights
  const letBeforeBooking = tone === 'reserved' && freeNights !== null && freeNights > 0
  const living = Boolean(lease && summary)
  const status = boardStatusText(summary, today)
  const leaving = plannedCheckout ? plannedCheckoutBadge(plannedCheckout, today) : null

  return (
    <Modal open onClose={onClose} title={`Kamar ${room.name}`} size="sm">
      <div className="space-y-4" data-testid="room-actions">
        <div className="space-y-1 text-sm text-slate-700">
          <p className="inline-flex items-center gap-1.5 font-medium text-slate-900">
            <span className={clsx('h-2.5 w-2.5 rounded-full', DOT_CLASS[tone])} aria-hidden />
            {BOARD_TONE_META[tone].legend}
          </p>
          {/* SPEC 7.21: who is in the room now, apart from who booked it for later */}
          {tone === 'reserved' && (
            <p data-testid="board-now">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Sekarang</span> <span className="font-medium text-slate-900">kosong</span>
            </p>
          )}
          {tenant && tone !== 'reserved' && (
            <div data-testid="board-current-tenant">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Penyewa sekarang</p>
              <p className="text-base font-semibold text-slate-900">{tenant.full_name}</p>
            </div>
          )}
          {lease?.vehicle_plate && (
            <p className="flex items-start gap-1.5 font-medium text-slate-900" data-testid="board-vehicle-plate">
              <Car className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden />
              <span>
                <span className="sr-only">No. kendaraan </span>
                <PlateList value={lease.vehicle_plate} />
              </span>
            </p>
          )}
          {tenant && !tenant.phone && (
            <Link to={`/penyewa/${tenant.id}?isi=hp`} className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> HP belum diisi: lengkapi
            </Link>
          )}
          {living && summary && (
            <>
              {summary.outstanding > 0 ? (
                <p className="font-medium text-red-700">Sisa {formatRupiah(summary.outstanding)}</p>
              ) : (
                paidThroughText(summary.paidThrough) && <p>{paidThroughText(summary.paidThrough)}</p>
              )}
              {status && <p className={tone === 'overdue' ? 'font-medium text-red-700' : 'text-slate-500'}>{status}</p>}
              {/* SPEC 7.8: the tenant said when he leaves (lease page: Lainnya → Rencana keluar) */}
              {leaving && (
                <p data-testid="board-planned-checkout" className={clsx('font-medium', leaving.overdue ? 'text-red-700' : 'text-amber-800')}>
                  {leaving.text}
                </p>
              )}
            </>
          )}
          {upcoming && (
            <div className="rounded-lg bg-violet-50 px-3 py-2 text-violet-900" data-testid="board-upcoming">
              <p className="text-xs font-medium uppercase tracking-wide text-violet-700">{tone === 'reserved' ? 'Dipesan oleh' : upcoming.waiting ? 'Tamu berikutnya sudah waktunya masuk' : 'Pesanan berikutnya'}</p>
              <p className="text-base font-semibold">{upcoming.tenant?.full_name ?? 'Penyewa tidak ditemukan'}</p>
              <p>
                Mulai {formatDate(upcoming.lease.start_date)} · {formatStay(upcoming.lease.start_date, upcoming.lease.end_date)} ({PERIOD_TYPE_LABEL[upcoming.lease.period_type].toLowerCase()})
              </p>
              {upcoming.waiting && <p data-testid="board-upcoming-waiting">Penyewa sekarang belum dicatat check-out. Catat check-out-nya supaya kamar ini tampil atas nama tamu ini.</p>}
              {upcoming.lease.id !== lease?.id && (
                <Link to={`/sewa/${upcoming.lease.id}`} className="inline-flex items-center gap-1 text-sm font-medium underline">
                  Lihat pesanan <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </Link>
              )}
            </div>
          )}
          {letBeforeBooking && freeUntil && (
            <p className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800" data-testid="board-free-until">
              Kosong sampai {formatDate(freeUntil, 'd MMM')}: bisa disewakan maks {freeNights} malam (check-out paling lambat{' '}
              {formatDate(freeUntil, 'd MMM')}).
            </p>
          )}
          {tone === 'vacant' && (
            <p>
              {[
                room.price_daily ? `harian ${formatRupiah(room.price_daily)}` : null,
                room.price_weekly ? `mingguan ${formatRupiah(room.price_weekly)}` : null,
                room.price_monthly ? `bulanan ${formatRupiah(room.price_monthly)}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || 'Belum ada tarif.'}
            </p>
          )}
          {tone === 'maintenance' && !lease && <p>Kamar sedang perbaikan.</p>}
        </div>

        {living && (tone === 'overdue' || tone === 'today' || tone === 'soon') && (
          reminderLink ? (
            <a
              href={reminderLink}
              target="_blank"
              rel="noopener noreferrer"
              className={`${ACTION_BASE} w-full bg-green-600 text-white hover:bg-green-700`}
            >
              <MessageCircle className="h-5 w-5" aria-hidden /> Kirim pengingat WhatsApp
            </a>
          ) : (
            tenant &&
            !tenant.phone && <p className="text-xs text-slate-500">Isi nomor HP penyewa dulu untuk mengirim pengingat WhatsApp.</p>
          )
        )}
        {living && lease && (
          <div className="grid grid-cols-2 gap-2">
            {summary && summary.outstanding > 0 ? (
              <ActionLink to={leaseActionLink(lease.id, 'bayar')} primary icon={<Wallet className="h-4 w-4" aria-hidden />}>
                Bayar
              </ActionLink>
            ) : (
              // nothing open: the tenant pays the next period, billed and recorded in one sheet (SPEC 7.13)
              <ActionLink to={leaseActionLink(lease.id, 'bayar-perpanjang')} primary className="col-span-2" icon={<Wallet className="h-4 w-4" aria-hidden />}>
                Bayar &amp; perpanjang
              </ActionLink>
            )}
            <ActionLink to={leaseActionLink(lease.id, 'tagih')} icon={<CalendarPlus className="h-4 w-4" aria-hidden />}>
              Perpanjang
            </ActionLink>
            <ActionLink to={leaseActionLink(lease.id, 'checkout')} icon={<DoorOpen className="h-4 w-4" aria-hidden />}>
              Check-out
            </ActionLink>
            {/* SPEC 7.22: move to another room, with or without a change of harian / mingguan / bulanan */}
            <ActionLink to={leaseActionLink(lease.id, 'pindah')} className="col-span-2" icon={<ArrowLeftRight className="h-4 w-4" aria-hidden />}>
              Pindah kamar
            </ActionLink>
          </div>
        )}
        {tone === 'vacant' && (
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={onCheckIn} className={ACTION_PRIMARY}>
              <KeyRound className="h-4 w-4" aria-hidden /> Check-in cepat
            </button>
            <ActionLink to={`/sewa/baru?room=${room.id}`} icon={<FilePlus2 className="h-4 w-4" aria-hidden />}>
              Form lengkap
            </ActionLink>
          </div>
        )}
        {letBeforeBooking && (
          <div className="grid">
            <button type="button" onClick={onCheckIn} className={ACTION_PRIMARY}>
              <KeyRound className="h-4 w-4" aria-hidden /> Check-in cepat (sebelum pesanan)
            </button>
          </div>
        )}
        {/* Rencana check-in (SPEC 7.7): plan a later stay in this room; the planner shows when it is free */}
        {(tone === 'vacant' || tone === 'reserved') && (
          <div className="grid">
            <ActionLink to={`/rencana${plannerSearch({ periodType: 'daily', start: today, roomId: room.id })}`} icon={<CalendarSearch className="h-4 w-4" aria-hidden />}>
              Pesan tanggal lain
            </ActionLink>
          </div>
        )}
        {lease ? (
          <Link to={`/sewa/${lease.id}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">
            {tone === 'reserved' ? 'Lihat pesanan' : 'Lihat detail sewa'} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </Link>
        ) : (
          tone === 'maintenance' && (
            <Link to={`/kos/${room.property_id}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">
              Buka Kos &amp; Kamar <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </Link>
          )
        )}
      </div>
    </Modal>
  )
}
