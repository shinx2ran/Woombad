import { useEffect } from 'react'
import { Link } from 'react-router'
import { Banknote, History, Landmark, ShieldOff, Sparkles } from 'lucide-react'
import { Card, CardBody, EmptyState, ErrorState, LoadingState, PageHeader } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import { formatDate, formatRupiah } from '../../lib/format'
import { ReportControls } from './ReportControls'
import { KpiGrid } from './KpiGrid'
import { CashflowChart, ExpenseCategoryChart, OccupancyChart, PaymentMethodChart, ProfitByPropertyChart } from './charts'
import { ReceivablesTable } from './ReceivablesTable'
import { PropertySummaryTable } from './PropertySummaryTable'
import { RentByRoomCard, RentByTypeCard } from './RentBreakdownCards'
import { ExportPanel } from './ExportPanel'
import { useReportRange } from './useReportRange'
import { useReportData } from './useReportData'
import './reports.css'

export function ReportsPage() {
  const { role, org, selectedPropertyId, properties } = useOrg()
  const report = useReportRange()
  const { data, isPending, error } = useReportData(report.range, report.preset, report.granularity, report.today)

  // scope the print stylesheet to this page
  useEffect(() => {
    document.body.classList.add('woombad-print-report')
    return () => document.body.classList.remove('woombad-print-report')
  }, [])

  if (role === 'staff') {
    return (
      <>
        <PageHeader title="Laporan" />
        <EmptyState
          icon={<ShieldOff className="h-10 w-10" />}
          title="Tidak memiliki akses"
          description="Laporan keuangan hanya dapat dilihat oleh pemilik dan admin."
          action={
            <Link to="/dashboard" className="text-sm font-medium text-brand-700 hover:underline">
              Kembali ke dashboard
            </Link>
          }
        />
      </>
    )
  }

  const kosLabel = selectedPropertyId === 'all' ? 'Semua kos' : (properties.find((p) => p.id === selectedPropertyId)?.name ?? 'Satu kos')

  return (
    <>
      <PageHeader
        title="Laporan"
        subtitle="Keuangan basis kas, piutang, hunian, dan ekspor data."
        actions={
          <>
            <Link to="/laporan/cek-uang" className="inline-flex h-9 print:hidden items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">
              <Banknote className="h-4 w-4 text-brand-600" aria-hidden /> Cek uang
            </Link>
            <Link to="/laporan/riwayat-staf" className="inline-flex h-9 print:hidden items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">
              <History className="h-4 w-4 text-brand-600" aria-hidden /> Riwayat staf
            </Link>
            <Link to="/tanya" className="inline-flex h-9 print:hidden items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">
              <Sparkles className="h-4 w-4 text-brand-600" aria-hidden /> Tanya AI
            </Link>
          </>
        }
      />
      <ReportControls report={report} />

      {/* print-only title */}
      <div className="print-title mb-4">
        <h2 className="text-lg font-semibold text-slate-900">
          {org.name} — Laporan {report.label}
        </h2>
        <p className="text-sm text-slate-600">
          {kosLabel} · {formatDate(report.range.start)} s/d {formatDate(report.range.end)} · dicetak {formatDate(report.today)}
        </p>
      </div>

      {isPending && <LoadingState label="Menghitung laporan…" />}
      {error !== undefined && <ErrorState error={error} />}

      {data?.historyFailed && (
        <p role="status" data-testid="history-failed" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Data historis tidak dapat dimuat. Angka di halaman ini belum termasuk data historis.
        </p>
      )}

      {data && (
        <div className="space-y-6">
          <KpiGrid data={data} />

          {/* minmax(0,1fr) and min-w-0: a chart legend must not widen the column past the screen (Tahunan / Kustom were 365 px at 360) */}
          <section aria-label="Grafik" className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))] [&>*]:min-w-0">
            <div className="lg:col-span-2">
              <CashflowChart data={data.cashflow} />
            </div>
            <ExpenseCategoryChart data={data.byCategory} />
            <OccupancyChart data={data.occupancy} />
            {data.visibleProperties.length > 1 && <ProfitByPropertyChart data={data.byProperty} />}
            <PaymentMethodChart data={data.byMethod} />
          </section>

          <section aria-label="Tabel" className="space-y-4">
            <ReceivablesTable rows={data.receivables} unbilled={data.unbilledLate} rangeEnd={report.range.end} />
            <PropertySummaryTable rows={data.byProperty} />
            <RentByTypeCard data={data} />
            <RentByRoomCard data={data} />
            <Card className="print-break-inside-avoid">
              <CardBody className="flex items-start gap-3">
                <Landmark className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />
                <div className="text-sm">
                  <p className="font-medium text-slate-900">Dasar pajak</p>
                  <p className="text-slate-700">
                    Pendapatan sewa bruto periode ini: <span className="font-semibold tabular-nums">{formatRupiah(data.summary.rentRevenue)}</span>
                  </p>
                  {data.summary.historyRevenue !== 0 && (
                    <p className="text-slate-700">
                      Ditambah pemasukan historis (aplikasi sebelumnya):{' '}
                      <span className="font-semibold tabular-nums">{formatRupiah(data.summary.historyRevenue)}</span>
                    </p>
                  )}
                  <p className="mt-0.5 text-xs text-slate-500">
                    Pembayaran sewa (termasuk potong jaminan) sebelum pengembalian; angka acuan untuk pajak final sewa.
                  </p>
                </div>
              </CardBody>
            </Card>
            {data.hasHistory && (
              <Card className="print-break-inside-avoid" data-testid="history-card">
                <CardBody className="flex items-start gap-3">
                  <History className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />
                  <div className="min-w-0 text-sm">
                    <p className="font-medium text-slate-900">Data historis</p>
                    <p className="text-slate-700">
                      {data.historyInRange.count > 0
                        ? `Pemasukan dari aplikasi sebelumnya yang dihitung dalam periode ini: ${formatRupiah(data.historyInRange.amount)} (${data.historyInRange.count} baris).`
                        : 'Tidak ada pemasukan historis dalam periode ini.'}
                    </p>
                    <Link to="/laporan/historis" className="mt-1 inline-block font-medium text-brand-700 hover:underline print:hidden">
                      Buka data historis
                    </Link>
                  </div>
                </CardBody>
              </Card>
            )}
          </section>

          <ExportPanel data={data} range={report.range} rangeLabel={report.label} today={report.today} />
        </div>
      )}
    </>
  )
}
