import { Link } from 'react-router'
import { ChevronRight, History } from 'lucide-react'
import { Card } from '../../components/ui'

/** Owner/admin: the way to "Riwayat staf" (SPEC 7.39). */
export function StaffActivityCard() {
  return (
    <Card>
      <Link to="/laporan/riwayat-staf" className="flex items-center gap-3 rounded-xl px-4 py-3 hover:bg-slate-50">
        <History className="h-6 w-6 shrink-0 text-brand-600" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-slate-900">Riwayat staf</span>
          <span className="block text-sm text-slate-500">Apa saja yang dicatat dan diubah staf</span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" aria-hidden />
      </Link>
    </Card>
  )
}
