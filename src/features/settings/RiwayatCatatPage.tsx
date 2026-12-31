/**
 * Riwayat Catat (SPEC 7.36, owner/admin): what every member wrote on the Catat page and what the assistant answered,
 * by day and member, newest first. Read only; the database deletes a message after 60 days.
 */
import { useMemo } from 'react'
import { Link, Navigate } from 'react-router'
import { ArrowLeft } from 'lucide-react'
import { Card, CardBody, ErrorState, LoadingState, PageHeader } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import { useTable } from '../../hooks/useTable'
import { formatDate } from '../../lib/format'
import { groupHistory } from '../intake/chatModel'
import { HISTORY_OPTIONS } from '../intake/useChat'
import { memberEmails } from './audit/auditSummary'

const time = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })

export function RiwayatCatatPage() {
  const { role } = useOrg()
  if (role !== 'owner' && role !== 'admin') return <Navigate to="/pengaturan" replace />
  return <History />
}

function History() {
  const messages = useTable('intake_messages', HISTORY_OPTIONS, { staleTime: 0 })
  const members = useTable('organization_members')
  const days = useMemo(() => groupHistory(messages.data ?? []), [messages.data])
  const emails = useMemo(() => memberEmails(members.data ?? []), [members.data])

  return (
    <>
      <PageHeader
        title="Riwayat Catat"
        subtitle="Pesan dihapus otomatis setelah 60 hari."
        actions={
          <Link to="/pengaturan" className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">
            <ArrowLeft className="h-4 w-4" aria-hidden /> Pengaturan
          </Link>
        }
      />
      {messages.isPending ? (
        <LoadingState />
      ) : messages.error ? (
        <ErrorState error={messages.error} />
      ) : days.length === 0 ? (
        <p className="text-sm text-slate-600">Belum ada pesan.</p>
      ) : (
        <div className="space-y-4">
          {days.map(({ day, members: groups }) => (
            <section key={day} className="space-y-2" aria-label={formatDate(day)}>
              <h2 className="text-sm font-semibold text-slate-700">{formatDate(day, 'EEEE, d MMM yyyy')}</h2>
              {groups.map((group) => (
                <Card key={group.userId}>
                  <CardBody className="space-y-2">
                    <h3 className="text-sm font-medium break-all text-slate-900">{emails.get(group.userId) ?? 'Anggota tidak dikenal'}</h3>
                    <ul className="divide-y divide-slate-100">
                      {group.messages.map((message) => (
                        <li key={message.id} className="flex gap-3 py-1.5 text-sm">
                          <span className="shrink-0 text-xs leading-5 text-slate-400">{time(message.created_at)}</span>
                          <span className="min-w-0 break-words whitespace-pre-wrap">
                            <span className="font-medium text-slate-500">{message.role === 'user' ? 'Pesan' : 'Asisten'}: </span>
                            <span className="text-slate-900">{message.content}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </CardBody>
                </Card>
              ))}
            </section>
          ))}
        </div>
      )}
    </>
  )
}
