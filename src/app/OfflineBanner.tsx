import { useEffect, useState } from 'react'
import { WifiOff } from 'lucide-react'
import { useOnline } from '../hooks/useOnline'
import { useOrg } from '../hooks/useOrg'
import { useServerStatus } from '../components/serverStatus'
import { formatDateTime } from '../lib/format'
import { getMirror } from '../lib/offline/mirror'

async function readLastFullSync(): Promise<string | null> {
  return (await getMirror().lastFullSync())?.at ?? null
}

/**
 * Mode Online without a connection (SPEC 7.35): the screens show the copy of the data kept on this device, and saving
 * is not possible yet. Shown while the browser is offline or the last request to the server got no answer; gone by
 * itself when a request succeeds again. Never in Mode Demo.
 */
export function OfflineBanner({ readLastSync = readLastFullSync }: { readLastSync?: () => Promise<string | null> }) {
  const { isLocalMode } = useOrg()
  const online = useOnline()
  const server = useServerStatus()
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

  if (isLocalMode || !offline || lastSync === undefined) return null
  return (
    <div role="status" className="mb-4 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
      <WifiOff className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        {lastSync
          ? `Offline. Menampilkan data terakhir (disinkronkan ${formatDateTime(lastSync)}). Perubahan belum bisa disimpan sampai online.`
          : 'Offline. Data belum pernah disimpan di perangkat ini.'}
      </p>
    </div>
  )
}
