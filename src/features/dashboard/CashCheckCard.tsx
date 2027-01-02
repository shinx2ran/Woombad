import { Link } from 'react-router'
import { Banknote, ChevronRight } from 'lucide-react'
import { Card } from '../../components/ui'

/** Owner/admin: the way to "Cek uang". */
export function CashCheckCard() {
  return (
    <Card>
      <Link to="/laporan/cek-uang" className="flex items-center gap-3 rounded-xl px-4 py-3 hover:bg-slate-50">
        <Banknote className="h-6 w-6 shrink-0 text-brand-600" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-slate-900">Cek uang</span>
          <span className="block text-sm text-slate-500">Tunai yang disetor, transfer, dan koreksi staf per hari</span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-slate-400" aria-hidden />
      </Link>
    </Card>
  )
}
