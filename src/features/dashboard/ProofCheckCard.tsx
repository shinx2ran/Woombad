import { Link } from 'react-router'
import { formatDate, formatRupiah } from '../../lib/format'
import { Badge } from '../../components/ui'
import { PROOF_BADGE, proofStateOf } from '../proof/proofStatus'
import { SectionCard } from './SectionCard'
import type { RecentPaymentItem } from './dashboardModel'

/** SPEC 7.36, owner/admin: the payments whose proof photo wants a look. Not shown when there is none. */
export function ProofCheckCard({ items }: { items: RecentPaymentItem[] }) {
  if (items.length === 0) return null
  return (
    <div data-testid="proof-check-card">
      <SectionCard title={`Bukti bayar perlu dicek (${items.length})`}>
        <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
          {items.map(({ payment, tenant, room }) => {
            const state = proofStateOf(payment) ?? 'pending'
            const inner = (
              <>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">
                    {room ? `Kamar ${room.name} · ` : ''}
                    {tenant?.full_name ?? 'Penyewa'}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {formatDate(payment.paid_at, 'd MMM')} · {formatRupiah(payment.amount)}
                    {payment.proof_note ? ` · ${payment.proof_note}` : ''}
                  </p>
                </div>
                <Badge tone={PROOF_BADGE[state].tone}>{PROOF_BADGE[state].text}</Badge>
              </>
            )
            return (
              <li key={payment.id}>
                {payment.lease_id ? (
                  <Link to={`/sewa/${payment.lease_id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50">
                    {inner}
                  </Link>
                ) : (
                  <div className="flex items-center gap-3 px-4 py-2.5">{inner}</div>
                )}
              </li>
            )
          })}
        </ul>
      </SectionCard>
    </div>
  )
}
