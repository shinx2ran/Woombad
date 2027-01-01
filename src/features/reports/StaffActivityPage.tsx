import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { clsx } from 'clsx'
import { ArrowLeft, ChevronRight, ShieldOff } from 'lucide-react'
import { Badge, Button, Card, CardBody, EmptyState, ErrorState, LoadingState, PageHeader, Select } from '../../components/ui'
import { useOrg } from '../../hooks/useOrg'
import { useTable } from '../../hooks/useTable'
import type { ListOptions } from '../../lib/repo'
import type { AuditLogEntry } from '../../types/db'
import { AUDIT_MAX, AUDIT_PAGE, nextAuditLimit, splitFetched, wibTodayISO } from '../settings/audit/auditFilter'
import { actorLabel, memberEmails } from '../settings/audit/auditSummary'
import {
  DEFAULT_STAFF_RANGE,
  DELETED_NAMES_OPTIONS,
  REMOVED_MEMBERS_OPTIONS,
  STAFF_RANGES,
  buildLookups,
  byDay,
  completeGroups,
  dayHeading,
  describeAction,
  filterActions,
  groupActions,
  parseStaffRange,
  staffLogOptions,
  staffPeople,
  stayMovesOptions,
  wibTime,
  type StaffAction,
} from './staffActivity'

/** "Riwayat staf" (owner/admin, SPEC 7.39): what each staff member did, one line per action, newest first. */
export function StaffActivityPage() {
  const { role } = useOrg()
  if (role !== 'owner' && role !== 'admin') {
    return (
      <>
        <PageHeader title="Riwayat staf" />
        <EmptyState
          icon={<ShieldOff className="h-10 w-10" />}
          title="Tidak memiliki akses"
          description="Riwayat staf hanya dapat dilihat oleh pemilik dan admin."
          action={
            <Link to="/dashboard" className="text-sm font-medium text-brand-700 hover:underline">
              Kembali ke dashboard
            </Link>
          }
        />
      </>
    )
  }
  return <StaffActivity />
}

/** The same people and days: the rows already shown may stay while more of them load. */
const sameSelection = (a: ListOptions<AuditLogEntry> | undefined, b: ListOptions<AuditLogEntry>) =>
  JSON.stringify([a?.where, a?.gte, a?.lte]) === JSON.stringify([b.where, b.gte, b.lte])

function StaffActivity() {
  const { properties, financePropertyIds, isLocalMode } = useOrg()
  const members = useTable('organization_members', { orderBy: { column: 'created_at', ascending: true } })
  const removed = useTable('audit_log', REMOVED_MEMBERS_OPTIONS, { staleTime: 0 })
  // names of what was deleted since; without them a line only says less
  const deleted = useTable('audit_log', DELETED_NAMES_OPTIONS, { staleTime: 0 })
  const leases = useTable('leases')
  const rooms = useTable('rooms')
  const tenants = useTable('tenants')

  // the filters live in the address, so coming back from a stay keeps them
  const [params, setParams] = useSearchParams()
  const range = parseStaffRange(params.get('hari'))
  const moneyOnly = params.get('uang') === '1'
  const changesOnly = params.get('ubah') === '1'
  const limit = Math.min(Math.max(Number(params.get('baris')) || AUDIT_PAGE, AUDIT_PAGE), AUDIT_MAX)
  const set = (changes: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        // other people or days start at the first page again; the checkboxes only filter what is loaded
        if ('hari' in changes || 'staf' in changes) next.delete('baris')
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) next.delete(key)
          else next.set(key, value)
        }
        return next
      },
      { replace: true },
    )

  const people = useMemo(() => (members.data && removed.data ? staffPeople(members.data, removed.data) : null), [members.data, removed.data])
  const picked = people?.find((p) => p.userId === params.get('staf'))?.userId ?? ''
  const userIds = picked ? [picked] : (people ?? []).map((p) => p.userId)
  // an app left open over midnight: coming back to it renders again, so the days are counted from the new today
  const [, setSeenDay] = useState(wibTodayISO)
  useEffect(() => {
    const look = () => setSeenDay(wibTodayISO())
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
    return () => {
      window.removeEventListener('focus', look)
      document.removeEventListener('visibilitychange', look)
    }
  }, [])
  const today = wibTodayISO()
  const opts = staffLogOptions(userIds, range, today, limit)
  const log = useTable('audit_log', opts, {
    staleTime: 0,
    enabled: userIds.length > 0,
    placeholderData: (previous, query) => (sameSelection(query?.queryKey[3] as ListOptions<AuditLogEntry> | undefined, opts) ? previous : undefined),
  })
  const moves = useTable('audit_log', stayMovesOptions(range, today), { staleTime: 0 })

  const lookups = useMemo(
    () =>
      buildLookups({
        leases: leases.data ?? [],
        rooms: rooms.data ?? [],
        tenants: tenants.data ?? [],
        properties,
        history: [...(deleted.data ?? []), ...(log.data ?? []), ...(moves.data ?? [])],
      }),
    [leases.data, rooms.data, tenants.data, properties, deleted.data, log.data, moves.data],
  )
  const emails = useMemo(() => memberEmails(members.data ?? [], removed.data ?? []), [members.data, removed.data])

  const { rows, hasMore } = useMemo(() => {
    const data = log.data ?? []
    // while a longer page loads, the rows shown are the shorter one with its probe row
    return log.isPlaceholderData ? { rows: data.slice(0, -1), hasMore: true } : splitFetched(data, limit)
  }, [log.data, log.isPlaceholderData, limit])
  const actions = useMemo(() => {
    const groups = completeGroups(groupActions(rows), rows, hasMore)
    return groups.map((g) => describeAction(g, lookups))
  }, [rows, hasMore, lookups])
  const shown = filterActions(actions, { moneyOnly, changesOnly })

  const needed = [members, removed, leases, rooms, tenants, moves, ...(userIds.length > 0 ? [log] : [])]
  // fatal only without data: a failed background refresh keeps the page as it is
  const failed = needed.find((q) => q.isError && q.data === undefined)
  const isPending = !people || needed.some((q) => q.isPending)

  let content: ReactNode
  if (failed) {
    content = (
      <div className="space-y-2">
        <ErrorState error={failed.error} />
        <p className="text-sm text-slate-600">Riwayat hanya bisa dibaca saat ada internet.</p>
        <Button variant="outline" onClick={() => void Promise.all(needed.map((q) => q.refetch()))}>
          Coba lagi
        </Button>
      </div>
    )
  } else if (isPending) {
    content = <LoadingState label="Memuat riwayat staf…" />
  } else if (actions.length === 0) {
    content = (
      <EmptyState
        title={userIds.length === 0 && !isLocalMode ? 'Belum ada staf' : 'Belum ada catatan staf'}
        description={
          isLocalMode
            ? 'Mode Demo tidak mencatat riwayat perubahan.'
            : userIds.length === 0
              ? 'Undang staf dari Pengaturan. Yang mereka catat akan tampil di sini.'
              : 'Tidak ada yang dicatat atau diubah pada hari yang dipilih.'
        }
      />
    )
  } else {
    content = (
      <>
        {shown.length === 0 && (
          <EmptyState
            title="Tidak ada yang cocok"
            description={
              !hasMore
                ? 'Matikan saringan untuk melihat semua catatan.'
                : limit < AUDIT_MAX
                  ? 'Belum ada yang cocok di baris yang sudah dimuat. Muat lebih banyak atau matikan saringan.'
                  : `Belum ada yang cocok di ${AUDIT_MAX} baris terbaru. Matikan saringan untuk melihat yang dimuat.`
            }
          />
        )}
        {byDay(shown).map(({ day, actions: ofDay }) => (
          <section key={day} aria-label={dayHeading(day, today)} className="space-y-2">
            <h2 className="text-sm font-semibold text-slate-700" data-testid="staff-day">
              {dayHeading(day, today)}
            </h2>
            <Card>
              <ul className="divide-y divide-slate-100">
                {ofDay.map((a) => (
                  <ActionLine key={a.id} action={a} who={actorLabel(a.actorId, emails, a.actorEmail)} />
                ))}
              </ul>
            </Card>
          </section>
        ))}
        {hasMore && limit < AUDIT_MAX && (
          <div className="text-center">
            <Button variant="outline" onClick={() => set({ baris: String(nextAuditLimit(limit)) })} disabled={log.isPlaceholderData}>
              {log.isPlaceholderData ? 'Memuat…' : 'Muat lebih banyak'}
            </Button>
          </div>
        )}
        {hasMore && limit >= AUDIT_MAX && (
          <p className="text-center text-sm text-slate-600">
            Masih ada yang lebih lama: halaman ini memuat paling banyak {AUDIT_MAX} baris terbaru.
            {!picked && userIds.length > 1 && ' Pilih satu staf untuk melihat lebih jauh.'} Semuanya ada di Pengaturan → Riwayat perubahan, bisa disaring per tanggal.
          </p>
        )}
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="Riwayat staf"
        subtitle="Yang dicatat dan diubah staf, dari yang terbaru."
        actions={
          <Link to="/laporan" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50">
            <ArrowLeft className="h-4 w-4" aria-hidden /> Laporan
          </Link>
        }
      />

      <div className="mx-auto max-w-2xl space-y-4">
        <Card>
          <CardBody className="space-y-3">
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Hari">
              {STAFF_RANGES.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  aria-pressed={range === r.value}
                  onClick={() => set({ hari: r.value === DEFAULT_STAFF_RANGE ? null : r.value })}
                  className={clsx(
                    'h-10 rounded-lg border px-1 text-sm font-medium',
                    range === r.value ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50',
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <Select
              label="Staf"
              value={picked}
              onChange={(e) => set({ staf: e.target.value || null })}
              options={[{ value: '', label: 'Semua staf' }, ...(people ?? []).map((p) => ({ value: p.userId, label: p.removed ? `${p.label} (sudah dikeluarkan)` : p.label }))]}
            />
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              <label className="flex min-h-10 items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" className="h-4 w-4" checked={moneyOnly} onChange={(e) => set({ uang: e.target.checked ? '1' : null })} />
                Hanya uang
              </label>
              <label className="flex min-h-10 items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" className="h-4 w-4" checked={changesOnly} onChange={(e) => set({ ubah: e.target.checked ? '1' : null })} />
                Hanya perubahan &amp; pembatalan
              </label>
            </div>
          </CardBody>
        </Card>

        <p className="text-xs text-slate-500">
          Jam di sini adalah saat catatan tiba di server. Yang dicatat tanpa internet memakai jam terkirimnya.
          {financePropertyIds !== undefined && ' Halaman ini menampilkan semua kos.'}
        </p>

        {content}
      </div>
    </>
  )
}

function ActionLine({ action, who }: { action: StaffAction; who: string }) {
  const body = (
    <div className="flex items-start gap-2 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm text-slate-500">
          <span className="tabular-nums">{wibTime(action.at)}</span> · <span className="break-all font-medium text-slate-700">{who}</span>
        </p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base text-slate-900">
          <span className="font-semibold">{action.title}</span>
          {action.place && <span className="min-w-0 break-words">{action.place}</span>}
          {action.marks.map((m) => (
            <Badge key={m} tone="danger">
              {m}
            </Badge>
          ))}
        </p>
        {[...action.details, ...action.changes].map((line, i) => (
          <p key={i} className="break-words text-sm text-slate-700">
            {line}
          </p>
        ))}
      </div>
      {action.leaseId && <ChevronRight className="mt-1 h-5 w-5 shrink-0 text-slate-400" aria-hidden />}
    </div>
  )
  return (
    <li data-testid="staff-action">
      {action.leaseId ? (
        <Link to={`/sewa/${action.leaseId}`} className="block hover:bg-slate-50">
          {body}
        </Link>
      ) : (
        body
      )}
    </li>
  )
}
