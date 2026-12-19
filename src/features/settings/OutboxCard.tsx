import { Link } from 'react-router'
import { ChevronRight, CloudUpload } from 'lucide-react'
import { Badge, Card } from '../../components/ui'
import { useUnsentCount } from '../../hooks/useOfflineQueue'
import { OUTBOX_PATH } from '../outbox/path'

// ---------------------------------------------------------------- Belum terkirim shortcut (Mode Online)

/** The permanent entry to the list of records made offline (SPEC 7.35); the sidebar shows one only while records wait. */
export function OutboxCard() {
  const unsent = useUnsentCount(true)
  return (
    <Card className="lg:col-span-2">
      <Link to={OUTBOX_PATH} className="flex items-center gap-3 rounded-xl px-4 py-3 hover:bg-slate-50">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
          <CloudUpload className="h-5 w-5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-slate-900">Belum terkirim</span>
          <span className="block text-xs text-slate-500">Catatan yang dibuat saat offline dan belum sampai ke server</span>
        </span>
        {unsent > 0 && <Badge tone="warning">{unsent}</Badge>}
        <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
      </Link>
    </Card>
  )
}
