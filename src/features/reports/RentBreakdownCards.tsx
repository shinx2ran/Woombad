import { Card, CardHeader, DataTable, type Column } from '../../components/ui'
import { formatDate, formatRupiah } from '../../lib/format'
import { PERIOD_TYPE_LABEL } from '../../types/db'
import type { RentByRoomRow, RentByTypeRow } from '../../domain/rentReport'
import { formatPct } from './reportRange'
import type { ReportData } from './useReportData'

const DASH = '–'

/** A table line with a name, so the 'unclassified' / 'unassigned' remainder can sit beside the real rows. */
type TypeLine = { key: string; label: string; amount: number; payments: number; share: number | null; muted?: boolean }

/** SPEC 7.33.9: Pendapatan sewa of the period per jenis sewa (Harian / Mingguan / Bulanan). Total = 'Sewa' of the Pendapatan card. */
export function RentByTypeCard({ data }: { data: ReportData }) {
  const { rentByType: r } = data
  const lines: TypeLine[] = r.rows.map((row: RentByTypeRow) => ({ key: row.type, label: PERIOD_TYPE_LABEL[row.type], amount: row.amount, payments: row.payments, share: row.share }))
  if (r.unclassified.payments > 0) {
    lines.push({ key: 'none', label: 'Tanpa jenis', amount: r.unclassified.amount, payments: r.unclassified.payments, share: r.total > 0 ? r.unclassified.amount / r.total : null, muted: true })
  }
  const columns: Column<TypeLine>[] = [
    { key: 'type', header: 'Jenis sewa', render: (l) => <span className={l.muted ? 'italic text-slate-600' : 'font-medium'}>{l.label}</span> },
    { key: 'amount', header: 'Pendapatan sewa', align: 'right', render: (l) => formatRupiah(l.amount) },
    { key: 'count', header: 'Bayar', align: 'right', render: (l) => l.payments },
    { key: 'share', header: 'Bagian', align: 'right', render: (l) => formatPct(l.share) },
  ]
  return (
    <Card className="print-break-inside-avoid" data-testid="rent-by-type">
      <CardHeader
        title="Pendapatan sewa per jenis sewa"
        subtitle="Uang sewa yang masuk pada periode ini, menurut jenis sewa tagihannya. Biaya tambahan tidak termasuk."
      />
      <div>
        <DataTable
          columns={columns}
          rows={lines}
          rowKey={(l) => l.key}
          footer={
            <tr data-testid="rent-by-type-total">
              <td className="px-3 py-2.5">Total</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatRupiah(r.total)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{r.paymentCount}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{r.total > 0 ? '100%' : DASH}</td>
            </tr>
          }
        />
      </div>
    </Card>
  )
}

/** One line of the room table: a room, or the rent that belongs to no room of the list. */
type RoomLine = { key: string; row: RentByRoomRow | null; amount: number }

/** SPEC 7.33.9: Pendapatan sewa per kamar of the filtered kos, with the nights the room was occupied. Total = 'Sewa' of the Pendapatan card. */
export function RentByRoomCard({ data }: { data: ReportData }) {
  const { rentByRoom: r, visibleProperties } = data
  const kosName = new Map(visibleProperties.map((p) => [p.id, p.name]))
  const showKos = visibleProperties.length > 1
  const lines: RoomLine[] = r.rows.map((row) => ({ key: row.room.id, row, amount: row.amount }))
  if (r.unassigned.payments > 0) lines.push({ key: 'unassigned', row: null, amount: r.unassigned.amount })
  const sm = 'hidden sm:table-cell'
  const columns: Column<RoomLine>[] = [
    {
      key: 'room',
      header: 'Kamar',
      render: (l) =>
        l.row === null ? (
          <span className="italic text-slate-600">Tanpa kamar</span>
        ) : (
          <div className="min-w-0">
            <span className="font-medium">{l.row.room.name}</span>
            {showKos && <p className="text-xs text-slate-500">{kosName.get(l.row.room.property_id) ?? ''}</p>}
            {l.row.room.status === 'maintenance' && <p className="text-xs text-amber-700">Perbaikan</p>}
          </div>
        ),
    },
    { key: 'amount', header: 'Pendapatan', align: 'right', render: (l) => formatRupiah(l.amount) },
    { key: 'occupancy', header: '% hunian', align: 'right', render: (l) => (l.row ? formatPct(l.row.occupancy) : DASH) },
    { key: 'nights', header: 'Malam terisi', align: 'right', className: sm, render: (l) => (l.row ? l.row.nights : DASH) },
    {
      key: 'perNight',
      header: 'Rata-rata per malam',
      align: 'right',
      className: sm,
      render: (l) => (l.row && l.row.perNight !== null ? formatRupiah(l.row.perNight) : DASH),
    },
  ]
  return (
    <Card className="print-break-inside-avoid" data-testid="rent-by-room">
      <CardHeader
        title="Pendapatan sewa per kamar"
        subtitle={
          r.window !== null
            ? `Uang sewa yang masuk pada periode ini. Hunian dihitung ${r.windowNights} malam (${r.untilToday ? 'sampai hari ini' : `s/d ${formatDate(r.window.end)}`}).`
            : 'Uang sewa yang masuk pada periode ini. Periode ini belum mulai, jadi belum ada malam terisi.'
        }
      />
      <div>
        <DataTable
          columns={columns}
          rows={lines}
          rowKey={(l) => l.key}
          emptyMessage="Belum ada kamar."
          footer={
            lines.length > 0 ? (
              <tr data-testid="rent-by-room-total">
                <td className="px-3 py-2.5">Total</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatRupiah(r.total)}</td>
                <td className="px-3 py-2.5" />
                <td className={`${sm} px-3 py-2.5`} />
                <td className={`${sm} px-3 py-2.5`} />
              </tr>
            ) : undefined
          }
        />
        <p className="px-4 py-3 text-xs text-slate-500">Sewa yang pindah kamar dihitung di kamar terakhirnya.</p>
      </div>
    </Card>
  )
}
