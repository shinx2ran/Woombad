import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, ShieldOff } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState, PageHeader, StatCard } from '../../../components/ui'
import { useOrg } from '../../../hooks/useOrg'
import { formatRupiah } from '../../../lib/format'
import { matchesProperty } from '../../../domain/finance'
import { historyByMonth, historyYears, summarizeHistory } from '../../../domain/historyIncome'
import type { HistoryIncome } from '../../../types/db'
import { useHistoryIncome } from '../useHistoryIncome'
import { filterHistory, pageOf, type StatusFilter } from './historyList'
import { ALL_YEARS, HistoryMonthsCard } from './HistoryMonthsCard'
import { HistoryRowsCard } from './HistoryRowsCard'
import { HistoryStatusModal } from './HistoryStatusModal'

const rows = (n: number) => `${n} baris`

/**
 * Data historis (SPEC 7.34.3): income from the previous app, kept as text rows. The owner or an admin checks them and
 * marks each Dihitung, Perlu dicek or Tidak dihitung; Laporan, Dashboard and Tanya AI follow at once.
 */
export function HistoryIncomePage() {
  const { role, financePropertyIds } = useOrg()
  const history = useHistoryIncome()
  const [yearChoice, setYearChoice] = useState<string | null>(null)
  const [month, setMonth] = useState<string | null>(null)
  const [status, setStatus] = useState<StatusFilter>('all')
  const [search, setSearch] = useState('')
  const [pageIndex, setPageIndex] = useState(0)
  const [editing, setEditing] = useState<HistoryIncome | null>(null)

  // rows without a kos belong to "Semua kos" only (matchesProperty, like shared expenses)
  const visible = useMemo(() => history.rows.filter((h) => matchesProperty(h.property_id, financePropertyIds)), [history.rows, financePropertyIds])
  const summary = useMemo(() => summarizeHistory(visible), [visible])
  const years = useMemo(() => historyYears(visible), [visible])
  // the latest year unless the owner chose another one that still has rows
  const year = yearChoice !== null && (yearChoice === ALL_YEARS || years.includes(Number(yearChoice))) ? yearChoice : years.length > 0 ? String(years[years.length - 1]) : ALL_YEARS
  const months = useMemo(
    () => historyByMonth(year === ALL_YEARS ? visible : visible.filter((h) => h.paid_at.startsWith(`${year}-`))),
    [visible, year],
  )
  const filtered = useMemo(() => filterHistory(visible, { status, month, search }), [visible, status, month, search])
  const page = pageOf(filtered, pageIndex)

  if (role === 'staff') {
    return (
      <>
        <PageHeader title="Data historis" />
        <EmptyState
          icon={<ShieldOff className="h-10 w-10" />}
          title="Tidak memiliki akses"
          description="Data historis hanya dapat dilihat oleh pemilik dan admin."
          action={
            <Link to="/dashboard" className="text-sm font-medium text-brand-700 hover:underline">
              Kembali ke dashboard
            </Link>
          }
        />
      </>
    )
  }

  const header = (
    <PageHeader
      title="Data historis"
      subtitle="Pemasukan dari aplikasi sebelumnya. Baris yang dihitung masuk ke Pendapatan di Laporan dan Dashboard."
      actions={
        <Link to="/laporan" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Laporan
        </Link>
      }
    />
  )

  if (history.isPending) {
    return (
      <>
        {header}
        <LoadingState label="Memuat data historis…" />
      </>
    )
  }
  if (history.failed) {
    return (
      <>
        {header}
        <ErrorState error={new Error('Data historis tidak dapat dimuat.')} />
      </>
    )
  }
  if (visible.length === 0) {
    return (
      <>
        {header}
        <EmptyState title="Belum ada data historis" description="Data dari aplikasi sebelumnya dimasukkan oleh operator setelah diperiksa." />
      </>
    )
  }

  return (
    <>
      {header}
      <div className="space-y-4">
        <section aria-label="Ringkasan" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div data-testid="history-total-counted">
            <StatCard label="Dihitung" value={formatRupiah(summary.counted.amount)} tone="positive" sub={rows(summary.counted.count)} />
          </div>
          <div data-testid="history-total-review">
            <StatCard label="Perlu dicek" value={formatRupiah(summary.review.amount)} tone="warning" sub={`${rows(summary.review.count)} · bagian dari Dihitung`} />
          </div>
          <div data-testid="history-total-excluded">
            <StatCard label="Tidak dihitung" value={formatRupiah(summary.excluded.amount)} sub={rows(summary.excluded.count)} />
          </div>
          <div data-testid="history-total-source">
            <StatCard label="Total di sumber" value={formatRupiah(summary.total.amount)} sub={rows(summary.total.count)} />
          </div>
        </section>

        <HistoryMonthsCard
          years={years}
          year={year}
          onYear={(y) => {
            setYearChoice(y)
            setMonth(null)
            setPageIndex(0)
          }}
          months={months}
          selectedMonth={month}
          onMonth={(m) => {
            setMonth(m)
            setPageIndex(0)
          }}
        />

        <HistoryRowsCard
          page={page}
          status={status}
          onStatus={(s) => {
            setStatus(s)
            setPageIndex(0)
          }}
          month={month}
          onMonth={(m) => {
            setMonth(m)
            setPageIndex(0)
          }}
          search={search}
          onSearch={(q) => {
            setSearch(q)
            setPageIndex(0)
          }}
          onPage={setPageIndex}
          onEdit={setEditing}
        />
      </div>
      <HistoryStatusModal row={editing} onClose={() => setEditing(null)} />
    </>
  )
}
