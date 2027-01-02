import { useMemo } from 'react'
import { Badge, Card, CardBody, CardHeader, LoadingState } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import { useTable } from '../../hooks/useTable'
import { formatDate } from '../../lib/format'
import { CORRECTION_TABLES, staffCorrections } from '../../domain/cashCheck'
import type { AuditLogEntry, OrganizationMember } from '../../types/db'
import { wibDayBounds } from '../settings/audit/auditFilter'
import { actorLabel, memberEmails, summarizeAuditEntry, type RefResolver } from '../settings/audit/auditSummary'

/** "Cek uang": what someone who is not owner/admin changed, cancelled or deleted that day. */
export function StaffCorrectionsCard({
  day,
  members,
  resolve,
  leaseName,
  cancelledMoney,
}: {
  day: string
  members: OrganizationMember[]
  /** names of rooms, tenants and kos for the changed columns */
  resolve: RefResolver
  leaseName: (leaseId: string | null) => string | null
  cancelledMoney?: (leaseId: string | null) => string | null
}) {
  const { financePropertyIds, isLocalMode } = useOrg()
  const { gte, lte } = wibDayBounds(day, day)
  const log = useTable(
    'audit_log',
    {
      where: { action: ['update', 'delete'], table_name: [...CORRECTION_TABLES] },
      gte: { changed_at: gte as string },
      lte: { changed_at: lte as string },
      orderBy: { column: 'changed_at', ascending: false },
    },
    { staleTime: 0 },
  )
  const entries = useMemo(() => staffCorrections(log.data ?? [], members, day, financePropertyIds), [log.data, members, day, financePropertyIds])
  const emails = useMemo(() => memberEmails(members), [members])

  return (
    <section aria-label="Koreksi oleh staf">
      <Card>
        <CardHeader title="Koreksi oleh staf" subtitle="Sewa, add-on, tagihan, pembayaran, dan pengeluaran yang diubah, dibatalkan, atau dihapus hari itu" />
        <CardBody>
          {log.isError && log.data === undefined ? (
            <p className="text-sm text-red-700">Riwayat koreksi belum dapat dimuat. Periksa koneksi, lalu buka lagi halaman ini.</p>
          ) : log.isPending ? (
            <LoadingState />
          ) : entries.length === 0 ? (
            <>
              <p className="py-2 text-base text-slate-600">Tidak ada koreksi hari ini.</p>
              {isLocalMode && <p className="text-xs text-slate-500">Mode Demo tidak mencatat riwayat perubahan.</p>}
            </>
          ) : (
            <ul className="divide-y divide-slate-100">
              {entries.map((e) => (
                <CorrectionLine
                  key={e.id}
                  entry={e}
                  who={actorLabel(e.changed_by, emails, e.changed_by_email)}
                  resolve={resolve}
                  leaseName={leaseName}
                  cancelledMoney={cancelledMoney}
                />
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </section>
  )
}

function CorrectionLine({
  entry,
  who,
  resolve,
  leaseName,
  cancelledMoney,
}: {
  entry: AuditLogEntry
  who: string
  resolve: RefResolver
  leaseName: (leaseId: string | null) => string | null
  cancelledMoney?: (leaseId: string | null) => string | null
}) {
  const s = summarizeAuditEntry(entry, resolve)
  // a payment or invoice row does not name its room and tenant itself; a lease row does (s.subject)
  const leaseId = (entry.new_data ?? entry.old_data)?.lease_id
  const where = typeof leaseId === 'string' ? leaseName(leaseId) : null
  const flag = cancelledMoney?.(entry.table_name === 'leases' ? entry.row_id : typeof leaseId === 'string' ? leaseId : null)
  return (
    <li className="py-2.5" data-testid="staff-correction">
      <p className="text-sm text-slate-500">
        <span className="break-all font-medium text-slate-700">{who}</span> · {formatDate(entry.changed_at, 'HH.mm')}
      </p>
      <p className="flex flex-wrap items-center gap-x-2 text-base font-medium text-slate-900">
        <Badge tone={entry.action === 'delete' ? 'danger' : 'info'}>
          {s.actionLabel} {s.tableLabel.toLowerCase()}
        </Badge>
        {[where, s.subject].filter(Boolean).join(' · ')}
        {flag && <Badge tone="danger">{flag}</Badge>}
      </p>
      {s.changes.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 text-sm text-slate-700">
          {s.changes.map((c) => (
            <li key={c} className="break-words">
              {c}
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
