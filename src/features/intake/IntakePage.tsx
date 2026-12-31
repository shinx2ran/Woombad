/**
 * Catat (SPEC 7.36): paste what the housekeeper wrote in WhatsApp, have it read, then confirm each event in the form it
 * belongs to. This page saves nothing itself: Check-in cepat and the expense form do, when the person taps Simpan.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { ClipboardPaste, DoorOpen, Wallet } from 'lucide-react'
import { useDirtyWhile } from '../../app/dirtyState'
import { Button, Card, ErrorState, LoadingState, Modal, PageHeader, Textarea, useToast } from '../../components/ui'
import { MAX_INTAKE_TEXT_CHARS, type IntakeResult } from '../../domain/intake'
import { useAuth } from '../../hooks/useAuth'
import { useOrg } from '../../hooks/useOrg'
import { useInvalidate } from '../../hooks/useTable'
import { todayISO } from '../../lib/format'
import type { Room } from '../../types/db'
import { ExpenseFormModal } from '../expenses/ExpenseFormModal'
import type { ExpenseDraft } from '../expenses/expenseUtils'
import { roomDisplayState, sortRoomsNatural } from '../properties/roomUtils'
import { QuickCheckInModal, type QuickCheckInInitial } from '../quick/QuickCheckInModal'
import { useBoardData } from '../quick/useBoardData'
import { CheckInCard, CheckOutCard, ExpenseCard, type RoomPick } from './IntakeCards'
import { activeLeaseInRoom, checkInInitial, expenseInitial, roomsNamed, roomStatusText, roomTakenText, sharedText } from './intakeModel'
import { parseIntake, ParseIntakeError } from './parseIntake'

type Sheet =
  | { kind: 'checkin'; key: number; room: Room; initial?: QuickCheckInInitial }
  | { kind: 'expense'; key: number; draft: ExpenseDraft; entry: number | null }
  | { kind: 'pickRoom' }

/** What the page showed, kept in memory only so it is still there after "Lanjut check-in" opened the lease. */
interface Kept {
  owner: string
  text: string
  result: IntakeResult | null
  /** entries (by position) whose expense was saved */
  saved: number[]
  /** room picked by hand, per entry */
  picked: Record<number, string>
}
let kept: Kept | null = null

export function IntakePage() {
  const { session } = useAuth()
  const { org, properties, propertyFilterIds } = useOrg()
  const data = useBoardData()
  const toast = useToast()
  const invalidate = useInvalidate()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const today = todayISO()

  const owner = `${session?.user.id ?? ''}:${org.id}`
  const [start] = useState(() => (kept?.owner === owner ? kept : null))
  const [text, setText] = useState(start?.text ?? '')
  const [result, setResult] = useState<IntakeResult | null>(start?.result ?? null)
  const [saved, setSaved] = useState<number[]>(start?.saved ?? [])
  const [picked, setPicked] = useState<Record<number, string>>(start?.picked ?? {})
  const [reading, setReading] = useState(false)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const sheetKey = useRef(0)
  const reader = useRef<AbortController | null>(null)

  useEffect(() => {
    kept = { owner, text, result, saved, picked }
  }, [owner, text, result, saved, picked])
  useEffect(() => () => reader.current?.abort(), [])
  // a pasted or shared message would be lost by an automatic app update
  useDirtyWhile(text.trim() !== '')

  const clearResult = () => {
    reader.current?.abort()
    setReading(false)
    setResult(null)
    setSaved([])
    setPicked({})
  }

  // a shared message (share_target) or a link: fill the box once, then take it out of the address
  useEffect(() => {
    const shared = sharedText(searchParams)
    if (shared === null) return
    if (shared) {
      clearResult()
      setText(shared)
    }
    const next = new URLSearchParams(searchParams)
    for (const key of ['title', 'text', 'url']) next.delete(key)
    setSearchParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  const propertyName = useMemo(() => new Map(properties.map((p) => [p.id, p.name])), [properties])
  const rooms = useMemo(() => {
    const shown = sortRoomsNatural(data.rooms.filter((r) => propertyFilterIds.includes(r.property_id)))
    const order = new Map(properties.map((p, i) => [p.id, i]))
    return shown.sort((a, b) => (order.get(a.property_id) ?? 0) - (order.get(b.property_id) ?? 0))
  }, [data.rooms, propertyFilterIds, properties])
  const manyKos = propertyFilterIds.length > 1
  const roomLabel = (room: Room) => (manyKos ? `${room.name} · ${propertyName.get(room.property_id) ?? ''}` : room.name)
  const stateOf = (room: Room) => roomDisplayState(room, data.leases, data.tenantById, data.invoices, data.payments, today)

  const canPaste = typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function'
  const paste = async () => {
    try {
      const clip = await navigator.clipboard.readText()
      if (!clip.trim()) return toast.error('Papan klip kosong. Salin dulu pesannya di WhatsApp.')
      clearResult()
      setText(clip)
    } catch {
      toast.error('Papan klip tidak dapat dibaca. Tahan di kotak lalu pilih Tempel.')
    }
  }

  const read = async () => {
    const message = text.trim()
    if (!message) return toast.error('Tempel pesannya dulu.')
    if (message.length > MAX_INTAKE_TEXT_CHARS) return toast.error('Pesan terlalu panjang. Tempel sebagian saja.')
    clearResult()
    const controller = new AbortController()
    reader.current = controller
    setReading(true)
    try {
      const next = await parseIntake({ orgId: org.id, text: message, today: todayISO(), roomNames: rooms.map((r) => r.name), signal: controller.signal })
      if (controller.signal.aborted) return
      setResult(next)
      // the reading is in the credit log (SPEC 7.17)
      if (next.engine === 'ai') void invalidate('scan_usage')
    } catch (err) {
      if (controller.signal.aborted) return
      toast.error(err instanceof ParseIntakeError ? err.message : 'Pesan tidak dapat dibaca. Coba lagi.')
    } finally {
      if (!controller.signal.aborted) setReading(false)
    }
  }

  const openCheckIn = (room: Room, initial?: QuickCheckInInitial) => setSheet({ kind: 'checkin', key: ++sheetKey.current, room, initial })
  const openExpense = (draft: ExpenseDraft, entry: number | null) => setSheet({ kind: 'expense', key: ++sheetKey.current, draft, entry })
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

  const roomPick = (index: number, written: string | null): RoomPick => {
    const named = roomsNamed(rooms, written)
    const choices = named.length === 1 ? [] : (named.length > 1 ? named : rooms).map((r) => ({ value: r.id, label: roomLabel(r) }))
    const room = named.length === 1 ? named[0] : rooms.find((r) => r.id === picked[index]) ?? null
    return { room, choices, label: room ? roomLabel(room) : null, onPick: (id) => setPicked((prev) => ({ ...prev, [index]: id })) }
  }

  // Check-in cepat without a message: any room nobody lives in (a booked one can still be let until the guest comes)
  const freeRooms = sheet?.kind === 'pickRoom' ? rooms.filter((r) => r.status !== 'maintenance' && stateOf(r).occupancy !== 'occupied') : []

  return (
    <div>
      <PageHeader title="Catat" subtitle="Tempel pesan, periksa isiannya, baru simpan." />

      <Card className="space-y-3 p-4">
        <Textarea
          label="Tempel pesan WhatsApp di sini"
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'check in kamar ...\nnama\ntanggal ... sampai ...\nbayar ... deposit ... cash'}
        />
        <div className="flex flex-wrap gap-2">
          <Button onClick={read} loading={reading} disabled={data.isPending || Boolean(data.error)}>
            Baca pesan
          </Button>
          {canPaste && (
            <Button variant="secondary" icon={<ClipboardPaste className="h-4 w-4" />} onClick={paste}>
              Tempel
            </Button>
          )}
        </div>
      </Card>

      {data.isPending ? (
        <LoadingState />
      ) : data.error ? (
        <ErrorState error={data.error} />
      ) : (
        <>
          {result && (
            <section aria-label="Hasil baca" className="mt-4 space-y-3">
              {result.engine === 'rules' && <p className="text-xs text-slate-500">Dibaca tanpa AI, periksa lebih teliti.</p>}
              {result.notes && <p className="text-sm text-slate-600">{result.notes}</p>}
              {result.entries.length === 0 && <p className="text-sm font-medium text-slate-700">Tidak ada kejadian yang dikenali.</p>}
              {result.unclear.length > 0 && (
                <ul className="list-disc space-y-0.5 rounded-lg bg-amber-50 py-2 pr-3 pl-7 text-sm text-amber-900" aria-label="Yang belum jelas">
                  {result.unclear.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              )}
              <div className="grid gap-3 md:grid-cols-2">
                {result.entries.map((entry, index) => {
                  if (entry.kind === 'expense') {
                    return <ExpenseCard key={index} entry={entry} saved={saved.includes(index)} onRecord={() => openExpense(expenseInitial(entry, today), index)} />
                  }
                  const pick = roomPick(index, entry.room)
                  if (entry.kind === 'checkin') {
                    const state = pick.room ? stateOf(pick.room) : null
                    return (
                      <CheckInCard
                        key={index}
                        entry={entry}
                        pick={pick}
                        occupiedText={state ? roomTakenText(state) : null}
                        onContinue={() => pick.room && openCheckIn(pick.room, checkInInitial(entry).initial)}
                      />
                    )
                  }
                  const lease = pick.room ? activeLeaseInRoom(data.leases, pick.room.id, today) : null
                  return (
                    <CheckOutCard
                      key={index}
                      entry={entry}
                      pick={pick}
                      lease={lease}
                      tenantName={lease ? data.tenantById.get(lease.tenant_id)?.full_name : undefined}
                      onOpenLease={(id) => navigate(`/sewa/${id}`)}
                    />
                  )
                })}
              </div>
            </section>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="secondary" icon={<DoorOpen className="h-4 w-4" />} onClick={() => setSheet({ kind: 'pickRoom' })}>
              Check-in cepat
            </Button>
            <Button variant="secondary" icon={<Wallet className="h-4 w-4" />} onClick={() => openExpense(emptyExpense(), null)}>
              Tambah pengeluaran
            </Button>
          </div>

          <Card className="mt-4">
            <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-900">Kamar</h2>
            <ul className="divide-y divide-slate-100" aria-label="Daftar kamar">
              {rooms.map((room) => (
                <li key={room.id} className="flex items-baseline gap-3 px-4 py-2 text-sm">
                  <span className="shrink-0 font-medium text-slate-900">{roomLabel(room)}</span>
                  <span className="ml-auto min-w-0 text-right text-slate-600">{roomStatusText(stateOf(room))}</span>
                </li>
              ))}
              {rooms.length === 0 && <li className="px-4 py-3 text-sm text-slate-500">Belum ada kamar.</li>}
            </ul>
          </Card>
        </>
      )}

      {sheet?.kind === 'pickRoom' && (
        <Modal open onClose={() => setSheet(null)} title="Check-in cepat: pilih kamar" size="sm">
          {freeRooms.length === 0 ? (
            <p className="text-sm text-slate-600">Tidak ada kamar kosong.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {freeRooms.map((room) => (
                <Button key={room.id} variant="secondary" onClick={() => openCheckIn(room)}>
                  {roomLabel(room)}
                </Button>
              ))}
            </div>
          )}
        </Modal>
      )}
      {sheet?.kind === 'checkin' && <QuickCheckInModal key={sheet.key} room={sheet.room} initial={sheet.initial} onClose={() => setSheet(null)} />}
      {sheet?.kind === 'expense' && (
        <ExpenseFormModal
          key={sheet.key}
          mode="create"
          title="Catat pengeluaran"
          initial={sheet.draft}
          onClose={() => setSheet(null)}
          onSaved={() => {
            const index = sheet.entry
            if (index !== null) setSaved((prev) => [...prev, index])
          }}
        />
      )}
    </div>
  )
}
