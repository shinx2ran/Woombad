import { useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CloudUpload, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react'
import { Badge, Button, Card, CardBody, ConfirmDialog, EmptyState, PageHeader, useToast } from '../../components/ui'
import { useServerStatus } from '../../components/serverStatus'
import { useOnline } from '../../hooks/useOnline'
import { useSyncState } from '../../hooks/useOfflineQueue'
import { useOrg } from '../../hooks/useOrg'
import { formatDateTime } from '../../lib/format'
import { deliveredPartsOf, getOutbox, type OutboxEntry } from '../../lib/offline/outbox'
import { readServerRow } from '../../lib/offline/serverRow'
import { dismissRenumbered, syncNow } from '../../lib/offline/sync'
import type { Invoice, Lease, Room, Tenant } from '../../types/db'
import { columnLabel, describeFieldValue, describeOutboxEntry, EMPTY_NAMES, referencedIds, type OutboxNames } from './describe'

export const KEEP_MINE_LABEL = 'Tetap kirim perubahan saya'
export const OFFLINE_SYNC_NOTE = 'Sedang offline. Tombol ini aktif lagi saat internet tersambung; catatan terkirim otomatis begitu online.'

/** "Belum terkirim": every record made without a connection that the server has not taken yet, in the order it is sent. */
export function OutboxPage() {
  const { isLocalMode } = useOrg()
  if (isLocalMode) {
    return (
      <>
        <PageHeader title="Belum terkirim" />
        <EmptyState title="Tidak tersedia di Mode Demo" description="Mode Demo menyimpan data di perangkat ini, jadi tidak ada yang perlu dikirim." />
      </>
    )
  }
  return <OutboxList />
}

async function lookup<T>(read: () => Promise<T | null>): Promise<T | null> {
  try {
    return await read()
  } catch {
    return null
  }
}

/**
 * SPEC 7.38: her held record is a check-in from Daftar tunggu, and this is its entry's change. Sent over the top once
 * that entry is no longer waiting, it books the same person a second time.
 */
function checkInFromList(entry: OutboxEntry, entries: readonly OutboxEntry[]): OutboxEntry | null {
  const target = entries.find((e) => e.id === (entry.holdEntryId ?? entry.id)) ?? entry
  if (target.table !== 'waitlist' || target.kind !== 'update' || target.patch?.status !== 'booked' || !target.actionId) return null
  return entries.some((e) => e.actionId === target.actionId && e.kind === 'insert' && e.table === 'leases') ? target : null
}

/** throws when the server cannot be asked */
async function stillWaiting(repo: object, id: string): Promise<boolean> {
  const row = await readServerRow(repo, 'waitlist', id)
  if (row === undefined) throw new Error('Belum bisa diperiksa. Tunggu ada sinyal, lalu coba lagi.')
  return row?.status === 'waiting'
}

/** "Tetap kirim perubahan saya" for her check-in from Daftar tunggu: only while the entry still waits on the server */
function KeepWaitingCheckIn({ target, loading, onAsk }: { target: OutboxEntry; loading: boolean; onAsk: () => void }) {
  const { repo, org } = useOrg()
  const waiting = useQuery({ queryKey: ['org', org.id, 'outbox-waiting', target.rowId], queryFn: () => stillWaiting(repo, target.rowId), staleTime: 0, retry: false })
  if (waiting.data === false) {
    return (
      <p data-testid="outbox-taken" className="w-full font-semibold text-slate-900">
        Orang ini sudah di-check-in atau dibatalkan dari HP lain. Jangan dikirim: bisa jadi dua sewa.
      </p>
    )
  }
  return (
    <Button size="sm" variant="secondary" icon={<RotateCcw className="h-4 w-4" />} onClick={waiting.data ? onAsk : () => void waiting.refetch()} loading={loading || waiting.isFetching}>
      {waiting.data ? KEEP_MINE_LABEL : 'Periksa lagi'}
    </Button>
  )
}

/** The people, rooms and invoices the queued records point at, read from the device's copy (pending ones included). */
function useNames(entries: readonly OutboxEntry[]) {
  const { repo, org } = useOrg()
  const signature = entries.map((e) => e.id).join(',')
  return useQuery<OutboxNames>({
    queryKey: ['org', org.id, 'outbox-names', signature],
    enabled: entries.length > 0,
    staleTime: 0,
    queryFn: async () => {
      const ids = referencedIds(entries)
      const [leases, invoices, tenants0, rooms0] = await Promise.all([
        Promise.all(ids.leases.map((id) => lookup(() => repo.get('leases', id)))),
        Promise.all(ids.invoices.map((id) => lookup(() => repo.get('invoices', id)))),
        Promise.all(ids.tenants.map((id) => lookup(() => repo.get('tenants', id)))),
        Promise.all(ids.rooms.map((id) => lookup(() => repo.get('rooms', id)))),
      ])
      const have = <T extends { id: string }>(rows: (T | null)[]) => new Map(rows.filter((r): r is T => r !== null).map((r) => [r.id, r]))
      const leaseMap = have<Lease>(leases)
      const tenantMap = have<Tenant>(tenants0)
      const roomMap = have<Room>(rooms0)
      // the tenant and room of a lease that was only found through a payment or an invoice
      const more = await Promise.all([
        ...[...leaseMap.values()].filter((l) => !tenantMap.has(l.tenant_id)).map((l) => lookup(() => repo.get('tenants', l.tenant_id))),
      ])
      for (const t of more) if (t) tenantMap.set(t.id, t)
      const moreRooms = await Promise.all([...leaseMap.values()].filter((l) => !roomMap.has(l.room_id)).map((l) => lookup(() => repo.get('rooms', l.room_id))))
      for (const r of moreRooms) if (r) roomMap.set(r.id, r)
      return { leases: leaseMap, invoices: have<Invoice>(invoices), tenants: tenantMap, rooms: roomMap }
    },
  })
}

function OutboxList() {
  const { repo, inputOnly } = useOrg()
  const toast = useToast()
  const qc = useQueryClient()
  const online = useOnline()
  const server = useServerStatus()
  const offline = !online || server === 'unreachable'
  const outbox = getOutbox()
  const snapshot = useSyncExternalStore(outbox.subscribe, outbox.getSnapshot, outbox.getSnapshot)
  const sync = useSyncState(true)
  const names = useNames(snapshot.entries)
  const [busyId, setBusyId] = useState<string | null>(null)
  // the entry whose discard is being confirmed, and everything that goes with it
  const [discarding, setDiscarding] = useState<{ entry: OutboxEntry; cascade: OutboxEntry[] } | null>(null)
  const [discardBusy, setDiscardBusy] = useState(false)
  // a "changed elsewhere" hold whose overwrite is being confirmed: what the server holds now against what the user changed
  const [overwriting, setOverwriting] = useState<{ entry: OutboxEntry; fields: { key: string; server: string | null; mine: string }[] } | null>(null)
  const [overwriteBusy, setOverwriteBusy] = useState(false)

  const textOf = (entry: OutboxEntry) => describeOutboxEntry(entry, names.data ?? EMPTY_NAMES)
  const oneLine = (entry: OutboxEntry) => {
    const text = textOf(entry)
    return text.details.length > 0 ? `${text.title} (${text.details.join(' · ')})` : text.title
  }

  const runSync = async () => {
    const result = await syncNow()
    if (result.outcome === 'offline') toast.error('Server belum terjangkau. Dicoba lagi otomatis.')
    else if (result.outcome === 'held') toast.error('Pengiriman berhenti: ada catatan yang ditahan.')
    else if (result.outcome === 'idle') toast.toast('Tidak ada catatan yang perlu dikirim.')
    // 'done' says so itself (sync session), 'busy' means another tab is sending
  }

  const retry = async (entry: OutboxEntry) => {
    setBusyId(entry.id)
    try {
      await outbox.retry(entry.id)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengirim ulang.')
    } finally {
      setBusyId(null)
    }
  }

  /** asked again right before anything is sent: the owner may book the person while the question is open */
  const takenMeanwhile = async (entry: OutboxEntry) => {
    const checkIn = inputOnly ? checkInFromList(entry, snapshot.entries) : null
    if (!checkIn || (await stillWaiting(repo, checkIn.rowId))) return false
    void qc.invalidateQueries({ queryKey: ['org'] })
    return true
  }

  /** "Tetap kirim perubahan saya": shows, per changed field, the value on the server now and the user's own, then asks. */
  const askOverwrite = async (entry: OutboxEntry) => {
    setBusyId(entry.id)
    try {
      // the hold may be about a later entry of the same action
      const target = snapshot.entries.find((e) => e.id === (entry.holdEntryId ?? entry.id)) ?? entry
      if (await takenMeanwhile(entry)) return
      const server = await readServerRow(repo, target.table, target.rowId)
      const fields = Object.entries(target.patch ?? {}).map(([key, value]) => ({
        key,
        server: server ? describeFieldValue(key, server[key]) : null,
        mine: describeFieldValue(key, value),
      }))
      setOverwriting({ entry, fields })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memeriksa catatan.')
    } finally {
      setBusyId(null)
    }
  }

  const confirmOverwrite = async () => {
    if (!overwriting) return
    setOverwriteBusy(true)
    try {
      if (await takenMeanwhile(overwriting.entry)) return
      await outbox.retry(overwriting.entry.id, { overwrite: true })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengirim ulang.')
    } finally {
      setOverwriteBusy(false)
      setOverwriting(null)
    }
  }

  const askDiscard = async (entry: OutboxEntry) => {
    setBusyId(entry.id)
    try {
      setDiscarding({ entry, cascade: await outbox.previewDiscard(entry.id) })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memeriksa catatan.')
    } finally {
      setBusyId(null)
    }
  }

  const confirmDiscard = async () => {
    if (!discarding) return
    setDiscardBusy(true)
    try {
      const gone = await outbox.discard(discarding.entry.id)
      toast.success(gone.length > 1 ? `${gone.length} catatan dibuang.` : 'Catatan dibuang.')
      // the rows those records made are gone from the copy: every screen reads again
      void qc.invalidateQueries()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuang catatan.')
    } finally {
      setDiscardBusy(false)
      setDiscarding(null)
    }
  }

  const subtitle = snapshot.total === 0 ? 'Semua catatan sudah terkirim.' : `${snapshot.pending} menunggu · ${snapshot.held} ditahan`

  return (
    <>
      <PageHeader
        title="Belum terkirim"
        subtitle={subtitle}
        actions={
          <Button icon={<RefreshCw className="h-4 w-4" />} onClick={() => void runSync()} loading={sync.running} disabled={offline}>
            Sinkronkan sekarang
          </Button>
        }
      />
      {offline && <p className="mb-3 text-sm text-amber-800">{OFFLINE_SYNC_NOTE}</p>}

      {sync.renumbered.length > 0 && (
        <div role="status" className="mb-4 flex items-start gap-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2.5 text-sm text-sky-900">
          <p className="min-w-0 flex-1">
            Nomor tagihan diubah karena sudah dipakai di perangkat lain: {sync.renumbered.map((r) => `${r.from} → ${r.to}`).join(', ')}.
          </p>
          <button type="button" onClick={() => dismissRenumbered()} className="shrink-0 rounded p-0.5 hover:bg-sky-100" aria-label="Tutup pemberitahuan">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {snapshot.total === 0 ? (
        <EmptyState
          icon={<CloudUpload className="h-10 w-10" />}
          title="Tidak ada catatan yang belum terkirim"
          description="Catatan yang dibuat saat offline muncul di sini sampai terkirim ke server."
        />
      ) : (
        <div className="space-y-2">
          {snapshot.held > 0 && (
            <p className="flex items-start gap-2 text-sm text-slate-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" aria-hidden />
              Pengiriman berhenti di catatan yang ditahan; catatan sesudahnya menunggu keputusan Anda.
            </p>
          )}
          <ol className="space-y-2">
            {snapshot.entries.map((entry, index) => {
              const text = textOf(entry)
              const held = entry.state === 'held'
              return (
                <li key={entry.id}>
                  <Card className={held ? 'border-orange-300' : undefined}>
                    <CardBody className="space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900">
                            {index + 1}. {text.title}
                          </p>
                          {text.details.length > 0 && <p className="text-xs text-slate-600">{text.details.join(' · ')}</p>}
                          <p className="text-xs text-slate-400">Dicatat {formatDateTime(entry.createdAt)}
                            {entry.actionLabel ? ` · ${entry.actionLabel}` : ''}</p>
                        </div>
                        <Badge tone={held ? 'warning' : 'info'}>{held ? 'Ditahan' : 'Menunggu'}</Badge>
                      </div>
                      {held && (
                        <>
                          <p className="rounded-lg bg-orange-50 px-3 py-2 text-sm text-orange-900">
                            {entry.holdReason ?? 'Ditolak server.'}
                            {entry.holdEntryId && snapshot.entries.some((e) => e.id === entry.holdEntryId) && (
                              <span className="mt-1 block text-xs">Menyangkut: {oneLine(snapshot.entries.find((e) => e.id === entry.holdEntryId) as OutboxEntry)}</span>
                            )}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {entry.holdCode === 'changed' && inputOnly && checkInFromList(entry, snapshot.entries) ? (
                              <KeepWaitingCheckIn target={checkInFromList(entry, snapshot.entries)!} loading={busyId === entry.id} onAsk={() => void askOverwrite(entry)} />
                            ) : entry.holdCode === 'changed' ? (
                              <Button size="sm" variant="secondary" icon={<RotateCcw className="h-4 w-4" />} onClick={() => void askOverwrite(entry)} loading={busyId === entry.id}>
                                {KEEP_MINE_LABEL}
                              </Button>
                            ) : (
                              <Button size="sm" variant="secondary" icon={<RotateCcw className="h-4 w-4" />} onClick={() => void retry(entry)} loading={busyId === entry.id}>
                                Kirim ulang
                              </Button>
                            )}
                            {/* SPEC 7.38: a "Hanya input" member never throws a record away: it can be money taken at the
                                door that is nowhere else */}
                            {!inputOnly && (
                              <Button size="sm" variant="outline" icon={<Trash2 className="h-4 w-4" />} onClick={() => void askDiscard(entry)} disabled={busyId === entry.id}>
                                Buang
                              </Button>
                            )}
                          </div>
                          {inputOnly && (
                            <div className="space-y-2 text-slate-900">
                              <p className="font-semibold">Jangan dibuang. Tunjukkan HP ini ke pemilik.</p>
                              {/* the only way past a record the server will always refuse: said here, not only in the SPEC */}
                              <p data-testid="outbox-owner-steps">
                                Untuk pemilik: foto dulu catatan ini. Di HP pemilik, buka Pengaturan dan matikan “Hanya input” untuk akun ini sebentar. Lalu di HP ini
                                tutup dan buka lagi aplikasinya: tombol “Buang” muncul. Sesudah itu nyalakan lagi “Hanya input”, dan catat ulang yang perlu.
                              </p>
                            </div>
                          )}
                        </>
                      )}
                    </CardBody>
                  </Card>
                </li>
              )
            })}
          </ol>
        </div>
      )}

      <ConfirmDialog
        open={overwriting !== null}
        onClose={() => (overwriteBusy ? undefined : setOverwriting(null))}
        onConfirm={() => void confirmOverwrite()}
        loading={overwriteBusy}
        title="Tetap kirim perubahan Anda?"
        confirmLabel="Kirim perubahan saya"
        cancelLabel="Batal"
        message={
          overwriting && (
            <div className="space-y-2">
              <p>Data ini sudah diubah dari perangkat lain. Bila dikirim, hanya kolom di bawah yang ditimpa dengan perubahan Anda; kolom lain di server tidak disentuh.</p>
              <ul className="list-disc space-y-1 pl-5">
                {overwriting.fields.map((f) => (
                  <li key={f.key}>
                    <strong>{columnLabel(f.key)}</strong>: di server sekarang {f.server === null ? '(tidak bisa dibaca sekarang)' : f.server}, perubahan Anda {f.mine}
                  </li>
                ))}
              </ul>
            </div>
          )
        }
      />

      <ConfirmDialog
        open={discarding !== null}
        onClose={() => (discardBusy ? undefined : setDiscarding(null))}
        onConfirm={() => void confirmDiscard()}
        loading={discardBusy}
        title="Buang catatan ini?"
        confirmLabel="Buang"
        cancelLabel="Batal"
        message={
          discarding && (
            <div className="space-y-2">
              <p>Catatan ini tidak akan dikirim ke server dan hilang dari perangkat ini:</p>
              <ul className="list-disc space-y-1 pl-5">
                <li>{oneLine(discarding.entry)}</li>
              </ul>
              {discarding.cascade.length > 1 && (
                <>
                  <p>Catatan sesudahnya yang bergantung padanya ikut dibuang:</p>
                  <ul className="list-disc space-y-1 pl-5">
                    {discarding.cascade.slice(1).map((entry) => (
                      <li key={entry.id}>{oneLine(entry)}</li>
                    ))}
                  </ul>
                </>
              )}
              {deliveredPartsOf(discarding.cascade).length > 0 && (
                <p className="font-medium text-orange-800">Bagian yang sudah terkirim tetap ada di server: {deliveredPartsOf(discarding.cascade).join('; ')}. Perbaiki sendiri bila perlu.</p>
              )}
            </div>
          )
        }
      />
    </>
  )
}
