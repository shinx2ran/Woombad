import { useMemo } from 'react'
import { LoadingState } from '../../components/ui'
import { LoadFailed, OneKos } from '../intake/SimpleHome'
import { useOrg } from '../../hooks/useOrg'
import { formatRupiah, todayISO } from '../../lib/format'
import { PERIOD_UNIT_LABEL, type Room, type WaitlistEntry } from '../../types/db'
import { useLeaseData } from '../leases/useLeaseData'
import { findAvailability } from './availability'
import { ScreenTop } from './SimpleParts'
import { SECONDARY_BUTTON } from './simpleClasses'
import { waitlistStart } from './waitlist'
import { dayText } from './waitlistSimple'

/** 'Jadikan check-in': which room? Only rooms free for the whole stay are offered, best fit first. */
export function SimpleRoomPicker({ entry, onBack, onEdit, onPick }: { entry: WaitlistEntry; onBack: () => void; onEdit: () => void; onPick: (room: Room) => void }) {
  const { propertyFilterIds, properties, selectedPropertyId, setSelectedPropertyId } = useOrg()
  // an entry for any kos, while the picker shows one kos only: that one is named (SPEC 7.38)
  const oneKos = !entry.property_id && properties.length > 1 ? properties.find((p) => p.id === selectedPropertyId) : undefined
  const data = useLeaseData()
  const today = todayISO()
  const start = waitlistStart(entry, today)
  const found = useMemo(
    () =>
      findAvailability({
        rooms: data.rooms,
        leases: data.leases,
        request: { periodType: entry.period_type, start, quantity: entry.quantity },
        today,
        propertyIds: entry.property_id ? [entry.property_id] : propertyFilterIds,
        tenants: data.tenantById,
      }),
    [data.rooms, data.leases, data.tenantById, entry, start, today, propertyFilterIds],
  )
  const free = found?.free ?? []
  const length = `${entry.quantity} ${PERIOD_UNIT_LABEL[entry.period_type]}`
  // two kos may each have a room "A1"
  const showKos = new Set(free.map((f) => f.room.property_id)).size > 1

  return (
    <div className="space-y-5" data-testid="waitlist-rooms">
      <ScreenTop title={`Pilih kamar untuk ${entry.name}`} onBack={onBack} />
      {found && (
        <p className="text-lg">
          {length}, masuk {dayText(start, today)}, keluar {dayText(found.stay.checkout, today)}.
        </p>
      )}
      {oneKos && <OneKos text={`Hanya kamar ${oneKos.name} yang dicari.`} onShowAll={() => setSelectedPropertyId('all')} />}
      {data.isPending ? (
        <LoadingState />
      ) : data.error ? (
        <LoadFailed />
      ) : free.length === 0 ? (
        <div className="space-y-4">
          <p className="text-xl font-semibold">Tidak ada kamar kosong untuk tanggal itu.</p>
          <p className="text-lg">Ubah tanggal masuk atau lamanya, atau coba lagi nanti.</p>
          <button type="button" className={SECONDARY_BUTTON} onClick={onEdit}>
            Ubah data
          </button>
        </div>
      ) : (
        <ul className="space-y-3">
          {free.map(({ room, total }) => (
            <li key={room.id}>
              <button type="button" className={`${SECONDARY_BUTTON} min-h-20 flex-col gap-0`} onClick={() => onPick(room)}>
                <span className="text-2xl">
                  Pilih kamar {room.name}
                  {showKos ? ` · ${data.propertyById.get(room.property_id)?.name ?? ''}` : ''}
                </span>
                <span className="text-lg font-normal">{total === null ? 'Harga belum diatur' : `${formatRupiah(total)} untuk ${length}`}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
