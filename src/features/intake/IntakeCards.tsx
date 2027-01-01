import { type ReactNode } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { Button, Card, Select, useSimpleUi } from '../../components/ui'
import type { IntakeCheckIn, IntakeCheckOut, IntakeExpense, IntakeMethod } from '../../domain/intake'
import { formatDate, formatRupiah } from '../../lib/format'
import { PERIOD_UNIT_LABEL, type Lease, type Room } from '../../types/db'
import { extraReminder, namesDiffer } from './intakeModel'

const NOT_SAID = 'tidak disebut'
const methodText = (method: IntakeMethod | null) => (method === 'cash' ? 'Tunai' : method === 'transfer' ? 'Transfer' : NOT_SAID)
const moneyText = (amount: number | null) => (amount === null ? NOT_SAID : formatRupiah(amount))
const dateText = (date: string | null) => (date ? formatDate(date) : NOT_SAID)

/** Which room an entry is about, among the rooms of the kos shown. */
export interface RoomPick {
  /** the chosen (or only possible) room */
  room: Room | null
  /** to choose from when the message does not settle it (empty when it does) */
  choices: { value: string; label: string }[]
  /** 'A3 · Kos Melati' */
  label: string | null
  onPick: (roomId: string) => void
}

function EntryCard({ title, rows, onDismiss, children }: { title: string; rows: [string, ReactNode][]; onDismiss: () => void; children: ReactNode }) {
  return (
    <Card className="space-y-2 p-3" data-testid="intake-card">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        <button type="button" onClick={onDismiss} aria-label={`Abaikan ${title.toLowerCase()}`} className="-m-1.5 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-red-600">
          <X className="h-4 w-4" />
        </button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-slate-500">{label}</dt>
            <dd className="min-w-0 break-words text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </Card>
  )
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  )
}

function RoomSelect({ pick, written }: { pick: RoomPick; written: string | null }) {
  if (pick.choices.length === 0) return null
  return (
    <Select
      label="Pilih kamar"
      value={pick.room?.id ?? ''}
      onChange={(e) => pick.onPick(e.target.value)}
      options={pick.choices}
      placeholder="— Pilih kamar —"
      hint={written ? `Ada lebih dari satu kamar ${written}.` : 'Kamar di pesan tidak jelas.'}
    />
  )
}

const roomRow = (pick: RoomPick, written: string | null): [string, ReactNode] => ['Kamar', pick.label ?? written ?? NOT_SAID]

export function CheckInCard({
  entry,
  pick,
  occupiedText,
  blocked,
  photo,
  onContinue,
  onDismiss,
}: {
  entry: IntakeCheckIn
  pick: RoomPick
  occupiedText: string | null
  /** why it cannot be saved yet, or null */
  blocked: string | null
  /** the chat's proof photo: whether this card holds it, and how to move it here; null without one */
  photo: { mine: boolean; onUse: () => void } | null
  onContinue: () => void
  onDismiss: () => void
}) {
  const { simple } = useSimpleUi()
  const unit = entry.period_type ? PERIOD_UNIT_LABEL[entry.period_type] : null
  const duration = unit ? (entry.quantity !== null ? `${entry.quantity} ${unit}` : `per ${unit}, jumlah tidak disebut`) : NOT_SAID
  const reason = !pick.room ? 'Pilih kamar dulu.' : blocked
  return (
    <EntryCard
      title="Check-in"
      onDismiss={onDismiss}
      rows={[
        roomRow(pick, entry.room),
        ['Nama', entry.tenant_name ?? NOT_SAID],
        ['Tanggal masuk', dateText(entry.start_date)],
        ['Lama', duration],
        ['Sewa', moneyText(entry.rent_total)],
        ...(entry.paid_amount !== null ? [['Dibayar', entry.paid_amount > 0 ? formatRupiah(entry.paid_amount) : 'belum dicatat'] as [string, ReactNode]] : []),
        ['Deposit', `${moneyText(entry.deposit)}${entry.deposit_unpaid ? ' (belum diterima)' : ''}`],
        ['Tambahan', entry.extras.length ? entry.extras.map((x) => `${x.name} ${formatRupiah(x.amount)}`).join(', ') : 'tidak ada'],
        ['Cara bayar', methodText(entry.method)],
      ]}
    >
      <RoomSelect pick={pick} written={entry.room} />
      {occupiedText && pick.room && <Warning>Kamar {pick.room.name}: {occupiedText}.</Warning>}
      {entry.extras.map((x, i) => (
        <Warning key={i}>{extraReminder(x, simple)}</Warning>
      ))}
      {photo &&
        (photo.mine ? (
          <p className="text-xs text-emerald-800">Foto bukti dipakai untuk check-in ini.</p>
        ) : (
          <Button size="sm" variant="secondary" onClick={photo.onUse}>
            Pakai foto ini
          </Button>
        ))}
      <Button onClick={onContinue} disabled={reason !== null}>
        Simpan check-in
      </Button>
      {reason && <p className="text-xs text-slate-500">{reason}</p>}
    </EntryCard>
  )
}

export function CheckOutCard({
  entry,
  pick,
  lease,
  tenantName,
  onOpenLease,
  onDismiss,
}: {
  entry: IntakeCheckOut
  pick: RoomPick
  /** the active lease of the chosen room, or null */
  lease: Lease | null
  tenantName: string | undefined
  /** `date`: the check-out day the message named, for the sheet to start on */
  onOpenLease: (leaseId: string, date: string | null) => void
  onDismiss: () => void
}) {
  return (
    <EntryCard
      title="Check-out"
      onDismiss={onDismiss}
      rows={[
        roomRow(pick, entry.room),
        ['Nama', entry.tenant_name ?? NOT_SAID],
        ['Tanggal keluar', dateText(entry.date)],
        ['Deposit', entry.deposit_returned === null ? NOT_SAID : entry.deposit_returned ? 'sudah dikembalikan' : 'belum dikembalikan'],
      ]}
    >
      <RoomSelect pick={pick} written={entry.room} />
      {!pick.room ? (
        <p className="text-xs text-slate-500">Pilih kamar dulu.</p>
      ) : lease ? (
        <>
          <p className="text-sm text-slate-700">
            Sewa aktif: <strong>{tenantName ?? 'penyewa'}</strong>, sejak {formatDate(lease.start_date)}.
          </p>
          {namesDiffer(entry.tenant_name, tenantName) && (
            <Warning>
              Nama di pesan ({entry.tenant_name}) berbeda dengan penyewa di kamar itu ({tenantName}).
            </Warning>
          )}
          <Button onClick={() => onOpenLease(lease.id, entry.date)}>Buka sewa untuk check-out</Button>
        </>
      ) : (
        <p className="text-sm text-slate-700">Tidak ada sewa aktif di kamar itu.</p>
      )}
    </EntryCard>
  )
}

export function ExpenseCard({ entry, onRecord, onDismiss }: { entry: IntakeExpense; onRecord: () => void; onDismiss: () => void }) {
  return (
    <EntryCard
      title="Pengeluaran"
      onDismiss={onDismiss}
      rows={[
        ['Tanggal', dateText(entry.date)],
        ['Jumlah', moneyText(entry.amount)],
        ['Keterangan', entry.description ?? NOT_SAID],
        ['Cara bayar', methodText(entry.method)],
      ]}
    >
      <Button onClick={onRecord}>Catat pengeluaran</Button>
    </EntryCard>
  )
}
