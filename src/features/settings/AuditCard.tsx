import { useMemo, useState } from 'react'
import { keepPreviousData } from '@tanstack/react-query'
import { History, RefreshCw } from 'lucide-react'
import { Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, Input, LoadingState, Select, useToast } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import { useTable } from '../../hooks/useTable'
import { formatDateTime } from '../../lib/format'
import type { AuditAction, AuditLogEntry } from '../../types/db'
import { actorLabel, memberEmails, relativeTime, summarizeAuditEntry, type RefResolver } from './audit/auditSummary'
import {
  AUDIT_MAX,
  AUDIT_PAGE,
  AUDIT_TABLE_OPTIONS,
  auditCountText,
  auditEmptyText,
  auditFilterError,
  auditListOptions,
  defaultAuditFilters,
  nextAuditLimit,
  restoreCheckOptions,
  splitFetched,
  visibleEntries,
  wibTodayISO,
  type AuditFilters,
} from './audit/auditFilter'
import { PROPERTY_PARTIAL_NOTE, restoreState, type RestorableTable, type RestoreState } from './audit/restore'
import { useRestoreDeleted } from './audit/useRestoreDeleted'

// ---------------------------------------------------------------- Change history (SPEC 6.3, owner/admin)

const CHANGES_COLLAPSED = 3

const ACTION_TONE: Record<AuditAction, 'success' | 'info' | 'danger'> = {
  insert: 'success',
  update: 'info',
  delete: 'danger',
}

export function AuditCard({ isLocalMode }: { isLocalMode: boolean }) {
  if (isLocalMode) {
    return (
      <Card className="lg:col-span-2">
        <CardHeader title="Riwayat perubahan" subtitle="Siapa mengubah apa, dan kapan" action={<History className="h-5 w-5 text-slate-400" />} />
        <CardBody>
          <p className="text-sm text-slate-600">
            Riwayat perubahan hanya dicatat di <strong>Mode Online</strong>. Di Mode Demo perubahan tidak dicatat.
          </p>
        </CardBody>
      </Card>
    )
  }
  return <OnlineAuditCard />
}

function OnlineAuditCard() {
  const { properties } = useOrg()
  const [filters, setFilters] = useState<AuditFilters>(() => defaultAuditFilters(wibTodayISO()))
  const [limit, setLimit] = useState(AUDIT_PAGE)
  const filterError = auditFilterError(filters)
  const log = useTable(
    'audit_log',
    auditListOptions(filters, limit),
    { staleTime: 0, enabled: filterError === null, placeholderData: keepPreviousData },
  )
  // The limit the rows in `log.data` were fetched with: while a new limit loads (kept previous data), the old rows
  // must still be split with the old limit, or the probe row would be counted as a change.
  const [dataLimit, setDataLimit] = useState(limit)
  if (!log.isPlaceholderData && dataLimit !== limit) setDataLimit(limit)
  const members = useTable('organization_members')
  const rooms = useTable('rooms')
  const tenants = useTable('tenants')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const { restore } = useRestoreDeleted()
  const toast = useToast()
  /** the deleted row waiting for the owner's confirmation */
  const [restoring, setRestoring] = useState<AuditLogEntry | null>(null)
  const [restoreBusy, setRestoreBusy] = useState(false)

  const fetched = useMemo(() => splitFetched(log.data ?? [], dataLimit), [log.data, dataLimit])
  const entries = fetched.rows
  const visible = useMemo(() => visibleEntries(entries, filters.showAuto), [entries, filters.showAuto])
  // Inserts of the shown deleted rows, fetched without the card's filters (see restoreCheckOptions).
  const checkOpts = useMemo(() => restoreCheckOptions(visible), [visible])
  const restoreCheck = useTable('audit_log', checkOpts ?? {}, { staleTime: 0, enabled: checkOpts !== null })
  const restoreEvidence = useMemo(() => [...entries, ...(checkOpts ? (restoreCheck.data ?? []) : [])], [entries, checkOpts, restoreCheck.data])
  const checking = checkOpts !== null && restoreCheck.isPending
  const reload = () => Promise.all([log.refetch(), checkOpts ? restoreCheck.refetch() : null])
  const changeFilters = (patch: Partial<AuditFilters>) => {
    setFilters((f) => ({ ...f, ...patch }))
    setLimit(AUDIT_PAGE)
  }
  const emails = useMemo(() => memberEmails(members.data ?? [], entries), [members.data, entries])
  const resolve = useMemo<RefResolver>(() => {
    const names = new Map<string, string>()
    for (const p of properties) names.set(`property_id:${p.id}`, p.name)
    for (const r of rooms.data ?? []) names.set(`room_id:${r.id}`, r.name)
    for (const t of tenants.data ?? []) names.set(`tenant_id:${t.id}`, t.full_name)
    return (column, id) => {
      if (column === 'user_id' || column === 'invited_by' || column === 'accepted_by') return emails.get(id) ?? null
      return names.get(`${column}:${id}`) ?? null
    }
  }, [properties, rooms.data, tenants.data, emails])

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  // Relative times ('3 jam lalu') are measured from when the list was loaded.
  const now = new Date(log.dataUpdatedAt)
  const restoringSummary = restoring ? summarizeAuditEntry(restoring, resolve) : null

  const confirmRestore = async () => {
    if (!restoring?.old_data) return
    setRestoreBusy(true)
    try {
      const { fileDropped, note } = await restore(restoring.table_name as RestorableTable, restoring.old_data)
      toast.success(`${restoringSummary?.tableLabel ?? 'Data'} dipulihkan.${fileDropped ? ' Fotonya tidak ikut kembali.' : ''}${note ? ` ${note}` : ''}`)
      setRestoring(null)
      void reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memulihkan.')
      setRestoring(null)
      void reload()
    } finally {
      setRestoreBusy(false)
    }
  }

  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="Riwayat perubahan"
        subtitle="Siapa mengubah apa, dan kapan"
        action={
          <Button variant="ghost" size="sm" icon={<RefreshCw className="h-4 w-4" />} onClick={() => void reload()} loading={log.isFetching} aria-label="Muat ulang riwayat">
            <span className="hidden sm:inline">Muat ulang</span>
          </Button>
        }
      />
      <CardBody className="space-y-3">
        <AuditFilterBar filters={filters} onChange={changeFilters} members={members.data ?? []} error={filterError} />
        {filterError ? null : log.isPending ? (
          <LoadingState />
        ) : log.isError ? (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            Riwayat belum dapat dimuat. {log.error instanceof Error ? log.error.message : ''}
          </p>
        ) : (
          <>
            <p className="text-xs text-slate-600" data-testid="audit-count">
              {auditCountText(visible.length, fetched.hasMore, dataLimit)}
            </p>
            {visible.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">
                {auditEmptyText(entries.length, fetched.hasMore, dataLimit)}
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {visible.map((e) => (
                  <AuditRow
                    key={e.id}
                    entry={e}
                    who={actorLabel(e.changed_by, emails, e.changed_by_email)}
                    resolve={resolve}
                    now={now}
                    expanded={expanded.has(e.id)}
                    onToggle={() => toggle(e.id)}
                    restore={checking ? 'unsupported' : restoreState(e, restoreEvidence)}
                    onRestore={() => setRestoring(e)}
                  />
                ))}
              </ul>
            )}
            {fetched.hasMore && dataLimit < AUDIT_MAX && (
              <Button variant="outline" fullWidth loading={log.isFetching} onClick={() => setLimit(nextAuditLimit(limit))}>
                Muat lebih banyak
              </Button>
            )}
          </>
        )}
        <p className="text-xs text-slate-500">
          Riwayat dicatat otomatis oleh server dan tidak dapat diubah atau dihapus, juga oleh pemilik. Data yang terhapus bisa dikembalikan dengan{' '}
          <strong>Pulihkan</strong>.
        </p>
      </CardBody>
      <ConfirmDialog
        open={restoring !== null}
        onClose={() => setRestoring(null)}
        onConfirm={() => void confirmRestore()}
        loading={restoreBusy}
        danger={false}
        confirmLabel="Pulihkan"
        title={`Pulihkan ${restoringSummary?.tableLabel.toLowerCase() ?? 'data'}?`}
        message={
          <>
            {restoringSummary?.subject ? <strong>{restoringSummary.subject}</strong> : 'Data ini'} dikembalikan seperti sebelum dihapus, dengan nomor dan tanggal
            yang sama. Foto (KTP, struk, logo) tidak ikut kembali.
            {restoring?.table_name === 'properties' ? ` ${PROPERTY_PARTIAL_NOTE}` : ''}
          </>
        }
      />
    </Card>
  )
}

function AuditFilterBar({
  filters,
  onChange,
  members,
  error,
}: {
  filters: AuditFilters
  onChange: (patch: Partial<AuditFilters>) => void
  members: { user_id: string; email: string | null }[]
  error: string | null
}) {
  const people = [{ value: '', label: 'Semua' }, ...members.map((m) => ({ value: m.user_id, label: m.email ?? 'Anggota tanpa e-mail' }))]
  return (
    <div className="space-y-2 rounded-lg bg-slate-50 p-3" role="group" aria-label="Filter riwayat">
      <div className="grid grid-cols-2 gap-2">
        <Input label="Dari" type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => onChange({ from: e.target.value })} />
        <Input label="Sampai" type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => onChange({ to: e.target.value })} />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Select label="Jenis data" value={filters.table} options={AUDIT_TABLE_OPTIONS} onChange={(e) => onChange({ table: e.target.value })} />
        <Select label="Orang" value={filters.actor} options={people} onChange={(e) => onChange({ actor: e.target.value })} />
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" role="switch" checked={filters.showAuto} onChange={(e) => onChange({ showAuto: e.target.checked })} />
        Tampilkan perubahan otomatis
      </label>
    </div>
  )
}

function AuditRow({
  entry,
  who,
  resolve,
  now,
  expanded,
  onToggle,
  restore,
  onRestore,
}: {
  entry: AuditLogEntry
  who: string
  resolve: RefResolver
  now: Date
  expanded: boolean
  onToggle: () => void
  restore: RestoreState
  onRestore: () => void
}) {
  const s = summarizeAuditEntry(entry, resolve)
  const changes = expanded ? s.changes : s.changes.slice(0, CHANGES_COLLAPSED)
  const hidden = s.changes.length - changes.length
  const relative = relativeTime(entry.changed_at, now)

  return (
    <li className="py-2.5">
      <div className="flex items-start justify-between gap-3">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-slate-900">
          {s.tableLabel}
          <Badge tone={ACTION_TONE[s.action] ?? 'neutral'}>{s.actionLabel}</Badge>
          {restore === 'restored' && <Badge tone="success">Dipulihkan</Badge>}
        </p>
        <span className="flex shrink-0 items-center gap-2">
          {restore === 'restorable' && (
            <Button size="sm" variant="outline" onClick={onRestore} aria-label={`Pulihkan ${s.tableLabel.toLowerCase()} ${s.subject ?? ''}`.trim()}>
              Pulihkan
            </Button>
          )}
          {relative && <span className="text-xs text-slate-500">{relative}</span>}
        </span>
      </div>
      {s.subject && <p className="mt-0.5 break-words text-sm text-slate-700">{s.subject}</p>}
      {s.action === 'update' && s.changes.length === 0 && <p className="mt-0.5 text-xs text-slate-500">Tanpa perubahan isi.</p>}
      {changes.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs text-slate-600">
          {changes.map((c, i) => (
            <li key={i} className="break-words">
              {c}
            </li>
          ))}
        </ul>
      )}
      {(hidden > 0 || (expanded && s.changes.length > CHANGES_COLLAPSED)) && (
        <button type="button" onClick={onToggle} className="mt-0.5 text-xs font-medium text-brand-700 hover:underline">
          {hidden > 0 ? `+${hidden} perubahan lain` : 'Tampilkan lebih sedikit'}
        </button>
      )}
      <p className="mt-1 text-xs text-slate-500">
        <span className="break-all">{who}</span> · {formatDateTime(entry.changed_at)}
      </p>
    </li>
  )
}
