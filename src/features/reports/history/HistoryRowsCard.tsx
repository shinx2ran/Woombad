import { X } from 'lucide-react'
import { Badge, Button, Card, CardHeader, Input, Select } from '../../../components/ui'
import { formatDate, formatMonth, formatRupiah } from '../../../lib/format'
import { HISTORY_INCOME_STATUSES, HISTORY_INCOME_STATUS_LABEL, type HistoryIncome, type HistoryIncomeStatus } from '../../../types/db'
import type { HistoryPage, StatusFilter } from './historyList'

const STATUS_TONE: Record<HistoryIncomeStatus, 'success' | 'warning' | 'neutral'> = { counted: 'success', review: 'warning', excluded: 'neutral' }

export function HistoryStatusBadge({ status }: { status: HistoryIncomeStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{HISTORY_INCOME_STATUS_LABEL[status]}</Badge>
}

const STATUS_OPTIONS = [
  { value: 'all', label: 'Semua status' },
  ...HISTORY_INCOME_STATUSES.map((s) => ({ value: s, label: HISTORY_INCOME_STATUS_LABEL[s] })),
]

/** "Rincian": the rows one by one, filtered and paged. Laid out as cards so nothing scrolls sideways at 360 px. */
export function HistoryRowsCard({
  page,
  status,
  onStatus,
  month,
  onMonth,
  search,
  onSearch,
  onPage,
  onEdit,
}: {
  page: HistoryPage<HistoryIncome>
  status: StatusFilter
  onStatus: (status: StatusFilter) => void
  month: string | null
  onMonth: (month: string | null) => void
  search: string
  onSearch: (search: string) => void
  onPage: (page: number) => void
  onEdit: (row: HistoryIncome) => void
}) {
  return (
    <Card data-testid="history-rows">
      <CardHeader title="Rincian" subtitle="Urut menurut tanggal pembayaran." />
      <div className="space-y-2 border-b border-slate-100 px-4 py-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Select aria-label="Status" options={STATUS_OPTIONS} value={status} onChange={(e) => onStatus(e.target.value as StatusFilter)} />
          <Input type="search" aria-label="Cari" placeholder="Cari penghuni, kamar, catatan, alasan" value={search} onChange={(e) => onSearch(e.target.value)} />
        </div>
        {month !== null && (
          <button
            type="button"
            onClick={() => onMonth(null)}
            className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2.5 py-1 text-xs font-medium text-brand-800"
          >
            Bulan {formatMonth(month)} <X className="h-3 w-3" aria-hidden /> <span className="sr-only">Hapus saringan bulan</span>
          </button>
        )}
      </div>

      {page.rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-slate-500">Tidak ada baris yang cocok.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {page.rows.map((h) => (
            <li key={h.id} data-testid={`history-row-${h.source_ref}`} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
              <div className="min-w-0">
                <p className="text-xs text-slate-500">{formatDate(h.paid_at)}</p>
                <p className="font-medium text-slate-900 [overflow-wrap:anywhere]">
                  {h.room_label || '-'}
                  {h.property_label && <span className="ml-1 text-xs font-normal text-slate-500">{h.property_label}</span>}
                </p>
                <p className="text-slate-700 [overflow-wrap:anywhere]">{h.tenant_name || '-'}</p>
                <p className="text-xs text-slate-500">
                  Periode {h.period_start && h.period_end ? `${formatDate(h.period_start)} – ${formatDate(h.period_end)}` : '-'}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                <p className="font-semibold tabular-nums text-slate-900">{h.amount < 0 ? `−${formatRupiah(-h.amount)}` : formatRupiah(h.amount)}</p>
                <HistoryStatusBadge status={h.status} />
                {h.remark && <p className="max-w-[9rem] text-xs text-slate-500 [overflow-wrap:anywhere]">{h.remark}</p>}
                <Button variant="outline" size="sm" data-testid={`history-edit-${h.source_ref}`} onClick={() => onEdit(h)}>
                  Ubah
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-sm">
        <p className="text-slate-600" data-testid="history-range">
          Menampilkan {page.from}–{page.to} dari {page.total}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page.page <= 0} onClick={() => onPage(page.page - 1)}>
            Sebelumnya
          </Button>
          <Button variant="outline" size="sm" disabled={page.page >= page.pages - 1} onClick={() => onPage(page.page + 1)}>
            Berikutnya
          </Button>
        </div>
      </div>
    </Card>
  )
}
