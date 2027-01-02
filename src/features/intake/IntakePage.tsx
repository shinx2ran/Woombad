/**
 * Catat (SPEC 7.36): a chat in which the housekeeper writes or pastes what happened. The assistant answers with what it
 * read and asks for what is missing; under the answer each event has a card that opens the form it belongs to. Nothing
 * of the kos is saved without the form's Simpan button; the chat itself keeps its messages for 60 days.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { BedDouble, DoorOpen, Wallet } from 'lucide-react'
import { useDirtyWhile } from '../../app/dirtyState'
import { Button, ErrorState, LoadingState, Modal, PageHeader, useSimpleUi, useToast } from '../../components/ui'
import { WAITLIST_PATH } from '../../app/inputOnly'
import { isFirstPage } from '../../app/pageTransitions'
import { forSimple } from '../../domain/saveSentence'
import { composeReply, continuesEntry, MAX_INTAKE_TEXT_CHARS, type IntakeEntry } from '../../domain/intake'
import { useOrg } from '../../hooks/useOrg'
import { useInvalidate, useTable } from '../../hooks/useTable'
import { outstandingFor } from '../../domain/billing'
import { todayISO } from '../../lib/format'
import type { IntakeMessage, Room } from '../../types/db'
import { ExpenseFormModal } from '../expenses/ExpenseFormModal'
import type { ExpenseDraft } from '../expenses/expenseUtils'
import { roomDisplayState, roomWithKos, sortRoomsNatural } from '../properties/roomUtils'
import { prepareProofPhoto } from '../proof/proofUpload'
import { CheckInNoticeCard } from '../quick/CheckInNoticeCard'
import { QuickCheckInModal, type QuickCheckInInitial, type QuickCheckInSaved } from '../quick/QuickCheckInModal'
import { useBoardData } from '../quick/useBoardData'
import { inKosFilter } from '../rencana/waitlist'
import { LoadFailed, OneKos, SimpleHome, SimpleStayList } from './SimpleHome'
import { stayRows, type StayListKind } from './simpleStays'
import { ChatComposer } from './ChatComposer'
import { ChatMessages } from './ChatMessages'
import {
  currentDraft,
  dismissedText,
  historyForParser,
  KTP_PHOTO_REPLY,
  KTP_PHOTO_TEXT,
  PROOF_FIRST_HINT,
  PROOF_PHOTO_TEXT,
  PROOF_RECEIVED_REPLY,
  photoForForm,
  proofMissing,
  proofReplies,
  readPayload,
  sameEntry,
  savedCheckInText,
  savedExpenseText,
  settleProof,
  withoutEntry,
} from './chatModel'
import { getChatState } from './chatStore'
import { CheckInCard, CheckOutCard, ExpenseCard, type RoomPick } from './IntakeCards'
import { activeLeaseInRoom, checkInInitial, expenseInitial, roomsNamed, roomStatusText, roomTakenText, sharedText } from './intakeModel'
import { parseIntake, ParseIntakeError, UNREACHABLE_NOTE } from './parseIntake'
import { useChat } from './useChat'

type Sheet =
  | { kind: 'checkin'; key: number; room: Room; initial?: QuickCheckInInitial; entry: IntakeEntry | null }
  | { kind: 'expense'; key: number; draft: ExpenseDraft; entry: IntakeEntry | null }
  | { kind: 'pickRoom' }
  | { kind: 'rooms' }

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false

const PICK_PHOTO_HINT = 'Tekan “Pakai foto ini” dulu.'
const PROOF_DROPPED_NOTE = 'Foto bukti dilepas karena isiannya berganti. Kirim ulang fotonya bila masih dipakai.'
/** an unclear line about money (not a plain "tidak disebut"), to repeat inside the form */
const isMoneyDoubt = (line: string) => /sewa|bayar|deposit|\bDP\b|lunas|harga|total|uang|Rp/i.test(line) && !/tidak disebut$/.test(line)

export function IntakePage() {
  const { org, properties, propertyFilterIds, selectedPropertyId, setSelectedPropertyId, inputOnly, canCorrect } = useOrg()
  // SPEC 7.38: a "Hanya input" member gets large buttons first and the chat under them
  const { simple } = useSimpleUi()
  const waitlist = useTable('waitlist')
  const data = useBoardData()
  // only her first screen asks: was the expense she left typed saved after all?
  // (of every kos: it may have been saved as "Bersama" before she was tied to one, SPEC 7.41)
  const expenses = useTable('expenses', undefined, { enabled: simple, everyKos: true })
  const toast = useToast()
  const invalidate = useInvalidate()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const today = todayISO()
  const { messages, state, post, update, owner, loading, loaded } = useChat()
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const sheetKey = useRef(0)
  const draft = useMemo(() => currentDraft(messages), [messages])

  // a pasted or shared message, or a picked photo, would be lost by an automatic app update
  useDirtyWhile(state.text.trim() !== '' || state.proof !== null)

  // a shared message (share_target) or a link: fill the box once, then take it out of the address
  useEffect(() => {
    const shared = sharedText(searchParams)
    if (shared === null) return
    if (shared) update(() => ({ text: shared }))
    const next = new URLSearchParams(searchParams)
    for (const key of ['title', 'text', 'url']) next.delete(key)
    setSearchParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  // the newest message stays in view; with the buttons on top (SPEC 7.38) only a message that just arrived is shown
  const seen = useRef<number | null>(null)
  useEffect(() => {
    if (!simple) {
      const page = document.scrollingElement
      if (page) page.scrollTop = page.scrollHeight
      return
    }
    if (loading) return
    if (seen.current !== null && messages.length > seen.current) {
      document.querySelector('[aria-label="Percakapan"] > li:last-child')?.scrollIntoView?.({ block: 'nearest' })
    }
    seen.current = messages.length
  }, [messages.length, state.reading, simple, loading])

  // the verdict on a saved payment's proof photo, once the payment row carries one (check-proof, SPEC 7.36)
  useEffect(() => {
    if (!loaded) return
    for (const reply of proofReplies(messages, data.payments)) {
      if (getChatState(owner).reported.has(reply.proofFor)) continue
      update((s) => ({ reported: new Set(s.reported).add(reply.proofFor) }))
      post('assistant', reply.content, { proofFor: reply.proofFor })
    }
  }, [loaded, messages, data.payments, owner, post, update])

  // back from a lease opened for a check-out: once it has ended, that entry is done
  useEffect(() => {
    const opened = getChatState(owner).checkout
    if (!opened || !loaded || data.leases.find((l) => l.id === opened.leaseId)?.status !== 'ended') return
    update(() => ({ checkout: null, picked: {} }))
    // that very entry; after a later message, the one reading of it that still names the same room
    let entry = draft?.entries.find((e) => sameEntry(e, opened.entry))
    if (!entry && opened.entry.kind === 'checkout' && opened.entry.room !== null) {
      const later = draft?.entries.filter((e) => continuesEntry(opened.entry, e)) ?? []
      if (later.length === 1) entry = later[0]
    }
    if (draft && entry) post('assistant', `Tersimpan: check-out kamar ${opened.room}.`, { entries: withoutEntry(draft.entries, entry) })
  }, [loaded, data.leases, draft, owner, post, update])

  const rooms = useMemo(() => {
    const shown = sortRoomsNatural(data.rooms.filter((r) => propertyFilterIds.includes(r.property_id)))
    const order = new Map(properties.map((p, i) => [p.id, i]))
    return shown.sort((a, b) => (order.get(a.property_id) ?? 0) - (order.get(b.property_id) ?? 0))
  }, [data.rooms, propertyFilterIds, properties])
  const roomLabel = (room: Room) => roomWithKos(room, properties, propertyFilterIds)
  // SPEC 7.38: one kos picked: her screens say which one, with the way to all of them
  const oneKos = simple && properties.length > 1 ? properties.find((p) => p.id === selectedPropertyId) : undefined
  const oneKosNote = (text: string) => <OneKos text={text} onShowAll={() => setSelectedPropertyId('all')} />
  // a notice about something left unsaved is said whatever kos is picked (its note would be thrown away otherwise)
  const allKos = properties.map((p) => p.id)
  const noticeRooms = data.rooms.map((r) => ({ ...r, name: roomWithKos(r, properties, allKos) }))
  // SPEC 7.38: her lists and cards name the room with its kos too
  const namedRooms = simple ? rooms.map((r) => ({ ...r, name: roomLabel(r) })) : rooms
  const stateOf = (room: Room) => roomDisplayState(room, data.leases, data.tenantById, data.invoices, data.payments, today)
  const notReady = data.isPending || Boolean(data.error) || loading

  /** the draft changed: the proof photo follows its check-in, or is let go (and the person told) */
  const settlePhoto = (before: IntakeEntry[], after: IntakeEntry[]) => {
    const proof = getChatState(owner).proof
    const next = settleProof(proof, before, after)
    if (proof && !next) toast.error(PROOF_DROPPED_NOTE)
    update(() => ({ proof: next }))
  }
  const removePhoto = () => update(() => ({ proof: null }))
  const forget = (entry: IntakeEntry) => update((s) => (s.proof?.entry && sameEntry(s.proof.entry, entry) ? { proof: null } : {}))

  const send = async () => {
    const message = state.text.trim()
    if (!message) return toast.error('Tulis atau tempel pesannya dulu.')
    if (message.length > MAX_INTAKE_TEXT_CHARS) return toast.error('Pesan terlalu panjang. Kirim sebagian saja.')
    if (getChatState(owner).reading) return
    const history = historyForParser(messages)
    const unsaved = draft?.entries ?? []
    post('user', message)
    update(() => ({ text: '', reading: true }))
    try {
      const result = await parseIntake({ orgId: org.id, text: message, today: todayISO(), roomNames: rooms.map((r) => r.name), history, draft: unsaved })
      const offline = result.engine === 'rules' && (isOffline() || result.notes === UNREACHABLE_NOTE)
      post('assistant', result.reply || composeReply(result), {
        entries: result.entries,
        unclear: result.unclear,
        engine: result.engine,
        // the offline line says it already
        ...(offline ? { offline } : result.notes ? { notes: result.notes } : {}),
      })
      settlePhoto(unsaved, readPayload({ entries: result.entries }).entries ?? [])
      // the reading is in the credit log (SPEC 7.17)
      if (result.engine === 'ai') void invalidate('scan_usage')
    } catch (err) {
      post('assistant', err instanceof ParseIntakeError ? err.message : 'Pesan tidak dapat dibaca. Coba lagi.')
      update((s) => ({ text: s.text || message }))
    } finally {
      update(() => ({ reading: false }))
    }
  }

  const sendPhoto = async (file: File, kind: 'proof' | 'ktp') => {
    if (kind === 'proof') {
      try {
        // the same preparation as at saving: a photo that cannot be used is refused now
        await prepareProofPhoto(file)
      } catch (err) {
        return toast.error(err instanceof Error ? err.message : 'Foto tidak dapat dipakai. Ambil ulang fotonya.')
      }
    }
    const id = post('user', kind === 'proof' ? PROOF_PHOTO_TEXT : KTP_PHOTO_TEXT)
    // with one unsaved check-in and nothing else, the photo is for it; otherwise the person picks, or the next one takes it
    const only = draft?.entries.length === 1 && draft.entries[0].kind === 'checkin' ? draft.entries[0] : null
    update((s) => ({ photos: new Map(s.photos).set(id, file), ...(kind === 'proof' ? { proof: { file, entry: only } } : {}) }))
    post('assistant', kind === 'proof' ? PROOF_RECEIVED_REPLY : KTP_PHOTO_REPLY)
  }

  const openCheckIn = (room: Room, initial: QuickCheckInInitial | undefined, entry: IntakeEntry | null) =>
    setSheet({ kind: 'checkin', key: ++sheetKey.current, room, initial, entry })
  const openExpense = (expense: ExpenseDraft, entry: IntakeEntry | null) => setSheet({ kind: 'expense', key: ++sheetKey.current, draft: expense, entry })
  const emptyExpense = (): ExpenseDraft => ({
    expense_date: todayISO(),
    property_id: null,
    lease_id: null,
    category: 'utilities',
    amount: 0,
    description: '',
    vendor: null,
    receipt_path: null,
  })

  const checkInSaved = (saved: QuickCheckInSaved, from: IntakeEntry | null) => {
    // a check-in saved through the quick button settles the unsaved entry of that room too
    const done = from ?? draft?.entries.find((e) => e.kind === 'checkin' && e.room === saved.roomName) ?? null
    const proof = getChatState(owner).proof
    const itsOwn = proof !== null && done !== null && proof.entry !== null && sameEntry(proof.entry, done)
    if (itsOwn && !saved.proofPath) toast.error(simple ? 'Foto bukti tidak ikut tersimpan. Beri tahu pemilik.' : 'Foto bukti tidak ikut tersimpan: tambahkan di halaman sewa bila perlu.')
    // the chat's photo is used up with its own check-in, or when the form it was put into saved a photo
    const used = itsOwn || (saved.proofPath !== null && photoForForm(proof, from, saved.roomName) !== null)
    update(() => ({ picked: {}, ...(used ? { proof: null } : {}) }))
    const text = savedCheckInText(saved, isOffline())
    post('assistant', simple ? forSimple(text) : text, {
      ...(draft && done ? { entries: withoutEntry(draft.entries, done) } : {}),
      ...(saved.proofPath ? { saved: { proofPath: saved.proofPath } } : {}),
    })
  }
  const expenseSaved = (saved: ExpenseDraft, from: IntakeEntry | null) => {
    update(() => ({ picked: {} }))
    post('assistant', savedExpenseText(saved, isOffline()), draft && from ? { entries: withoutEntry(draft.entries, from) } : null)
  }
  const dismiss = (entry: IntakeEntry) => {
    if (!draft) return
    update(() => ({ picked: {} }))
    forget(entry)
    post('assistant', dismissedText(entry), { entries: withoutEntry(draft.entries, entry) })
  }

  const roomPick = (key: string, written: string | null): RoomPick => {
    const named = roomsNamed(rooms, written)
    const choices = named.length === 1 ? [] : (named.length > 1 ? named : rooms).map((r) => ({ value: r.id, label: roomLabel(r) }))
    const room = named.length === 1 ? named[0] : rooms.find((r) => r.id === state.picked[key]) ?? null
    return { room, choices, label: room ? roomLabel(room) : null, onPick: (id) => update((s) => ({ picked: { ...s.picked, [key]: id } })) }
  }

  const cards = (message: IntakeMessage) => {
    if (!draft || message.id !== draft.messageId) return null
    if (data.isPending) return <LoadingState />
    // the first screen of a "Hanya input" member says it above, with "Coba lagi"
    if (data.error) return simple ? null : <ErrorState error={data.error} />
    const unclear = draft.payload.unclear ?? []
    return (
      // while a message is being read the entries are about to change
      <fieldset disabled={state.reading} className="w-full min-w-0 max-w-md space-y-2" aria-label="Belum disimpan">
        {unclear.length > 0 && (
          <ul className="list-disc space-y-0.5 rounded-lg bg-amber-50 py-2 pr-3 pl-7 text-xs text-amber-900" aria-label="Yang belum jelas">
            {unclear.map((line, i) => (
              // SPEC 7.38: no "halaman sewa" for a "Hanya input" member
              <li key={i}>{simple ? forSimple(line) : line}</li>
            ))}
          </ul>
        )}
        {draft.entries.map((entry, index) => {
          const key = `${index}:${entry.kind}`
          if (entry.kind === 'expense') {
            return <ExpenseCard key={key} entry={entry} onRecord={() => openExpense(expenseInitial(entry, today), entry)} onDismiss={() => dismiss(entry)} />
          }
          const pick = roomPick(`${key}:${entry.room ?? ''}`, entry.room)
          if (entry.kind === 'checkin') {
            const roomState = pick.room ? stateOf(pick.room) : null
            const mine = Boolean(state.proof?.entry && sameEntry(state.proof.entry, entry))
            const missing = proofMissing(entry, { inputOnly, hasProof: mine })
            const doubts = draft.payload.engine === 'ai' && draft.entries.length === 1 ? unclear.filter(isMoneyDoubt) : []
            return (
              <CheckInCard
                key={key}
                entry={entry}
                pick={pick}
                occupiedText={roomState ? roomTakenText(roomState) : null}
                blocked={missing ? (state.proof ? PICK_PHOTO_HINT : PROOF_FIRST_HINT) : null}
                photo={state.proof ? { mine, onUse: () => update((s) => (s.proof ? { proof: { file: s.proof.file, entry } } : {})) } : null}
                onContinue={() => pick.room && openCheckIn(pick.room, checkInInitial(entry, doubts), entry)}
                onDismiss={() => dismiss(entry)}
              />
            )
          }
          const lease = pick.room ? activeLeaseInRoom(data.leases, pick.room.id, today) : null
          return (
            <CheckOutCard
              key={key}
              entry={entry}
              pick={pick}
              lease={lease}
              tenantName={lease ? data.tenantById.get(lease.tenant_id)?.full_name : undefined}
              onOpenLease={(id, date) => {
                update(() => ({ checkout: pick.room ? { leaseId: id, room: pick.room.name, entry } : null }))
                navigate(`/sewa/${id}?action=checkout${date ? `&tanggal=${date}` : ''}${entry.deposit_returned === false ? '&deposit=belum' : ''}`)
              }}
              onDismiss={() => dismiss(entry)}
            />
          )
        })}
      </fieldset>
    )
  }

  // Check-in cepat without a message: any room nobody lives in (a booked one can still be let until the guest comes)
  const freeRooms = sheet?.kind === 'pickRoom' ? rooms.filter((r) => r.status !== 'maintenance' && stateOf(r).occupancy !== 'occupied') : []
  const quickClass = '!h-9 !px-3'

  const layar = simple ? searchParams.get('layar') : null
  const listKind: StayListKind | null = layar === 'keluar' || layar === 'bayar' || (layar === 'ubah' && canCorrect) ? layar : null
  /** opens a list of the first screen as its own page in history: the phone's back button returns */
  const openList = (kind: StayListKind) => navigate(`/catat?layar=${kind}`)
  const closeList = () => (isFirstPage(location) ? navigate('/catat', { replace: true }) : navigate(-1))
  /** "Pembayaran & biaya" opens the stay itself: its buttons are the choice. The other two lists open their sheet. */
  const openStay = (leaseId: string) => navigate(`/sewa/${leaseId}${listKind === 'keluar' ? '?action=checkout' : listKind === 'ubah' ? '?action=koreksi' : ''}`, { state: { from: 'awal' } })

  /** what each ended stay still owes, for "Pembayaran & biaya" */
  const owedByEnded = () => {
    const ended = new Set(data.leases.filter((l) => l.status === 'ended').map((l) => l.id))
    const byInvoice = new Map<string, typeof data.payments>()
    for (const p of data.payments) {
      if (p.invoice_id === null) continue
      const list = byInvoice.get(p.invoice_id)
      if (list) list.push(p)
      else byInvoice.set(p.invoice_id, [p])
    }
    const owed = new Map<string, number>()
    for (const inv of data.invoices) {
      if (!ended.has(inv.lease_id)) continue
      const rest = outstandingFor(inv, byInvoice.get(inv.id) ?? [])
      if (rest > 0) owed.set(inv.lease_id, (owed.get(inv.lease_id) ?? 0) + rest)
    }
    return owed
  }

  const chat = (
    <div className="flex-1">
        {loading ? (
          <LoadingState />
        ) : (
          <>
            {messages.length === 0 && (
              <p className="mx-auto max-w-sm rounded-lg bg-white p-3 text-center text-sm text-slate-600">
                Tulis atau tempel pesan, mis. check-in, check-out, atau pengeluaran. Pesan disimpan 60 hari.
              </p>
            )}
            <ChatMessages messages={messages} photos={state.photos} cards={cards} />
          </>
        )}
        {state.reading && (
          <p className="mt-2 text-sm text-slate-500" role="status">
            Membaca pesan…
          </p>
        )}
        {Boolean(data.error) && !draft && !simple && <ErrorState error={data.error} />}
    </div>
  )

  const composer = (
      <ChatComposer
        large={simple}
        text={state.text}
        onText={(text) => update(() => ({ text }))}
        onSend={() => void send()}
        onPhoto={(file, kind) => void sendPhoto(file, kind)}
        proof={state.proof?.file ?? null}
        proofFor={state.proof?.entry?.kind === 'checkin' ? `check-in${state.proof.entry.room ? ` kamar ${state.proof.entry.room}` : ''}` : null}
        onRemoveProof={removePhoto}
        disabled={notReady}
        reading={state.reading}
        quick={
          <>
            <Button variant="secondary" className={quickClass} icon={<DoorOpen className="h-4 w-4" />} disabled={notReady || state.reading} onClick={() => setSheet({ kind: 'pickRoom' })}>
              Check-in cepat
            </Button>
            <Button variant="secondary" className={quickClass} icon={<Wallet className="h-4 w-4" />} disabled={state.reading} onClick={() => openExpense(emptyExpense(), null)}>
              Tambah pengeluaran
            </Button>
            <Button variant="secondary" className={quickClass} icon={<BedDouble className="h-4 w-4" />} disabled={notReady} onClick={() => setSheet({ kind: 'rooms' })}>
              Kamar
            </Button>
          </>
        }
      />
  )

  return (
    <div className="flex min-h-[calc(100dvh-12rem)] flex-col md:min-h-[calc(100dvh-8rem)]">
      {!simple ? (
        <>
          <PageHeader title="Catat" subtitle="Tulis atau tempel pesan, periksa isiannya, baru simpan." />
          {chat}
          {composer}
        </>
      ) : listKind ? (
        data.isPending ? (
          <LoadingState />
        ) : data.error ? (
          <LoadFailed onBack={closeList} />
        ) : (
          <SimpleStayList
            key={listKind}
            kind={listKind}
            rows={stayRows(listKind, data.leases, namedRooms, data.tenantById, today, listKind === 'bayar' ? owedByEnded() : undefined)}
            invoices={data.invoices}
            onBack={closeList}
            onPick={openStay}
            note={oneKos ? oneKosNote(`Hanya ${oneKos.name} yang ditampilkan.`) : undefined}
          />
        )
      ) : (
        <div className="mx-auto w-full max-w-md space-y-6">
          <h1 className="sr-only">Catat</h1>
          {/* not while a sheet is open: its own save is still running */}
          {!sheet && !data.isPending && !data.error && (
            <CheckInNoticeCard
              orgId={org.id}
              rooms={noticeRooms}
              leases={data.leases}
              invoices={data.invoices}
              payments={data.payments}
              taken={(room) => room.status === 'maintenance' || stateOf(room).occupancy === 'occupied'}
              // the room itself, not the card's copy with the kos in its name
              onResume={(named) => openCheckIn(data.rooms.find((r) => r.id === named.id) ?? named, undefined, null)}
              onOpenStay={(id) => navigate(`/sewa/${id}`, { state: { from: 'awal' } })}
              entries={waitlist.data ?? []}
              tenants={data.tenants}
              onResumeEntry={(entryId) => navigate(WAITLIST_PATH, { state: { resume: entryId } })}
              onResumePayment={(leaseId) => navigate(`/sewa/${leaseId}?action=bayar`)}
              onResumeSheet={(leaseId, kind) => navigate(`/sewa/${leaseId}?action=${kind === 'perpanjang' ? 'bayar-perpanjang' : kind}`, { state: { from: 'awal' } })}
              onResumeCorrection={(leaseId) => navigate(`/sewa/${leaseId}?action=koreksi`, { state: { from: 'awal' } })}
              onResumeNewEntry={() => navigate(WAITLIST_PATH, { state: { newEntry: true } })}
              expenses={expenses.data ?? (expenses.isError ? [] : undefined)}
              onResumeExpense={() => openExpense(emptyExpense(), null)}
            />
          )}
          <SimpleHome
            ready={!data.isPending && !data.error}
            failed={Boolean(data.error)}
            onRetry={() => void queryClient.refetchQueries({ type: 'active' })}
            canCorrect={canCorrect}
            waiting={waitlist.data ? waitlist.data.filter((e) => e.status === 'waiting' && inKosFilter(e, propertyFilterIds)).length : null}
            onCheckIn={() => setSheet({ kind: 'pickRoom' })}
            onCheckOut={() => openList('keluar')}
            onCorrect={() => openList('ubah')}
            onMoney={() => openList('bayar')}
            onWaitlist={() => navigate(WAITLIST_PATH)}
            onExpense={() => openExpense(emptyExpense(), null)}
          />
          {composer}
          {messages.length > 0 || state.reading || loading ? chat : null}
        </div>
      )}

      {sheet?.kind === 'rooms' && (
        <Modal open onClose={() => setSheet(null)} title="Kamar" size="sm">
          <ul className="-my-2 divide-y divide-slate-100" aria-label="Daftar kamar">
            {rooms.map((room) => (
              <li key={room.id} className="flex items-baseline gap-3 py-2 text-sm">
                <span className="shrink-0 font-medium text-slate-900">{roomLabel(room)}</span>
                <span className="ml-auto min-w-0 text-right text-slate-600">{roomStatusText(stateOf(room))}</span>
              </li>
            ))}
            {rooms.length === 0 && <li className="py-3 text-sm text-slate-500">Belum ada kamar.</li>}
          </ul>
        </Modal>
      )}
      {sheet?.kind === 'pickRoom' && (
        <Modal open onClose={() => setSheet(null)} title={simple ? 'Pilih kamar' : 'Check-in cepat: pilih kamar'} size="sm">
          {oneKos && <div className="mb-3">{oneKosNote(freeRooms.length === 0 ? `Tidak ada kamar kosong di ${oneKos.name}.` : `Hanya ${oneKos.name} yang ditampilkan.`)}</div>}
          {freeRooms.length === 0 ? (
            !oneKos && <p className="text-sm text-slate-600">Tidak ada kamar kosong.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {freeRooms.map((room) => (
                <Button key={room.id} variant="secondary" className={simple ? '!h-16 !text-xl' : undefined} onClick={() => openCheckIn(room, undefined, null)}>
                  {simple ? `Kamar ${roomLabel(room)}` : roomLabel(room)}
                </Button>
              ))}
            </div>
          )}
        </Modal>
      )}
      {sheet?.kind === 'checkin' && (
        <QuickCheckInModal
          key={sheet.key}
          room={sheet.room}
          initial={sheet.initial}
          initialPhoto={photoForForm(state.proof, sheet.entry, sheet.room.name)}
          onPhotoRemoved={removePhoto}
          onSaved={(saved) => checkInSaved(saved, sheet.entry)}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'expense' && (
        <ExpenseFormModal
          key={sheet.key}
          mode="create"
          title="Catat pengeluaran"
          initial={sheet.draft}
          // an amount read from the message is attested by the person; the empty form's own is typed by them
          confirmAmount={sheet.entry !== null && sheet.draft.amount > 0}
          // typed by hand: kept on the phone; a chat message keeps its own
          keepDraft={sheet.entry === null}
          onClose={() => setSheet(null)}
          onSaved={(_date, saved) => expenseSaved(saved, sheet.entry)}
        />
      )}
    </div>
  )
}
