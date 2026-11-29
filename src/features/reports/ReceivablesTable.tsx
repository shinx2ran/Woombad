import { Link } from 'react-router'
import { ExternalLink, MessageCircle } from 'lucide-react'
import { Badge, Card, CardBody, CardHeader, DataTable, type Column } from '../../components/ui'
import { formatDate, formatRupiah, whatsappLink } from '../../lib/format'
import { reminderText } from '../../domain/messages'
import { chargeNote, isChargeInvoice } from '../../domain/billing'
import { chargeLineLabel } from '../../domain/invoiceDocument'
import type { ReceivableRow, UnbilledRow } from './useReportData'
import { unbilledReminderText } from './unbilledReminder'
import { MissingPhoneLink } from '../tenants/MissingPhoneLink'

/** One line of the table: an invoice that is open, or rent that is late and not invoiced yet (SPEC 7.33.7). */
type TableRow = { kind: 'invoice'; row: ReceivableRow } | { kind: 'unbilled'; row: UnbilledRow }

const leaseIdOf = (t: TableRow) => (t.kind === 'invoice' ? t.row.invoice.lease_id : t.row.lease.id)

function waHref(t: TableRow): string | null {
  if (t.kind === 'unbilled') {
    const u = t.row
    const text = unbilledReminderText(u, {
      tenantName: u.tenant?.full_name ?? '',
      phone: u.tenant?.phone,
      roomName: u.room?.name ?? '-',
      propertyName: u.property?.name ?? 'kos',
      paymentInfo: u.property?.payment_info,
    })
    return text && u.tenant?.phone ? whatsappLink(u.tenant.phone, text) : null
  }
  const row = t.row
  if (!row.tenant?.phone) return null
  const text = reminderText({
    tenantName: row.tenant.full_name,
    roomName: row.room?.name ?? '-',
    propertyName: row.property?.name ?? 'kos',
    outstanding: row.outstanding,
    dueDate: row.invoice.due_date,
    // SPEC 7.31: a charge is said for what it is, never as a period of rent
    ...(isChargeInvoice(row.invoice)
      ? { forLabel: `${chargeLineLabel(chargeNote(row.invoice))} · ${formatDate(row.invoice.period_start)}` }
      : { periodStart: row.invoice.period_start, periodEnd: row.invoice.period_end }),
    paymentInfo: row.property?.payment_info ?? null,
  })
  return whatsappLink(row.tenant.phone, text)
}

function LateBadge({ days }: { days: number }) {
  if (days > 0) return <Badge tone="danger">{days} hari</Badge>
  if (days === 0) return <Badge tone="warning">Hari ini</Badge>
  return <Badge tone="neutral">{Math.abs(days)} hari lagi</Badge>
}

export function ReceivablesTable({ rows, unbilled, rangeEnd }: { rows: ReceivableRow[]; unbilled: UnbilledRow[]; rangeEnd: string }) {
  const total = rows.reduce((s, r) => s + r.outstanding, 0)
  const unbilledTotal = unbilled.reduce((s, r) => s + r.amount, 0)
  const tableRows: TableRow[] = [...rows.map((row): TableRow => ({ kind: 'invoice', row })), ...unbilled.map((row): TableRow => ({ kind: 'unbilled', row }))]
  const columns: Column<TableRow>[] = [
    {
      key: 'tenant',
      header: 'Penyewa',
      render: (t) => (
        <div className="min-w-0">
          <Link to={`/sewa/${leaseIdOf(t)}`} className="font-medium text-brand-800 hover:underline">
            {t.row.tenant?.full_name ?? '-'}
          </Link>
          <p className="text-xs text-slate-500 md:hidden">
            {t.row.room?.name ?? '-'} · {t.kind === 'invoice' ? t.row.invoice.invoice_number : 'Belum ditagih'}
          </p>
        </div>
      ),
    },
    { key: 'room', header: 'Kamar', hideOnMobile: true, render: (t) => `${t.row.room?.name ?? '-'}${t.row.property ? ` · ${t.row.property.name}` : ''}` },
    {
      key: 'invoice',
      header: 'No. Tagihan',
      hideOnMobile: true,
      render: (t) =>
        t.kind === 'invoice' ? (
          <span className="font-mono text-xs">{t.row.invoice.invoice_number}</span>
        ) : (
          <Badge tone="warning" title={`${t.row.periods} periode sewa belum ditagih`}>
            Belum ditagih
          </Badge>
        ),
    },
    // an unbilled row shows the start of its first period owed
    { key: 'due', header: 'Jatuh Tempo', hideOnMobile: true, render: (t) => formatDate(t.kind === 'invoice' ? t.row.invoice.due_date : t.row.dueDate) },
    { key: 'late', header: 'Terlambat', align: 'center', render: (t) => <LateBadge days={t.kind === 'invoice' ? t.row.daysOverdue : t.row.daysLate} /> },
    {
      key: 'outstanding',
      header: 'Sisa',
      align: 'right',
      render: (t) =>
        t.kind === 'invoice' ? (
          <span className="font-medium">{formatRupiah(t.row.outstanding)}</span>
        ) : (
          <span className="font-medium" title="Perkiraan: sewa saja, tanpa biaya tambahan">
            ± {formatRupiah(t.row.amount)}
          </span>
        ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      className: 'print:hidden',
      render: (t) => {
        const href = waHref(t)
        return (
          <div className="flex items-center justify-end gap-1">
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                aria-label={`Kirim pengingat WhatsApp ke ${t.row.tenant?.full_name ?? 'penyewa'}`}
                title="Kirim pengingat WhatsApp"
                className="rounded-lg p-1.5 text-emerald-700 hover:bg-emerald-50"
              >
                <MessageCircle className="h-4 w-4" />
              </a>
            ) : (
              <MissingPhoneLink tenant={t.row.tenant} className="rounded-lg p-1.5" iconClassName="h-4 w-4" />
            )}
            <Link to={`/sewa/${leaseIdOf(t)}`} aria-label="Buka sewa" title="Buka sewa" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
              <ExternalLink className="h-4 w-4" />
            </Link>
          </div>
        )
      },
    },
  ]

  return (
    <Card className="print-break-inside-avoid">
      <CardHeader
        title={`Piutang (${rows.length} tagihan${unbilled.length > 0 ? ` · ${unbilled.length} belum ditagih` : ''})`}
        subtitle={`Tagihan jatuh tempo s/d ${formatDate(rangeEnd)} yang belum lunas; sisa dihitung dari pembayaran.${
          unbilled.length > 0 ? ' Belum ditagih: sewa telat per hari ini yang belum punya tagihan, perkiraan (sewa saja).' : ''
        }`}
        action={
          <span className="flex flex-col items-end whitespace-nowrap text-sm font-semibold tabular-nums text-slate-900">
            <span>{formatRupiah(total)}</span>
            {unbilled.length > 0 && <span className="text-xs font-medium text-amber-700">+ ± {formatRupiah(unbilledTotal)} belum ditagih</span>}
          </span>
        }
      />
      <CardBody className="px-0 py-0">
        <DataTable
          columns={columns}
          rows={tableRows}
          rowKey={(t) => (t.kind === 'invoice' ? t.row.invoice.id : `unbilled-${t.row.lease.id}`)}
          emptyMessage="Tidak ada piutang. Semua tagihan sudah lunas."
          footer={
            tableRows.length > 0 ? (
              <>
                {rows.length > 0 && (
                  <tr data-testid="receivables-total-invoices">
                    <td className="px-3 py-2.5" colSpan={2}>
                      Total tagihan
                    </td>
                    <td className="hidden md:table-cell" colSpan={3} />
                    <td className="px-3 py-2.5 text-right tabular-nums">{formatRupiah(total)}</td>
                    <td className="print:hidden" />
                  </tr>
                )}
                {unbilled.length > 0 && (
                  <tr data-testid="receivables-total-unbilled">
                    <td className="px-3 py-2.5" colSpan={2}>
                      Total belum ditagih (perkiraan)
                    </td>
                    <td className="hidden md:table-cell" colSpan={3} />
                    <td className="px-3 py-2.5 text-right tabular-nums">± {formatRupiah(unbilledTotal)}</td>
                    <td className="print:hidden" />
                  </tr>
                )}
              </>
            ) : undefined
          }
        />
      </CardBody>
    </Card>
  )
}
