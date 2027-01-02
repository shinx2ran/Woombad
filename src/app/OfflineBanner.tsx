import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { AlertTriangle, CloudUpload, WifiOff } from 'lucide-react'
import { useOnline } from '../hooks/useOnline'
import { useSyncState } from '../hooks/useOfflineQueue'
import { useOrg } from '../hooks/useOrg'
import { useServerStatus } from '../components/serverStatus'
import { formatDateTime } from '../lib/format'
import { getMirror } from '../lib/offline/mirror'
import { OUTBOX_PATH } from '../features/outbox/path'

async function readLastFullSync(): Promise<string | null> {
  return (await getMirror().lastFullSync())?.at ?? null
}

const linkClass = 'shrink-0 font-semibold underline underline-offset-2'
/** SPEC 7.38, "Hanya input": a button of its own under the words, never a small underlined word */
const bigLinkClass = 'flex min-h-14 w-full items-center justify-center rounded-lg bg-brand-800 px-4 text-xl font-semibold text-white'

/**
 * Mode Online (SPEC 7.35): the screens show the copy of the data kept on this device. Without a connection (the browser
 * is offline or the last request to the server got no answer; gone by itself when a request succeeds again) the
 * routine records can still be made and go out by themselves; anything else waits for the connection. Whenever records
 * made offline have not reached the server (online too) a line says how many and links to "Belum terkirim"; records the
 * server refused are held there for the user's decision (warning style). Never in Mode Demo.
 */
export function OfflineBanner({ readLastSync = readLastFullSync }: { readLastSync?: () => Promise<string | null> }) {
  const { isLocalMode, inputOnly } = useOrg()
  const online = useOnline()
  const server = useServerStatus()
  const queue = useSyncState(!isLocalMode)
  const { pathname } = useLocation()
  const offline = !online || server === 'unreachable'
  // undefined = not read yet
  const [lastSync, setLastSync] = useState<string | null | undefined>(undefined)

  useEffect(() => {
    if (!offline || isLocalMode) return
    let cancelled = false
    readLastSync().then(
      (at) => !cancelled && setLastSync(at),
      () => !cancelled && setLastSync(null),
    )
    return () => {
      cancelled = true
    }
  }, [offline, isLocalMode, readLastSync])

  if (isLocalMode) return null
  const showOffline = offline && lastSync !== undefined
  // the list itself shows the same facts
  const onList = pathname.startsWith(OUTBOX_PATH)
  const showPending = queue.pending > 0 && !onList
  const showHeld = queue.held > 0 && !onList
  if (!showOffline && !showPending && !showHeld) return null

  return (
    <div className="mb-4 space-y-2">
      {showOffline && (
        <div role="status" className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
          <WifiOff className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <p className="min-w-0 flex-1">
            {lastSync
              ? `Offline. Menampilkan data terakhir (disinkronkan ${formatDateTime(lastSync)}). Pembayaran, pengeluaran, dan penghuni baru tetap bisa dicatat; terkirim otomatis saat online.`
              : 'Offline. Data belum pernah disimpan di perangkat ini.'}
          </p>
        </div>
      )}
      {showPending && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
          <CloudUpload className="h-5 w-5 shrink-0" aria-hidden />
          <p className="min-w-0 flex-1">{queue.pending} catatan belum terkirim</p>
          <Link to={OUTBOX_PATH} className={inputOnly ? bigLinkClass : linkClass}>
            {inputOnly ? 'Lihat yang belum terkirim' : 'Lihat'}
          </Link>
        </div>
      )}
      {showHeld && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-orange-300 bg-orange-50 px-3 py-2 text-sm text-orange-900">
          <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden />
          <p className="min-w-0 flex-1">{queue.held} catatan ditahan: perlu keputusan Anda</p>
          <Link to={OUTBOX_PATH} className={inputOnly ? bigLinkClass : linkClass}>
            {inputOnly ? 'Lihat yang ditahan' : 'Lihat'}
          </Link>
        </div>
      )}
    </div>
  )
}
