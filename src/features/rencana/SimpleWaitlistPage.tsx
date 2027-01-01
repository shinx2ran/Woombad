import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { EmptyState, LoadingState, useBackStep } from '../../components/ui'
import { useSettled } from '../../components/ui/useSettled'
import { useUnsentCount } from '../../hooks/useOfflineQueue'
import { useOrg } from '../../hooks/useOrg'
import { useTable } from '../../hooks/useTable'
import { formatCheckout, todayISO, whatsappLink } from '../../lib/format'
import { listDrafts } from '../../lib/formDraft'
import { waitlistDraftPrefix } from '../quick/checkinRecovery'
import { LoadFailed } from '../intake/SimpleHome'
import type { Room, WaitlistEntry } from '../../types/db'
import { QuickCheckInModal, type QuickCheckInSaved } from '../quick/QuickCheckInModal'
import { NOT_DEPLOYED_MESSAGE, NOT_DEPLOYED_RE } from './notDeployed'
import { SimpleRoomPicker } from './SimpleRoomPicker'
import { ScreenTop } from './SimpleParts'
import { SimpleWaitlistForm } from './SimpleWaitlistForm'
import { DANGER_BUTTON, FIELD_ERROR, PRIMARY_BUTTON, SECONDARY_BUTTON } from './simpleClasses'
import { useRencanaActions } from './useRencanaActions'
import { inKosFilter, sortWaitlist } from './waitlist'
import { addedText, checkInFromEntry, checkInMoneyLine, dayText, isOverdue, localPhone, stayText, wantedText } from './waitlistSimple'

/** One screen, one task. */
type Screen =
  | { kind: 'list' }
  | { kind: 'form'; entry: WaitlistEntry | null }
  | { kind: 'cancel'; entry: WaitlistEntry }
  | { kind: 'rooms'; entry: WaitlistEntry }
  | { kind: 'checkin'; entry: WaitlistEntry; room: Room }
  | { kind: 'saved'; lines: string[] }

/**
 * Daftar tunggu for a "Hanya input" member (SPEC 7.7): add, change, turn into a check-in, cancel. Large text and
 * buttons, no planner, no tenant pages, nothing deleted.
 */
export function SimpleWaitlistPage() {
  const { org, properties, propertyFilterIds, selectedPropertyId, isLocalMode } = useOrg()
  const waitlist = useTable('waitlist')
  const rooms = useTable('rooms')
  const leases = useTable('leases')
  const location = useLocation()
  const actions = useRencanaActions()
  const unsent = useUnsentCount(!isLocalMode)
  // "Lanjutkan daftar tunggu" on the first screen opens the entry that was left
  const [screen, setScreen] = useState<Screen>(() => ((location.state as { newEntry?: boolean } | null)?.newEntry ? { kind: 'form', entry: null } : { kind: 'list' }))
  const [showDone, setShowDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const running = useRef(false)
  const today = todayISO()
  // SPEC 7.38: "Lanjutkan" on the first screen, after the phone closed the app in the middle of a check-in from here
  const [resume, setResume] = useState(() => (location.state as { resume?: string } | null)?.resume)
  if (resume && waitlist.data && rooms.data) {
    setResume(undefined)
    const entry = waitlist.data.find((e) => e.id === resume && e.status === 'waiting')
    const roomId = listDrafts<{ roomId?: string }>(waitlistDraftPrefix(org.id)).find((d) => d.id === resume)?.values.roomId
    const room = rooms.data.find((r) => r.id === roomId)
    if (entry) setScreen(room ? { kind: 'checkin', entry, room } : { kind: 'rooms', entry })
  }

  const shown = useMemo(() => sortWaitlist((waitlist.data ?? []).filter((e) => inKosFilter(e, propertyFilterIds))), [waitlist.data, propertyFilterIds])
  const waiting = shown.filter((e) => e.status === 'waiting')
  const done = shown.filter((e) => e.status !== 'waiting')

  // every new screen starts at its top
  useEffect(() => {
    document.documentElement.scrollTop = 0
  }, [screen.kind])

  const go = (next: Screen) => {
    setFailure(null)
    setScreen(next)
  }
  const back = () => go({ kind: 'list' })
  // SPEC 7.38: the phone's back button closes one screen here, as "Kembali" does (the form and the check-in sheet
  // have their own step on top of this one)
  useBackStep(screen.kind !== 'list' && screen.kind !== 'form', () => (screen.kind === 'checkin' ? setScreen({ kind: 'rooms', entry: screen.entry }) : back()))
  // and no screen takes a tap for a moment: "Ya, batalkan" stands where the second tap of "Batalkan" lands
  const settled = useSettled(screen.kind)

  const setStatus = async (entry: WaitlistEntry, status: 'waiting' | 'cancelled', saved: string) => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setFailure(null)
    try {
      await actions.setEntryStatus(entry, status)
      setScreen({ kind: 'saved', lines: [saved] })
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'Gagal menyimpan. Tekan sekali lagi.')
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const entrySaved = (entry: WaitlistEntry, isNew: boolean) =>
    setScreen({
      kind: 'saved',
      lines: [
        isNew ? `${entry.name} masuk daftar tunggu.` : `Data ${entry.name} sudah diubah.`,
        `Mau masuk: ${wantedText(entry.wanted_from, today)}. ${stayText(entry, today)}.`,
      ],
    })

  const checkedIn = (entry: WaitlistEntry, saved: QuickCheckInSaved) =>
    setScreen({
      kind: 'saved',
      lines: [
        `Check-in kamar ${saved.roomName} untuk ${saved.tenantName} tersimpan.`,
        `Masuk ${dayText(saved.startDate, today)}, keluar ${formatCheckout(saved.endDate, 'EEEE, d MMM')}.`,
        checkInMoneyLine(saved),
        ...(saved.waitlistError ? [`Tetapi ${entry.name} masih tertulis di daftar tunggu. Jangan check-in lagi, beri tahu pemilik.`] : []),
      ],
    })

  if (screen.kind === 'form') {
    return (
      <Frame settled={settled}>
        <SimpleWaitlistForm
          key={screen.entry?.id ?? 'baru'}
          entry={screen.entry}
          entries={waitlist.data ?? []}
          propertyId={selectedPropertyId === 'all' ? '' : selectedPropertyId}
          properties={properties}
          onBack={back}
          onSaved={(saved) => entrySaved(saved, screen.entry === null)}
        />
      </Frame>
    )
  }

  if (screen.kind === 'saved') {
    return (
      <Frame settled={settled}>
        <div className="space-y-4" role="status" data-testid="waitlist-saved">
          <h1 className="text-[28px] font-bold text-emerald-800">Tersimpan</h1>
          {screen.lines.map((line) => (
            <p key={line} className="text-xl">
              {line}
            </p>
          ))}
          {unsent > 0 && <p className="text-xl font-semibold text-amber-900">Belum terkirim. Akan terkirim sendiri saat ada sinyal.</p>}
        </div>
        <button type="button" className={PRIMARY_BUTTON} onClick={back}>
          Kembali ke daftar tunggu
        </button>
      </Frame>
    )
  }

  if (screen.kind === 'cancel') {
    const { entry } = screen
    return (
      <Frame settled={settled}>
        <ScreenTop title={`Batalkan ${entry.name} dari daftar tunggu?`} onBack={back} />
        <p className="text-lg">Datanya tidak dihapus. Bisa dimasukkan lagi dari "Sudah selesai".</p>
        {failure && (
          <p role="alert" className={FIELD_ERROR}>
            {failure}
          </p>
        )}
        <div className="flex justify-end">
          <button type="button" className={DANGER_BUTTON} disabled={busy} onClick={() => void setStatus(entry, 'cancelled', `${entry.name} dibatalkan dari daftar tunggu.`)}>
            Ya, batalkan
          </button>
        </div>
        <div className="pt-8">
          <button type="button" className={PRIMARY_BUTTON} onClick={back}>
            Tidak, biarkan di daftar
          </button>
        </div>
      </Frame>
    )
  }

  if (screen.kind === 'rooms' || screen.kind === 'checkin') {
    const { entry } = screen
    return (
      <Frame settled={settled}>
        <SimpleRoomPicker entry={entry} onBack={back} onEdit={() => go({ kind: 'form', entry })} onPick={(room) => go({ kind: 'checkin', entry, room })} />
        {screen.kind === 'checkin' && (
          <QuickCheckInModal
            room={screen.room}
            waitlist={checkInFromEntry(entry, today)}
            // closed without saving: back to the rooms (after a save the "Tersimpan" screen stays)
            onClose={() => setScreen((s) => (s.kind === 'checkin' ? { kind: 'rooms', entry: s.entry } : s))}
            onSaved={(saved) => checkedIn(entry, saved)}
          />
        )}
      </Frame>
    )
  }

  const loadError = waitlist.error
  return (
    <Frame settled={settled}>
      <ScreenTop title="Daftar tunggu" />
      <button type="button" className={PRIMARY_BUTTON} onClick={() => go({ kind: 'form', entry: null })}>
        Tambah daftar tunggu
      </button>

      {waitlist.isPending ? (
        <LoadingState />
      ) : loadError instanceof Error && NOT_DEPLOYED_RE.test(loadError.message) ? (
        <EmptyState title="Daftar tunggu belum aktif di server" description={NOT_DEPLOYED_MESSAGE} />
      ) : loadError ? (
        <LoadFailed />
      ) : (
        <>
          {waiting.length === 0 && <p className="text-xl">Belum ada yang menunggu.</p>}
          <ul className="space-y-4">
            {waiting.map((e) => (
              <li key={e.id} className="space-y-3 rounded-2xl border-2 border-slate-300 bg-white p-4" data-testid="waitlist-entry" data-name={e.name}>
                <p className="text-2xl font-bold break-words">{e.name}</p>
                {isOverdue(e, today) && <p className="rounded-lg bg-amber-100 px-3 py-2 text-xl font-semibold text-amber-900">Tanggal sudah lewat</p>}
                <div className="text-xl">
                  <p>Mau masuk: {wantedText(e.wanted_from, today)}</p>
                  <p>{stayText(e, today)}</p>
                </div>
                {(e.notes || e.room_note) && <p className="text-lg break-words">Catatan: {[e.notes, e.room_note].filter(Boolean).join(' · ')}</p>}
                <p className="text-lg text-slate-700">{addedText(e.created_at, today)}</p>
                {e.phone && (
                  <a href={whatsappLink(e.phone) ?? undefined} target="_blank" rel="noopener noreferrer" className={SECONDARY_BUTTON}>
                    WhatsApp {localPhone(e.phone)}
                  </a>
                )}
                <button type="button" className={PRIMARY_BUTTON} onClick={() => go({ kind: 'rooms', entry: e })}>
                  Jadikan check-in
                </button>
                <button type="button" className={SECONDARY_BUTTON} onClick={() => go({ kind: 'form', entry: e })}>
                  Ubah data
                </button>
                <div className="mt-6 flex justify-end border-t-2 border-slate-200 pt-4">
                  <button type="button" className={DANGER_BUTTON} onClick={() => go({ kind: 'cancel', entry: e })}>
                    Batalkan
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {done.length > 0 && (
            <div className="space-y-3 pt-4">
              <button type="button" aria-expanded={showDone} className={SECONDARY_BUTTON} onClick={() => setShowDone((s) => !s)}>
                {showDone ? <ChevronUp className="h-6 w-6" aria-hidden /> : <ChevronDown className="h-6 w-6" aria-hidden />}
                Sudah selesai ({done.length})
              </button>
              {failure && (
                <p role="alert" className={FIELD_ERROR}>
                  {failure}
                </p>
              )}
              {showDone && (
                <ul className="space-y-4" data-testid="waitlist-done">
                  {done.map((e) => {
                    // the owner's "Batalkan sewa", or a cancel whose answer was lost, leaves the entry booked
                    const stayCancelled = e.status === 'booked' && Boolean(leases.data?.some((l) => l.id === e.lease_id && l.status === 'cancelled'))
                    return (
                    <li key={e.id} className="space-y-3 rounded-2xl border-2 border-slate-300 bg-slate-50 p-4" data-testid="waitlist-done-entry" data-name={e.name}>
                      <p className="text-2xl font-semibold break-words">{e.name}</p>
                      <p className="text-lg">
                        {e.status !== 'booked' ? 'Dibatalkan' : stayCancelled ? 'Sewa dibatalkan' : 'Sudah dapat kamar'} · {stayText(e, today)}
                      </p>
                      {e.status === 'booked' && e.lease_id && (
                        <Link to={`/sewa/${e.lease_id}`} className={SECONDARY_BUTTON}>
                          Lihat sewa
                        </Link>
                      )}
                      {(e.status === 'cancelled' || stayCancelled) && (
                        <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={() => void setStatus(e, 'waiting', `${e.name} menunggu lagi.`)}>
                          Masukkan lagi ke daftar
                        </button>
                      )}
                    </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </Frame>
  )
}

function Frame({ settled, children }: { settled: boolean; children: ReactNode }) {
  return (
    <div data-settling={settled ? undefined : ''} className="mx-auto max-w-lg space-y-5 text-lg text-slate-900" data-testid="waitlist-simple">
      {children}
    </div>
  )
}
